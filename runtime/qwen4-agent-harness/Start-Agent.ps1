param(
    [string]$Workspace = (Join-Path $PSScriptRoot "workspace"),
    [ValidateSet("off", "low", "high", "xhigh")]
    [string]$Thinking = "high",
    [switch]$EnableWriteAndShell,
    [switch]$ListModels
)

$ErrorActionPreference = "Stop"
$agentPath = Join-Path $PSScriptRoot "node_modules\.bin\pi.cmd"
if (-not (Test-Path $agentPath)) { throw "Run npm ci --ignore-scripts first." }
$previousAgentDirectory = $env:PI_CODING_AGENT_DIR
$agentArguments = @(
    "--provider", "qwen4-local", "--model", "qwen4-local", "--thinking", $Thinking,
    "--no-extensions", "--no-skills", "--no-prompt-templates"
)
if ($ListModels) {
    $agentArguments = @("--list-models", "qwen4-local", "--no-extensions", "--no-skills")
} else {
    if (-not (Test-Path $Workspace -PathType Container)) {
        throw "Workspace does not exist: $Workspace"
    }
    if ($EnableWriteAndShell) {
        Write-Warning "Pi has no per-command approval by default. This is NOT a sandbox; it can access your user files."
        $confirmation = Read-Host "Type ENABLE to allow file writes and PowerShell execution"
        if ($confirmation -ne "ENABLE") { throw "Tool access was not enabled." }
        $agentArguments += @("--tools", "read,grep,find,ls,write,edit,powershell")
    } else {
        $agentArguments += @("--tools", "read,grep,find,ls")
    }
    Invoke-RestMethod "http://127.0.0.1:18180/v1/models" -TimeoutSec 10 | Out-Null
}
try {
    $env:PI_CODING_AGENT_DIR = Join-Path $PSScriptRoot "pi-config"
    if ($ListModels) {
        & $agentPath @agentArguments
    } else {
        Push-Location $Workspace
        try { & $agentPath @agentArguments } finally { Pop-Location }
    }
    if ($LASTEXITCODE -ne 0) { throw "Pi exited with code $LASTEXITCODE" }
} finally {
    $env:PI_CODING_AGENT_DIR = $previousAgentDirectory
}
