"""Scan once, then automatically save the local Bilibili plaintext session with no password."""

from pathlib import Path
import queue
import threading
import time
import tkinter as tk
from tkinter import ttk

from PIL import ImageTk
import qrcode

from bilibili_qr_login import create_login_code, poll_login_code
from bilibili_readonly import ReadOnlyError
from credential_vault import VaultError, get_default_session_path, save_plaintext_session


def choose_destination() -> Path:
    return get_default_session_path()


class LoginWindow:
    def __init__(self, root: tk.Tk, *, on_saved=None):
        self.root = root
        self.on_saved = on_saved
        self.events = queue.Queue()
        self.cancel = threading.Event()
        self.stage = "idle"
        self.credential = None
        self.qr_image = None
        root.title("Bilibili QR Login | 免密本机自动登录")
        root.geometry("540x540")
        root.resizable(False, False)
        root.protocol("WM_DELETE_WINDOW", self.close)
        frame = ttk.Frame(root, padding=24)
        frame.pack(fill="both", expand=True)
        frame.columnconfigure(0, weight=1)
        ttk.Label(frame, text="B \u7ad9\u626b\u7801\u767b\u5f55", font=("Microsoft YaHei", 19, "bold")).grid(row=0, pady=(0, 8))
        ttk.Label(frame, text="\u7528 B \u7ad9 App \u626b\u7801\u5e76\u5728\u624b\u673a\u4e0a\u786e\u8ba4\uff0c\u786e\u8ba4\u540e\u81ea\u52a8\u514d\u5bc6\u4fdd\u5b58\u3002").grid(row=1)
        self.image_label = ttk.Label(frame, anchor="center")
        self.image_label.grid(row=2, pady=16)
        self.status = tk.StringVar(master=root)
        ttk.Label(frame, textvariable=self.status, wraplength=480, justify="center", foreground="#356b52").grid(row=3, pady=8)
        self.action = ttk.Button(frame, text="\u91cd\u65b0\u751f\u6210\u4e8c\u7ef4\u7801", command=self.handle_action)
        self.action.grid(row=4, pady=14)
        ttk.Label(
            frame,
            text="\u4f1a\u8bdd\u4ee5\u660e\u6587\u4fdd\u5b58\u5728\u672c\u673a\uff0c\u4e0b\u6b21\u542f\u52a8\u81ea\u52a8\u4e0a\u53f7\uff0c\u65e0\u9700\u8f93\u5165\u5bc6\u7801\u3002\n"
                 "\u4ec5\u9650\u672c\u673a 127.0.0.1 \u73af\u56de\u53ea\u8bfb\u4f7f\u7528\uff0c\u4e0d\u5e7f\u64ad\uff0c\u4e0d\u628a Cookie \u53d1\u7ed9\u6a21\u578b\u3002",
            justify="center",
            foreground="#666666",
        ).grid(row=5, pady=8)
        self.start_login()
        root.after(100, self.poll_events)

    def start_login(self):
        if self.stage in {"loading", "waiting", "saving"}:
            return
        self.stage = "loading"
        self.credential = None
        self.image_label.configure(image="")
        self.qr_image = None
        self.action.configure(state="disabled", text="\u91cd\u65b0\u751f\u6210\u4e8c\u7ef4\u7801")
        self.status.set("\u6b63\u5728\u83b7\u53d6 B \u7ad9\u5b98\u65b9\u767b\u5f55\u4e8c\u7ef4\u7801...")
        threading.Thread(target=self.run_login, daemon=True).start()

    def run_login(self):
        try:
            login_code = create_login_code()
            image = qrcode.make(login_code.scan_url, box_size=5, border=4).get_image().convert("RGB")
            image.thumbnail((340, 340))
            if self.cancel.is_set():
                return
            self.events.put(("qr", image))
            deadline = time.monotonic() + 180
            while not self.cancel.wait(2):
                if time.monotonic() >= deadline:
                    raise VaultError("QR code expired. Please retry.")
                status, credential = poll_login_code(login_code)
                if self.cancel.is_set():
                    return
                if status == "confirmed":
                    self.events.put(("confirmed", credential))
                    return
                if status == "scanned":
                    self.events.put(("scanned", None))
        except (VaultError, ReadOnlyError):
            self.events.put(("error", "\u4e8c\u7ef4\u7801\u5df2\u8fc7\u671f\u6216\u8fde\u63a5\u5931\u8d25\uff0c\u8bf7\u70b9\u51fb\u6309\u94ae\u91cd\u8bd5\u3002"))
        except Exception:
            self.events.put(("error", "\u65e0\u6cd5\u5b8c\u6210\u626b\u7801\u767b\u5f55\uff0c\u8bf7\u91cd\u8bd5\u3002"))

    def handle_action(self):
        if self.stage == "confirmed":
            self.save_login()
        elif self.stage == "saved":
            self.close()
        else:
            self.start_login()

    def save_login(self):
        if self.stage != "confirmed" or not self.credential:
            return
        credential = self.credential
        self.credential = None
        self.stage = "saving"
        self.action.configure(state="disabled")
        self.status.set("\u6b63\u5728\u4fdd\u5b58\u672c\u673a\u660e\u6587\u767b\u5f55\u6001...")
        threading.Thread(target=self.run_save, args=(credential,), daemon=False).start()

    def run_save(self, credential):
        try:
            destination = choose_destination()
            save_plaintext_session(destination, credential, overwrite=True)
            if callable(self.on_saved):
                self.on_saved(destination, credential)
            self.events.put(("saved", destination))
        except Exception:
            self.events.put(("error", "\u4fdd\u5b58\u767b\u5f55\u6001\u5931\u8d25\uff0c\u8bf7\u68c0\u67e5\u78c1\u76d8\u540e\u91cd\u65b0\u626b\u7801\u3002"))
        finally:
            del credential

    def poll_events(self):
        try:
            while True:
                event, value = self.events.get_nowait()
                if event == "qr":
                    self.stage = "waiting"
                    self.qr_image = ImageTk.PhotoImage(value, master=self.root)
                    self.image_label.configure(image=self.qr_image)
                    self.status.set("\u8bf7\u7528 B \u7ad9 App \u626b\u7801\uff0c\u5e76\u5728\u624b\u673a\u4e0a\u786e\u8ba4\u767b\u5f55\u3002")
                elif event == "scanned":
                    self.status.set("\u5df2\u626b\u7801\uff0c\u8bf7\u5728\u624b\u673a\u4e0a\u786e\u8ba4\u767b\u5f55\u3002")
                elif event == "confirmed":
                    self.stage = "confirmed"
                    self.credential = value
                    self.image_label.configure(image="")
                    self.qr_image = None
                    self.save_login()
                elif event == "saved":
                    self.stage = "saved"
                    self.status.set(f"\u767b\u5f55\u6210\u529f\uff0c\u5df2\u514d\u5bc6\u4fdd\u5b58\u5230\u672c\u673a\uff08\u4e0b\u6b21\u542f\u52a8\u81ea\u52a8\u4e0a\u53f7\uff09\uff1a\n{value}")
                    self.action.configure(state="normal", text="\u5b8c\u6210\uff0c\u5173\u95ed")
                elif event == "error":
                    self.stage = "error"
                    self.credential = None
                    self.status.set(value)
                    self.image_label.configure(image="")
                    self.qr_image = None
                    self.action.configure(state="normal", text="\u91cd\u65b0\u751f\u6210\u4e8c\u7ef4\u7801")
        except queue.Empty:
            pass
        self.root.after(100, self.poll_events)

    def close(self):
        if self.stage == "saving":
            return
        self.cancel.set()
        self.credential = None
        self.root.destroy()


if __name__ == "__main__":
    window = tk.Tk()
    LoginWindow(window)
    window.mainloop()
