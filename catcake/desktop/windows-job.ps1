param([Parameter(Mandatory = $true)][int]$OwnerProcessId)

$ErrorActionPreference = 'Stop'
try {
    $commandLine = $env:CATCAKE_JOB_COMMAND_LINE
    Remove-Item Env:CATCAKE_JOB_COMMAND_LINE
    if ([string]::IsNullOrEmpty($commandLine)) { throw 'Missing managed process command.' }
    Add-Type -Path (Join-Path $PSScriptRoot 'windows-job.cs')
    exit [CatCake.WindowsJob]::Run($OwnerProcessId, $commandLine)
} catch {
    [Console]::Error.WriteLine('Managed process failed: ' + $_.Exception.GetBaseException().Message)
    exit 1
}
