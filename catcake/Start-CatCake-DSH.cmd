@echo off
powershell.exe -NoProfile -File "%~dp0Start-CatCake-DSH.ps1"
if errorlevel 1 pause
