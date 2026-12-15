using namespace System.Windows.Automation

# Only the desktop host supplies these opaque, session-bound row identifiers.
param([string]$SessionKey = '', [string]$RowKey = '', [switch]$OpenRow)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Get-Fingerprint([string]$Value) {
    $digest = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $digest.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Value))
        return [BitConverter]::ToString($bytes).Replace('-', '')
    } finally { $digest.Dispose() }
}

function Get-MainWindow {
    $owners = @(Get-Process -Name QQ -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
    if (!$owners.Count) { throw 'NO_WINDOW' }
    $windows = @([AutomationElement]::RootElement.FindAll('Children', [Condition]::TrueCondition) | Where-Object {
        $owners -contains $_.Current.ProcessId -and $_.Current.Name -ceq 'QQ' -and
        $_.Current.ClassName -eq 'Chrome_WidgetWin_1' -and !$_.Current.IsOffscreen
    })
    if (!$windows.Count) { throw 'NO_WINDOW' }
    if ($windows.Count -ne 1) { throw 'MULTIPLE_WINDOWS' }
    return $windows[0]
}

function Get-Directory($Window) {
    $controls = $Window.FindAll('Descendants', $groupCondition)
    $profiles = @($controls | Where-Object { $_.Current.ClassName -match '^user-profile-card\b' })
    if ($profiles.Count -ne 1) { throw 'NOT_READY' }
    $profile = $profiles[0].FindFirst('Descendants', $textCondition)
    if (!$profile -or !$profile.Current.Name) { throw 'NOT_READY' }
    $owner = Get-Process -Id $Window.Current.ProcessId
    if ($owner.ProcessName -ne 'QQ') { throw 'NO_WINDOW' }
    $session = Get-Fingerprint (@($owner.Id, $owner.StartTime.Ticks, $Window.Current.NativeWindowHandle,
        ($profiles[0].GetRuntimeId() -join ':'), $profile.Current.Name) -join '|')
    if ($SessionKey -and $session -cne $SessionKey) { throw 'CHANGED' }

    $rows = @($controls | Where-Object { $_.Current.ClassName -match '^recent-contact-item(?: |$)' })
    if (!$rows.Count) { throw 'NOT_READY' }
    # The first text is the row title. Never read the adjacent message preview or unread count.
    $entries = @(foreach ($row in $rows) {
        $content = $row.FindFirst('Children', $groupCondition)
        if (!$content -or $content.Current.ClassName -notmatch '^item__content\b') { continue }
        $title = $content.FindFirst('Descendants', $textCondition)
        if (!$title) { continue }
        $label = $title.Current.Name.Trim()
        if (!$label) { continue }
        $runtimeId = $row.GetRuntimeId() -join ':'
        if (!$runtimeId) { continue }
        [pscustomobject]@{
            key = Get-Fingerprint "$session|$runtimeId|$label"
            name = $label
            active = $row.Current.ClassName -match '\brecent-contact-item--selected\b'
            element = $row
        }
    })
    if (!$entries.Count) { throw 'NOT_READY' }
    return @{ session = $session; entries = $entries }
}

function Get-Target($Directory) {
    $matchesByKey = @($Directory.entries | Where-Object { $_.key -ceq $RowKey })
    if ($matchesByKey.Count -ne 1) { throw 'CHANGED' }
    $target = $matchesByKey[0]
    if (@($Directory.entries | Where-Object { $_.name -eq $target.name }).Count -ne 1) { throw 'AMBIGUOUS' }
    return $target
}

function Test-ActiveChat($Window, $Target) {
    if (!$Target.active) { return $false }
    $headers = @($Window.FindAll('Descendants', $headerCondition))
    return $headers.Count -eq 1 -and $headers[0].Current.Name.Trim() -ceq $Target.name
}

function Get-MessageBubbles($Window) {
    $areas = @($Window.FindAll('Descendants', $groupCondition) | Where-Object { $_.Current.ClassName -match '^chat-msg-area(?: |$)' })
    if ($areas.Count -ne 1) { return }
    $areas[0].FindAll('Descendants', $groupCondition) | Where-Object { $_.Current.ClassName -match '^msg-content-container(?: |$)' }
}

function Read-Selection($Window, $Directory) {
    $target = Get-Target $Directory
    $oldBubbles = @()
    if (!$target.active) {
        if (!$OpenRow) { throw 'CHANGED' }
        $oldBubbles = @(Get-MessageBubbles $Window | ForEach-Object { $_.GetRuntimeId() -join ':' })
        # Invoke exactly the chosen conversation, never a coordinate, key press or send control.
        $target.element.GetCurrentPattern([InvokePattern]::Pattern).Invoke()
    }
    for ($attempt = 0; $attempt -lt 12; $attempt++) {
        if ($attempt -or !$target.active) { Start-Sleep -Milliseconds 300 }
        $current = Get-Target (Get-Directory $Window)
        if (!(Test-ActiveChat $Window $current)) { continue }
        $bubbles = @(Get-MessageBubbles $Window)
        if (!$bubbles.Count) { continue }
        if (@($bubbles | Where-Object { $oldBubbles -contains ($_.GetRuntimeId() -join ':') }).Count) { continue }
        $messages = @(foreach ($bubble in ($bubbles | Select-Object -Last 30)) {
            # Direct text only. Do not traverse quoted messages, images, links or embeds.
            $parts = @($bubble.FindAll('Children', $textCondition) | ForEach-Object { $_.Current.Name })
            $body = ($parts -join '').Trim()
            if ($body) { $body.Substring(0, [Math]::Min(4000, $body.Length)) }
        })
        if (!(Test-ActiveChat $Window (Get-Target (Get-Directory $Window)))) { throw 'CHANGED' }
        if (!$messages.Count) { throw 'NO_TEXT' }
        return @{ session = $Directory.session; key = $RowKey; messages = $messages }
    }
    throw 'INACTIVE'
}

try {
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $groupCondition = [PropertyCondition]::new([AutomationElement]::ControlTypeProperty, [ControlType]::Group)
    $textCondition = [PropertyCondition]::new([AutomationElement]::ControlTypeProperty, [ControlType]::Text)
    $headerCondition = [PropertyCondition]::new([AutomationElement]::ClassNameProperty, 'chat-header__contact-name')
    $window = Get-MainWindow
    $directory = Get-Directory $window
    if (!$RowKey -and !$SessionKey) {
        $result = @{ session = $directory.session; entries = @($directory.entries | Select-Object key, name, active) }
    } elseif ($RowKey -and $SessionKey) {
        $result = Read-Selection $window $directory
    } else { throw 'CHANGED' }
    [Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress -Depth 5))
} catch {
    $reason = $_.Exception.Message
    if ($reason -notin 'NO_WINDOW','MULTIPLE_WINDOWS','CHANGED','AMBIGUOUS','NOT_READY','NO_TEXT','INACTIVE') { $reason = 'UNAVAILABLE' }
    [Console]::WriteLine((ConvertTo-Json -InputObject @{ error = $reason } -Compress))
}
