"""Masked, local-only credential vault window; never renders decrypted secrets."""

from pathlib import Path
import queue
import threading
import time
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

from credential_vault import (
    MAX_NEW_PASSWORD_CHARACTERS, MIN_NEW_PASSWORD_CHARACTERS,
    VaultError, change_password, get_default_vault_path, save_new_vault,
    unlock_vault, validate_password,
)


class VaultWindow:
    def __init__(self, root: tk.Tk):
        self.root = root
        self.busy = False
        self.results = queue.Queue()
        self.controls = []
        root.title("Bilibili Credential Vault | AES-256-GCM")
        root.geometry("780x610")
        root.minsize(680, 610)
        root.protocol("WM_DELETE_WINDOW", self.close)
        frame = ttk.Frame(root, padding=24)
        frame.pack(fill="both", expand=True)
        frame.columnconfigure(1, weight=1)
        ttk.Label(frame, text="B \u7ad9\u6388\u6743\u52a0\u5bc6\u4fdd\u7ba1\u7bb1", font=("Microsoft YaHei", 17, "bold")).grid(
            row=0, column=0, columnspan=3, sticky="w", pady=(0, 10))
        ttk.Label(frame, text="AES-256-GCM / scrypt N=262144, r=8, p=1 / 256 MiB", foreground="#356b52").grid(
            row=1, column=0, columnspan=3, sticky="w", pady=(0, 18))
        self.path = tk.StringVar(value=str(get_default_vault_path()))
        self.credential = tk.StringVar()
        self.old_password = tk.StringVar()
        self.new_password = tk.StringVar()
        self.confirm_password = tk.StringVar()
        entries = [
            ("\u52a0\u5bc6\u6587\u4ef6", self.path, False),
            ("Cookie / \u6388\u6743\u6587\u672c", self.credential, True),
            ("\u5f53\u524d\u89e3\u9501\u53e3\u4ee4", self.old_password, True),
            (f"\u65b0\u53e3\u4ee4\uff08{MIN_NEW_PASSWORD_CHARACTERS}-{MAX_NEW_PASSWORD_CHARACTERS} \u4e2a\u5b57\u7b26\uff09", self.new_password, True),
            ("\u786e\u8ba4\u65b0\u53e3\u4ee4", self.confirm_password, True),
        ]
        for row_index, (label, variable, masked) in enumerate(entries, start=2):
            ttk.Label(frame, text=label).grid(row=row_index, column=0, sticky="w", padx=(0, 12), pady=9)
            entry = ttk.Entry(frame, textvariable=variable, show="*" if masked else "")
            entry.grid(row=row_index, column=1, columnspan=2, sticky="ew", pady=9)
            self.controls.append(entry)
        buttons = ttk.Frame(frame)
        buttons.grid(row=7, column=0, columnspan=3, sticky="ew", pady=16)
        for label, action in [
            ("\u9009\u62e9\u5df2\u6709\u6587\u4ef6", self.select_existing),
            ("\u9009\u62e9\u65b0\u4fdd\u5b58\u8def\u5f84", self.select_new),
            ("\u6e05\u7a7a\u654f\u611f\u8f93\u5165", self.clear_secrets),
        ]:
            button = ttk.Button(buttons, text=label, command=action)
            button.pack(side="left", padx=(0, 8))
            self.controls.append(button)
        operations = ttk.Frame(frame)
        operations.grid(row=8, column=0, columnspan=3, sticky="ew", pady=(0, 16))
        for label, operation in [
            ("\u52a0\u5bc6\u5e76\u4fdd\u5b58", "save"),
            ("\u89e3\u5bc6\u9a8c\u8bc1\uff08\u4e0d\u663e\u793a\u660e\u6587\uff09", "verify"),
            ("\u66f4\u6362\u53e3\u4ee4\u5e76\u53e6\u5b58", "rotate"),
        ]:
            button = ttk.Button(operations, text=label, command=lambda selected=operation: self.submit(selected))
            button.pack(side="left", padx=(0, 8))
            self.controls.append(button)
        self.status = tk.StringVar(value="\u5c31\u7eea\u3002\u53e3\u4ee4\u548c Cookie \u53ea\u5728\u672c\u673a\u7a97\u53e3\u8f93\u5165\u3002")
        ttk.Label(frame, textvariable=self.status, wraplength=700, foreground="#356b52").grid(
            row=9, column=0, columnspan=3, sticky="w", pady=12)
        notes = (
            "\u65b0\u5efa\uff1a\u586b\u6388\u6743\u6587\u672c + \u65b0\u53e3\u4ee4 + \u786e\u8ba4\u53e3\u4ee4\u3002\u9a8c\u8bc1\uff1a\u53ea\u586b\u5f53\u524d\u89e3\u9501\u53e3\u4ee4\u3002\n"
            "\u8bf7\u52ff\u91cd\u7528 B \u7ad9\u5bc6\u7801\u3002\u5fd8\u8bb0\u53e3\u4ee4\u540e\u65e0\u6cd5\u6062\u590d\u3002\n"
            "\u4e0d\u8986\u76d6\u65e7\u6587\u4ef6\uff0c\u4e0d\u5bfc\u51fa\u660e\u6587\uff0c\u4e0d\u8054\u7f51\uff0c\u4e0d\u8bfb\u53d6\u6d4f\u89c8\u5668\u3002\n"
            "\u9a8c\u8bc1\u53ea\u786e\u8ba4\u80fd\u89e3\u5bc6\uff0c\u4e0d\u4ee3\u8868 B \u7ad9\u6388\u6743\u6709\u6548\uff0c\u4e5f\u4e0d\u4f1a\u81ea\u52a8\u63a5\u5165 DSH\u3002\n"
            "\u7c98\u8d34\u540e\u7684\u526a\u8d34\u677f\u53ca\u5176\u5386\u53f2\u8bf7\u81ea\u884c\u6e05\u7406\uff1b\u5de5\u5177\u4e0d\u80fd\u9632\u5fa1\u672c\u673a\u6076\u610f\u8f6f\u4ef6\u3002"
        )
        ttk.Label(frame, text=notes, wraplength=700, justify="left", foreground="#666666").grid(
            row=10, column=0, columnspan=3, sticky="w", pady=10)

    def clear_secrets(self):
        for variable in (self.credential, self.old_password, self.new_password, self.confirm_password):
            variable.set("")

    def select_existing(self):
        selected = filedialog.askopenfilename(parent=self.root, filetypes=[("Encrypted vault", "*.json")])
        if selected:
            self.path.set(selected)

    def select_new(self):
        selected = filedialog.asksaveasfilename(parent=self.root, initialfile="bilibili.vault.json",
                                              defaultextension=".json", filetypes=[("Encrypted vault", "*.json")])
        if selected:
            self.path.set(selected)

    def submit(self, operation: str):
        if self.busy:
            return
        source = Path(self.path.get())
        new_password = self.new_password.get()
        try:
            if operation in {"save", "rotate"}:
                validate_password(new_password, creating=True)
                if new_password != self.confirm_password.get():
                    raise VaultError("New passwords do not match.")
            else:
                validate_password(self.old_password.get(), creating=False)
            destination = source
            if operation == "rotate":
                selected = filedialog.asksaveasfilename(parent=self.root, initialfile="bilibili-new.vault.json", defaultextension=".json")
                if not selected:
                    return
                destination = Path(selected)
        except VaultError as error:
            messagebox.showerror("Vault", str(error), parent=self.root)
            return
        credential = self.credential.get()
        old_password = self.old_password.get()
        self.clear_secrets()
        self.busy = True
        for control in self.controls:
            control.configure(state="disabled")
        self.status.set("\u6b63\u5728\u6267\u884c\u9ad8\u5f3a\u5ea6\u5bc6\u94a5\u6d3e\u751f\uff0c\u8bf7\u7a0d\u5019...")
        threading.Thread(target=self.run_operation, args=(operation, source, destination, credential, old_password, new_password),
                         daemon=False).start()
        self.root.after(100, self.poll_result)

    def run_operation(self, operation, source, destination, credential, old_password, new_password):
        started = time.monotonic()
        try:
            if operation == "save":
                save_new_vault(destination, credential, new_password)
            elif operation == "verify":
                unlocked = unlock_vault(source, old_password)
                del unlocked
            else:
                change_password(source, destination, old_password, new_password)
            self.results.put((True, operation, destination, time.monotonic() - started))
        except VaultError as error:
            self.results.put((False, str(error), None, 0))
        except Exception:
            # Do not emit raw exception details: third-party messages may contain input.
            self.results.put((False, "Operation failed. Check the file path, disk space and available memory. No plaintext was exported.", None, 0))

    def poll_result(self):
        try:
            success, detail, destination, elapsed = self.results.get_nowait()
        except queue.Empty:
            self.root.after(100, self.poll_result)
            return
        self.busy = False
        for control in self.controls:
            control.configure(state="normal")
        if success:
            if detail == "verify":
                text = "\u89e3\u5bc6\u9a8c\u8bc1\u6210\u529f\uff1b\u672a\u663e\u793a\u3001\u672a\u5bfc\u51fa\u660e\u6587\u3002"
            else:
                self.path.set(str(destination))
                text = "\u52a0\u5bc6\u6587\u4ef6\u5df2\u4fdd\u5b58\uff1b\u654f\u611f\u8f93\u5165\u5df2\u6e05\u7a7a\u3002"
            self.status.set(f"{text} {elapsed:.2f}s")
        else:
            self.status.set("\u64cd\u4f5c\u5931\u8d25\uff0c\u654f\u611f\u8f93\u5165\u5df2\u6e05\u7a7a\u3002")
            messagebox.showerror("Vault", detail, parent=self.root)

    def close(self):
        if self.busy:
            messagebox.showinfo("Vault", "Please wait for the current operation to finish before closing.", parent=self.root)
            return
        self.clear_secrets()
        self.root.destroy()


if __name__ == "__main__":
    window = tk.Tk()
    VaultWindow(window)
    window.mainloop()
