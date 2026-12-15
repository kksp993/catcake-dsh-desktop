param(
    [ValidateSet("dflash2", "mtp", "off")]
    [string]$Drafter = "dflash2",
    [ValidateRange(16384, 262144)]
    [int]$ContextWindow,
    [ValidateRange(1, 65535)]
    [int]$Port,
    [string]$ConfigPath = (Join-Path $PSScriptRoot 'basalt-config.json'),
    [switch]$DesktopManagedIdle,
    [switch]$ResidentNgrams,
    [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"
$projectDirectory = $PSScriptRoot
$manifestPath = Join-Path $projectDirectory "runtime-install.json"
if (-not (Test-Path $manifestPath)) {
    throw "Runtime is not installed. Run setup_runtime.py first."
}
$manifest = Get-Content -Raw $manifestPath | ConvertFrom-Json
$enginePath = Join-Path $projectDirectory $manifest.executable
$pythonPath = Join-Path $projectDirectory $manifest.python
$ConfigPath = (Resolve-Path -LiteralPath $ConfigPath).Path
$config = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
$modelPath = $config.models[0].model
if (-not [System.IO.Path]::IsPathRooted($modelPath)) {
    $modelPath = Join-Path (Split-Path -Parent $ConfigPath) $modelPath
}
$engineArguments = @("serve", "--config", $ConfigPath, "--python", $pythonPath)
if ($PSBoundParameters.ContainsKey('ContextWindow')) {
    $engineArguments += @("--max-context", [string]$ContextWindow)
}
if ($PSBoundParameters.ContainsKey('Port')) {
    $engineArguments += @("--port", [string]$Port)
}
if ($DesktopManagedIdle) {
    $engineArguments += @("--idle-unload", "0")
}
if ($Drafter -eq "off") {
    $engineArguments += @("--spec", "0")
} else {
    $engineArguments += @("--drafter", $Drafter)
}
if ($ResidentNgrams) {
    $freeMemoryGiB = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB
    if ($freeMemoryGiB -lt 32) {
        throw "RAM-resident ngrams require 32 GiB free for this conservative preset. Close apps or omit -ResidentNgrams."
    }
    $engineArguments += @("--ple-io", "ram")
}
if ($CheckOnly) {
    Write-Host "Engine: $enginePath"
    Write-Host "Arguments: $($engineArguments -join ' ')"
    Write-Host "Model: $($config.models[0].alias) -> $modelPath"
    Write-Host "Model downloaded: $(Test-Path -LiteralPath $modelPath -PathType Leaf)"
    return
}
if (-not (Test-Path -LiteralPath $modelPath -PathType Leaf)) {
    throw "Model not downloaded: $modelPath"
}
$listenPort = if ($PSBoundParameters.ContainsKey('Port')) { $Port } else { $config.server.port }
$existingListener = Get-NetTCPConnection -State Listen -LocalPort $listenPort -ErrorAction SilentlyContinue
if ($existingListener) {
    throw "Port $listenPort is occupied; existing processes were not changed."
}
Push-Location $projectDirectory
try {
    & $enginePath @engineArguments
    if ($LASTEXITCODE -ne 0) { throw "Basalt exited with code $LASTEXITCODE" }
} finally {
    Pop-Location
}
