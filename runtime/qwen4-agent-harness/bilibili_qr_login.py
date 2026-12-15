"""Official Bilibili QR login; captures allowlisted cookies for passwordless local session storage."""

from dataclasses import dataclass
from http.cookies import CookieError, SimpleCookie
import json
import re
from urllib.parse import urlencode, urlsplit

from bilibili_readonly import PASSPORT, QR_LOCATIONS, get_bilibili_data, request_json
from credential_vault import VaultError

COOKIE_NAMES = {"SESSDATA", "bili_jct", "DedeUserID", "DedeUserID__ckMd5", "sid", "buvid3", "buvid4"}
COOKIE_VALUE_PATTERN = re.compile(r"[A-Za-z0-9%._,~+\-=/]{1,4096}")
QR_KEY_PATTERN = re.compile(r"[A-Za-z0-9_-]{8,128}")


@dataclass(frozen=True, repr=False)
class LoginCode:
    scan_url: str
    poll_key: str


def create_login_code() -> LoginCode:
    payload, _headers = request_json(f"{PASSPORT}/generate")
    login = get_bilibili_data(payload)
    scan_url = login.get("url")
    poll_key = login.get("qrcode_key")
    if not isinstance(scan_url, str) or not isinstance(poll_key, str):
        raise VaultError("Bilibili did not issue a valid QR code. Please retry.")
    parsed_url = urlsplit(scan_url)
    if (parsed_url.scheme != "https" or (parsed_url.netloc, parsed_url.path) not in QR_LOCATIONS
            or parsed_url.fragment or not QR_KEY_PATTERN.fullmatch(poll_key)):
        raise VaultError("Refused an unexpected QR login destination.")
    return LoginCode(scan_url, poll_key)


def collect_login_credentials(headers) -> str:
    cookies = {}
    for cookie_header in headers.get_all("Set-Cookie", []):
        parsed_cookies = SimpleCookie()
        try:
            parsed_cookies.load(cookie_header)
        except CookieError:
            continue
        for cookie_name in COOKIE_NAMES:
            cookie = parsed_cookies.get(cookie_name)
            if cookie is None:
                continue
            domain = cookie["domain"].lower().lstrip(".")
            if domain and domain != "bilibili.com":
                continue
            if cookie["max-age"] == "0" or not COOKIE_VALUE_PATTERN.fullmatch(cookie.value):
                continue
            cookies[cookie_name] = cookie.value
    if "SESSDATA" not in cookies:
        raise VaultError("Login was confirmed but no usable session was returned. Please retry.")
    return json.dumps({"version": 1, "site": "bilibili", "cookies": cookies}, separators=(",", ":"))


def poll_login_code(login_code: LoginCode) -> tuple[str, str | None]:
    if not QR_KEY_PATTERN.fullmatch(login_code.poll_key):
        raise VaultError("Invalid QR login session.")
    query = urlencode({"qrcode_key": login_code.poll_key})
    payload, headers = request_json(f"{PASSPORT}/poll?{query}", timeout=5)
    status = get_bilibili_data(payload).get("code")
    if type(status) is not int:
        raise VaultError("Bilibili returned an invalid login status.")
    if status == 86101:
        return "waiting", None
    if status == 86090:
        return "scanned", None
    if status == 86038:
        raise VaultError("The QR code expired. Click QR Login to get a new one.")
    if status != 0:
        raise VaultError("Bilibili declined the login. Please retry.")
    return "confirmed", collect_login_credentials(headers)
