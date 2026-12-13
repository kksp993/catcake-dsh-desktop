# Local Bilibili session store (plaintext auto-login)

## Start and use

Double-click `Bilibili-Vault.cmd` on the Windows desktop, or open
**设置 → 专家 · 技能 · 连接器…** in CatCake DSH and manage the **B 站** card
(QR login in app, or the legacy credential window).
The default window opens an official Bilibili login QR code (internet connection required).

1. Scan using the Bilibili app and confirm login on your phone.
2. Cookie acquisition and saving are automatic — no password/key prompt is needed.
3. Close the window when it reports that the plaintext session was saved.

Default session file:
`%LOCALAPPDATA%\CatCakeCredentials\bilibili.session.json`

On CatCake DSH launch or when Bilibili MCP tools run, the local `127.0.0.1` loopback broker
automatically loads `bilibili.session.json` in memory with zero password prompts.
Cookies are never broadcast externally, never written to chat/model context or logs,
and are only sent by the loopback broker to allowlisted Bilibili read-only endpoints.

## Legacy `.vault.json` migration

If an older AES-256-GCM `%LOCALAPPDATA%\CatCakeCredentials\bilibili.vault.json` exists without
a `bilibili.session.json` yet, `bilibili_credentials_gui.py` prompts once for the old unlock
password and immediately saves `bilibili.session.json` so future runs auto-load without a password
(or you can simply re-scan QR once). `credential_vault_gui.py` also remains available for legacy vaults.

## Cryptography and file handling

- `cryptography` 51.0.1 AESGCM implementation, not a handwritten cipher.
- AES-256-GCM; fresh random 96-bit nonce; full 128-bit authentication tag.
- scrypt: N=262144, r=8, p=1, 32-byte output; about 256 MiB working memory.
- Fresh random 32-byte salt and derived key for every encryption, including
  password changes. Passwords use UTF-8 without trimming or normalization.
- Canonical header is authenticated as AAD, including version, purpose, algorithm,
  KDF parameters, salt, nonce and tag length.
- Exact supported parameters are checked before KDF execution. Untrusted vaults
  cannot lower security settings or select an excessive KDF cost.
- Encrypted input is capped at 100000 bytes; secret input at 65536 UTF-8 bytes.
- Ciphertext plus tag is base64-encoded inside JSON. This is encryption, not
  merely base64 obfuscation. Duplicate JSON keys and invalid lengths are rejected.
- No plaintext temporary file. Save writes a ciphertext-only temporary file,
  flushes it, then publishes via an exclusive same-volume hard link. This uses
  NTFS support; filesystems without hard links will fail rather than silently
  fall back to unsafe overwrite. Existing files are never overwritten.
- Temporary encrypted file is removed after normal completion/error. Abrupt
  termination may leave an encrypted temporary file, never intentional plaintext.
- File access uses existing Windows directory permissions; no ACL modifications,
  administrator access or security exclusions are performed.

## Scope and honest limitations

This release supports official QR login and encrypted local storage. It does
NOT read browser cookies, connect the stored login to DSH, refresh expired
sessions, or automatically unlock the desktop agent at startup. QR success is
accepted only after Bilibili reports phone confirmation and returns SESSDATA.
Only allowlisted cookie names and Bilibili cookie domains are retained. Login
does not bypass paid permissions, account restrictions or missing subtitles.
The advanced window's decryption check proves password/envelope validity, not
that the stored session is still accepted by Bilibili.

Programmatic integration points in `credential_vault.py`:

- `save_new_vault(destination, secret_text, password)`
- `unlock_vault(source, password)` -> plaintext in memory
- `change_password(source, destination, old_password, new_password)`

Future consumers must keep plaintext out of tool responses, model context,
subprocess command lines/environment, logs and crash reports. This tool does not
claim that such a consumer has already been integrated or verified.

Encryption protects stored vault content, not a compromised PC. Python, Tk,
cryptography and the OS can retain memory copies; deleting references/clearing
fields is not guaranteed zeroization. Paging, hibernation, crash dumps, clipboard
history, keyboard loggers and an attacker with process access are outside this
protection. No claim of protection from same-user malware or administrators.

Password rotation creates a fresh encrypted copy; the old file remains readable
with its old password. Remove unwanted old copies yourself after verification.
Rotation does NOT revoke copied Bilibili cookies. If authorization is compromised,
revoke the session using Bilibili's own account controls.

## Validation

Run from the repository root using the project Python:

```powershell
$env:PYTHONPATH = (Resolve-Path ./runtime/qwen4-agent-harness).Path
& ./runtime/qwen4-agent-harness/.venv-work/Scripts/python.exe -m unittest discover -s test -p 'verify_*.py' -v
```

The tests use fake credentials and the real production KDF cost. Coverage includes:
round trip/randomness, wrong passwords and nonce/salt/ciphertext tampering,
untrusted work-factor rejection, malformed files/password validation, safe
password rotation/no overwrite, and the actual masked native-window save/verify
flow; compatibility with longer passwords on existing vaults; and QR destination
validation, phone confirmation, cookie allowlisting, and saving through the QR
window with a six-character test password.
One encryption measured about 0.61 seconds; runtime varies by machine/load.
IDE lint lookup returned no diagnostic files; that is not complete lint coverage.

Tests use fake credentials only. Actual account authorization happens in the
local QR window when the owner chooses to scan. Existing media, DSH and
desktop-agent files were not modified by this implementation. Cryptography is
pinned in `requirements-vault.txt`; QR/image dependencies already exist in
`requirements-work.txt`.
