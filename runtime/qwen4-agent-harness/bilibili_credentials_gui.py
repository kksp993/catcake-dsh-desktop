"""Local credential management opened by CatCake DSH; no secrets cross the process boundary."""

import argparse
from contextlib import suppress
import os
from pathlib import Path
import queue
import re
import sys
import threading
import tkinter as tk
from tkinter import ttk

from bilibili_login_gui import LoginWindow
from bilibili_vault_broker import BilibiliVaultSession, SESSION_FILE_RE, VaultBrokerServer
from credential_vault import (
    get_default_session_path, get_default_vault_path,
    load_plaintext_session, save_plaintext_session, unlock_vault,
)


SESSION_NAME = SESSION_FILE_RE
VAULT_NAME = re.compile(r"bilibili(?:-\d{8}-\d{6}-[0-9a-f]{8})?\.vault\.json")


def _resolve_credentials_dir() -> Path:
    default_dir = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "CatCakeCredentials"
    session_dir = get_default_session_path().parent
    vault_dir = get_default_vault_path().parent
    if session_dir != default_dir:
        return session_dir
    if vault_dir != default_dir:
        return vault_dir
    return session_dir


class CredentialManager:
    def __init__(self, root, *, start_broker=False, desktop_mode=False, hidden=False, watch_pid=None, unlock_reason=None):
        self.root = root
        self.scan_window = None
        self.login = None
        self.verifying = False
        self.close_pending = False
        self.stdin_closed = False
        self.force_exit = False
        self.desktop_mode = bool(desktop_mode)
        self.commands = queue.SimpleQueue()
        self.directory = _resolve_credentials_dir()
        self.vault_names = ()
        self.selected = tk.StringVar(master=root)
        self.password = tk.StringVar(master=root)
        self.password_label_text = tk.StringVar(master=root)
        self.summary = tk.StringVar(master=root)
        self.session_state_text = tk.StringVar(master=root)
        self.status = tk.StringVar(master=root)

        self.session = BilibiliVaultSession(credentials_dir=self.directory)
        self.broker_server = None
        self._unlock_waiters = []
        self._auto_hide_after_unlock = False

        root.title("B \u7ad9\u767b\u5f55\u51ed\u8bc1\uff08\u672c\u5730\u660e\u6587\u00b7\u514d\u5bc6\u81ea\u52a8\u4e0a\u53f7\uff09 | CatCake DSH")
        root.geometry("600x410")
        root.resizable(False, False)
        root.protocol("WM_DELETE_WINDOW", self.on_window_close_clicked)
        frame = ttk.Frame(root, padding=24)
        frame.pack(fill="both", expand=True)
        ttk.Label(frame, text="B \u7ad9\u767b\u5f55\u51ed\u8bc1", font=("Microsoft YaHei", 17, "bold")).pack(anchor="w")
        ttk.Label(frame, textvariable=self.summary).pack(anchor="w", pady=(8, 4))
        ttk.Label(frame, textvariable=self.session_state_text, foreground="#1d4ed8").pack(anchor="w", pady=(0, 6))
        self.vault_picker = ttk.Combobox(frame, textvariable=self.selected, state="readonly")
        self.vault_picker.pack(fill="x")
        self.vault_picker.bind("<<ComboboxSelected>>", self.clear_verification)
        ttk.Label(frame, textvariable=self.password_label_text).pack(anchor="w", pady=(12, 4))
        self.password_entry = ttk.Entry(frame, textvariable=self.password, show="*")
        self.password_entry.pack(fill="x")
        self.password_entry.bind("<Return>", lambda _event: self.verify_selected())
        buttons = ttk.Frame(frame)
        buttons.pack(fill="x", pady=(12, 8))
        self.scan_button = ttk.Button(buttons, text="\u626b\u7801\u767b\u5f55 / \u5237\u65b0\u51ed\u8bc1", command=self.open_scan)
        self.scan_button.pack(side="left")
        self.verify_button = ttk.Button(buttons, text="\u9a8c\u8bc1 / \u52a0\u8f7d", command=self.verify_selected)
        self.verify_button.pack(side="left", padx=8)
        self.lock_button = ttk.Button(buttons, text="\u6682\u505c\u672c\u4f1a\u8bdd", command=self.lock_session)
        self.lock_button.pack(side="left")
        ttk.Label(frame, textvariable=self.status, wraplength=540, foreground="#356b52").pack(anchor="w")
        ttk.Label(
            frame,
            text=(
                "\u626b\u7801\u540e\u4ee5\u660e\u6587 JSON \u4fdd\u5b58\u5728\u672c\u673a\uff0c\u542f\u52a8\u65f6\u81ea\u52a8\u52a0\u8f7d\uff0c\u65e0\u9700\u8f93\u5165\u5bc6\u7801/\u5bc6\u94a5\u3002\n"
                "\u4ec5\u9650\u672c\u673a 127.0.0.1 \u73af\u56de\u53ea\u8bfb\u4f7f\u7528\uff0c\u4e0d\u5bf9\u5916\u5e7f\u64ad\uff0c\u7edd\u4e0d\u628a Cookie \u53d1\u7ed9\u5927\u6a21\u578b\u6216\u6d4f\u89c8\u5668\u3002"
            ),
            foreground="#666666",
        ).pack(anchor="w", pady=(8, 0))

        if start_broker:
            self.broker_server = VaultBrokerServer(
                self.session,
                on_unlock_requested=lambda reason, event: self.commands.put(("prompt_unlock", (reason, event))),
                on_show=lambda: self.commands.put(("show", None)),
                on_hide=lambda: self.commands.put(("hide", None)),
                watch_pid=watch_pid,
                on_host_exit=lambda: self.commands.put(("force_close", None)),
                on_shutdown=lambda: self.commands.put(("force_close", None)),
            )
            with suppress(OSError):
                self.broker_server.start()

        self.refresh_vaults()
        autoloaded = self.session.auto_load_saved(verify_online=False)
        if autoloaded and autoloaded.get("unlocked"):
            self.status.set("\u5df2\u81ea\u52a8\u52a0\u8f7d\u672c\u5730\u660e\u6587\u4f1a\u8bdd\uff08\u65e0\u9700\u53e3\u4ee4\uff09\uff0c\u6b63\u5728\u6821\u9a8c\u5728\u7ebf\u72b6\u6001...")
            self.update_controls()
            self._start_online_verification_thread()
        elif unlock_reason:
            if self._selected_is_legacy_vault():
                self.status.set(f"DSH 请求只读使用 B 站登录态（{unlock_reason}）：请输入一次旧口令以解锁并转为明文保存。")
            else:
                self.status.set(f"DSH 请求只读使用 B 站登录态（{unlock_reason}）：请先点击「扫码登录」完成免密登录。")

        if hidden:
            self.hide_windows()
        elif unlock_reason and not self.session.unlocked:
            self.root.deiconify()
            self.root.lift()
            if self._selected_is_legacy_vault():
                self.password_entry.focus_set()

        root.after(100, self.process_commands)

    def _start_online_verification_thread(self):
        def _worker():
            self.session._refresh_nav(use_auth=True, raise_on_error=False)
            snap = self.session.status_snapshot()
            if snap.get("logged_in"):
                who = snap.get("uname_masked") or snap.get("mid_masked") or snap.get("active_vault") or "B 站账号"
                msg = f"\u5df2\u81ea\u52a8\u4e0a\u53f7\uff1a{who}\uff08\u672c\u5730\u660e\u6587\u4f1a\u8bdd\uff0c\u4ec5\u9650\u672c\u673a\u53ea\u8bfb\uff0c\u4e0d\u5e7f\u64ad\uff09\u3002"
            else:
                msg = "\u5df2\u52a0\u8f7d\u672c\u5730\u660e\u6587\u4f1a\u8bdd\uff0c\u4f46 B \u7ad9\u8fd4\u56de\u672a\u767b\u5f55\u6216\u7f51\u7edc\u5f02\u5e38\uff1b\u5982\u5df2\u8fc7\u671f\u8bf7\u91cd\u65b0\u626b\u7801\u3002"
            self.commands.put(("verified", (msg, bool(snap.get("unlocked")))))

        threading.Thread(target=_worker, daemon=True).start()

    def _selected_is_legacy_vault(self) -> bool:
        name = self.selected.get()
        return bool(name and VAULT_NAME.fullmatch(name))

    def _update_session_banner(self):
        snap = self.session.status_snapshot()
        if snap["unlocked"]:
            who = snap.get("uname_masked") or snap.get("mid_masked") or snap.get("active_vault") or "已加载"
            if snap["logged_in"]:
                self.session_state_text.set(f"\u5f53\u524d DSH \u767b\u5f55\u6001\uff1a\u5df2\u81ea\u52a8\u4e0a\u53f7\uff08{who}\uff0c\u672c\u5730 127.0.0.1 \u53ea\u8bfb\u4f9b DSH \u4f7f\u7528\uff09")
            else:
                self.session_state_text.set(f"\u5f53\u524d DSH \u767b\u5f55\u6001\uff1a\u5df2\u52a0\u8f7d\u672c\u5730\u4f1a\u8bdd\uff08{who}\uff0c\u8bf7\u786e\u8ba4\u7f51\u7edc\u6216\u767b\u5f55\u6709\u6548\u6027\uff09")
        elif snap.get("session_exists"):
            self.session_state_text.set("\u5f53\u524d DSH \u767b\u5f55\u6001\uff1a\u5df2\u6682\u505c\uff08\u70b9\u51fb\u300c\u9a8c\u8bc1 / \u52a0\u8f7d\u300d\u6216\u8c03\u7528\u5de5\u5177\u5c06\u81ea\u52a8\u91cd\u65b0\u52a0\u8f7d\uff09")
        elif snap.get("legacy_vault_count"):
            self.session_state_text.set("\u5f53\u524d DSH \u767b\u5f55\u6001\uff1a\u68c0\u6d4b\u5230\u65e7\u7248\u52a0\u5bc6\u51ed\u8bc1\uff08\u8f93\u5165\u4e00\u6b21\u65e7\u53e3\u4ee4\u53ef\u8f6c\u4e3a\u514d\u5bc6\u660e\u6587\uff0c\u6216\u76f4\u63a5\u91cd\u65b0\u626b\u7801\uff09")
        else:
            self.session_state_text.set("\u5f53\u524d DSH \u767b\u5f55\u6001\uff1a\u5c1a\u672a\u767b\u5f55\uff08\u8bf7\u70b9\u51fb\u300c\u626b\u7801\u767b\u5f55\u300d\uff0c\u626b\u7801\u540e\u514d\u5bc6\u81ea\u52a8\u4fdd\u5b58\uff09")

    def refresh_vaults(self):
        try:
            entries = [
                entry for entry in self.directory.iterdir()
                if not entry.is_symlink() and entry.is_file()
            ]
            sessions = sorted((
                entry.name for entry in entries if SESSION_NAME.fullmatch(entry.name)
            ), key=lambda name: (name == "bilibili.session.json", name), reverse=True)
            legacy_vaults = sorted((
                entry.name for entry in entries if VAULT_NAME.fullmatch(entry.name)
            ), key=lambda name: (name == "bilibili.vault.json", name), reverse=True)
            self.vault_names = tuple(sessions + legacy_vaults)
        except FileNotFoundError:
            self.vault_names = ()
        except OSError:
            self.vault_names = ()
            self.status.set("\u65e0\u6cd5\u8bfb\u53d6\u672c\u5730\u51ed\u8bc1\u76ee\u5f55\u3002")
        self.vault_picker.configure(values=self.vault_names)
        if not self.selected.get() or self.selected.get() not in self.vault_names:
            self.selected.set(self.vault_names[0] if self.vault_names else "")
        session_count = sum(1 for name in self.vault_names if SESSION_NAME.fullmatch(name))
        legacy_count = len(self.vault_names) - session_count
        if session_count:
            self.summary.set(
                f"\u5df2\u4fdd\u5b58 {session_count} \u4efd\u672c\u5730\u660e\u6587\u4f1a\u8bdd\uff08\u514d\u5bc6\u81ea\u52a8\u4e0a\u53f7\uff09"
                + (f"\uff0c\u53e6\u6709 {legacy_count} \u4efd\u65e7\u7248\u52a0\u5bc6\u51ed\u8bc1" if legacy_count else "")
            )
        elif legacy_count:
            self.summary.set(f"\u5df2\u68c0\u6d4b\u5230 {legacy_count} \u4efd\u65e7\u7248\u52a0\u5bc6\u51ed\u8bc1\uff08\u53ef\u8f93\u5165\u4e00\u6b21\u65e7\u53e3\u4ee4\u8f6c\u4e3a\u660e\u6587\uff0c\u6216\u76f4\u63a5\u626b\u7801\uff09")
        else:
            self.summary.set("\u672a\u4fdd\u5b58\u767b\u5f55\u4f1a\u8bdd\uff0c\u8bf7\u70b9\u51fb\u300c\u626b\u7801\u767b\u5f55\u300d\uff08\u65e0\u9700\u5bc6\u7801\uff09\u3002")
        self.update_controls()

    def update_controls(self):
        can_verify = bool(self.vault_names) and not self.verifying and self.scan_window is None
        is_legacy = self._selected_is_legacy_vault()
        self.verify_button.configure(
            state="normal" if can_verify else "disabled",
            text="\u89e3\u9501\u5e76\u8f6c\u4e3a\u660e\u6587" if is_legacy else "\u9a8c\u8bc1 / \u52a0\u8f7d",
        )
        if is_legacy and can_verify:
            self.password_label_text.set("\u65e7\u7248\u52a0\u5bc6\u53e3\u4ee4\uff08\u8f93\u5165\u4e00\u6b21\u5373\u53ef\u8f6c\u4e3a\u514d\u5bc6\u660e\u6587\uff0c\u4e4b\u540e\u4e0d\u518d\u8be2\u95ee\uff09")
            self.password_entry.configure(state="normal")
        else:
            self.password_label_text.set("\u672c\u5730\u660e\u6587\u6a21\u5f0f\uff1a\u65e0\u9700\u53e3\u4ee4/\u5bc6\u94a5\uff0c\u542f\u52a8\u81ea\u52a8\u4e0a\u53f7")
            self.password_entry.configure(state="disabled")
        self.vault_picker.configure(state="readonly" if can_verify else "disabled")
        self.scan_button.configure(state="disabled" if self.verifying or self.scan_window else "normal")
        self.lock_button.configure(state="normal" if self.session.unlocked and not self.verifying else "disabled")
        self._update_session_banner()

    def clear_verification(self, _event=None):
        self.password.set("")
        self.status.set("")
        self.update_controls()

    def lock_session(self):
        if self.verifying:
            return
        self.session.lock()
        self.password.set("")
        self._release_unlock_waiters()
        self.status.set("\u5df2\u6682\u505c\uff1a\u5185\u5b58\u4e2d\u7684 B \u7ad9\u767b\u5f55\u6001\u5df2\u6e05\u9664\uff08\u4f1a\u8bdd\u6587\u4ef6\u4ecd\u4fdd\u7559\u5728\u672c\u673a\uff09\u3002")
        self.update_controls()

    def verify_selected(self):
        name = self.selected.get()
        if self.verifying or self.scan_window or name not in self.vault_names:
            return
        is_legacy = bool(VAULT_NAME.fullmatch(name))
        password = self.password.get() if is_legacy else ""
        if is_legacy and not password:
            self.status.set("\u8bf7\u8f93\u5165\u4e00\u6b21\u65e7\u7248\u89e3\u9501\u53e3\u4ee4\u4ee5\u8f6c\u4e3a\u514d\u5bc6\u660e\u6587\uff0c\u6216\u76f4\u63a5\u70b9\u51fb\u300c\u626b\u7801\u767b\u5f55\u300d\u3002")
            return
        self.password.set("")
        self.verifying = True
        self.update_controls()
        self.status.set("\u6b63\u5728\u89e3\u5bc6\u5e76\u8f6c\u4e3a\u660e\u6587..." if is_legacy else "\u6b63\u5728\u52a0\u8f7d\u5e76\u9a8c\u8bc1...")
        threading.Thread(target=self.verify_vault, args=(self.directory / name, password, is_legacy)).start()

    def verify_vault(self, source, password, is_legacy=False):
        unlocked = False
        migrated_name = None
        try:
            if source.is_symlink() or not source.is_file():
                raise OSError("Not a regular credential file")
            if is_legacy:
                secret_text = unlock_vault(source, password)
                migrated_path = self.directory / "bilibili.session.json"
                save_plaintext_session(migrated_path, secret_text, overwrite=True)
                migrated_name = migrated_path.name
                if self.broker_server is not None:
                    snap = self.session.unlock_from_secret_text(secret_text, migrated_path.name, verify_online=True)
                    unlocked = bool(snap.get("unlocked"))
                    if snap.get("logged_in"):
                        who = snap.get("uname_masked") or snap.get("mid_masked") or "B 站账号"
                        result = f"\u9a8c\u8bc1\u6210\u529f\uff1a\u5df2\u4e3a {who} \u8f6c\u4e3a\u672c\u5730\u660e\u6587\u4f1a\u8bdd\uff08{migrated_name}\uff09\uff0c\u4ee5\u540e\u81ea\u52a8\u4e0a\u53f7\u65e0\u9700\u53e3\u4ee4\u3002"
                    else:
                        result = f"\u5df2\u8f6c\u4e3a\u672c\u5730\u660e\u6587\u4f1a\u8bdd\uff08{migrated_name}\uff09\uff0c\u4f46 B \u7ad9\u8fd4\u56de\u672a\u767b\u5f55\u6216\u7f51\u7edc\u5f02\u5e38\uff1b\u82e5\u767b\u5f55\u6001\u5df2\u8fc7\u671f\u8bf7\u91cd\u65b0\u626b\u7801\u3002"
                else:
                    result = f"\u89e3\u5bc6\u9a8c\u8bc1\u6210\u529f\uff0c\u5df2\u8f6c\u4e3a\u672c\u5730\u660e\u6587\u4f1a\u8bdd\uff1a{migrated_name}"
                del secret_text
            else:
                if self.broker_server is not None:
                    snap = self.session.unlock_from_plaintext_file(source, verify_online=True)
                    unlocked = bool(snap.get("unlocked"))
                    if snap.get("logged_in"):
                        who = snap.get("uname_masked") or snap.get("mid_masked") or "B 站账号"
                        result = f"\u9a8c\u8bc1\u6210\u529f\uff1a\u5df2\u52a0\u8f7d {who} \u4f9b DSH \u672c\u5730\u53ea\u8bfb\u4f7f\u7528\uff0c\u672a\u5bf9\u5916\u5e7f\u64ad\u3002"
                    else:
                        result = "\u672c\u5730\u660e\u6587\u4f1a\u8bdd\u5df2\u52a0\u8f7d\uff0c\u4f46 B \u7ad9\u8fd4\u56de\u672a\u767b\u5f55\u6216\u7f51\u7edc\u5f02\u5e38\uff1b\u82e5\u767b\u5f55\u6001\u5df2\u8fc7\u671f\u8bf7\u91cd\u65b0\u626b\u7801\u3002"
                else:
                    load_plaintext_session(source)
                    result = "\u9a8c\u8bc1\u6210\u529f\uff1a\u672c\u5730\u660e\u6587\u4f1a\u8bdd\u683c\u5f0f\u6709\u6548\u3002"
        except Exception:
            result = "\u65e0\u6cd5\u89e3\u5bc6\uff1a\u53e3\u4ee4\u9519\u8bef\uff0c\u6216\u51ed\u8bc1\u6587\u4ef6\u4e0d\u53ef\u7528\u3002" if is_legacy else "\u65e0\u6cd5\u8bfb\u53d6\u672c\u5730\u660e\u6587\u4f1a\u8bdd\u6587\u4ef6\uff0c\u8bf7\u91cd\u65b0\u626b\u7801\u767b\u5f55\u3002"
        finally:
            del password
        self.commands.put(("verified", (result, unlocked, migrated_name)))

    def open_scan(self):
        if self.scan_window or self.verifying:
            return
        self.clear_verification()
        self.scan_window = tk.Toplevel(self.root)
        self.scan_window.transient(self.root)
        self.scan_window.bind("<Destroy>", self.scan_closed)
        def _on_qr_saved(dest, cred_text):
            if self.broker_server is not None:
                snap = self.session.unlock_from_secret_text(cred_text, dest.name, verify_online=True)
                unlocked = bool(snap.get("unlocked"))
                who = snap.get("uname_masked") or snap.get("mid_masked") or dest.name
                self.commands.put(("verified", (f"\u626b\u7801\u6210\u529f\uff1a\u5df2\u514d\u5bc6\u4fdd\u5b58\u5e76\u4e0a\u53f7 {who}", unlocked, dest.name)))
            else:
                self.commands.put(("refresh", dest.name))

        self.login = LoginWindow(
            self.scan_window,
            on_saved=_on_qr_saved,
        )
        self.update_controls()
        self.scan_window.lift()

    def scan_closed(self, event):
        if event.widget is self.scan_window:
            self.scan_window = self.login = None
            self.root.after_idle(self.refresh_vaults)

    def _release_unlock_waiters(self):
        while self._unlock_waiters:
            ev = self._unlock_waiters.pop(0)
            ev.set()

    def hide_windows(self):
        if self.scan_window:
            self.scan_window.withdraw()
        self.root.withdraw()
        self._auto_hide_after_unlock = False
        self._release_unlock_waiters()

    def show_windows(self):
        self.root.deiconify()
        window = self.scan_window or self.root
        window.deiconify()
        window.lift()
        window.focus_force()
        if window is self.root and self._selected_is_legacy_vault():
            self.password_entry.focus_set()

    def on_window_close_clicked(self):
        if self.verifying or (self.login and self.login.stage == "saving"):
            self.close_pending = True
            return
        self._release_unlock_waiters()
        if (
            not self.force_exit
            and not self.stdin_closed
            and self.broker_server is not None
            and self.session.unlocked
        ):
            self.hide_windows()
            return
        self.close()

    def close(self):
        if self.verifying or (self.login and self.login.stage == "saving"):
            self.close_pending = True
            return
        self._release_unlock_waiters()
        if self.login:
            self.login.close()
        if self.broker_server is not None:
            self.broker_server.stop()
        self.session.lock()
        self.password.set("")
        self.root.destroy()

    def read_desktop_commands(self):
        # Only Electron's fixed, non-secret UI commands use this pipe.
        try:
            # Avoid blocking Python's buffered stdin lock during interpreter shutdown.
            with os.fdopen(sys.stdin.fileno(), "rb", buffering=0, closefd=False) as commands:
                while line := commands.readline(32):
                    if line == b"show\n":
                        self.commands.put(("show", None))
                    elif line == b"scan\n":
                        self.commands.put(("scan", None))
                    elif line == b"reload-session\n":
                        self.commands.put(("reload-session", None))
                    elif line == b"hide\n":
                        self.commands.put(("hide", None))
        except (OSError, ValueError):
            pass
        finally:
            self.commands.put(("close", None))

    def process_commands(self):
        try:
            while True:
                command, detail = self.commands.get_nowait()
                if command == "verified":
                    if isinstance(detail, tuple) and len(detail) == 3:
                        msg, unlocked, migrated_name = detail
                    elif isinstance(detail, tuple):
                        msg, unlocked = detail
                        migrated_name = None
                    else:
                        msg, unlocked, migrated_name = detail, False, None
                    self.verifying = False
                    if migrated_name:
                        self.selected.set(migrated_name)
                    self.refresh_vaults()
                    self.status.set(msg)
                    if unlocked:
                        self._release_unlock_waiters()
                        if self._auto_hide_after_unlock:
                            self.hide_windows()
                elif command == "refresh":
                    if detail:
                        self.selected.set(detail)
                    self.refresh_vaults()
                elif command == "prompt_unlock":
                    reason, ev = detail
                    if self.session.unlocked or self.session.auto_load_saved(verify_online=True, force=True):
                        self.refresh_vaults()
                        ev.set()
                        continue
                    was_hidden = self.root.state() == "withdrawn"
                    if was_hidden or not self._unlock_waiters:
                        self._auto_hide_after_unlock = was_hidden
                    self._unlock_waiters.append(ev)
                    self.refresh_vaults()
                    if self._selected_is_legacy_vault():
                        self.status.set(f"DSH 请求只读使用（{reason}）：请输入一次旧口令解锁并转为明文保存，或点击「扫码登录」。")
                    else:
                        self.status.set(f"DSH 请求只读使用（{reason}）：请点击「扫码登录」完成免密登录。")
                    self.show_windows()
                elif command == "close":
                    self.stdin_closed = True
                    self.close_pending = True
                elif command == "force_close":
                    self.force_exit = True
                    self.close_pending = True
                elif command == "hide":
                    self.hide_windows()
                elif command == "reload-session":
                    self.session.lock()
                    self.refresh_vaults()
                    if self.session.auto_load_saved(verify_online=False, force=True):
                        self._start_online_verification_thread()
                    self.update_controls()
                elif command in {"show", "scan"}:
                    self._auto_hide_after_unlock = False
                    self.refresh_vaults()
                    self.show_windows()
                    if command == "scan":
                        self.open_scan()
        except queue.Empty:
            pass
        if self.close_pending and not self.verifying and not (self.login and self.login.stage == "saving"):
            self.close()
            return
        self.root.after(100, self.process_commands)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--desktop", action="store_true")
    parser.add_argument("--broker", action="store_true")
    parser.add_argument("--hidden", action="store_true")
    parser.add_argument("--watch-pid", type=int, default=0)
    parser.add_argument("--unlock-reason", default="")
    args, _unknown = parser.parse_known_args()

    root = tk.Tk()
    manager = CredentialManager(
        root,
        start_broker=bool(args.desktop or args.broker),
        desktop_mode=bool(args.desktop),
        hidden=bool(args.hidden),
        watch_pid=args.watch_pid if args.watch_pid > 0 else None,
        unlock_reason=args.unlock_reason or None,
    )
    if args.desktop:
        threading.Thread(target=manager.read_desktop_commands, daemon=True).start()
    root.mainloop()
