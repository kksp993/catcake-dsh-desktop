@echo off
setlocal
"%~dp0.venv-work\Scripts\python.exe" -I -B "%~dp0bilibili_readonly.py" %*
exit /b %errorlevel%
