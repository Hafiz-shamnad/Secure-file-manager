"""The encrypted store.

vault/
  vault.json     how to unlock the main key. Nothing secret can be read from it
  index.bin      names, sizes, file keys and the activity log, encrypted with the main key
  files/<id>     one encrypted file each, under a random name
  attempts.json  times of failed sign-ins, kept outside the index because the vault is locked then
"""
import base64
import hashlib
import json
import os
import secrets
import threading
import time
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

CHUNK = 1024 * 1024
TAG = 16
SCRYPT_N = 2 ** 17  # about 128 MB of memory per guess
FREE_TRIES = 5
MAX_EVENTS = 5000


class Locked(Exception):
    """The vault is locked."""


class WrongSecret(Exception):
    """The password or recovery key doesn't fit."""


class TooMany(Exception):
    """Too many wrong passwords. Try again after .wait seconds."""
    def __init__(self, wait):
        super().__init__(wait)
        self.wait = wait


class Damaged(Exception):
    """A stored file is missing or was changed."""


def write_safely(path, data):
    """Replaces a file in one step, so a crash leaves the old version or the new one, never half"""
    part = path.with_name(path.name + '.part')
    with open(part, 'wb') as file:
        file.write(data)
        file.flush()
        os.fsync(file.fileno())
    os.replace(part, path)


def wrap(secret, key):
    salt, nonce = os.urandom(16), os.urandom(12)
    sealed = AESGCM(Scrypt(salt=salt, length=32, n=SCRYPT_N, r=8, p=1).derive(secret.encode())).encrypt(nonce, key, b'fortix key')
    return {'n': SCRYPT_N, 'salt': salt.hex(), 'nonce': nonce.hex(), 'key': sealed.hex()}


def unwrap(secret, slot):
    derived = Scrypt(salt=bytes.fromhex(slot['salt']), length=32, n=slot['n'], r=8, p=1).derive(secret.encode())
    try:
        return AESGCM(derived).decrypt(bytes.fromhex(slot['nonce']), bytes.fromhex(slot['key']), b'fortix key')
    except InvalidTag:
        raise WrongSecret from None


def tidy_recovery(text):
    return ''.join(c for c in text.upper() if c.isalnum())


def read_exactly(source, size):
    parts = []
    while size:
        part = source.read(size)
        if not part:
            break
        parts.append(part)
        size -= len(part)
    return b''.join(parts)


def nonce_for(number, last):
    # The position and an end marker are part of each nonce, so parts can't be swapped or cut off unnoticed.
    # Nonces never repeat under one key, because every file has its own.
    return number.to_bytes(11, 'big') + bytes([last])


def clean_name(name):
    name = ''.join(c for c in name.replace('\\', '/').split('/')[-1] if c.isprintable()).strip()
    if name in ('', '.', '..'):
        return 'Unnamed file'
    stem, dot, ending = name.rpartition('.')
    return name if len(name) <= 180 else f'{stem[:160]}.{ending[:19]}' if dot else name[:180]


class Vault:
    def __init__(self, folder):
        self.folder = Path(folder)
        self.files_folder = self.folder / 'files'
        self.lock_ = threading.RLock()
        self.unlocking = threading.Lock()
        self.key = None
        self.index = None
        self.busy = 0

    # Unlocking ------------------------------------------------------------

    @property
    def exists(self):
        return (self.folder / 'vault.json').exists()

    def create(self, password):
        """Makes a new vault and returns its recovery key, which is shown only once"""
        with self.lock_:
            if self.exists:
                raise FileExistsError
            self.files_folder.mkdir(parents=True, exist_ok=True)
            recovery = base64.b32encode(os.urandom(20)).decode()
            key = os.urandom(32)
            self.key, self.index = key, {'files': [], 'events': []}
            self.log('created')
            write_safely(self.folder / 'vault.json', json.dumps({'version': 1, 'password': wrap(password, key), 'recovery': wrap(recovery, key)}).encode())
            return '-'.join(recovery[i:i + 4] for i in range(0, 32, 4))

    def attempts(self):
        try:
            return json.loads((self.folder / 'attempts.json').read_bytes())
        except (OSError, ValueError):
            return {'times': [], 'streak': 0, 'until': 0}

    def unlock(self, secret, recovery=False):
        with self.unlocking:  # one guess at a time
            attempts = self.attempts()
            wait = attempts['until'] - time.time()
            if wait > 0:
                raise TooMany(int(wait) + 1)
            slots = json.loads((self.folder / 'vault.json').read_bytes())
            try:
                key = unwrap(tidy_recovery(secret) if recovery else secret, slots['recovery' if recovery else 'password'])
            except WrongSecret:
                streak = attempts['streak'] + 1
                pause = min(900, 30 * 2 ** (streak - FREE_TRIES)) if streak >= FREE_TRIES else 0
                write_safely(self.folder / 'attempts.json', json.dumps({'times': [*attempts['times'], time.time()][-500:], 'streak': streak, 'until': time.time() + pause}).encode())
                raise
            with self.lock_:
                if self.key is None:
                    sealed = (self.folder / 'index.bin').read_bytes()
                    self.index = json.loads(AESGCM(key).decrypt(sealed[:12], sealed[12:], b'fortix index'))
                    self.key = key
                    for part in self.files_folder.glob('*.part'):  # left by an upload that was cut off
                        part.unlink()
                self.index['events'] += [{'time': t, 'kind': 'failed', 'text': '', 'size': 0} for t in attempts['times']]
                self.index['events'].sort(key=lambda event: event['time'])
                self.log('recovered' if recovery else 'unlocked')
                (self.folder / 'attempts.json').unlink(missing_ok=True)

    def lock(self):
        with self.lock_:
            self.key = self.index = None

    def change_password(self, new, old=None):
        """Only the main key is wrapped again, so the files stay as they are"""
        with self.lock_:
            self.need_key()
            path = self.folder / 'vault.json'
            slots = json.loads(path.read_bytes())
            if old is not None:
                unwrap(old, slots['password'])
            write_safely(path, json.dumps({**slots, 'password': wrap(new, self.key)}).encode())
            self.log('password')

    # Index ------------------------------------------------------------------

    def need_key(self):
        if self.key is None:
            raise Locked

    def save(self):
        self.need_key()
        nonce = os.urandom(12)
        write_safely(self.folder / 'index.bin', nonce + AESGCM(self.key).encrypt(nonce, json.dumps(self.index).encode(), b'fortix index'))

    def log(self, kind, text='', size=0):
        self.index['events'].append({'time': time.time(), 'kind': kind, 'text': text, 'size': size})
        del self.index['events'][:-MAX_EVENTS]
        self.save()

    def find(self, file_id):
        self.need_key()
        return next(file for file in self.index['files'] if file['id'] == file_id)

    def free_name(self, name, but=None):
        taken = {file['name'].casefold() for file in self.index['files'] if file['id'] != but}
        stem, dot, ending = name.rpartition('.')
        if not stem:
            stem, dot, ending = name, '', ''
        number, result = 2, name
        while result.casefold() in taken:
            result = f'{stem} ({number}){dot}{ending}'
            number += 1
        return result

    # Files --------------------------------------------------------------------

    def add(self, name, source, length):
        """Encrypts while the file arrives. Nothing readable ever touches the disk"""
        with self.lock_:
            self.need_key()
            self.busy += 1
        file_id, key = secrets.token_hex(16), os.urandom(32)
        path, part = self.files_folder / file_id, self.files_folder / f'{file_id}.part'
        try:
            cipher, digest, left, number = AESGCM(key), hashlib.sha256(), length, 0
            with open(part, 'wb') as out:
                while True:
                    block = read_exactly(source, min(CHUNK, left))
                    left -= len(block)
                    if left and len(block) < CHUNK:
                        raise EOFError('The upload was cut off')
                    digest.update(block)
                    out.write(cipher.encrypt(nonce_for(number, not left), block, file_id.encode()))
                    number += 1
                    if not left:
                        break
                out.flush()
                os.fsync(out.fileno())
            with self.lock_:
                self.need_key()
                now = time.time()
                file = {'id': file_id, 'name': self.free_name(clean_name(name)), 'size': length, 'added': now, 'checked': now,
                        'health': 'intact', 'sha256': digest.hexdigest(), 'key': key.hex()}
                os.replace(part, path)
                self.index['files'].append(file)
                self.log('added', file['name'], length)
                return file
        finally:
            part.unlink(missing_ok=True)
            with self.lock_:
                self.busy -= 1

    def read(self, file):
        """Yields the contents, each part only after it is proven unchanged"""
        cipher = AESGCM(bytes.fromhex(file['key']))
        try:
            with open(self.files_folder / file['id'], 'rb') as stored:
                block, number = stored.read(CHUNK + TAG), 0
                while True:
                    following = stored.read(CHUNK + TAG)
                    yield cipher.decrypt(nonce_for(number, not following), block, file['id'].encode())
                    if not following:
                        return
                    block, number = following, number + 1
        except (OSError, InvalidTag, ValueError):
            raise Damaged from None

    def check(self, file, save=True):
        """Reads the whole file once to prove that it is complete and unchanged"""
        try:
            for _ in self.read(file):
                pass
            health = 'intact'
        except Damaged:
            health = 'damaged'
        with self.lock_:
            self.need_key()
            newly = health == 'damaged' and file['health'] != 'damaged'
            file.update(health=health, checked=time.time())
            if newly:
                self.log('damaged', file['name'])
            elif save:
                self.save()
        return health

    def rename(self, file_id, name):
        with self.lock_:
            file = self.find(file_id)
            before, file['name'] = file['name'], self.free_name(clean_name(name), file_id)
            self.log('renamed', f"{before} to {file['name']}")
            return file

    def delete(self, file_id):
        """The file's key goes first, so what was on the disk can't be opened any more"""
        with self.lock_:
            file = self.find(file_id)
            self.index['files'].remove(file)
            self.log('deleted', file['name'], file['size'])
            (self.files_folder / file_id).unlink(missing_ok=True)

    def on_disk(self, file_id, count=112):
        self.find(file_id)
        try:
            with open(self.files_folder / file_id, 'rb') as stored:
                return stored.read(count)
        except OSError:
            return b''
