"""Run with: python -m pytest"""
import io
import os
import sys
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.update(APP_USERNAME='demo', APP_PASSWORD='test-only', ENCRYPTION_KEY=Fernet.generate_key().decode())

import app as sfm

SECRET = b'made-up test text'


@pytest.fixture
def client(tmp_path):
    sfm.app.config.update(UPLOAD_FOLDER=str(tmp_path), SESSION_COOKIE_SECURE=False)
    return sfm.app.test_client()


@pytest.fixture
def logged_in(client):
    client.post('/login', data={'username': 'demo', 'password': 'test-only'})
    client.post('/upload', data={'file': (io.BytesIO(SECRET), 'note.txt')})
    return client


def test_wrong_password_is_refused(client):
    client.post('/login', data={'username': 'demo', 'password': 'wrong'})
    assert client.get('/').status_code == 302


@pytest.mark.parametrize('path', ['/', '/upload', '/download/note.txt'])
def test_pages_need_login(client, path):
    assert client.get(path).location == '/login'


def test_delete_needs_login(client, tmp_path):
    (tmp_path / 'note.txt').write_text('x')
    client.post('/delete/note.txt')
    assert (tmp_path / 'note.txt').exists()


def test_file_stays_encrypted_after_downloads(logged_in, tmp_path):
    for _ in range(2):
        assert logged_in.get('/download/note.txt').data == SECRET
        assert SECRET not in (tmp_path / 'note.txt').read_bytes()


def test_changed_file_is_refused(logged_in, tmp_path):
    (tmp_path / 'note.txt').write_bytes(b'changed')
    assert logged_in.get('/download/note.txt').status_code == 302


def test_delete(logged_in, tmp_path):
    logged_in.post('/delete/note.txt')
    assert not (tmp_path / 'note.txt').exists()


@pytest.mark.parametrize('name', ['..', '..%5Capp.py', '.hidden'])
def test_unsafe_names_are_refused(logged_in, name):
    assert logged_in.get(f'/download/{name}').status_code == 404
