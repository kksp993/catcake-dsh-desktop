@echo off
node "%~dp0dsh-cli.mjs" %*
exit /b %errorlevel%
