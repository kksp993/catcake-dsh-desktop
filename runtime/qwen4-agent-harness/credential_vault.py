"""Local Bilibili session store and legacy AES-256-GCM vault helpers.

Stores passwordless local plaintext sessions (`bilibili.session.json`) by default while
keeping legacy `.vault.json` decryption intact for one-time migration.
"""

import base64
import binascii
import json
import os
from pathlib import Path
import secrets
import tempfile

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

SCRYPT_COST = 2**18
SCRYPT_BLOCK_SIZE = 8
SCRYPT_PARALLELISM = 1
MAX_SECRET_BYTES = 65536
MAX_ENVELOPE_BYTES = 100000
MIN_NEW_PASSWORD_CHARACTERS = 6
MAX_NEW_PASSWORD_CHARACTERS = 15
MAX_PASSWORD_CHARACTERS = 1024
PURPOSE = "bilibili-session"


class VaultError(ValueError):
    """Safe-to-display failure with no secret values or raw parser output."""


def get_credentials_dir() -> Path:
    return Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "CatCakeCredentials"


def get_default_vault_path() -> Path:
    return get_credentials_dir() / "bilibili.vault.json"


def get_default_session_path() -> Path:
    return get_credentials_dir() / "bilibili.session.json"


def is_encrypted_envelope_text(raw_text: str) -> bool:
    if not isinstance(raw_text, str) or not raw_text.strip():
        return False
    try:
        parsed = json.loads(raw_text)
    except (ValueError, TypeError):
        return False
    return isinstance(parsed, dict) and isinstance(parsed.get("header"), dict) and isinstance(parsed.get("ciphertext"), str)


def _validate_session_json(secret_text: str) -> dict:
    if not isinstance(secret_text, str):
        raise VaultError("Credential must be text.")
    encoded = secret_text.encode("utf-8")
    if not 0 < len(encoded) <= MAX_SECRET_BYTES:
        raise VaultError(f"Credential must contain 1..{MAX_SECRET_BYTES} UTF-8 bytes.")
    try:
        parsed = json.loads(secret_text)
    except (ValueError, TypeError):
        raise VaultError("Plaintext session must be valid JSON.") from None
    cookies = parsed.get("cookies") if isinstance(parsed, dict) and isinstance(parsed.get("cookies"), dict) else parsed
    if not isinstance(cookies, dict) or not isinstance(cookies.get("SESSDATA"), str) or not cookies["SESSDATA"].strip():
        raise VaultError("Session JSON does not contain a valid SESSDATA cookie.")
    if isinstance(parsed, dict) and isinstance(parsed.get("cookies"), dict):
        return parsed
    return {"version": 1, "site": "bilibili", "cookies": cookies}


def save_plaintext_session(destination: Path, secret_text: str, *, overwrite: bool = True) -> None:
    """Atomically write a local plaintext Bilibili session file without any password/key."""
    destination = Path(destination)
    if destination.is_symlink():
        raise VaultError("Refused to write plaintext session through a symbolic link.")
    if not overwrite and destination.exists():
        raise VaultError("Destination already exists. Choose a new filename; originals are never overwritten.")
    normalized = _validate_session_json(secret_text)
    serialized = (json.dumps(normalized, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    destination.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=".session-", suffix=".plaintext.tmp", dir=destination.parent)
    temporary_path = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(serialized)
            output.flush()
            os.fsync(output.fileno())
        try:
            os.chmod(temporary_path, 0o600)
        except OSError:
            pass
        if overwrite:
            os.replace(temporary_path, destination)
        else:
            os.link(temporary_path, destination)
    except FileExistsError:
        raise VaultError("Destination already exists; it was not overwritten.") from None
    finally:
        temporary_path.unlink(missing_ok=True)


def load_plaintext_session(source: Path) -> str:
    """Read a bounded local plaintext Bilibili session JSON file into memory."""
    source = Path(source)
    if source.is_symlink() or not source.is_file():
        raise VaultError("Plaintext session file does not exist.")
    with source.open("rb") as handle:
        raw_bytes = handle.read(MAX_SECRET_BYTES + 1)
    if not 0 < len(raw_bytes) <= MAX_SECRET_BYTES:
        raise VaultError("Plaintext session file is empty or exceeds size limit.")
    try:
        raw_text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        raise VaultError("Plaintext session file is not valid UTF-8.") from None
    if is_encrypted_envelope_text(raw_text):
        raise VaultError("File uses legacy AES encryption; unlock once to migrate to plaintext.")
    _validate_session_json(raw_text)
    return raw_text


def canonical_json(value: dict) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def encode_binary(value: bytes) -> str:
    return base64.b64encode(value).decode("ascii")


def decode_binary(value: object, expected_length: int | None = None) -> bytes:
    if not isinstance(value, str):
        raise VaultError("Invalid encrypted file format.")
    try:
        decoded = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error):
        raise VaultError("Invalid encrypted file format.") from None
    if expected_length is not None and len(decoded) != expected_length:
        raise VaultError("Invalid encrypted file format.")
    return decoded


def validate_password(password: str, *, creating: bool) -> None:
    if creating:
        if (not isinstance(password, str)
                or not MIN_NEW_PASSWORD_CHARACTERS <= len(password) <= MAX_NEW_PASSWORD_CHARACTERS
                or not password.strip()):
            raise VaultError(f"Use {MIN_NEW_PASSWORD_CHARACTERS}-{MAX_NEW_PASSWORD_CHARACTERS} characters, not just whitespace.")
    # Keep the original unlock limit so existing vaults still accept their original passwords.
    elif not isinstance(password, str) or not 1 <= len(password) <= MAX_PASSWORD_CHARACTERS:
        raise VaultError("Password must contain 1..1024 characters.")


def derive_key(password: str, salt: bytes) -> bytes:
    # Fixed cost is validated before deriving, rather than trusting file-supplied work factors.
    return Scrypt(salt=salt, length=32, n=SCRYPT_COST, r=SCRYPT_BLOCK_SIZE,
                  p=SCRYPT_PARALLELISM).derive(password.encode("utf-8"))


def encrypt_secret(secret_text: str, password: str) -> bytes:
    """Encrypt credentials entirely in memory with a fresh salt, nonce and derived key."""
    validate_password(password, creating=True)
    if not isinstance(secret_text, str):
        raise VaultError("Credential must be text.")
    plaintext = secret_text.encode("utf-8")
    if not secret_text.strip() or not 1 <= len(plaintext) <= MAX_SECRET_BYTES:
        raise VaultError("Credential must contain 1..65536 UTF-8 bytes.")
    salt = secrets.token_bytes(32)
    nonce = secrets.token_bytes(12)
    header = {
        "version": 1, "purpose": PURPOSE, "cipher": "AES-256-GCM",
        "kdf": {"name": "scrypt", "n": SCRYPT_COST, "r": SCRYPT_BLOCK_SIZE,
                "p": SCRYPT_PARALLELISM, "key_bytes": 32, "salt": encode_binary(salt)},
        "nonce": encode_binary(nonce), "tag_bytes": 16,
    }
    key = derive_key(password, salt)
    try:
        # AESGCM appends the full 128-bit authentication tag to the ciphertext.
        ciphertext = AESGCM(key).encrypt(nonce, plaintext, canonical_json(header))
        return canonical_json({"header": header, "ciphertext": encode_binary(ciphertext)}) + b"\n"
    finally:
        # Release references; Python does not guarantee secure memory zeroization.
        del key, plaintext


def reject_duplicate_keys(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise VaultError("Invalid encrypted file format.")
        result[key] = value
    return result


def parse_envelope(encrypted: bytes) -> tuple[dict, bytes, bytes, bytes]:
    if not isinstance(encrypted, bytes) or not 1 <= len(encrypted) <= MAX_ENVELOPE_BYTES:
        raise VaultError("Encrypted file is empty or exceeds its size limit.")
    try:
        envelope = json.loads(encrypted, object_pairs_hook=reject_duplicate_keys)
        if not isinstance(envelope, dict) or set(envelope) != {"header", "ciphertext"}:
            raise VaultError("Invalid encrypted file format.")
        header = envelope["header"]
        if not isinstance(header, dict) or set(header) != {"version", "purpose", "cipher", "kdf", "nonce", "tag_bytes"}:
            raise VaultError("Invalid encrypted file header.")
        if (type(header["version"]) is not int or header["version"] != 1
                or header["purpose"] != PURPOSE or header["cipher"] != "AES-256-GCM"
                or type(header["tag_bytes"]) is not int or header["tag_bytes"] != 16):
            raise VaultError("Unsupported encrypted file settings.")
        settings = header["kdf"]
        if not isinstance(settings, dict) or set(settings) != {"name", "n", "r", "p", "key_bytes", "salt"}:
            raise VaultError("Invalid key derivation settings.")
        if settings["name"] != "scrypt":
            raise VaultError("Unsupported key derivation settings.")
        for field, expected in {"n": SCRYPT_COST, "r": SCRYPT_BLOCK_SIZE,
                                "p": SCRYPT_PARALLELISM, "key_bytes": 32}.items():
            if type(settings[field]) is not int or settings[field] != expected:
                raise VaultError("Unsupported key derivation settings.")
        salt = decode_binary(settings["salt"], 32)
        nonce = decode_binary(header["nonce"], 12)
        ciphertext = decode_binary(envelope["ciphertext"])
        if not 17 <= len(ciphertext) <= MAX_SECRET_BYTES + 16:
            raise VaultError("Invalid ciphertext size.")
        return header, salt, nonce, ciphertext
    except (UnicodeError, json.JSONDecodeError, RecursionError, TypeError, KeyError):
        raise VaultError("Invalid encrypted file format.") from None


def decrypt_secret(encrypted: bytes, password: str) -> str:
    """Return credentials in memory only; callers must never log or send them to a model."""
    validate_password(password, creating=False)
    header, salt, nonce, ciphertext = parse_envelope(encrypted)
    key = derive_key(password, salt)
    try:
        plaintext = AESGCM(key).decrypt(nonce, ciphertext, canonical_json(header))
        return plaintext.decode("utf-8")
    except (InvalidTag, UnicodeError):
        raise VaultError("Unlock failed: wrong password or modified encrypted file.") from None
    finally:
        del key


def save_new_vault(destination: Path, secret_text: str, password: str) -> None:
    """Publish a complete encrypted file without overwriting any existing destination."""
    destination = Path(destination)
    if destination.exists() or destination.is_symlink():
        raise VaultError("Destination already exists. Choose a new filename; originals are never overwritten.")
    encrypted = encrypt_secret(secret_text, password)
    destination.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=".vault-", suffix=".encrypted.tmp", dir=destination.parent)
    temporary_path = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(encrypted)
            output.flush()
            os.fsync(output.fileno())
        # Same-volume hard link gives atomic create-if-absent on NTFS; a racing
        # writer cannot trick us into overwriting an existing vault or symlink.
        os.link(temporary_path, destination)
    except FileExistsError:
        raise VaultError("Destination already exists; it was not overwritten.") from None
    finally:
        temporary_path.unlink(missing_ok=True)


def unlock_vault(source: Path, password: str) -> str:
    """Read one bounded encrypted file, authenticate it, then decrypt into memory."""
    with Path(source).open("rb") as encrypted_file:
        encrypted = encrypted_file.read(MAX_ENVELOPE_BYTES + 1)
    return decrypt_secret(encrypted, password)


def change_password(source: Path, destination: Path, old_password: str, new_password: str) -> None:
    """Re-encrypt into a NEW file; preserve the old vault until the user removes it."""
    validate_password(new_password, creating=True)
    secret_text = unlock_vault(source, old_password)
    try:
        save_new_vault(destination, secret_text, new_password)
    finally:
        del secret_text
