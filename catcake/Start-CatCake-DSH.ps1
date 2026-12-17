param([switch]$SearchBackendOnly)

$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot

function Test-LocalSearXng {
    $request = [System.Net.WebRequest]::CreateHttp('http://127.0.0.1:18754/config')
    $request.Proxy = $null
    $request.AllowAutoRedirect = $false
    $request.Timeout = 1500
    $request.ReadWriteTimeout = 1500
    try {
        $response = $request.GetResponse()
        try {
            if ($response.StatusCode -ne [System.Net.HttpStatusCode]::OK) { return $false }
            $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
            try {
                $configuration = $reader.ReadToEnd() | ConvertFrom-Json
                return ($configuration.instance_name -eq 'Local SearXNG' -and $null -ne $configuration.engines)
            } finally {
                $reader.Dispose()
            }
        } finally {
            $response.Dispose()
        }
    } catch {
        return $false
    }
}

function Start-LocalSearXngIfNeeded {
    $startupLock = New-Object System.Threading.Mutex($false, 'Local\CatCakeDSH-SearXNG-18754')
    $ownsLock = $false
    try {
        try { $ownsLock = $startupLock.WaitOne(12000) }
        catch [System.Threading.AbandonedMutexException] { $ownsLock = $true }
        if (-not $ownsLock) { return (Test-LocalSearXng) }
        if (Test-LocalSearXng) { return $true }

        $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
        if ($listeners | Where-Object Port -eq 18754) { return $false }
        $searchToolsDirectory = Join-Path $projectDirectory 'services\searxng'
        $searchPython = Join-Path $searchToolsDirectory '.searxng-venv\Scripts\python.exe'
        $searchStartupScript = Join-Path $searchToolsDirectory 'start-searxng.py'
        if (-not ((Test-Path -LiteralPath $searchPython -PathType Leaf) -and
                  (Test-Path -LiteralPath $searchStartupScript -PathType Leaf))) { return $false }

        $searchProcess = Start-Process -FilePath $searchPython -WorkingDirectory $searchToolsDirectory `
            -ArgumentList @('-X', 'utf8', '-u', ('"' + $searchStartupScript + '"')) -WindowStyle Hidden -PassThru
        $startupDeadline = [DateTime]::UtcNow.AddSeconds(10)
        try {
            do {
                if (Test-LocalSearXng) { return $true }
                if ($searchProcess.HasExited) { return $false }
                Start-Sleep -Milliseconds 400
            } while ([DateTime]::UtcNow -lt $startupDeadline)
            return $false
        } finally {
            $searchProcess.Dispose()
        }
    } finally {
        if ($ownsLock) { $startupLock.ReleaseMutex() }
        $startupLock.Dispose()
    }
}

try {
    $searchBackendReady = Start-LocalSearXngIfNeeded
} catch {
    $searchBackendReady = $false
}
if (-not $searchBackendReady) {
    $searchWarning = 'Local SearXNG is not ready on http://127.0.0.1:18754. Other search providers may still work.'
    if ($SearchBackendOnly) { throw $searchWarning }
    Write-Warning $searchWarning
} elseif ($SearchBackendOnly) {
    Write-Output 'Local SearXNG is ready on http://127.0.0.1:18754.'
}
if ($SearchBackendOnly) { return }

$desktopDirectory = Join-Path $PSScriptRoot 'desktop'
$electronExecutable = Join-Path $desktopDirectory 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path -LiteralPath $electronExecutable)) {
    throw 'Electron is missing. Run npm ci in the desktop directory first.'
}
$startInformation = New-Object System.Diagnostics.ProcessStartInfo
$startInformation.FileName = $electronExecutable
$startInformation.Arguments = '"' + $desktopDirectory + '" --chat --manage-model'
$startInformation.WorkingDirectory = $desktopDirectory
$startInformation.UseShellExecute = $false
$startInformation.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE')
# The desktop prefers the locked project runtime. Only resolve PATH for a missing optional package.
$projectNode = Join-Path $projectDirectory 'runtime\qwen4-agent-harness\node_modules\node-win-x64\bin\node.exe'
if (-not $env:DSH_DESKTOP_NODE -and -not (Test-Path -LiteralPath $projectNode -PathType Leaf)) {
    $startInformation.EnvironmentVariables['DSH_DESKTOP_NODE'] = (Get-Command node.exe -ErrorAction Stop).Source
}
$noProxyHosts = @($env:NO_PROXY -split ',' | ForEach-Object { $_.Trim() -replace '^\[([0-9a-fA-F:.]+)\](?::\d+)?$', '$1' } | Where-Object { $_ }) + @('127.0.0.1', 'localhost', '::1')
$startInformation.EnvironmentVariables['NO_PROXY'] = ($noProxyHosts | Select-Object -Unique) -join ','
$startInformation.EnvironmentVariables['no_proxy'] = $startInformation.EnvironmentVariables['NO_PROXY']
if (-not $env:HTTPS_PROXY -and -not $env:HTTP_PROXY -and -not $env:https_proxy -and -not $env:http_proxy) {
    try {
        $ieProxy = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
        if ($ieProxy -and $ieProxy.ProxyEnable -eq 1 -and -not [string]::IsNullOrWhiteSpace($ieProxy.ProxyServer)) {
            $rawProxy = $ieProxy.ProxyServer.Trim()
            if ($rawProxy -notmatch '=') {
                $proxyUri = if ($rawProxy -match '^[a-z]+://') { $rawProxy } else { "http://$rawProxy" }
                $startInformation.EnvironmentVariables['HTTP_PROXY'] = $proxyUri
                $startInformation.EnvironmentVariables['HTTPS_PROXY'] = $proxyUri
                $startInformation.EnvironmentVariables['NODE_USE_ENV_PROXY'] = '1'
            }
        }
    } catch { }
} elseif ($env:HTTPS_PROXY -or $env:HTTP_PROXY) {
    $startInformation.EnvironmentVariables['NODE_USE_ENV_PROXY'] = '1'
}
$desktopProcess = [System.Diagnostics.Process]::Start($startInformation)
Write-Output "CatCake DSH launch requested. PID: $($desktopProcess.Id)"
