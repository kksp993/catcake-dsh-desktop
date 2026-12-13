"""One local process per QR login. Only progress and a QR image go to the desktop."""

from __future__ import annotations

import base64
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

import qrcode
import qrcode.image.svg


class LoginError(Exception):
    """Displayable error, never constructed from a provider response."""


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def make_qr_svg_data_url(text: str) -> str:
    img = qrcode.make(text, image_factory=qrcode.image.svg.SvgPathImage, border=2, box_size=8)
    buf = io.BytesIO()
    img.save(buf)
    encoded = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/svg+xml;base64,{encoded}"


def wait_for_confirmation(scan_url: str, check_status, timeout: int):
    emit({"state": "waiting", "qrDataUrl": make_qr_svg_data_url(scan_url)})
    deadline = time.monotonic() + timeout
    failures = 0
    scanned = False
    while time.monotonic() < deadline:
        time.sleep(2)
        try:
            status, result = check_status()
        except LoginError:
            raise
        except Exception:
            failures += 1
            if failures >= 3:
                raise LoginError("连续三次无法查询扫码状态，请检查网络或重新扫码。") from None
            continue
        failures = 0
        if status == "confirmed":
            emit({"state": "saving"})
            return result
        if status == "scanned" and not scanned:
            scanned = True
            emit({"state": "scanned"})
    raise LoginError("二维码已过期，请重新扫码。")


def write_atomic_json(path: Path, data: dict) -> None:
    if path.is_symlink():
        raise LoginError("会话文件路径异常，已停止写入。")
    descriptor, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(data, handle, ensure_ascii=False)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def read_stdin_json() -> dict:
    raw = sys.stdin.read().strip()
    if not raw:
        return {}
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("Input must be a JSON object.")
    return data


def parse_cookie_input(raw_text: str) -> dict[str, str]:
    text = (raw_text or "").strip()
    if not text:
        return {}
    if text.startswith("{"):
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            cookies = parsed.get("cookies") if isinstance(parsed.get("cookies"), dict) else parsed
            return {str(k).strip(): str(v).strip() for k, v in cookies.items() if str(k).strip() and str(v).strip()}
    if text.lower().startswith("cookie:"):
        text = text.split(":", 1)[1].strip()
    out: dict[str, str] = {}
    for part in re.split(r"[;\r\n]+", text):
        item = part.strip()
        if "=" not in item:
            continue
        k, v = item.split("=", 1)
        k = k.strip()
        v = v.strip()
        if k and v:
            out[k] = v
    return out


# ---------------------------------------------------------------------------
# Bilibili (.venv-work)
# ---------------------------------------------------------------------------

def _sync_bili_cli_credential(cookies: dict[str, str]) -> None:
    bili_dir = Path.home() / ".bilibili-cli"
    bili_dir.mkdir(parents=True, exist_ok=True)
    cred_path = bili_dir / "credential.json"
    payload = {
        "sessdata": cookies.get("SESSDATA", ""),
        "bili_jct": cookies.get("bili_jct", ""),
        "ac_time_value": "",
        "buvid3": cookies.get("buvid3", ""),
        "buvid4": cookies.get("buvid4", ""),
        "dedeuserid": cookies.get("DedeUserID", ""),
        "saved_at": time.time(),
    }
    write_atomic_json(cred_path, payload)
    try:
        cred_path.chmod(0o600)
    except OSError:
        pass


def cmd_bili_qr() -> None:
    from bilibili_qr_login import create_login_code, poll_login_code
    from credential_vault import VaultError, get_default_session_path, load_plaintext_session, save_plaintext_session

    login_code = create_login_code()

    def check_status():
        try:
            return poll_login_code(login_code)
        except VaultError:
            raise LoginError("B 站二维码已过期、被拒绝或未返回有效会话，请重新扫码。") from None

    secret_json = wait_for_confirmation(login_code.scan_url, check_status, 180)
    destination = get_default_session_path()
    save_plaintext_session(destination, secret_json, overwrite=True)
    saved = json.loads(load_plaintext_session(destination))
    if saved != json.loads(secret_json):
        raise LoginError("B 站会话保存后回读不一致，请重试。")
    _sync_bili_cli_credential(saved["cookies"])


def cmd_bili_save_cookie(payload: dict) -> dict:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from bilibili_vault_broker import BilibiliVaultSession
    from credential_vault import get_default_session_path, save_plaintext_session

    cookies = parse_cookie_input(str(payload.get("cookie") or ""))
    sessdata = cookies.get("SESSDATA") or cookies.get("sessdata") or ""
    if not sessdata:
        return {"ok": False, "error": "Cookie 中缺少 SESSDATA。"}
    normalized = {
        "SESSDATA": sessdata,
        "bili_jct": cookies.get("bili_jct", ""),
        "DedeUserID": cookies.get("DedeUserID") or cookies.get("dedeuserid") or "",
        "buvid3": cookies.get("buvid3", ""),
        "buvid4": cookies.get("buvid4", ""),
    }
    normalized = {k: v for k, v in normalized.items() if v}
    secret_json = json.dumps({"version": 1, "site": "bilibili", "cookies": normalized}, separators=(",", ":"))
    nav = BilibiliVaultSession().unlock_from_secret_text(secret_json)
    if not nav.get("logged_in"):
        return {"ok": False, "error": "提供的 B 站 Cookie 未通过登录校验，请检查是否完整或已过期。"}
    save_plaintext_session(get_default_session_path(), secret_json, overwrite=True)
    _sync_bili_cli_credential(normalized)
    return {"ok": True, "accountLabel": nav.get("uname_masked") or ""}


def cmd_bili_status() -> dict:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from bilibili_vault_broker import BilibiliVaultSession
    from credential_vault import get_default_session_path, load_plaintext_session

    session_path = get_default_session_path()
    cli_path = Path.home() / ".bilibili-cli" / "credential.json"
    sessdata = ""
    saved = False
    if session_path.is_file():
        saved = True
        try:
            data = json.loads(load_plaintext_session(session_path))
            sessdata = (data.get("cookies") or {}).get("SESSDATA", "")
        except Exception:
            sessdata = ""
    elif cli_path.is_file():
        saved = True
        try:
            sessdata = json.loads(cli_path.read_text(encoding="utf-8")).get("sessdata", "")
        except Exception:
            sessdata = ""
    if not sessdata:
        return {"ok": True, "saved": saved, "loggedIn": False, "accountLabel": ""}
    try:
        nav = BilibiliVaultSession().unlock_from_secret_text(json.dumps({"SESSDATA": sessdata}))
        return {
            "ok": True,
            "saved": True,
            "loggedIn": bool(nav.get("logged_in")),
            "verified": bool(nav.get("last_checked_iso")),
            "accountLabel": nav.get("uname_masked") or nav.get("mid_masked") or "",
        }
    except Exception:
        return {"ok": True, "saved": True, "loggedIn": False, "verified": False, "accountLabel": ""}


def cmd_bili_logout() -> dict:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from credential_vault import get_default_session_path

    get_default_session_path().unlink(missing_ok=True)
    (Path.home() / ".bilibili-cli" / "credential.json").unlink(missing_ok=True)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Xiaohongshu (xiaohongshu-cli venv)
# ---------------------------------------------------------------------------

def cmd_xhs_qr() -> None:
    from xhs_cli.client import XhsClient
    from xhs_cli.cookies import load_saved_cookies, save_cookies
    from xhs_cli.qr_login import (
        QR_CONFIRMED, QR_SCANNED, QR_WAITING, _apply_session_cookies, _build_saved_cookies,
        _complete_confirmed_session, _generate_a1, _generate_webid,
    )

    a1 = _generate_a1()
    webid = _generate_webid()
    tmp_cookies = {"a1": a1, "webId": webid}
    with XhsClient(tmp_cookies, request_delay=0) as client:
        try:
            activate_data = client.login_activate()
            _apply_session_cookies(client, activate_data)
        except Exception:
            pass
        qr_data = client.create_qr_login()
        qr_url = str(qr_data.get("url") or "").strip()
        qr_id = str(qr_data.get("qr_id") or "").strip()
        code = str(qr_data.get("code") or "").strip()
        if not qr_url or not qr_id or not code:
            raise LoginError("小红书未返回有效二维码。")

        def check_status():
            status = client.check_qr_status(qr_id, code)
            state = int(status.get("codeStatus", status.get("code_status", -1)))
            if state == QR_WAITING:
                return "waiting", None
            if state == QR_SCANNED:
                return "scanned", None
            if state != QR_CONFIRMED:
                raise LoginError("小红书二维码已失效或登录被取消，请重新扫码。")
            user_id = str(status.get("userId") or status.get("user_id") or "")
            if not user_id:
                raise LoginError("小红书未确认登录账号，请重新扫码。")
            return "confirmed", user_id

        confirmed_user_id = wait_for_confirmation(qr_url, check_status, 240)
        guest_session = client.cookies.get("web_session")
        try:
            _complete_confirmed_session(client, qr_id, code, confirmed_user_id)
        except Exception:
            raise LoginError("手机已确认，但小红书插件未完成账号切换。请重试或使用浏览器连接。") from None
        cookies = _build_saved_cookies(a1, webid, client.cookies)
        if not cookies.get("web_session") or cookies["web_session"] == guest_session:
            raise LoginError("小红书只返回了游客会话，未覆盖原登录。请重试或使用浏览器连接。")
        save_cookies(cookies)
        restored = load_saved_cookies() or {}
        if any(restored.get(name) != value for name, value in cookies.items()):
            raise LoginError("小红书会话写入后无法回读，请检查本机存储权限。")


def cmd_xhs_save_cookie(payload: dict) -> dict:
    from xhs_cli.client import XhsClient
    from xhs_cli.command_normalizers import normalize_xhs_user_payload
    from xhs_cli.cookies import save_cookies

    cookies = parse_cookie_input(str(payload.get("cookie") or ""))
    if not cookies.get("a1") or not cookies.get("web_session"):
        return {"ok": False, "error": "小红书 Cookie 需包含 a1 和 web_session。"}
    with XhsClient(cookies) as client:
        info = client.get_self_info()
    user = normalize_xhs_user_payload(info)
    if user.get("guest") or not user.get("nickname") or user.get("nickname") == "Unknown":
        return {"ok": False, "error": "提供的 Cookie 无效或已过期（仅游客态）。"}
    save_cookies(cookies)
    return {"ok": True, "accountLabel": user.get("nickname") or user.get("red_id") or ""}


def cmd_xhs_status() -> dict:
    from xhs_cli.client import XhsClient
    from xhs_cli.command_normalizers import normalize_xhs_user_payload
    from xhs_cli.cookies import load_saved_cookies

    cookies = load_saved_cookies()
    if not cookies:
        return {"ok": True, "saved": False, "loggedIn": False, "accountLabel": ""}
    try:
        with XhsClient(cookies) as client:
            user = normalize_xhs_user_payload(client.get_self_info())
            nickname = user.get("nickname") if user.get("nickname") != "Unknown" else ""
            logged_in = not user.get("guest") and bool(user.get("id") or nickname)
            return {
                "ok": True,
                "saved": True,
                "loggedIn": logged_in,
                "accountLabel": (nickname or user.get("red_id") or "") if logged_in else "",
            }
    except Exception:
        return {"ok": True, "saved": True, "loggedIn": False, "verified": False, "accountLabel": ""}


def cmd_xhs_logout() -> dict:
    from xhs_cli.cookies import clear_cookies

    clear_cookies()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Zhihu (pyzhihu-cli venv)
# ---------------------------------------------------------------------------

def cmd_zhihu_qr() -> None:
    import requests
    from zhihu_cli.auth import (
        _apply_cookies_from_scan_info, _dict_to_cookie_str, _fetch_missing_cookies,
        _set_xsrf_header, cookie_str_to_dict, get_saved_cookie_string, save_cookies,
    )
    from zhihu_cli.config import (
        REQUIRED_COOKIES, ZHIHU_BASE_URL, ZHIHU_LOGIN_URL, ZHIHU_OAUTH_CAPTCHA, ZHIHU_QRCODE_API, get_browser_headers,
    )

    session = requests.Session()
    session.headers.update(get_browser_headers())
    session.headers["Referer"] = f"{ZHIHU_BASE_URL}/signin"
    session.headers["Origin"] = ZHIHU_BASE_URL
    session.headers["x-requested-with"] = "fetch"
    session.get(ZHIHU_LOGIN_URL, timeout=12)
    try:
        session.post(f"{ZHIHU_BASE_URL}/udid", json={}, timeout=8)
    except Exception:
        pass
    try:
        session.get(ZHIHU_OAUTH_CAPTCHA, timeout=8)
    except Exception:
        pass
    _set_xsrf_header(session)
    resp = session.post(ZHIHU_QRCODE_API, json={}, timeout=12)
    resp.raise_for_status()
    data = resp.json()
    token = data.get("token") or data.get("qrcode_token")
    link = data.get("link") or ""
    if not token or not link:
        raise LoginError("知乎未返回有效二维码。")
    session.headers.update({
        "Referer": f"{ZHIHU_BASE_URL}/signin?next=%2F",
        "Origin": ZHIHU_BASE_URL,
        "Accept": "*/*",
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        "x-requested-with": "fetch",
        "x-zse-93": "101_3_3.0",
    })

    def check_status():
        _set_xsrf_header(session)
        response = session.get(f"{ZHIHU_QRCODE_API}/{token}/scan_info", timeout=10)
        if response.status_code in (401, 403, 404, 410):
            raise LoginError("知乎未接受本次登录，请重新扫码或使用浏览器连接。")
        response.raise_for_status()
        info = response.json() if response.content else {}
        _apply_cookies_from_scan_info(session, info, response)
        if session.cookies.get_dict().get("z_c0"):
            return "confirmed", None
        if info.get("access_token") or info.get("user_id") or info.get("logged_in") is True:
            session.get(f"{ZHIHU_BASE_URL}/api/v4/me", timeout=10)
            if session.cookies.get_dict().get("z_c0"):
                return "confirmed", None
            return "scanned", None
        return ("scanned" if str(info.get("status")) == "1" else "waiting"), None

    wait_for_confirmation(link, check_status, 120)
    cookies = session.cookies.get_dict()
    if not REQUIRED_COOKIES.issubset(cookies):
        cookies = _fetch_missing_cookies(cookies)
    if not all(cookies.get(name) for name in REQUIRED_COOKIES):
        raise LoginError("知乎会话不完整，未覆盖原登录。请重试或使用浏览器连接。")
    save_cookies(_dict_to_cookie_str(cookies))
    restored = cookie_str_to_dict(get_saved_cookie_string() or "")
    if any(restored.get(name) != cookies[name] for name in REQUIRED_COOKIES):
        raise LoginError("知乎会话写入后无法回读，请检查本机存储权限。")


def cmd_zhihu_save_cookie(payload: dict) -> dict:
    from zhihu_cli.auth import _dict_to_cookie_str, _fetch_missing_cookies, save_cookies
    from zhihu_cli.client import ZhihuClient

    cookies = parse_cookie_input(str(payload.get("cookie") or ""))
    if not cookies.get("z_c0"):
        return {"ok": False, "error": "知乎 Cookie 需至少包含 z_c0。"}
    merged = _fetch_missing_cookies(cookies)
    with ZhihuClient(merged) as client:
        info = client.get_self_info()
    name = (info or {}).get("name") or ""
    uid = (info or {}).get("id") or ""
    if not uid and (not name or name == "知乎用户"):
        return {"ok": False, "error": "知乎 Cookie 无效或已过期。"}
    save_cookies(_dict_to_cookie_str(merged))
    return {"ok": True, "accountLabel": name or str(uid)}


def cmd_zhihu_status() -> dict:
    from zhihu_cli.auth import cookie_str_to_dict, get_saved_cookie_string
    from zhihu_cli.client import ZhihuClient

    cookie_str = get_saved_cookie_string()
    if not cookie_str:
        return {"ok": True, "saved": False, "loggedIn": False, "accountLabel": ""}
    try:
        with ZhihuClient(cookie_str_to_dict(cookie_str)) as client:
            info = client.get_self_info()
            name = (info or {}).get("name") or ""
            uid = (info or {}).get("id") or ""
            logged_in = bool(uid or (name and name != "知乎用户"))
            return {"ok": True, "saved": True, "loggedIn": logged_in, "accountLabel": name if logged_in else ""}
    except Exception:
        return {"ok": True, "saved": True, "loggedIn": False, "verified": False, "accountLabel": ""}


def cmd_zhihu_logout() -> dict:
    from zhihu_cli.auth import clear_cookies

    clear_cookies()
    return {"ok": True}


def main() -> None:
    if len(sys.argv) < 2:
        emit({"ok": False, "error": "Missing command"})
        sys.exit(1)
    command = sys.argv[1]
    try:
        qr_handlers = {"bili-qr": cmd_bili_qr, "xhs-qr": cmd_xhs_qr, "zhihu-qr": cmd_zhihu_qr}
        if command in qr_handlers:
            qr_handlers[command]()
            emit({"ok": True, "state": "saved"})
            return
        payload = read_stdin_json()
        handlers = {
            "qr-svg": lambda: {"ok": True, "qrDataUrl": make_qr_svg_data_url(str(payload.get("text") or ""))},
            "bili-save-cookie": lambda: cmd_bili_save_cookie(payload),
            "bili-status": cmd_bili_status,
            "bili-logout": cmd_bili_logout,
            "xhs-save-cookie": lambda: cmd_xhs_save_cookie(payload),
            "xhs-status": cmd_xhs_status,
            "xhs-logout": cmd_xhs_logout,
            "zhihu-save-cookie": lambda: cmd_zhihu_save_cookie(payload),
            "zhihu-status": cmd_zhihu_status,
            "zhihu-logout": cmd_zhihu_logout,
        }
        if command not in handlers:
            emit({"ok": False, "error": f"Unknown command: {command}"})
            sys.exit(1)
        emit(handlers[command]())
    except LoginError as error:
        message = str(error)
    except ImportError:
        message = "本机插件缺少组件或版本不兼容，请修复插件或使用浏览器连接。"
    except PermissionError:
        message = "没有权限保存本机会话，请检查文件权限。"
    except Exception:
        # CLI exceptions may contain login URLs or complete upstream responses.
        message = "插件未完成请求，请检查网络、插件版本或改用浏览器连接。"
    else:
        return
    emit({"ok": False, "error": message})
    sys.exit(1)


if __name__ == "__main__":
    main()
