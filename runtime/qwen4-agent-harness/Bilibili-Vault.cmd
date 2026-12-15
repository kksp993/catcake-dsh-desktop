@echo off
setlocal
if not exist "%~dp0.venv-work\Scripts\pythonw.exe" (
  echo Project Python GUI runtime is missing.
  pause
  exit /b 1
)
start "" "%~dp0.venv-work\Scripts\pythonw.exe" "%~dp0bilibili_login_gui.py"
