import hmac
import io
import os
import secrets

from cryptography.fernet import Fernet, InvalidToken
from flask import (
    Flask, abort, flash, redirect, render_template, request, send_file, session, url_for,
)
from werkzeug.utils import secure_filename


def required(name):
    value = os.environ.get(name)
    if not value:
        raise SystemExit(f'Set the {name} environment variable first. See README.md.')
    return value


app = Flask(__name__)
# Signs the session cookie. Without FLASK_SECRET_KEY, everyone is logged out on restart.
app.secret_key = os.environ.get('FLASK_SECRET_KEY') or secrets.token_hex(32)
app.config.update(
    UPLOAD_FOLDER='uploads',
    MAX_CONTENT_LENGTH=50 * 1024 * 1024,
    SESSION_COOKIE_SECURE=True,
    SESSION_COOKIE_SAMESITE='Lax',
)
os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)

USERNAME = required('APP_USERNAME')
PASSWORD = required('APP_PASSWORD')
# Encrypts the stored files. Losing this key means losing the files.
cipher = Fernet(required('ENCRYPTION_KEY'))


def stored_path(filename):
    """Path of an uploaded file. Refuses names that point outside the folder."""
    if not filename or secure_filename(filename) != filename:
        abort(404)
    return os.path.join(app.config['UPLOAD_FOLDER'], filename)


@app.before_request
def require_login():
    if request.endpoint not in ('login', 'static') and 'username' not in session:
        return redirect(url_for('login'))


@app.route('/')
def index():
    return render_template('index.html', files=sorted(os.listdir(app.config['UPLOAD_FOLDER'])))


@app.route('/upload', methods=['GET', 'POST'])
def upload():
    if request.method == 'POST':
        file = request.files.get('file')
        filename = secure_filename(file.filename) if file else ''
        if filename:
            with open(stored_path(filename), 'wb') as f:
                f.write(cipher.encrypt(file.read()))
            return render_template('upload.html', success=True)
    return render_template('upload.html', success=False)


@app.route('/download/<filename>')
def download(filename):
    try:
        with open(stored_path(filename), 'rb') as f:
            # Decrypted in memory only: the copy on disk stays encrypted
            data = cipher.decrypt(f.read())
    except FileNotFoundError:
        abort(404)
    except InvalidToken:
        flash('This file could not be decrypted. It was damaged or stored with another key.', 'danger')
        return redirect(url_for('index'))
    return send_file(io.BytesIO(data), as_attachment=True, download_name=filename)


@app.route('/delete/<filename>', methods=['POST'])
def delete(filename):
    try:
        os.remove(stored_path(filename))
        flash(f'"{filename}" was deleted.', 'success')
    except FileNotFoundError:
        flash(f'"{filename}" was not found.', 'danger')
    return redirect(url_for('index'))


@app.route('/login', methods=['GET', 'POST'])
def login():
    if request.method == 'POST':
        name_ok = hmac.compare_digest(request.form.get('username', '').encode(), USERNAME.encode())
        password_ok = hmac.compare_digest(request.form.get('password', '').encode(), PASSWORD.encode())
        if name_ok and password_ok:
            session['username'] = USERNAME
            return redirect(url_for('index'))
        flash('Wrong username or password.', 'danger')
    return render_template('login.html')


@app.route('/logout')
def logout():
    session.clear()
    return redirect(url_for('login'))


if __name__ == '__main__':
    app.run(ssl_context='adhoc')
