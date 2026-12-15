@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Engine.ps1" %*
exit /b %errorlevel%
