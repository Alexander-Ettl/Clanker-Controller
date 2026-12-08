<#
  Reply-finished signal for the Clanker Controller: an optional Windows toast, then
  the same completion chime the Claude, Codex and Antigravity hooks play
  (claude-config-sync skill). Inputs arrive as environment variables so reply
  text is never spliced into this script: CHAT_TOAST_TITLE, CHAT_TOAST_BODY
  (no title, no toast), CHAT_TOAST_ICON (PNG shown with the name),
  CHAT_APP_NAME (Start menu name of the running IDE, the fallback sender),
  CHAT_SOUND (mp3 path).
#>
$ErrorActionPreference = 'SilentlyContinue'

if ($env:NO_CHIME -eq '1' -or $env:AI_CHAT_PANEL_COMPACT -eq '1') { exit 0 }

if ($env:CHAT_TOAST_TITLE) {
    try {
        # The toast names its sender by app ID. Registering our own under the user's classes gives it
        # the panel's name and icon (the documented route for apps without an installer package);
        # rewritten each time, so a moved icon path follows along.
        $appId = 'RavelBuilds.AIChatPanel'
        $key = "HKCU:\Software\Classes\AppUserModelId\$appId"
        try {
            New-Item -Path $key -Force -ErrorAction Stop | Out-Null
            New-ItemProperty -Path $key -Name DisplayName -Value 'Clanker Controller' -PropertyType String -Force -ErrorAction Stop | Out-Null
            if ($env:CHAT_TOAST_ICON -and (Test-Path -LiteralPath $env:CHAT_TOAST_ICON)) {
                New-ItemProperty -Path $key -Name IconUri -Value $env:CHAT_TOAST_ICON -PropertyType String -Force -ErrorAction Stop | Out-Null
            }
        } catch {
            # No registry access: send as the running IDE, else as PowerShell.
            $appId = (Get-StartApps | Where-Object { $_.Name -eq $env:CHAT_APP_NAME } | Select-Object -First 1).AppID
            if (-not $appId) { $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe' }
        }
        [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
        [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
        $title = [Security.SecurityElement]::Escape($env:CHAT_TOAST_TITLE)
        $body = [Security.SecurityElement]::Escape($env:CHAT_TOAST_BODY)
        # Silent: the chime below is the sound.
        $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
        $xml.LoadXml("<toast><visual><binding template=`"ToastGeneric`"><text>$title</text><text>$body</text></binding></visual><audio silent=`"true`"/></toast>")
        [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show((New-Object Windows.UI.Notifications.ToastNotification $xml))
    } catch { }
}

if ($env:CHAT_SOUND -and (Test-Path -LiteralPath $env:CHAT_SOUND)) {
    Add-Type -AssemblyName PresentationCore
    $player = New-Object System.Windows.Media.MediaPlayer
    if ($env:CHAT_SOUND_VOLUME) {
        try { $player.Volume = [Math]::Max(0.0, [Math]::Min(1.0, [double]$env:CHAT_SOUND_VOLUME)) } catch { }
    }
    $player.Open([Uri]$env:CHAT_SOUND)
    $player.Play()
    # Until the file has played to its end, not for a fixed time: opening it takes over a second (longer while an
    # agent is starting up), so a fixed wait cut the chime off halfway. The deadline only guards a file that never loads.
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($player.NaturalDuration.HasTimeSpan -and $player.Position -ge $player.NaturalDuration.TimeSpan) { break }
        Start-Sleep -Milliseconds 40
    }
    Start-Sleep -Milliseconds 100
    $player.Close()
}
