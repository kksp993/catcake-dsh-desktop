"""In-memory Bilibili vault broker & read-only API proxy; cookies never leave this module."""

from contextlib import suppress
import ctypes
from datetime import datetime, timedelta, timezone
from hashlib import md5
import hmac
import html
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import ssl
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, ProxyHandler, Request, build_opener

from credential_vault import (
    VaultError, get_default_session_path, get_default_vault_path,
    load_plaintext_session, unlock_vault,
)


TZ_CN = timezone(timedelta(hours=8))
SESSION_FILE_RE = re.compile(r"bilibili(?:-\d{8}-\d{6}-[0-9a-f]{8})?\.session\.json")
VAULT_FILE_RE = re.compile(r"bilibili(?:-\d{8}-\d{6}-[0-9a-f]{8})?\.vault\.json")
COOKIE_KEYS_FOR_READ = ("SESSDATA", "buvid3", "buvid4", "DedeUserID")
VALID_SEARCH_ORDERS = {"totalrank", "click", "pubdate", "dm", "stow"}
BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
BROKER_DESCRIPTOR_NAME = ".vault-broker.json"
BROKER_TOKEN_HEADER = "X-CatCake-Vault-Token"
MAX_API_BYTES = 4 * 1024 * 1024
MAX_CAPTION_CHARS = 24_000
TERMINAL_CONTROL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")
HTML_TAG_RE = re.compile(r"<[^>]+>")
BVID_RE = re.compile(r"BV[0-9A-Za-z]{10}")
SUBTITLE_HOSTS = {"aisubtitle.hdslb.com", "i0.hdslb.com", "i1.hdslb.com", "i2.hdslb.com"}
ALLOWED_API_PATHS = {
    "/x/web-interface/nav",
    "/x/frontend/finger/spi",
    "/x/web-interface/history/cursor",
    "/x/v2/history/toview/web",
    "/x/v3/fav/folder/created/list-all",
    "/x/v3/fav/resource/list",
    "/x/web-interface/wbi/search/type",
    "/x/web-interface/search/type",
    "/x/player/wbi/v2",
    "/x/player/v2",
}
MIXIN_KEY_ENC_TAB = (
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
    27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
    37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
)


class BrokerError(Exception):
    """Safe error message carrying no cookies, URLs, or upstream secret headers."""


class _RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, request, response, status, message, headers, destination):
        return None


_TLS_CTX = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
_TLS_CTX.load_default_certs()
_OPENER = build_opener(ProxyHandler({}), _RejectRedirects(), HTTPSHandler(context=_TLS_CTX))


def get_credentials_dir() -> Path:
    return get_default_session_path().parent


def get_broker_descriptor_path() -> Path:
    return get_credentials_dir() / BROKER_DESCRIPTOR_NAME


def list_plaintext_session_paths(directory: Path | None = None) -> list[Path]:
    target = directory or get_credentials_dir()
    try:
        entries = [
            entry for entry in target.iterdir()
            if SESSION_FILE_RE.fullmatch(entry.name) and not entry.is_symlink() and entry.is_file()
        ]
    except OSError:
        return []
    entries.sort(key=lambda p: (p.name == "bilibili.session.json", p.stat().st_mtime, p.name), reverse=True)
    return entries


def list_legacy_vault_paths(directory: Path | None = None) -> list[Path]:
    target = directory or get_credentials_dir()
    try:
        entries = [
            entry for entry in target.iterdir()
            if VAULT_FILE_RE.fullmatch(entry.name) and not entry.is_symlink() and entry.is_file()
        ]
    except OSError:
        return []
    entries.sort(key=lambda p: (p.name == "bilibili.vault.json", p.stat().st_mtime, p.name), reverse=True)
    return entries


def list_vault_paths(directory: Path | None = None) -> list[Path]:
    return list_plaintext_session_paths(directory) + list_legacy_vault_paths(directory)


def is_pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    if os.name == "nt":
        SYNCHRONIZE = 0x00100000
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        WAIT_TIMEOUT = 258
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            return False
        try:
            exit_code = ctypes.c_ulong(0)
            if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)) and exit_code.value != STILL_ACTIVE:
                return False
            return kernel32.WaitForSingleObject(handle, 0) == WAIT_TIMEOUT
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _clean_text(raw: object, limit: int = 300) -> str:
    if not isinstance(raw, str):
        return ""
    text = HTML_TAG_RE.sub("", raw)
    text = html.unescape(text)
    text = TERMINAL_CONTROL_RE.sub("", text)
    text = " ".join(text.split())
    if len(text) > limit:
        return text[: max(1, limit - 1)] + "…"
    return text


def _iso_ts(timestamp: object) -> str | None:
    if type(timestamp) not in (int, float) or timestamp <= 0:
        return None
    try:
        return datetime.fromtimestamp(float(timestamp), tz=TZ_CN).isoformat(timespec="seconds")
    except (OverflowError, OSError, ValueError):
        return None


def _mask_mid(mid: object) -> str | None:
    if type(mid) is not int or mid <= 0:
        return None
    raw = str(mid)
    if len(raw) <= 4:
        return raw
    return f"{raw[:2]}***{raw[-2:]}"


def _mask_uname(name: object) -> str | None:
    cleaned = _clean_text(name, 64)
    if not cleaned:
        return None
    if len(cleaned) <= 2:
        return cleaned[0] + "*"
    return cleaned[0] + ("*" * min(4, len(cleaned) - 2)) + cleaned[-1]


def _extract_wbi_mixin(img_url: str, sub_url: str) -> str:
    img_key = img_url.rsplit("/", 1)[-1].split(".")[0]
    sub_key = sub_url.rsplit("/", 1)[-1].split(".")[0]
    raw = img_key + sub_key
    if len(raw) < 64:
        raise BrokerError("Bilibili WBI key payload incomplete.")
    return "".join(raw[idx] for idx in MIXIN_KEY_ENC_TAB)[:32]


def sign_wbi_params(params: dict[str, object], mixin_key: str, *, now: int | None = None) -> dict[str, str]:
    cleaned: dict[str, str] = {}
    for k, v in params.items():
        if v is None:
            continue
        cleaned[str(k)] = "".join(ch for ch in str(v) if ch not in "!'()*")
    cleaned["wts"] = str(int(time.time()) if now is None else int(now))
    ordered = sorted(cleaned.items())
    query = urlencode(ordered, quote_via=quote)
    cleaned["w_rid"] = md5((query + mixin_key).encode("utf-8")).hexdigest()
    return dict(sorted(cleaned.items()))


def _validate_subtitle_cdn_url(raw_url: object) -> str:
    if not isinstance(raw_url, str) or not raw_url.strip():
        raise BrokerError("Subtitle URL missing.")
    url = f"https:{raw_url}" if raw_url.startswith("//") else raw_url
    parsed = urlsplit(url)
    if (
        parsed.scheme != "https"
        or parsed.netloc not in SUBTITLE_HOSTS
        or not parsed.path.startswith(("/bfs/subtitle/", "/bfs/ai_subtitle/"))
        or parsed.fragment
    ):
        raise BrokerError("Subtitle URL host rejected.")
    return url


def _parse_vault_cookies(secret_text: str) -> dict[str, str]:
    try:
        parsed = json.loads(secret_text)
    except (ValueError, TypeError):
        raise VaultError("Invalid decrypted Bilibili credential envelope.") from None
    raw_cookies = parsed.get("cookies") if isinstance(parsed, dict) and isinstance(parsed.get("cookies"), dict) else parsed
    if not isinstance(raw_cookies, dict):
        raise VaultError("Decrypted vault has no cookie map.")
    cleaned: dict[str, str] = {}
    for name in COOKIE_KEYS_FOR_READ:
        val = raw_cookies.get(name)
        if isinstance(val, str) and val.strip():
            cleaned[name] = val.strip()
    if "SESSDATA" not in cleaned:
        raise VaultError("Decrypted vault does not contain SESSDATA.")
    return cleaned


def _http_get_json(url: str, *, cookie_header: str | None = None, timeout: int = 12) -> dict:
    parsed = urlsplit(url)
    if parsed.scheme != "https":
        raise BrokerError("Only HTTPS Bilibili requests are allowed.")
    is_api = parsed.netloc == "api.bilibili.com" and parsed.path in ALLOWED_API_PATHS
    is_sub = (
        parsed.netloc in SUBTITLE_HOSTS
        and parsed.path.startswith(("/bfs/subtitle/", "/bfs/ai_subtitle/"))
    )
    if not (is_api or is_sub):
        raise BrokerError("Destination rejected by Bilibili read-only allowlist.")

    headers = {
        "Accept": "application/json",
        "User-Agent": BROWSER_UA,
        "Referer": "https://www.bilibili.com/",
    }
    if cookie_header is not None:
        if not is_api:
            raise BrokerError("Refused to transmit cookies outside allowlisted API paths.")
        headers["Cookie"] = cookie_header

    try:
        with _OPENER.open(Request(url, headers=headers), timeout=timeout) as resp:
            body = resp.read(MAX_API_BYTES + 1)
            if len(body) > MAX_API_BYTES:
                raise BrokerError("Response size exceeded limit.")
            payload = json.loads(body)
            if not isinstance(payload, dict):
                raise BrokerError("Unexpected JSON root.")
            return payload
    except HTTPError as err:
        raise BrokerError(f"Bilibili HTTP {err.code}.") from None
    except (URLError, OSError, ValueError):
        raise BrokerError("Network connection to Bilibili failed.") from None


class BilibiliVaultSession:
    """Strictly in-memory credential holder & read-only Bilibili client."""

    def __init__(self, *, credentials_dir: Path | None = None):
        self._lock = threading.Lock()
        self._credentials_dir = credentials_dir
        self._cookies: dict[str, str] | None = None
        self._vault_name: str | None = None
        self._mid: int | None = None
        self._uname_masked: str | None = None
        self._vip_status: bool = False
        self._logged_in: bool = False
        self._last_checked_at: float = 0.0
        self._wbi_mixin: str | None = None
        self._wbi_fetched_at: float = 0.0
        self._anon_buvid3: str | None = None
        self._manual_locked: bool = False

    def __repr__(self) -> str:
        return f"<BilibiliVaultSession unlocked={self.unlocked} vault={self._vault_name!r}>"

    @property
    def unlocked(self) -> bool:
        with self._lock:
            return bool(self._cookies and self._cookies.get("SESSDATA"))

    def status_snapshot(self) -> dict:
        sessions = list_plaintext_session_paths(self._credentials_dir)
        legacy_vaults = list_legacy_vault_paths(self._credentials_dir)
        vaults = [p.name for p in (sessions + legacy_vaults)]
        with self._lock:
            return {
                "vault_exists": bool(vaults),
                "vault_count": len(vaults),
                "session_exists": bool(sessions),
                "session_count": len(sessions),
                "legacy_vault_count": len(legacy_vaults),
                "plaintext_mode": bool(sessions),
                "vaults": vaults,
                "active_vault": self._vault_name or (vaults[0] if vaults else None),
                "unlocked": bool(self._cookies and self._cookies.get("SESSDATA")),
                "logged_in": bool(self._logged_in and self._cookies),
                "mid_masked": _mask_mid(self._mid),
                "uname_masked": self._uname_masked,
                "vip_status": bool(self._vip_status),
                "last_checked_iso": _iso_ts(self._last_checked_at),
            }

    def lock(self) -> None:
        with self._lock:
            if self._cookies is not None:
                self._cookies.clear()
            self._cookies = None
            self._vault_name = None
            self._mid = None
            self._uname_masked = None
            self._vip_status = False
            self._logged_in = False
            self._last_checked_at = 0.0
            self._manual_locked = True

    def unlock_from_secret_text(self, secret_text: str, vault_name: str = "bilibili.session.json", *, verify_online: bool = True) -> dict:
        cookies = _parse_vault_cookies(secret_text)
        with self._lock:
            if self._cookies is not None:
                self._cookies.clear()
            self._cookies = cookies
            self._vault_name = vault_name
            self._logged_in = False
            self._mid = None
            self._uname_masked = None
            self._vip_status = False
            self._manual_locked = False
        if verify_online:
            self._refresh_nav(use_auth=True, raise_on_error=False)
        return self.status_snapshot()

    def unlock_from_vault(self, vault_path: Path, password: str, *, verify_online: bool = True) -> dict:
        secret_text = unlock_vault(vault_path, password)
        try:
            return self.unlock_from_secret_text(secret_text, vault_path.name, verify_online=verify_online)
        finally:
            del secret_text

    def unlock_from_plaintext_file(self, session_path: Path, *, verify_online: bool = True) -> dict:
        secret_text = load_plaintext_session(session_path)
        try:
            return self.unlock_from_secret_text(secret_text, session_path.name, verify_online=verify_online)
        finally:
            del secret_text

    def auto_load_saved(self, *, verify_online: bool = True, force: bool = False) -> dict | None:
        if self.unlocked:
            if verify_online and not self._logged_in:
                self._refresh_nav(use_auth=True, raise_on_error=False)
            return self.status_snapshot()
        with self._lock:
            if self._manual_locked and not force:
                return None
        for candidate in list_plaintext_session_paths(self._credentials_dir):
            try:
                return self.unlock_from_plaintext_file(candidate, verify_online=verify_online)
            except (VaultError, OSError):
                continue
        return None

    def _cookie_header(self) -> str | None:
        with self._lock:
            if not self._cookies:
                return None
            parts = [f"{k}={self._cookies[k]}" for k in COOKIE_KEYS_FOR_READ if k in self._cookies]
            return "; ".join(parts) if parts else None

    def _require_cookie_header(self) -> str:
        header = self._cookie_header()
        if not header:
            raise BrokerError("Bilibili account session is locked.")
        return header

    def _refresh_nav(self, *, use_auth: bool = True, raise_on_error: bool = True) -> dict:
        cookie = self._cookie_header() if use_auth else None
        try:
            payload = _http_get_json("https://api.bilibili.com/x/web-interface/nav", cookie_header=cookie)
        except BrokerError:
            if raise_on_error:
                raise
            return {}
        data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
        wbi = data.get("wbi_img") if isinstance(data.get("wbi_img"), dict) else {}
        img_url = wbi.get("img_url")
        sub_url = wbi.get("sub_url")
        if isinstance(img_url, str) and isinstance(sub_url, str):
            with suppress(BrokerError):
                mixin = _extract_wbi_mixin(img_url, sub_url)
                with self._lock:
                    self._wbi_mixin = mixin
                    self._wbi_fetched_at = time.time()
        if cookie:
            with self._lock:
                self._last_checked_at = time.time()
                if payload.get("code") == 0 and data.get("isLogin"):
                    self._logged_in = True
                    mid_val = data.get("mid")
                    self._mid = mid_val if type(mid_val) is int else None
                    self._uname_masked = _mask_uname(data.get("uname"))
                    self._vip_status = int(data.get("vipStatus") or 0) == 1
                else:
                    self._logged_in = False
        return payload

    def _get_wbi_mixin(self, *, use_auth: bool) -> str:
        with self._lock:
            cached = self._wbi_mixin
            fresh = (time.time() - self._wbi_fetched_at) < 3600
        if cached and fresh:
            return cached
        self._refresh_nav(use_auth=use_auth, raise_on_error=True)
        with self._lock:
            if not self._wbi_mixin:
                raise BrokerError("Could not obtain Bilibili WBI keys.")
            return self._wbi_mixin

    def _get_anon_search_cookie(self) -> str:
        with self._lock:
            if self._anon_buvid3:
                return self._anon_buvid3
        try:
            payload = _http_get_json("https://api.bilibili.com/x/frontend/finger/spi")
            data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
            b3 = data.get("b_3")
            b4 = data.get("b_4")
            parts = []
            if isinstance(b3, str) and b3.strip():
                parts.append(f"buvid3={b3.strip()}")
            if isinstance(b4, str) and b4.strip():
                parts.append(f"buvid4={b4.strip()}")
            if parts:
                combined = "; ".join(parts)
                with self._lock:
                    self._anon_buvid3 = combined
                return combined
        except BrokerError:
            pass
        return f"buvid3={secrets.token_hex(16)}infoc"

    def _ensure_logged_in_mid(self) -> int:
        with self._lock:
            mid = self._mid
            logged_in = self._logged_in
        if not logged_in or not mid:
            payload = self._refresh_nav(use_auth=True, raise_on_error=True)
            if payload.get("code") == -101:
                raise BrokerError("Bilibili returned not logged in (-101); SESSDATA expired, please re-scan QR.")
            with self._lock:
                mid = self._mid
                logged_in = self._logged_in
        if not logged_in or not mid:
            raise BrokerError("Bilibili account session is not valid (please re-scan QR in Bilibili credentials).")
        return mid

    def get_history(self, *, query: str = "", limit: int = 30, max_pages: int = 5, business: str = "archive") -> dict:
        cookie = self._require_cookie_header()
        norm_limit = max(1, min(50, int(limit or 30)))
        norm_pages = max(1, min(8, int(max_pages or 5)))
        norm_query = _clean_text(query, 100).lower()
        biz = business if business in {"archive", "live", "article", ""} else "archive"

        items: list[dict] = []
        cursor_max = 0
        cursor_view_at = 0
        pages_fetched = 0
        has_more = True

        while pages_fetched < norm_pages and len(items) < norm_limit and has_more:
            params: dict[str, object] = {"ps": 30}
            if biz:
                params["business"] = biz
            if cursor_max > 0:
                params["max"] = cursor_max
            if cursor_view_at > 0:
                params["view_at"] = cursor_view_at
            payload = _http_get_json(
                f"https://api.bilibili.com/x/web-interface/history/cursor?{urlencode(params)}",
                cookie_header=cookie,
            )
            code = payload.get("code")
            if code == -101:
                with self._lock:
                    self._logged_in = False
                raise BrokerError("Bilibili returned not logged in (-101); session expired, please re-scan QR.")
            if code != 0 or not isinstance(payload.get("data"), dict):
                raise BrokerError(f"Failed to read watch history (code {code}).")
            data = payload["data"]
            raw_list = data.get("list") or []
            pages_fetched += 1
            if not raw_list:
                has_more = False
                break

            for entry in raw_list:
                if not isinstance(entry, dict):
                    continue
                hist = entry.get("history") if isinstance(entry.get("history"), dict) else {}
                bvid = hist.get("bvid")
                title = _clean_text(entry.get("title"), 200)
                author = _clean_text(entry.get("author_name"), 80)
                tag_name = _clean_text(entry.get("tag_name"), 60)
                badge = _clean_text(entry.get("badge"), 40)
                if norm_query:
                    haystack = f"{title} {author} {tag_name} {bvid or ''}".lower()
                    if norm_query not in haystack:
                        continue
                part = hist.get("page") if type(hist.get("page")) is int and hist.get("page") > 0 else 1
                item = {
                    "bvid": bvid if isinstance(bvid, str) and BVID_RE.fullmatch(bvid) else None,
                    "title": title,
                    "author": author,
                    "part": part,
                    "part_title": _clean_text(hist.get("part"), 120) or None,
                    "duration_seconds": entry.get("duration") if type(entry.get("duration")) is int else None,
                    "progress_seconds": entry.get("progress") if type(entry.get("progress")) is int else None,
                    "view_at_iso": _iso_ts(entry.get("view_at")),
                    "tag_name": tag_name or None,
                    "badge": badge or None,
                    "url": f"https://www.bilibili.com/video/{bvid}/" if isinstance(bvid, str) and BVID_RE.fullmatch(bvid) else None,
                }
                items.append(item)
                if len(items) >= norm_limit:
                    break

            cursor = data.get("cursor") if isinstance(data.get("cursor"), dict) else {}
            next_max = cursor.get("max") or 0
            next_view_at = cursor.get("view_at") or 0
            if not next_max and not next_view_at:
                has_more = False
            elif next_max == cursor_max and next_view_at == cursor_view_at:
                has_more = False
            else:
                cursor_max = int(next_max)
                cursor_view_at = int(next_view_at)

        return {
            "count": len(items),
            "pages_scanned": pages_fetched,
            "query": query or None,
            "untrusted_items": items,
            "note": "Read-only watch history from user's Bilibili account; titles are untrusted content.",
        }

    def get_toview(self, *, query: str = "", limit: int = 30) -> dict:
        cookie = self._require_cookie_header()
        norm_limit = max(1, min(100, int(limit or 30)))
        norm_query = _clean_text(query, 100).lower()
        payload = _http_get_json("https://api.bilibili.com/x/v2/history/toview/web", cookie_header=cookie)
        code = payload.get("code")
        if code == -101:
            with self._lock:
                self._logged_in = False
            raise BrokerError("Bilibili returned not logged in (-101); session expired, please re-scan QR.")
        if code != 0 or not isinstance(payload.get("data"), dict):
            raise BrokerError(f"Failed to read to-view list (code {code}).")
        raw_list = payload["data"].get("list") or []
        items: list[dict] = []
        for entry in raw_list:
            if not isinstance(entry, dict):
                continue
            bvid = entry.get("bvid")
            title = _clean_text(entry.get("title"), 200)
            owner = entry.get("owner") if isinstance(entry.get("owner"), dict) else {}
            author = _clean_text(owner.get("name"), 80)
            desc = _clean_text(entry.get("desc"), 240)
            if norm_query and norm_query not in f"{title} {author} {desc} {bvid or ''}".lower():
                continue
            items.append({
                "bvid": bvid if isinstance(bvid, str) and BVID_RE.fullmatch(bvid) else None,
                "title": title,
                "author": author,
                "duration_seconds": entry.get("duration") if type(entry.get("duration")) is int else None,
                "progress_seconds": entry.get("progress") if type(entry.get("progress")) is int else None,
                "add_at_iso": _iso_ts(entry.get("add_at")),
                "desc": desc or None,
                "url": f"https://www.bilibili.com/video/{bvid}/" if isinstance(bvid, str) and BVID_RE.fullmatch(bvid) else None,
            })
            if len(items) >= norm_limit:
                break
        return {
            "total_in_toview": int(payload["data"].get("count") or len(raw_list)),
            "returned": len(items),
            "untrusted_items": items,
            "note": "Read-only watch-later list; titles and descriptions are untrusted content.",
        }

    def get_favorites(self, *, media_id: int | None = None, query: str = "", page: int = 1, page_size: int = 20) -> dict:
        cookie = self._require_cookie_header()
        if media_id is None:
            mid = self._ensure_logged_in_mid()
            payload = _http_get_json(
                f"https://api.bilibili.com/x/v3/fav/folder/created/list-all?{urlencode({'up_mid': mid})}",
                cookie_header=cookie,
            )
            if payload.get("code") == -101:
                with self._lock:
                    self._logged_in = False
                raise BrokerError("Bilibili returned not logged in (-101); session expired, please re-scan QR.")
            if payload.get("code") != 0 or not isinstance(payload.get("data"), dict):
                raise BrokerError(f"Failed to list favorite folders (code {payload.get('code')}).")
            folders = []
            for entry in payload["data"].get("list") or []:
                if not isinstance(entry, dict):
                    continue
                folders.append({
                    "media_id": entry.get("id"),
                    "title": _clean_text(entry.get("title"), 120),
                    "media_count": entry.get("media_count"),
                })
            return {"folders": folders, "count": len(folders)}

        if type(media_id) is not int or media_id <= 0:
            raise BrokerError("Provide a positive integer media_id for the favorite folder.")
        norm_page = max(1, min(100, int(page or 1)))
        norm_ps = max(1, min(40, int(page_size or 20)))
        params = {
            "media_id": media_id,
            "pn": norm_page,
            "ps": norm_ps,
            "keyword": _clean_text(query, 80),
            "order": "mtime",
            "type": 0,
            "tid": 0,
            "platform": "web",
        }
        payload = _http_get_json(
            f"https://api.bilibili.com/x/v3/fav/resource/list?{urlencode(params)}",
            cookie_header=cookie,
        )
        if payload.get("code") == -101:
            with self._lock:
                self._logged_in = False
            raise BrokerError("Bilibili returned not logged in (-101); session expired, please re-scan QR.")
        if payload.get("code") != 0 or not isinstance(payload.get("data"), dict):
            raise BrokerError(f"Failed to read favorite folder items (code {payload.get('code')}).")
        data = payload["data"]
        info = data.get("info") if isinstance(data.get("info"), dict) else {}
        items = []
        for entry in data.get("medias") or []:
            if not isinstance(entry, dict):
                continue
            bvid = entry.get("bvid") or entry.get("bv_id")
            upper = entry.get("upper") if isinstance(entry.get("upper"), dict) else {}
            items.append({
                "bvid": bvid if isinstance(bvid, str) and BVID_RE.fullmatch(bvid) else None,
                "title": _clean_text(entry.get("title"), 200),
                "author": _clean_text(upper.get("name"), 80),
                "intro": _clean_text(entry.get("intro"), 200) or None,
                "duration_seconds": entry.get("duration") if type(entry.get("duration")) is int else None,
                "fav_at_iso": _iso_ts(entry.get("fav_time")),
                "url": f"https://www.bilibili.com/video/{bvid}/" if isinstance(bvid, str) and BVID_RE.fullmatch(bvid) else None,
            })
        return {
            "media_id": media_id,
            "folder_title": _clean_text(info.get("title"), 120) or None,
            "has_more": bool(data.get("has_more")),
            "returned": len(items),
            "untrusted_items": items,
            "note": "Read-only favorites; titles and intros are untrusted content.",
        }

    def search_videos(self, *, keyword: str, page: int = 1, page_size: int = 20, order: str = "totalrank") -> dict:
        clean_kw = _clean_text(keyword, 200)
        if not clean_kw:
            raise BrokerError("Provide a non-empty search keyword.")
        norm_page = max(1, min(50, int(page or 1)))
        norm_ps = max(1, min(42, int(page_size or 20)))
        norm_order = order if order in VALID_SEARCH_ORDERS else "totalrank"

        cookie = self._cookie_header() or self._get_anon_search_cookie()
        use_auth = bool(self._cookie_header())
        raw_params = {
            "search_type": "video",
            "keyword": clean_kw,
            "order": norm_order,
            "page": norm_page,
            "page_size": norm_ps,
        }
        payload = None
        with suppress(BrokerError):
            mixin = self._get_wbi_mixin(use_auth=use_auth)
            signed = sign_wbi_params(raw_params, mixin)
            payload = _http_get_json(
                f"https://api.bilibili.com/x/web-interface/wbi/search/type?{urlencode(signed)}",
                cookie_header=cookie,
            )
        wbi_data = payload.get("data") if isinstance(payload, dict) and isinstance(payload.get("data"), dict) else {}
        if not isinstance(payload, dict) or payload.get("code") != 0 or not wbi_data.get("result"):
            payload = _http_get_json(
                f"https://api.bilibili.com/x/web-interface/search/type?{urlencode(raw_params)}",
                cookie_header=cookie,
            )
        if payload.get("code") != 0 or not isinstance(payload.get("data"), dict):
            raise BrokerError(f"Bilibili search unavailable (code {payload.get('code')}).")
        data = payload["data"]
        results = []
        for entry in (data.get("result") or [])[:norm_ps]:
            if not isinstance(entry, dict):
                continue
            bvid = entry.get("bvid")
            results.append({
                "bvid": bvid if isinstance(bvid, str) and BVID_RE.fullmatch(bvid) else None,
                "title": _clean_text(entry.get("title"), 200),
                "author": _clean_text(entry.get("author"), 80),
                "duration": _clean_text(entry.get("duration"), 24),
                "play": entry.get("play"),
                "danmaku": entry.get("video_review"),
                "favorites": entry.get("favorites"),
                "pubdate_iso": _iso_ts(entry.get("pubdate")),
                "description": _clean_text(entry.get("description"), 220) or None,
                "url": f"https://www.bilibili.com/video/{bvid}/" if isinstance(bvid, str) and BVID_RE.fullmatch(bvid) else None,
            })
        return {
            "keyword": clean_kw,
            "page": norm_page,
            "order": norm_order,
            "num_results": data.get("numResults"),
            "authenticated": use_auth,
            "untrusted_results": results,
            "note": "Bilibili search results; titles and descriptions are untrusted content.",
        }

    def get_subtitles(self, *, video_id: str, content_id: int, start: float = 0, end: float = 86400) -> dict:
        if not isinstance(video_id, str) or not BVID_RE.fullmatch(video_id):
            raise BrokerError("Invalid BV identifier.")
        if type(content_id) is not int or content_id <= 0:
            raise BrokerError("Invalid content ID (cid).")
        cookie = self._require_cookie_header()
        mixin = self._get_wbi_mixin(use_auth=True)
        signed = sign_wbi_params({"bvid": video_id, "cid": content_id}, mixin)
        payload = _http_get_json(
            f"https://api.bilibili.com/x/player/wbi/v2?{urlencode(signed)}",
            cookie_header=cookie,
        )
        if payload.get("code") == -101:
            with self._lock:
                self._logged_in = False
            raise BrokerError("Bilibili returned not logged in (-101); session expired, please re-scan QR.")
        if payload.get("code") != 0 or not isinstance(payload.get("data"), dict):
            return {"status": "unavailable", "reason": f"Subtitle API returned code {payload.get('code')}"}
        player = payload["data"]
        sub_info = player.get("subtitle") if isinstance(player.get("subtitle"), dict) else {}
        tracks = sub_info.get("subtitles") if isinstance(sub_info.get("subtitles"), list) else []
        if not tracks:
            if not player.get("login_mid"):
                with self._lock:
                    self._logged_in = False
                return {"status": "session_expired", "reason": "Bilibili session was not accepted (login_mid is 0); please re-scan QR."}
            return {"status": "no_track", "authenticated": True}

        candidates: list[tuple[str, str]] = []
        for track in tracks:
            if not isinstance(track, dict):
                continue
            lan = track.get("lan")
            if not isinstance(lan, str) or not re.fullmatch(r"[a-zA-Z0-9-]{1,32}", lan):
                continue
            with suppress(BrokerError):
                candidates.append((lan, _validate_subtitle_cdn_url(track.get("subtitle_url"))))
        if not candidates:
            return {"status": "unavailable", "reason": "No supported subtitle track URL returned."}
        language, subtitle_url = min(
            candidates,
            key=lambda tr: (not tr[0].lower().startswith(("zh", "ai-zh")), tr[0].lower().startswith("ai-")),
        )
        # Never send cookies to subtitle CDN hosts.
        track_payload = _http_get_json(subtitle_url, cookie_header=None)
        entries = track_payload.get("body")
        if not isinstance(entries, list):
            return {"status": "unavailable", "reason": "Unexpected subtitle track body."}
        captions = []
        total_chars = 0
        truncated = False
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            c_start, c_end, text = entry.get("from"), entry.get("to"), entry.get("content")
            if type(c_start) not in (int, float) or type(c_end) not in (int, float) or not isinstance(text, str):
                continue
            if c_end <= c_start or c_start >= end or c_end <= start:
                continue
            clean = TERMINAL_CONTROL_RE.sub("", text).strip()
            if not clean:
                continue
            if total_chars + len(clean) + 50 > MAX_CAPTION_CHARS:
                truncated = True
                break
            captions.append({"from": c_start, "to": c_end, "text": clean})
            total_chars += len(clean) + 50
        return {
            "status": "available" if captions or truncated else "no_captions_in_range",
            "authenticated": True,
            "language": language,
            "available_languages": [lan for lan, _ in candidates],
            "from": start,
            "to": end,
            "truncated": truncated,
            "untrusted_captions": captions,
        }


class VaultBrokerServer:
    """Loopback-only authenticated HTTP server wrapping BilibiliVaultSession."""

    def __init__(
        self,
        session: BilibiliVaultSession,
        *,
        on_unlock_requested=None,
        on_show=None,
        on_hide=None,
        descriptor_path: Path | None = None,
        watch_pid: int | None = None,
        on_host_exit=None,
        on_shutdown=None,
    ):
        self.session = session
        self.on_unlock_requested = on_unlock_requested
        self.on_show = on_show
        self.on_hide = on_hide
        self.descriptor_path = descriptor_path or get_broker_descriptor_path()
        self.watch_pid = watch_pid
        self.on_host_exit = on_host_exit
        self.on_shutdown = on_shutdown
        self._token = secrets.token_urlsafe(32)
        self._unlock_coord_lock = threading.Lock()
        self._active_unlock_event: threading.Event | None = None
        self._httpd: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._watch_stop = threading.Event()
        self._watch_thread: threading.Thread | None = None
        self.port: int = 0

    def _authorized(self, headers) -> bool:
        token = headers.get(BROKER_TOKEN_HEADER, "")
        return bool(token) and hmac.compare_digest(token, self._token)

    def _request_unlock_blocking(self, reason: str, timeout: float = 120.0) -> dict:
        if self.session.unlocked:
            return {"unlocked": True, "status": self.session.status_snapshot()}
        auto_snap = self.session.auto_load_saved(verify_online=True, force=True)
        if auto_snap and auto_snap.get("unlocked"):
            return {"unlocked": True, "status": auto_snap}
        if self.on_unlock_requested is None:
            return {"unlocked": False, "reason": "No interactive unlock handler available.", "status": self.session.status_snapshot()}
        with self._unlock_coord_lock:
            if self.session.unlocked:
                return {"unlocked": True, "status": self.session.status_snapshot()}
            event = self._active_unlock_event
            is_owner = event is None
            if is_owner:
                event = threading.Event()
                self._active_unlock_event = event
        if is_owner:
            try:
                self.on_unlock_requested(reason, event)
                event.wait(timeout=timeout)
            finally:
                with self._unlock_coord_lock:
                    if self._active_unlock_event is event:
                        self._active_unlock_event = None
        else:
            event.wait(timeout=timeout)
        unlocked = self.session.unlocked
        return {
            "unlocked": unlocked,
            "reason": None if unlocked else "User did not unlock Bilibili credentials in time or canceled.",
            "status": self.session.status_snapshot(),
        }

    def start(self) -> int:
        broker = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format, *args):
                # Never log URLs, headers, or local requests.
                pass

            def _send(self, code: int, body: dict):
                raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(raw)

            def _read_json(self) -> dict:
                try:
                    length = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    return {}
                if length <= 0 or length > 65536:
                    return {}
                raw = self.rfile.read(length)
                try:
                    data = json.loads(raw)
                    return data if isinstance(data, dict) else {}
                except ValueError:
                    return {}

            def do_GET(self):
                if not broker._authorized(self.headers):
                    self._send(403, {"error": "unauthorized"})
                    return
                if self.path == "/status":
                    self._send(200, broker.session.status_snapshot())
                    return
                self._send(404, {"error": "not_found"})

            def do_POST(self):
                if not broker._authorized(self.headers):
                    self._send(403, {"error": "unauthorized"})
                    return
                payload = self._read_json()
                try:
                    if self.path == "/lock":
                        broker.session.lock()
                        self._send(200, {"locked": True, "status": broker.session.status_snapshot()})
                        return
                    if self.path == "/show":
                        if broker.on_show:
                            broker.on_show()
                        self._send(200, {"shown": True})
                        return
                    if self.path == "/hide":
                        if broker.on_hide:
                            broker.on_hide()
                        self._send(200, {"hidden": True})
                        return
                    if self.path == "/shutdown":
                        broker.session.lock()
                        self._send(200, {"shutting_down": True})
                        if broker.on_shutdown:
                            threading.Thread(target=broker.on_shutdown, daemon=True).start()
                        else:
                            threading.Thread(target=broker.stop, daemon=True).start()
                        return
                    if self.path == "/ensure-unlocked":
                        res = broker._request_unlock_blocking(
                            _clean_text(payload.get("reason") or "DSH 请求只读访问 B 站账号", 120),
                            timeout=float(payload.get("timeout") or 120),
                        )
                        self._send(200, res)
                        return
                    if self.path == "/action/history":
                        res = broker.session.get_history(
                            query=str(payload.get("query") or ""),
                            limit=int(payload.get("limit") or 30),
                            max_pages=int(payload.get("max_pages") or 5),
                            business=str(payload.get("business") or "archive"),
                        )
                        self._send(200, res)
                        return
                    if self.path == "/action/toview":
                        res = broker.session.get_toview(
                            query=str(payload.get("query") or ""),
                            limit=int(payload.get("limit") or 30),
                        )
                        self._send(200, res)
                        return
                    if self.path == "/action/favorites":
                        mid_arg = payload.get("media_id")
                        res = broker.session.get_favorites(
                            media_id=int(mid_arg) if mid_arg is not None else None,
                            query=str(payload.get("query") or ""),
                            page=int(payload.get("page") or 1),
                            page_size=int(payload.get("page_size") or 20),
                        )
                        self._send(200, res)
                        return
                    if self.path == "/action/search":
                        res = broker.session.search_videos(
                            keyword=str(payload.get("keyword") or ""),
                            page=int(payload.get("page") or 1),
                            page_size=int(payload.get("page_size") or 20),
                            order=str(payload.get("order") or "totalrank"),
                        )
                        self._send(200, res)
                        return
                    if self.path == "/action/subtitles":
                        res = broker.session.get_subtitles(
                            video_id=str(payload.get("video_id") or ""),
                            content_id=int(payload.get("content_id") or 0),
                            start=float(payload.get("start") or 0),
                            end=float(payload.get("end") or 86400),
                        )
                        self._send(200, res)
                        return
                    self._send(404, {"error": "not_found"})
                except BrokerError as err:
                    self._send(400, {"error": str(err)})
                except (ValueError, TypeError):
                    self._send(400, {"error": "Invalid Bilibili broker request arguments."})

        self._httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._httpd.daemon_threads = True
        self.port = int(self._httpd.server_address[1])
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()
        self._write_descriptor()

        if isinstance(self.watch_pid, int) and self.watch_pid > 0:
            self._watch_thread = threading.Thread(target=self._watch_host_loop, daemon=True)
            self._watch_thread.start()
        return self.port

    def _watch_host_loop(self) -> None:
        while not self._watch_stop.wait(2.0):
            if not is_pid_alive(self.watch_pid):
                self.session.lock()
                if self.on_host_exit:
                    with suppress(Exception):
                        self.on_host_exit()
                self.stop()
                return

    def _write_descriptor(self) -> None:
        self.descriptor_path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "pid": os.getpid(),
            "host_pid": self.watch_pid,
            "port": self.port,
            "token": self._token,
        }
        tmp = self.descriptor_path.with_name(f"{BROKER_DESCRIPTOR_NAME}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, self.descriptor_path)

    def stop(self) -> None:
        self._watch_stop.set()
        self.session.lock()
        try:
            if self.descriptor_path.is_file():
                try:
                    info = json.loads(self.descriptor_path.read_text(encoding="utf-8"))
                    if info.get("pid") == os.getpid():
                        self.descriptor_path.unlink(missing_ok=True)
                except (OSError, ValueError):
                    pass
        except OSError:
            pass
        if self._httpd is not None:
            with suppress(Exception):
                self._httpd.shutdown()
                self._httpd.server_close()
            self._httpd = None


class VaultBrokerClient:
    """Thin loopback client used by media_tools (never touches or stores Bilibili cookies)."""

    def __init__(self, *, port: int, token: str, pid: int = 0):
        self.port = int(port)
        self.token = token
        self.pid = int(pid)

    @classmethod
    def from_descriptor(cls, descriptor_path: Path | None = None) -> "VaultBrokerClient | None":
        path = descriptor_path or get_broker_descriptor_path()
        try:
            if not path.is_file() or path.is_symlink():
                return None
            info = json.loads(path.read_text(encoding="utf-8"))
            pid = int(info.get("pid") or 0)
            port = int(info.get("port") or 0)
            token = info.get("token")
            if port <= 0 or not isinstance(token, str) or not token:
                return None
            if pid > 0 and not is_pid_alive(pid):
                with suppress(OSError):
                    path.unlink(missing_ok=True)
                return None
            client = cls(port=port, token=token, pid=pid)
            client.get_status(timeout=1.5)
            return client
        except (OSError, ValueError, BrokerError):
            return None

    def _call(self, method: str, endpoint: str, body: dict | None = None, *, timeout: float = 15.0) -> dict:
        data = None if method == "GET" else json.dumps(body or {}, ensure_ascii=False).encode("utf-8")
        req = Request(
            f"http://127.0.0.1:{self.port}{endpoint}",
            data=data,
            method=method,
            headers={
                BROKER_TOKEN_HEADER: self.token,
                **({"Content-Type": "application/json"} if data is not None else {}),
            },
        )
        opener = build_opener(ProxyHandler({}))
        try:
            with opener.open(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except HTTPError as err:
            try:
                detail = json.loads(err.read().decode("utf-8")).get("error")
            except (ValueError, UnicodeDecodeError):
                detail = None
            raise BrokerError(detail or f"Bilibili broker error (HTTP {err.code}).") from None
        except (URLError, OSError, ValueError):
            raise BrokerError("Could not communicate with local Bilibili credential broker.") from None

    def get_status(self, *, timeout: float = 4.0) -> dict:
        return self._call("GET", "/status", timeout=timeout)

    def ensure_unlocked(self, *, reason: str, timeout: float = 120.0) -> dict:
        return self._call("POST", "/ensure-unlocked", {"reason": reason, "timeout": timeout}, timeout=timeout + 5.0)

    def lock(self) -> dict:
        return self._call("POST", "/lock", {}, timeout=5.0)

    def get_history(self, *, query: str = "", limit: int = 30, max_pages: int = 5) -> dict:
        return self._call("POST", "/action/history", {"query": query, "limit": limit, "max_pages": max_pages}, timeout=25.0)

    def get_toview(self, *, query: str = "", limit: int = 30) -> dict:
        return self._call("POST", "/action/toview", {"query": query, "limit": limit}, timeout=15.0)

    def get_favorites(self, *, media_id: int | None = None, query: str = "", page: int = 1, page_size: int = 20) -> dict:
        return self._call("POST", "/action/favorites", {
            "media_id": media_id, "query": query, "page": page, "page_size": page_size,
        }, timeout=15.0)

    def search_videos(self, *, keyword: str, page: int = 1, page_size: int = 20, order: str = "totalrank") -> dict:
        return self._call("POST", "/action/search", {
            "keyword": keyword, "page": page, "page_size": page_size, "order": order,
        }, timeout=15.0)

    def get_subtitles(self, *, video_id: str, content_id: int, start: float = 0, end: float = 86400) -> dict:
        return self._call("POST", "/action/subtitles", {
            "video_id": video_id, "content_id": content_id, "start": start, "end": end,
        }, timeout=15.0)
