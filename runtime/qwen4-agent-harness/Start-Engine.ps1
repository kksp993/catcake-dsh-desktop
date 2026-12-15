# Compatibility entry point for Start-Qwen4.cmd and existing PowerShell shortcuts.
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot '..\engines\basalt\Start-Engine.ps1') @args
