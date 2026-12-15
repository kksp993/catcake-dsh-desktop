"""Offline security, WBI, loopback broker, GUI unlock, and MCP media_tools tests for Bilibili."""

from contextlib import redirect_stdout
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import tkinter as tk
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import bilibili_credentials_gui as credentials_gui
import bilibili_evidence
import bilibili_vault_broker as broker_mod
import credential_vault
import media_tools


TEST_PW = "BiliVault#993"
SECRET_SESSDATA = "SESSDATA-TOP-SECRET-VALUE-999"
SECRET_CSRF = "CSRF-TOP-SECRET-VALUE-888"
SECRET_PAYLOAD = json.dumps({
    "version": 1,
    "site": "bilibili",
    "cookies": {
        "SESSDATA": SECRET_SESSDATA,
        "bili_jct": SECRET_CSRF,
        "DedeUserID": "12345678",
        "buvid3": "FAKE-BUVID3",
        "unrelated": "SHOULD-NOT-BE-SENT",
    },
})


def make_fake_bilibili_router():
    """Return a fake _http_get_json callable enforcing cookie hygiene per endpoint."""
    calls = []

    def fake_get(url: str, *, cookie_header=None, timeout=12):
        calls.append({"url": url, "has_cookie": cookie_header is not None, "cookie": cookie_header or ""})
        if url.startswith("https://aisubtitle.hdslb.com/"):
            assert cookie_header is None, "Subtitle CDN MUST NEVER receive session cookies!"
            return {
                "body": [
                    {"from": 1.0, "to": 3.5, "content": "欢迎来到猫猫糕 DSH"},
                    {"from": 10.0, "to": 14.0, "content": "第二段测试字幕"},
                ]
            }
        if url.startswith("https://api.bilibili.com/x/web-interface/nav"):
            return {
                "code": 0,
                "data": {
                    "isLogin": bool(cookie_header and SECRET_SESSDATA in cookie_header),
                    "mid": 12345678,
                    "uname": "CatCakeTester",
                    "vipStatus": 1,
                    "wbi_img": {
                        "img_url": "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
                        "sub_url": "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png",
                    },
                },
            }
        if url.startswith("https://api.bilibili.com/x/frontend/finger/spi"):
            return {"code": 0, "data": {"b_3": "ANON-BUVID3", "b_4": "ANON-BUVID4"}}
        if url.startswith("https://api.bilibili.com/x/web-interface/history/cursor"):
            assert cookie_header and SECRET_SESSDATA in cookie_header
            assert "bili_jct" not in cookie_header
            if "view_at=1700000100" in url:
                return {
                    "code": 0,
                    "data": {
                        "cursor": {"max": 0, "view_at": 0},
                        "list": [{
                            "title": "Qwen4 本地部署与 Strata Q8 实测",
                            "author_name": "FixtureAuthor",
                            "duration": 620,
                            "progress": 180,
                            "view_at": 1700000050,
                            "tag_name": "科技",
                            "badge": "",
                            "history": {"bvid": "BV1TEST00001", "page": 1, "part": "主讲"},
                        }],
                    },
                }
            return {
                "code": 0,
                "data": {
                    "cursor": {"max": 111, "view_at": 1700000100},
                    "list": [{
                        "title": "早晨咖啡制作",
                        "author_name": "CoffeeLab",
                        "duration": 200,
                        "progress": 200,
                        "view_at": 1700000200,
                        "tag_name": "美食",
                        "badge": "",
                        "history": {"bvid": "BV1TEST00002", "page": 1, "part": "P1"},
                    }],
                },
            }
        if url.startswith("https://api.bilibili.com/x/v2/history/toview/web"):
            assert cookie_header and SECRET_SESSDATA in cookie_header
            return {
                "code": 0,
                "data": {
                    "count": 1,
                    "list": [{
                        "bvid": "BV1TEST00003",
                        "title": "待看技术视频",
                        "owner": {"name": "TechUP"},
                        "duration": 900,
                        "progress": 0,
                        "add_at": 1700000300,
                        "desc": "详细讲解量化推理",
                    }],
                },
            }
        if url.startswith("https://api.bilibili.com/x/v3/fav/folder/created/list-all"):
            assert cookie_header and SECRET_SESSDATA in cookie_header
            assert "up_mid=12345678" in url
            return {
                "code": 0,
                "data": {"list": [{"id": 5566, "title": "大模型资料", "media_count": 1}]},
            }
        if url.startswith("https://api.bilibili.com/x/v3/fav/resource/list"):
            assert cookie_header and SECRET_SESSDATA in cookie_header
            assert "media_id=5566" in url
            return {
                "code": 0,
                "data": {
                    "info": {"title": "大模型资料"},
                    "has_more": False,
                    "medias": [{
                        "bvid": "BV1TEST00004",
                        "title": "KV Cache Int8",
                        "upper": {"name": "SystemsLab"},
                        "intro": "Paged KV Notes",
                        "duration": 420,
                        "fav_time": 1700000400,
                    }],
                },
            }
        if url.startswith("https://api.bilibili.com/x/web-interface/wbi/search/type"):
            assert "w_rid=" in url and "wts=" in url
            return {
                "code": 0,
                "data": {
                    "numResults": 1,
                    "result": [{
                        "bvid": "BV1TEST00005",
                        "title": '<em class="keyword">CatCake</em> Desktop Guide',
                        "author": "UpAuthor",
                        "duration": "10:15",
                        "play": 12345,
                        "video_review": 88,
                        "favorites": 321,
                        "pubdate": 1700000500,
                        "description": "使用教程 &amp; 演示",
                    }],
                },
            }
        if url.startswith("https://api.bilibili.com/x/player/wbi/v2"):
            assert cookie_header and SECRET_SESSDATA in cookie_header
            assert "w_rid=" in url and "wts=" in url
            return {
                "code": 0,
                "data": {
                    "login_mid": 12345678,
                    "subtitle": {
                        "subtitles": [{
                            "lan": "ai-zh",
                            "subtitle_url": "//aisubtitle.hdslb.com/bfs/ai_subtitle/example-login.json",
                        }]
                    },
                },
            }
        raise AssertionError(f"Unexpected URL queried: {url}")

    return fake_get, calls


class BilibiliVaultBrokerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.cred_dir = self.root / "CatCakeCredentials"
        self.cred_dir.mkdir(parents=True, exist_ok=True)
        self.vault_path = self.cred_dir / "bilibili.vault.json"
        credential_vault.save_new_vault(self.vault_path, SECRET_PAYLOAD, TEST_PW)

    def test_wbi_signing_and_cookie_redaction(self):
        mixin = broker_mod._extract_wbi_mixin(
            "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
            "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png",
        )
        self.assertEqual(mixin, "ea1db124af3c7062474693fa704f4ff8")
        signed = broker_mod.sign_wbi_params({"keyword": "test!'()", "page": 1}, mixin, now=1700000000)
        self.assertEqual(signed["keyword"], "test")
        self.assertEqual(signed["wts"], "1700000000")
        self.assertRegex(signed["w_rid"], r"^[0-9a-f]{32}$")

    def test_vault_broker_endpoints_auth_and_mcp_tools(self):
        fake_get, calls = make_fake_bilibili_router()
        session = broker_mod.BilibiliVaultSession(credentials_dir=self.cred_dir)
        descriptor_path = self.cred_dir / ".vault-broker.json"
        server = broker_mod.VaultBrokerServer(session, descriptor_path=descriptor_path)
        port = server.start()
        self.addCleanup(server.stop)

        # Reject unauthorized HTTP calls (no CORS / wrong token), bypassing any OS HTTP proxy.
        direct_opener = build_opener(ProxyHandler({}))
        with self.assertRaises(HTTPError) as ctx:
            direct_opener.open(Request(f"http://127.0.0.1:{port}/status", headers={"X-CatCake-Vault-Token": "wrong"}), timeout=3)
        self.assertEqual(ctx.exception.code, 403)

        # Unlock via real encrypted vault file.
        with patch.object(broker_mod, "_http_get_json", side_effect=fake_get):
            snap = session.unlock_from_vault(self.vault_path, TEST_PW, verify_online=True)
            self.assertTrue(snap["unlocked"])
            self.assertTrue(snap["logged_in"])
            self.assertEqual(snap["mid_masked"], "12***78")
            self.assertNotIn(SECRET_SESSDATA, repr(session))
            self.assertNotIn(SECRET_SESSDATA, json.dumps(snap))

            prev_env = os.environ.get("LOCALAPPDATA")
            os.environ["LOCALAPPDATA"] = str(self.root)
            self.addCleanup(lambda: os.environ.__setitem__("LOCALAPPDATA", prev_env) if prev_env is not None else os.environ.pop("LOCALAPPDATA", None))

            acct_status = media_tools.get_bilibili_account_status()
            self.assertTrue(acct_status["broker_running"])
            self.assertTrue(acct_status["unlocked"])
            self.assertNotIn(SECRET_SESSDATA, json.dumps(acct_status))

            hist = media_tools.get_bilibili_history(query="Strata", limit=10, max_pages=3)
            self.assertEqual(hist["status"], "ok")
            self.assertEqual(hist["count"], 1)
            self.assertEqual(hist["untrusted_items"][0]["bvid"], "BV1TEST00001")
            self.assertNotIn(SECRET_SESSDATA, json.dumps(hist))

            toview = media_tools.get_bilibili_toview()
            self.assertEqual(toview["status"], "ok")
            self.assertEqual(toview["untrusted_items"][0]["bvid"], "BV1TEST00003")

            folders = media_tools.get_bilibili_favorites()
            self.assertEqual(folders["status"], "ok")
            self.assertEqual(folders["folders"][0]["media_id"], 5566)
            fav_items = media_tools.get_bilibili_favorites(media_id=5566)
            self.assertEqual(fav_items["untrusted_items"][0]["bvid"], "BV1TEST00004")

            search_res = media_tools.search_bilibili_videos("CatCake")
            self.assertEqual(search_res["status"], "ok")
            self.assertEqual(search_res["untrusted_results"][0]["title"], "CatCake Desktop Guide")
            self.assertEqual(search_res["untrusted_results"][0]["description"], "使用教程 & 演示")

            # Verify inspect_public_part auto-uses unlocked broker when public subtitles are missing.
            with patch.object(media_tools, "read_public_part", return_value={
                "video_id": "BV1TEST00003", "source_url": "https://www.bilibili.com/video/BV1TEST00003/?p=1",
                "part": 1, "parts": 1, "title": "测试视频", "part_title": "P1", "duration_seconds": 60, "content_id": 777,
            }), patch.object(media_tools, "read_public_subtitles", return_value={"status": "no_public_track"}):
                inspected = media_tools.inspect_public_part({
                    "video_id": "BV1TEST00003", "part": 1, "include_subtitles": True,
                    "start_seconds": 0, "end_seconds": None, "use_account": "auto",
                })
            self.assertEqual(inspected["subtitles"]["status"], "available")
            self.assertEqual(inspected["subtitles"]["language"], "ai-zh")
            self.assertEqual(len(inspected["subtitles"]["untrusted_captions"]), 2)
            self.assertNotIn(SECRET_SESSDATA, json.dumps(inspected))

            # Locking immediately clears memory session and rejects account actions.
            client = broker_mod.VaultBrokerClient.from_descriptor(descriptor_path)
            client.lock()
            self.assertFalse(session.unlocked)

        server.stop()
        self.assertFalse(descriptor_path.exists())

    def test_gui_on_demand_unlock_prompt_unblocks_waiting_client(self):
        fake_get, _calls = make_fake_bilibili_router()
        prev_env = os.environ.get("LOCALAPPDATA")
        os.environ["LOCALAPPDATA"] = str(self.root)
        self.addCleanup(lambda: os.environ.__setitem__("LOCALAPPDATA", prev_env) if prev_env is not None else os.environ.pop("LOCALAPPDATA", None))

        root = tk.Tk()
        root.withdraw()

        def safe_cleanup():
            try:
                if root.winfo_exists():
                    manager.close()
            except Exception:
                pass

        self.addCleanup(safe_cleanup)

        with patch.object(broker_mod, "_http_get_json", side_effect=fake_get):
            manager = credentials_gui.CredentialManager(root, start_broker=True, desktop_mode=True, hidden=True)
            client = broker_mod.VaultBrokerClient.from_descriptor(manager.broker_server.descriptor_path)
            self.assertIsNotNone(client)

            outcome = {}

            def worker():
                outcome["res"] = client.ensure_unlocked(reason="查看历史记录", timeout=15.0)

            t = threading.Thread(target=worker, daemon=True)
            t.start()

            deadline = time.monotonic() + 10.0
            while not manager._unlock_waiters and time.monotonic() < deadline:
                root.update()
                time.sleep(0.02)
            self.assertTrue(manager._unlock_waiters, "Expected prompt_unlock to enqueue waiter and show window")
            self.assertIn("查看历史记录", manager.status.get())

            manager.password.set(TEST_PW)
            manager.verify_button.invoke()
            self.assertEqual(manager.password.get(), "")

            while (manager.verifying or t.is_alive()) and time.monotonic() < deadline:
                root.update()
                time.sleep(0.02)
            t.join(timeout=2.0)

            self.assertTrue(outcome.get("res", {}).get("unlocked"))
            self.assertTrue(manager.session.unlocked)
            self.assertTrue((self.cred_dir / "bilibili.session.json").is_file(), "Legacy vault unlock should migrate to plaintext session")
            self.assertIn("验证成功", manager.status.get())
            self.assertEqual(root.state(), "withdrawn", "Auto-hides cleanly after on-demand unlock")

            # Close while unlocked hides rather than wiping memory; lock wipes immediately.
            manager.on_window_close_clicked()
            self.assertTrue(manager.session.unlocked)
            manager.lock_session()
            self.assertFalse(manager.session.unlocked)
            manager.close()
            self.assertFalse((self.cred_dir / ".vault-broker.json").exists())

    def test_plaintext_session_auto_loads_without_password_prompt(self):
        fake_get, _calls = make_fake_bilibili_router()
        plain_dir = self.root / "PlaintextCreds"
        plain_dir.mkdir(parents=True, exist_ok=True)
        session_path = plain_dir / "bilibili.session.json"
        credential_vault.save_plaintext_session(session_path, SECRET_PAYLOAD, overwrite=True)

        prev_env = os.environ.get("LOCALAPPDATA")
        os.environ["LOCALAPPDATA"] = str(self.root)
        # Ensure get_default_session_path/vault_path resolves to plain_dir's parent
        self.addCleanup(lambda: os.environ.__setitem__("LOCALAPPDATA", prev_env) if prev_env is not None else os.environ.pop("LOCALAPPDATA", None))

        root = tk.Tk()
        root.withdraw()

        def safe_cleanup():
            try:
                if root.winfo_exists():
                    manager.close()
            except Exception:
                pass

        self.addCleanup(safe_cleanup)

        with patch.object(credentials_gui, "get_default_session_path", return_value=session_path), \
                patch.object(credentials_gui, "get_default_vault_path", return_value=plain_dir / "bilibili.vault.json"), \
                patch.object(broker_mod, "_http_get_json", side_effect=fake_get):
            manager = credentials_gui.CredentialManager(root, start_broker=True, desktop_mode=True, hidden=True)
            deadline = time.monotonic() + 10.0
            while not manager.session.status_snapshot().get("logged_in") and time.monotonic() < deadline:
                root.update()
                time.sleep(0.02)
            self.assertTrue(manager.session.unlocked)
            self.assertTrue(manager.session.status_snapshot().get("logged_in"))
            self.assertEqual(str(manager.password_entry.cget("state")), "disabled")
            self.assertEqual(root.state(), "withdrawn")
            client = broker_mod.VaultBrokerClient.from_descriptor(manager.broker_server.descriptor_path)
            res = client.ensure_unlocked(reason="自动登录测试", timeout=5.0)
            self.assertTrue(res.get("unlocked"))
            self.assertEqual(root.state(), "withdrawn", "Plaintext autoload must never pop open a password dialog")
            manager.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
