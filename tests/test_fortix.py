"""Run with: python -m pytest"""
import io
import json
import os
import sys
import tempfile
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ['FORTIX_FOLDER'] = tempfile.mkdtemp()
import app as fortix
import vault as store

PASSWORD = 'made-up test password'
SECRET = b'made-up secret text ' * 20
JS = {'X-Fortix': '1'}


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    monkeypatch.setattr(store, 'SCRYPT_N', 2 ** 10)  # the real cost would only make the tests slow
    monkeypatch.setattr(store, 'CHUNK', 1000)


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(fortix, 'vault', store.Vault(tmp_path / 'vault'))
    fortix.sessions.clear()
    return fortix.app.test_client()


@pytest.fixture
def opened(client):
    client.recovery = client.post('/api/create', json={'password': PASSWORD}, headers=JS).json['recovery']
    return client


def add(client, name='note.txt', data=SECRET):
    return client.post('/api/files', data=data, headers={**JS, 'X-Name': name}, environ_overrides={'CONTENT_LENGTH': str(len(data))})


def unlock(client, secret, **more):
    return client.post('/api/unlock', json={'secret': secret, **more}, headers=JS)


def everything_on_disk():
    return b''.join(p.name.encode() + p.read_bytes() for p in fortix.vault.folder.rglob('*') if p.is_file())


@pytest.mark.parametrize('size', [0, 1, 999, 1000, 1001, 2000, 54321])
def test_files_come_back_the_same(opened, size):
    data = os.urandom(size)
    file = add(opened, data=data).json
    assert opened.get(f"/api/files/{file['id']}").data == data


def test_nothing_readable_on_disk(opened):
    add(opened, 'salary letter.txt')
    disk = everything_on_disk()
    for text in (SECRET[:20], b'salary', PASSWORD.encode(), opened.recovery.encode(), opened.recovery.replace('-', '').encode()):
        assert text not in disk


def test_uploads_never_use_the_temp_folder(opened, monkeypatch):
    def refuse(*_, **__):
        raise AssertionError('a readable copy was written')
    monkeypatch.setattr(tempfile, 'TemporaryFile', refuse)
    monkeypatch.setattr(tempfile, 'SpooledTemporaryFile', refuse)
    assert add(opened, data=os.urandom(900_000)).status_code == 200


def change(data, kind):
    part = 1000 + store.TAG
    return {'one bit': lambda: data[:50] + bytes([data[50] ^ 1]) + data[51:], 'cut short': lambda: data[:-1], 'last part removed': lambda: data[:2 * part],
            'parts swapped': lambda: data[part:2 * part] + data[:part] + data[2 * part:], 'extra data': lambda: data + b'x', 'empty': lambda: b''}[kind]()


@pytest.mark.parametrize('kind', ['one bit', 'cut short', 'last part removed', 'parts swapped', 'extra data', 'empty'])
def test_changes_are_noticed(opened, kind):
    file = add(opened, data=os.urandom(2500)).json
    path = fortix.vault.files_folder / file['id']
    path.write_bytes(change(path.read_bytes(), kind))
    assert opened.post(f"/api/files/{file['id']}/check", headers=JS).json['health'] == 'damaged'
    assert opened.get('/api/vault', headers=JS).json['events'][-1]['kind'] == 'damaged'


def test_swapped_files_are_noticed(opened):
    a, b = (add(opened, n, os.urandom(50)).json for n in 'ab')
    folder = fortix.vault.files_folder
    (folder / a['id']).write_bytes((folder / b['id']).read_bytes())
    assert opened.get(f"/api/files/{a['id']}").status_code == 409


def test_check_all(opened):
    files = [add(opened, f'{n}.txt').json for n in range(3)]
    (fortix.vault.files_folder / files[1]['id']).unlink()
    lines = [json.loads(line) for line in opened.post('/api/check', headers=JS).data.splitlines()]
    assert [line['health'] for line in lines] == ['intact', 'damaged', 'intact']
    assert opened.get('/api/vault', headers=JS).json['events'][-1]['text'] == '3 files, 1 damaged'


@pytest.mark.parametrize('method, path', [('get', '/api/vault'), ('get', '/api/files/x'), ('post', '/api/files'), ('delete', '/api/files/x'), ('post', '/api/check'), ('post', '/api/files/x/name'), ('get', '/api/files/x/disk'), ('post', '/api/password')])
def test_everything_needs_the_password(opened, method, path):
    opened.post('/api/lock', headers=JS)
    assert getattr(opened, method)(path, headers=JS).status_code == 401
    assert fortix.vault.key is None


def test_every_route_is_covered_by_the_lock():
    open_to_all = {'static', 'home', 'state', 'create', 'unlock'}
    client = fortix.app.test_client()
    for rule in fortix.app.url_map.iter_rules():
        if rule.endpoint not in open_to_all:
            method = next(m for m in rule.methods if m not in ('HEAD', 'OPTIONS'))
            assert client.open(rule.rule.replace('<file_id>', 'x'), method=method, headers=JS).status_code == 401, rule


def test_unlocking(opened):
    file = add(opened).json
    opened.post('/api/lock', headers=JS)
    assert unlock(opened, 'wrong password').status_code == 403
    assert unlock(opened, PASSWORD).status_code == 200
    assert opened.get(f"/api/files/{file['id']}").data == SECRET
    assert [e['kind'] for e in opened.get('/api/vault', headers=JS).json['events']][:4] == ['created', 'added', 'failed', 'unlocked']


def test_guessing_is_slowed_down(opened):
    opened.post('/api/lock', headers=JS)
    assert [unlock(opened, 'wrong password').json['wait'] > 0 for _ in range(5)] == [False] * 4 + [True]
    answer = unlock(opened, PASSWORD)
    assert answer.status_code == 429 and 0 < answer.json['wait'] <= 31
    path = fortix.vault.folder / 'attempts.json'
    path.write_text(json.dumps({**json.loads(path.read_text()), 'until': 0}))
    assert unlock(opened, 'wrong password').json['wait'] > 31  # the next pause is longer


def test_recovery_key(opened):
    file = add(opened).json
    opened.post('/api/lock', headers=JS)
    assert unlock(opened, 'AAAA-BBBB', recovery=True, password='another password').status_code == 403
    assert unlock(opened, opened.recovery.lower(), recovery=True, password='another password').status_code == 200
    opened.post('/api/lock', headers=JS)
    assert unlock(opened, PASSWORD).status_code == 403
    assert unlock(opened, 'another password').status_code == 200
    assert opened.get(f"/api/files/{file['id']}").data == SECRET


def test_change_password(opened):
    other = fortix.app.test_client()
    unlock(other, PASSWORD)
    assert opened.post('/api/password', json={'old': 'wrong', 'password': 'another password'}, headers=JS).status_code == 403
    assert opened.post('/api/password', json={'old': PASSWORD, 'password': 'short'}, headers=JS).status_code == 400
    assert opened.post('/api/password', json={'old': PASSWORD, 'password': 'another password'}, headers=JS).status_code == 200
    assert opened.get('/api/vault', headers=JS).status_code == 200
    assert other.get('/api/vault', headers=JS).status_code == 401


def test_locks_when_left_alone(opened):
    for token in fortix.sessions:
        fortix.sessions[token] = time.time() - fortix.LOCK_AFTER - 1
    assert opened.get('/api/vault', headers=JS).status_code == 401
    assert fortix.vault.key is None


def test_a_vault_is_never_replaced(opened):
    assert opened.post('/api/create', json={'password': 'another password'}, headers=JS).status_code == 409


def test_other_websites_are_refused(opened):
    assert opened.post('/api/lock').status_code == 403
    assert opened.get('/', headers={'Host': 'evil.example'}).status_code == 403
    assert opened.get('/', headers={'Host': 'localhost.evil.example:5000'}).status_code == 403


@pytest.mark.parametrize('given, kept', [('../../app.py', 'app.py'), ('C:\\x\\a.txt', 'a.txt'), ('', 'Unnamed file'), ('..', 'Unnamed file'), ('a\r\nSet-Cookie: x.txt', 'aSet-Cookie: x.txt'), ('नमस्ते 🙂.pdf', 'नमस्ते 🙂.pdf'), ('<img src=x>.png', '<img src=x>.png')])
def test_names(opened, given, kept):
    from urllib.parse import quote, unquote
    file = add(opened, quote(given)).json
    assert file['name'] == kept
    disposition = opened.get(f"/api/files/{file['id']}").headers['Content-Disposition']
    assert unquote(disposition.split("''")[1]) == kept and '\n' not in disposition


def test_same_name_rename_and_delete(opened):
    first, second = add(opened).json, add(opened).json
    assert second['name'] == 'note (2).txt'
    assert opened.post(f"/api/files/{second['id']}/name", json={'name': 'NOTE.txt'}, headers=JS).json['name'] == 'NOTE (2).txt'
    assert opened.delete(f"/api/files/{first['id']}", headers=JS).status_code == 200
    assert not (fortix.vault.files_folder / first['id']).exists()
    assert opened.get(f"/api/files/{first['id']}").status_code == 404


def test_cut_off_upload_leaves_nothing(opened):
    with pytest.raises(EOFError):
        fortix.vault.add('a.txt', io.BytesIO(b'x' * 100), 5000)
    assert list(fortix.vault.files_folder.iterdir()) == [] and fortix.vault.busy == 0


def test_too_large(opened, monkeypatch):
    monkeypatch.setitem(fortix.app.config, 'MAX_CONTENT_LENGTH', 100)
    assert add(opened).status_code == 413


@pytest.mark.parametrize('body', ['', '[]', '{}', '{"secret": 5}', 'null'])
def test_bad_requests(opened, body):
    assert opened.post('/api/unlock', data=body, content_type='application/json', headers=JS).status_code == 400


def test_import_from_the_old_version(opened, tmp_path, monkeypatch):
    from cryptography.fernet import Fernet
    key = Fernet.generate_key()
    (tmp_path / 'old').mkdir()
    (tmp_path / 'old' / 'report.txt').write_bytes(Fernet(key).encrypt(SECRET))
    (tmp_path / 'old' / 'broken.txt').write_bytes(b'broken')
    monkeypatch.setenv('ENCRYPTION_KEY', key.decode())
    monkeypatch.setattr(fortix.getpass, 'getpass', lambda _: PASSWORD)
    fortix.import_old(tmp_path / 'old')
    assert [f['name'] for f in fortix.vault.index['files']] == ['report.txt']
    assert (tmp_path / 'old' / 'report.txt').exists()


def test_page(client):
    response = client.get('/')
    assert b'FORTIX' in response.data and "default-src 'none'" in response.headers['Content-Security-Policy']
