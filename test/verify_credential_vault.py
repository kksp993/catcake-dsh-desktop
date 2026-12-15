"""Focused security regression tests with fake credentials and production KDF cost."""

import base64
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import credential_vault as vault

FAKE_CREDENTIAL = "SESSDATA=FAKE-NOT-A-LOGIN; bili_jct=TEST-ONLY; note=\u6d4b\u8bd5"
TEST_PASSWORD = "Test-Only#7740!"
NEW_TEST_PASSWORD = "Rotate#8891!"
LEGACY_TEST_PASSWORD = "test-only random-looking password 7740 !"


class CredentialVaultTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        started = time.monotonic()
        cls.encrypted = vault.encrypt_secret(FAKE_CREDENTIAL, TEST_PASSWORD)
        print(f"Production-cost encryption completed in {time.monotonic() - started:.2f}s; fake input only.")

    def test_round_trip_and_fresh_randomness(self):
        self.assertEqual(vault.decrypt_secret(self.encrypted, TEST_PASSWORD), FAKE_CREDENTIAL)
        second = vault.encrypt_secret(FAKE_CREDENTIAL, TEST_PASSWORD)
        first_header = json.loads(self.encrypted)["header"]
        second_header = json.loads(second)["header"]
        self.assertNotEqual(first_header["nonce"], second_header["nonce"])
        self.assertNotEqual(first_header["kdf"]["salt"], second_header["kdf"]["salt"])
        self.assertNotEqual(self.encrypted, second)
        self.assertNotIn(FAKE_CREDENTIAL.encode("utf-8"), self.encrypted)
        self.assertNotIn(TEST_PASSWORD.encode("utf-8"), self.encrypted)

    def test_wrong_password_and_tampering_fail_closed(self):
        with self.assertRaisesRegex(vault.VaultError, "Unlock failed"):
            vault.decrypt_secret(self.encrypted, NEW_TEST_PASSWORD)
        for field in ("ciphertext", "nonce", "salt"):
            envelope = json.loads(self.encrypted)
            container = envelope if field == "ciphertext" else envelope["header"]
            if field == "salt":
                container = envelope["header"]["kdf"]
            value = bytearray(base64.b64decode(container[field]))
            value[-1] ^= 1
            container[field] = base64.b64encode(value).decode("ascii")
            with self.subTest(field=field), self.assertRaisesRegex(vault.VaultError, "Unlock failed"):
                vault.decrypt_secret(vault.canonical_json(envelope), TEST_PASSWORD)

    def test_untrusted_work_factors_rejected_before_derivation(self):
        for cost in (2**40, 2**10, True, "262144"):
            envelope = json.loads(self.encrypted)
            envelope["header"]["kdf"]["n"] = cost
            with patch.object(vault, "derive_key") as derivation:
                with self.assertRaises(vault.VaultError):
                    vault.decrypt_secret(vault.canonical_json(envelope), TEST_PASSWORD)
                derivation.assert_not_called()

    def test_invalid_files_and_weak_passwords_are_rejected(self):
        for contents in (b"", b"{", b"[]", b'{"header":{},"header":{}}', b"x" * (vault.MAX_ENVELOPE_BYTES + 1)):
            with self.subTest(size=len(contents)), self.assertRaises(vault.VaultError):
                vault.decrypt_secret(contents, TEST_PASSWORD)
        for password in ("short", " " * 6, "A" * 16):
            with self.assertRaisesRegex(vault.VaultError, "6-15 characters"):
                vault.encrypt_secret(FAKE_CREDENTIAL, password)

    def test_existing_vault_with_long_password_still_unlocks(self):
        # Produce a vault under the previous creation policy; unlock it with the current one.
        with patch.object(vault, "MIN_NEW_PASSWORD_CHARACTERS", 20), \
                patch.object(vault, "MAX_NEW_PASSWORD_CHARACTERS", 1024):
            encrypted = vault.encrypt_secret(FAKE_CREDENTIAL, LEGACY_TEST_PASSWORD)
        self.assertEqual(vault.decrypt_secret(encrypted, LEGACY_TEST_PASSWORD), FAKE_CREDENTIAL)

    def test_password_rotation_preserves_original_and_never_overwrites(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            original = directory / "original.vault.json"
            rotated = directory / "rotated.vault.json"
            vault.save_new_vault(original, FAKE_CREDENTIAL, TEST_PASSWORD)
            original_bytes = original.read_bytes()
            with self.assertRaises(vault.VaultError):
                vault.save_new_vault(original, "replacement", NEW_TEST_PASSWORD)
            vault.change_password(original, rotated, TEST_PASSWORD, NEW_TEST_PASSWORD)
            self.assertEqual(original.read_bytes(), original_bytes)
            self.assertEqual(vault.unlock_vault(rotated, NEW_TEST_PASSWORD), FAKE_CREDENTIAL)
            with self.assertRaises(vault.VaultError):
                vault.unlock_vault(rotated, TEST_PASSWORD)
            self.assertEqual({entry.name for entry in directory.iterdir()}, {original.name, rotated.name})

    def test_plaintext_session_save_load_and_validation(self):
        fake_session = json.dumps({"version": 1, "site": "bilibili", "cookies": {"SESSDATA": "FAKE-PLAIN-1", "buvid3": "B3"}})
        with tempfile.TemporaryDirectory() as temporary_directory:
            session_file = Path(temporary_directory) / "bilibili.session.json"
            vault.save_plaintext_session(session_file, fake_session)
            loaded = json.loads(vault.load_plaintext_session(session_file))
            self.assertEqual(loaded["cookies"]["SESSDATA"], "FAKE-PLAIN-1")
            updated_session = json.dumps({"version": 1, "site": "bilibili", "cookies": {"SESSDATA": "FAKE-PLAIN-2"}})
            vault.save_plaintext_session(session_file, updated_session, overwrite=True)
            self.assertEqual(json.loads(vault.load_plaintext_session(session_file))["cookies"]["SESSDATA"], "FAKE-PLAIN-2")
            with self.assertRaises(vault.VaultError):
                vault.save_plaintext_session(session_file, fake_session, overwrite=False)
            legacy_file = Path(temporary_directory) / "legacy.vault.json"
            legacy_file.write_bytes(self.encrypted)
            with self.assertRaisesRegex(vault.VaultError, "legacy"):
                vault.load_plaintext_session(legacy_file)
            bad_file = Path(temporary_directory) / "bad.session.json"
            bad_file.write_text('{"cookies":{}}', encoding="utf-8")
            with self.assertRaises(vault.VaultError):
                vault.load_plaintext_session(bad_file)

    def test_native_window_save_and_verify_clear_sensitive_fields(self):
        import tkinter as tk
        from credential_vault_gui import VaultWindow

        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        application = VaultWindow(root)

        def wait_for_operation():
            deadline = time.monotonic() + 20
            while application.busy and time.monotonic() < deadline:
                root.update()
                time.sleep(0.02)
            self.assertFalse(application.busy, "GUI operation did not finish")

        with tempfile.TemporaryDirectory() as temporary_directory:
            destination = Path(temporary_directory) / "gui-test.vault.json"
            application.path.set(str(destination))
            application.credential.set(FAKE_CREDENTIAL)
            application.new_password.set(TEST_PASSWORD)
            application.confirm_password.set(TEST_PASSWORD)
            with patch("credential_vault_gui.messagebox.showerror", side_effect=AssertionError("GUI operation failed")):
                application.submit("save")
                self.assertEqual(application.credential.get(), "")
                self.assertEqual(application.new_password.get(), "")
                wait_for_operation()
                self.assertTrue(destination.is_file())
                application.old_password.set(TEST_PASSWORD)
                application.submit("verify")
                self.assertEqual(application.old_password.get(), "")
                wait_for_operation()
                self.assertIn("\u89e3\u5bc6\u9a8c\u8bc1\u6210\u529f", application.status.get())
                self.assertNotIn(FAKE_CREDENTIAL, application.status.get())


if __name__ == "__main__":
    unittest.main(verbosity=2)
