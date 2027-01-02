"""FORTIX: an encrypted file vault that runs on your own computer"""
import getpass
import io
import json
import math
import os
import secrets
import shutil
import sys
import time
from pathlib import Path
from urllib.parse import quote, unquote

from flask import Flask, Response, abort, jsonify, render_template, request
from werkzeug.exceptions import HTTPException

from vault import Damaged, Locked, TooMany, Vault, WrongSecret

ROOT = Path(__file__).resolve().parent
LOCK_AFTER = float(os.environ.get('FORTIX_LOCK_MINUTES', 15)) * 60
HOSTS = {'localhost', '127.0.0.1', *filter(None, os.environ.get('FORTIX_HOSTS', '').split(','))}
COOKIE = 'fortix'
MIN_PASSWORD = 10

app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = int(os.environ.get('FORTIX_MAX_MB', 2048)) * 1024 * 1024
vault = Vault(os.environ.get('FORTIX_FOLDER', ROOT / 'vault'))
sessions = {}  # token: time it was last used. Kept in memory, so a restart locks the vault


def end_old_sessions():
    now = time.time()
    if not vault.busy:
        for token in [t for t, seen in list(sessions.items()) if now - seen > LOCK_AFTER]:
            sessions.pop(token, None)
    if not sessions and vault.key:
        vault.lock()


def unlocked():
    return request.cookies.get(COOKIE) in sessions


@app.before_request
def guard():
    # Another website could point its own name at this computer, so only known names are answered
    if request.host.rsplit(':', 1)[0] not in HOSTS:
        abort(403, 'This address isn’t allowed.')
    end_old_sessions()
    if not request.path.startswith('/api/'):
        return
    # Other websites can't add this header, so they can't send requests in your name
    if request.headers.get('X-Fortix') != '1' and request.endpoint != 'download':
        abort(403, 'Use FORTIX itself to do this.')
    if request.endpoint not in ('state', 'create', 'unlock'):
        if not unlocked():
            raise Locked
        sessions[request.cookies[COOKIE]] = time.time()


@app.after_request
def headers(response):
    response.headers['Content-Security-Policy'] = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['Referrer-Policy'] = 'no-referrer'
    response.headers['Cross-Origin-Resource-Policy'] = 'same-origin'
    if request.endpoint != 'static':
        response.headers['Cache-Control'] = 'no-store'
    return response


def problem(text, status, **more):
    return jsonify(error=text, **more), status


@app.errorhandler(Locked)
def is_locked(_):
    return problem('The vault is locked.', 401)


@app.errorhandler(StopIteration)
def no_such_file(_):
    return problem('That file is no longer in the vault.', 404)


@app.errorhandler(HTTPException)
def other(error):
    text = {413: 'That file is too large.', 404: 'Not found.'}.get(error.code, error.description)
    return problem(text, error.code)


def field(name):
    data = request.get_json(silent=True)
    value = data.get(name) if isinstance(data, dict) else None
    if not isinstance(value, str) or len(value) > 1000:
        abort(400, 'Something is missing.')
    return value


def new_password():
    password = field('password')
    if len(password) < MIN_PASSWORD:
        abort(400, f'Use at least {MIN_PASSWORD} characters.')
    return password


def signed_in(**data):
    token = secrets.token_urlsafe(32)
    sessions[token] = time.time()
    response = jsonify(ok=True, **data)
    response.set_cookie(COOKIE, token, httponly=True, samesite='Strict', secure=request.is_secure)
    return response


def public(file):
    return {k: v for k, v in file.items() if k != 'key'}


@app.get('/')
def home():
    return render_template('index.html')


@app.get('/api/state')
def state():
    return jsonify(exists=vault.exists, unlocked=unlocked(), minimum=MIN_PASSWORD)


@app.post('/api/create')
def create():
    password = new_password()
    try:
        return signed_in(recovery=vault.create(password))
    except FileExistsError:
        abort(409, 'This vault already exists.')


@app.post('/api/unlock')
def unlock():
    if not vault.exists:
        abort(409, 'There is no vault yet.')
    recovery = request.get_json(silent=True) and request.get_json().get('recovery') is True
    password = new_password() if recovery else None
    try:
        vault.unlock(field('secret'), recovery)
    except WrongSecret:
        wait = math.ceil(vault.attempts()['until'] - time.time())
        return problem('That recovery key doesn’t fit.' if recovery else 'That password is wrong.', 403, wait=max(0, wait))
    except TooMany as error:
        return problem('Too many wrong tries.', 429, wait=error.wait)
    if recovery:
        vault.change_password(password)
        sessions.clear()
    return signed_in()


@app.post('/api/lock')
def lock():
    sessions.clear()
    vault.lock()
    return jsonify(ok=True)


@app.post('/api/awake')
def awake():
    return jsonify(ok=True)


@app.post('/api/password')
def password():
    new = new_password()
    try:
        vault.change_password(new, field('old'))
    except WrongSecret:
        abort(403, 'Your current password is wrong.')
    token = request.cookies[COOKIE]  # every other browser has to sign in again
    for other_token in [t for t in sessions if t != token]:
        sessions.pop(other_token, None)
    return jsonify(ok=True)


@app.get('/api/vault')
def contents():
    with vault.lock_:
        vault.need_key()
        return jsonify(files=[public(f) for f in vault.index['files']], events=vault.index['events'],
                       free=shutil.disk_usage(vault.folder).free, limit=app.config['MAX_CONTENT_LENGTH'], lock_after=LOCK_AFTER)


@app.post('/api/files')
def add():
    # The body is the file itself. A normal form upload would put a readable copy in the temp folder first
    length = request.content_length
    if length is None:
        abort(411, 'The size of the file is missing.')
    if length > shutil.disk_usage(vault.folder).free - 50 * 1024 * 1024:
        abort(507, 'There isn’t enough space on this disk.')
    try:
        return jsonify(public(vault.add(unquote(request.headers.get('X-Name', '')), request.stream, length)))
    except EOFError:
        abort(400, 'The upload was cut off.')


@app.post('/api/files/<file_id>/check')
def check(file_id):
    return jsonify(health=vault.check(vault.find(file_id)))


@app.post('/api/check')
def check_all():
    vault.need_key()

    def work():
        damaged = 0
        vault.busy += 1
        try:
            for file in list(vault.index['files']):
                health = vault.check(file, save=False)
                damaged += health == 'damaged'
                yield json.dumps({'id': file['id'], 'health': health}) + '\n'
            with vault.lock_:
                vault.need_key()
                count = len(vault.index['files'])
                vault.log('checked', f"{count} file{'' if count == 1 else 's'}, {damaged or 'none'} damaged")
        except (Locked, TypeError):  # locked while checking
            return
        finally:
            vault.busy -= 1
    return Response(work(), mimetype='application/x-ndjson')


@app.post('/api/files/<file_id>/name')
def rename(file_id):
    return jsonify(public(vault.rename(file_id, field('name'))))


@app.delete('/api/files/<file_id>')
def delete(file_id):
    vault.delete(file_id)
    return jsonify(ok=True)


@app.get('/api/files/<file_id>/disk')
def disk(file_id):
    return jsonify(bytes=vault.on_disk(file_id).hex())


@app.get('/api/files/<file_id>')
def download(file_id):
    file = vault.find(file_id)
    parts = vault.read(file)
    try:
        first = next(parts)
    except Damaged:
        vault.check(file)
        return problem('This file was changed or is missing, so it can’t be opened.', 409)
    if request.args.get('view') != '1':
        with vault.lock_:
            vault.log('downloaded', file['name'], file['size'])

    def body():
        yield first
        yield from parts  # a damaged part stops the download here, and the browser reports it as failed
    return Response(body(), mimetype='application/octet-stream', headers={
        'Content-Length': file['size'], 'Content-Disposition': f"attachment; filename*=UTF-8''{quote(file['name'], safe='')}"})


def import_old(folder):
    """Copies files from Secure File Manager, the earlier version. The originals stay where they are"""
    from cryptography.fernet import Fernet, InvalidToken
    cipher = Fernet(os.environ.get('ENCRYPTION_KEY') or getpass.getpass('Old ENCRYPTION_KEY: '))
    if not vault.exists:
        raise SystemExit('Start FORTIX and create your vault first.')
    vault.unlock(getpass.getpass('FORTIX password: '))
    for path in sorted(p for p in Path(folder).iterdir() if p.is_file()):
        try:
            data = cipher.decrypt(path.read_bytes())
        except InvalidToken:
            print('Skipped, damaged or another key:', path.name)
            continue
        print('Added', vault.add(path.name, io.BytesIO(data), len(data))['name'])


if __name__ == '__main__':
    if sys.argv[1:2] == ['import'] and len(sys.argv) == 3:
        import_old(sys.argv[2])
    else:
        app.run(host=os.environ.get('FORTIX_HOST', '127.0.0.1'), port=int(os.environ.get('FORTIX_PORT', 5000)),
                threaded=True, ssl_context='adhoc' if '--https' in sys.argv else None)
