$ErrorActionPreference = 'Stop'
$installationDirectory = Join-Path $env:LOCALAPPDATA 'Programs\cat-pet-desktop'
$executables = @(Get-ChildItem -LiteralPath $installationDirectory -Filter '*.exe' -File |
    Where-Object { $_.Name -notlike 'Uninstall*' })
if ($executables.Count -ne 1) {
    throw 'Expected one CatCakes executable in the per-user installation directory.'
}

$executablePath = $executables[0].FullName
$existingProcesses = @(Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -eq $executablePath })
if ($existingProcesses.Count -gt 0) {
    Write-Output 'CatCakes is already running. Use its tray menu to show or configure it.'
    exit 0
}

$startInformation = New-Object System.Diagnostics.ProcessStartInfo
$startInformation.FileName = $executablePath
$startInformation.WorkingDirectory = $installationDirectory
$startInformation.UseShellExecute = $false
# Cursor can export this variable; Electron would otherwise run as Node without a window.
$startInformation.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE')
$petProcess = [System.Diagnostics.Process]::Start($startInformation)
Start-Sleep -Seconds 5
if ($petProcess.HasExited) {
    throw "CatCakes exited during startup with code $($petProcess.ExitCode)."
}
Write-Output "CatCakes started. PID: $($petProcess.Id). Use the pet's right-click menu to choose a cake."
