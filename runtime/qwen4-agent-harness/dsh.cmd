@echo off
setlocal
set "DSH_NODE=%~dp0node_modules\node-win-x64\bin\node.exe"
if not exist "%DSH_NODE%" set "DSH_NODE=node.exe"
"%DSH_NODE%" "%~dp0dsh-cli.mjs" %*
exit /b %errorlevel%
