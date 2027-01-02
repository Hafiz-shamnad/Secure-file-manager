# FORTIX

An encrypted vault for your files that runs on your own computer. Files are encrypted while they arrive, checked for changes, and opened only with your password. Built with Flask.

![The overview: files added and downloaded, file health, what is stored and sign-ins](docs/overview.png)

| Files | What is on the disk |
|---|---|
| ![List of stored files](docs/files.png) | ![A file shown next to its encrypted bytes](docs/security.png) |

The files in these pictures are made up.

## What it does

- **Encrypts everything**: contents, names, sizes and the activity log
- **Notices changes**: each file is proven intact before you get it, and you can check all of them at once
- **Keeps people out**: waits between wrong passwords, and a lock after 15 minutes without use
- **Shows what happened**: files added, downloaded, renamed and deleted, and every sign-in attempt
- **Gives you a way back**: a recovery key, shown once, for when you forget the password

## Run it

```bash
git clone https://github.com/Hafiz-shamnad/FORTIX.git
cd FORTIX
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
python app.py
```

Open http://localhost:5000 and choose a password. Save the recovery key: **without the password or the recovery key, your files can't be opened by anyone.**

To back up, lock the vault and copy the whole `vault` folder. It is encrypted, so the copy is too.

| Setting | Default | |
|---|---|---|
| `FORTIX_FOLDER` | `vault` | Where the vault is kept |
| `FORTIX_LOCK_MINUTES` | 15 | Lock after this long without use |
| `FORTIX_MAX_MB` | 2048 | Largest file |
| `FORTIX_HOST`, `FORTIX_PORT` | `127.0.0.1`, 5000 | Where it listens |
| `FORTIX_HOSTS` | | Other names it may be opened under, separated by commas |

`python app.py --https` uses a self-signed certificate.

**Coming from Secure File Manager?** Create your vault, stop FORTIX, then run `python app.py import uploads`. It asks for your old `ENCRYPTION_KEY` and copies each file. The originals stay where they are.

**Run the tests:** `pip install pytest`, then `python -m pytest`

## How it works

1. A random main key is made with the vault. Your password and the recovery key each unlock a wrapped copy of it, through scrypt, which needs about 128 MB of memory per guess
2. Every file gets its own random key and is encrypted in 1 MB parts with AES-256-GCM. The position and end of the file are part of the encryption, so parts can't be swapped, removed or moved between files unnoticed
3. File keys, names and the log are in an index encrypted with the main key. Deleting a file deletes its key
4. Files are uploaded as a plain stream. An ordinary web form would write a readable copy to the temp folder first
5. Changing the password wraps the main key again, so the files don't need to be encrypted again

Requests from other websites are refused, and a file name or its contents can never run as code in the page.

## Limits

- One person per vault, and one running copy of FORTIX at a time
- While the vault is unlocked, its key is in memory, so it can't protect you from malware on the same computer
- Someone who can write to the disk could put back an older copy of the whole vault
- The number of files, their rough sizes and the times of wrong passwords can be seen without the password

## License

[MIT](LICENSE)
