@echo off
setlocal
title ChatLab - QQ
if not defined LOCALAPPDATA exit /b 1
set "CHATLAB_DATA_DIR=%LOCALAPPDATA%\CatCake-ChatLab-QQ"
set "CHATLAB_CLI=%APPDATA%\npm\node_modules\chatlab-cli\bin\chatlab.mjs"
if not exist "%CHATLAB_CLI%" (
    echo Install ChatLab first: npm install --global chatlab-cli@0.37.9
    pause
    exit /b 1
)
echo Keep this window open while using ChatLab. Press Ctrl+C to stop.
node "%CHATLAB_CLI%" web --host 127.0.0.1
if errorlevel 1 pause
