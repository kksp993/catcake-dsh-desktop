"""QR login regression checks using fake responses, never a real account."""

from email.message import Message
import json
from pathlib import Path
import tempfile
import time
import tkinter as tk
import unittest
from unittest.mock import patch

import bilibili_credentials_gui as credentials_gui
import bilibili_login_gui as login_gui
import bilibili_qr_login as login
from credential_vault import VaultError, load_plaintext_session

FAKE_KEY = "fake-qr-key-test-only"
FAKE_SCAN_URL = f"https://passport.bilibili.com/h5-app-passport/login/scan?qrcode_key={FAKE_KEY}"


def fake_login_headers():
    headers = Message()
    headers.add_header("Set-Cookie", "SESSDATA=FAKE-LOGIN-TEST; Domain=.bilibili.com; Path=/; HttpOnly")
    headers.add_header("Set-Cookie", "bili_jct=FAKE-CSRF-TEST; Domain=.bilibili.com; Path=/")
    headers.add_header("Set-Cookie", "unrelated=NOT-SAVED; Domain=.bilibili.com")
    return headers


class QrLoginTests(unittest.TestCase):
    def test_official_qr_destination_is_required(self):
        for scan_url, accepted in [(FAKE_SCAN_URL, True),
                                   ("http://passport.bilibili.com/h5-app-passport/login/scan", False),
                                   ("https://passport.bilibili.com.evil.invalid/h5-app-passport/login/scan", False),
                                   ("https://passport.bilibili.com/unexpected", False)]:
            payload = {"code": 0, "data": {"url": scan_url, "qrcode_key": FAKE_KEY}}
            with self.subTest(accepted=accepted), patch.object(login, "request_json", return_value=(payload, Message())):
                if accepted:
                    login_code = login.create_login_code()
                    self.assertEqual(login_code.scan_url, FAKE_SCAN_URL)
                    self.assertNotIn(FAKE_KEY, repr(login_code))
                else:
                    with self.assertRaises(VaultError):
                        login.create_login_code()

    def test_phone_confirmation_and_cookie_allowlist(self):
        login_code = login.LoginCode(FAKE_SCAN_URL, FAKE_KEY)
        for status, expected in [(86101, "waiting"), (86090, "scanned"), (0, "confirmed")]:
            payload = {"code": 0, "data": {"code": status}}
            with patch.object(login, "request_json", return_value=(payload, fake_login_headers())):
                phase, credential = login.poll_login_code(login_code)
                self.assertEqual(phase, expected)
                if status:
                    self.assertIsNone(credential)
                else:
                    self.assertEqual(json.loads(credential)["cookies"], {
                        "SESSDATA": "FAKE-LOGIN-TEST", "bili_jct": "FAKE-CSRF-TEST"})
        for status in (86038, -1, True):
            with patch.object(login, "request_json", return_value=({"code": 0, "data": {"code": status}}, Message())):
                with self.assertRaises(VaultError):
                    login.poll_login_code(login_code)
        malicious_headers = Message()
        malicious_headers.add_header("Set-Cookie", "SESSDATA=NOT-ALLOWED; Domain=evil.invalid")
        with self.assertRaises(VaultError):
            login.collect_login_credentials(malicious_headers)

    def test_native_scan_auto_saves_plaintext_without_password(self):
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)

        def wait_until(application, stage):
            deadline = time.monotonic() + 20
            while application.stage != stage and time.monotonic() < deadline:
                root.update()
                time.sleep(0.02)
            self.assertEqual(application.stage, stage)

        credential = login.collect_login_credentials(fake_login_headers())
        with tempfile.TemporaryDirectory() as temporary_directory:
            destination = Path(temporary_directory) / "bilibili.session.json"
            with patch.object(login_gui, "get_default_session_path", return_value=destination), \
                    patch.object(credentials_gui, "get_default_session_path", return_value=destination), \
                    patch.object(credentials_gui, "get_default_vault_path", return_value=Path(temporary_directory) / "bilibili.vault.json"):
                manager = credentials_gui.CredentialManager(root)
                self.assertEqual(manager.vault_names, ())
                with patch.object(login_gui, "create_login_code", return_value=login.LoginCode(FAKE_SCAN_URL, FAKE_KEY)), \
                        patch.object(login_gui, "poll_login_code", return_value=("confirmed", credential)):
                    manager.scan_button.invoke()
                    application = manager.login
                    self.addCleanup(application.cancel.set)
                    self.assertFalse(hasattr(application, "password"))
                    wait_until(application, "saved")
                    saved_json = json.loads(load_plaintext_session(destination))
                    self.assertEqual(saved_json["cookies"], json.loads(credential)["cookies"])
                    self.assertNotIn(credential, application.status.get())
                    self.assertEqual(login_gui.choose_destination(), destination)
                    application.handle_action()
                    root.update()
                self.assertEqual(manager.vault_names, (destination.name,))
                manager.verify_button.invoke()
                deadline = time.monotonic() + 20
                while manager.verifying and time.monotonic() < deadline:
                    root.update()
                    time.sleep(0.02)
                self.assertIn("\u9a8c\u8bc1\u6210\u529f", manager.status.get())
                self.assertNotIn(credential, manager.status.get())


if __name__ == "__main__":
    unittest.main(verbosity=2)
