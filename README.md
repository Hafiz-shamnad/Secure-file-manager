# Secure File Manager

A small Flask app for storing files encrypted. Files are encrypted before they are saved and decrypted only in memory when you download them.

![List of stored files](docs/screenshot.png)

## Security

- **Encrypted storage** with Fernet (AES-128 and HMAC-SHA256), so a file that was changed on disk is refused
- **Never stored unencrypted**, including after a download
- **Every page needs a login**, and file names can't point outside the upload folder
- **No keys in the code**: they come from environment variables
- **HTTPS** by default, with a self-signed certificate for local use

## Run it

```bash
git clone https://github.com/Hafiz-shamnad/Secure-file-manager.git
cd Secure-file-manager
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
```

Create an encryption key and keep it somewhere safe. **Without it, your files can't be opened again.**

```bash
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

Set these environment variables, then run `python app.py`:

| Variable | Value |
|---|---|
| `ENCRYPTION_KEY` | The key you just created |
| `APP_USERNAME` | The name you will log in with |
| `APP_PASSWORD` | A strong password |
| `FLASK_SECRET_KEY` | Optional: a long random value that keeps you logged in after a restart |

Open https://localhost:5000. Your browser will warn about the self-signed certificate.

## Tests

```bash
pip install pytest
python -m pytest
```

They check that files stay encrypted, changed files are refused, and nothing works without a login.

## Limits

- One user, and one key for all files
- Files up to 50 MB, because each one is encrypted in memory
- No limit on login attempts, so don't expose it to the internet as it is

## License

[MIT](LICENSE)
