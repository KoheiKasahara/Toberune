param([Parameter(Mandatory)][string]$Executable)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ToberuneSmokeWindow {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, UIntPtr w, IntPtr l);
}
'@

$exePath = (Resolve-Path -LiteralPath $Executable).Path
if (Get-Process -Name 'toberune' -ErrorAction SilentlyContinue) {
    throw 'Run the smoke test from a fresh Windows account with Toberune closed.'
}

function Wait-ForList($Process) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $byName = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::NameProperty, 'すべて')
    do {
        $Process.Refresh()
        if ($Process.HasExited) { throw "Toberune exited before its list opened ($($Process.ExitCode))." }
        $handle = $Process.MainWindowHandle
        if ($handle -ne [IntPtr]::Zero -and [ToberuneSmokeWindow]::IsWindowVisible($handle)) {
            try {
                $window = [Windows.Automation.AutomationElement]::FromHandle($handle)
                $heading = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $byName)
                if ($heading) { return $handle }
            } catch [Windows.Automation.ElementNotAvailableException] {}
        }
        Start-Sleep -Milliseconds 25
    } while ($timer.Elapsed.TotalSeconds -lt 45)
    throw 'Timed out waiting for the Japanese list in the Windows WebView2 accessibility tree.'
}

function Get-AppProcesses([int]$AppId) {
    $snapshot = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
    $ids = [Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add($AppId)
    do {
        $before = $ids.Count
        foreach ($entry in $snapshot) {
            if ($ids.Contains([int]$entry.ParentProcessId)) { [void]$ids.Add([int]$entry.ProcessId) }
        }
    } while ($before -ne $ids.Count)
    Get-Process -Id ([int[]]$ids) -ErrorAction SilentlyContinue
}

function Measure-Resources($App, $Label) {
    $priorCpu = @{}
    foreach ($entry in (Get-AppProcesses $App.Id)) { $priorCpu[$entry.Id] = $entry.CPU }
    $watch = [Diagnostics.Stopwatch]::StartNew()
    Start-Sleep -Seconds 2
    $last = @(Get-AppProcesses $App.Id)
    $seconds = 0.0
    foreach ($entry in $last) {
        if ($priorCpu.ContainsKey($entry.Id)) { $seconds += $entry.CPU - $priorCpu[$entry.Id] }
    }
    [pscustomobject]@{
        state = $Label
        processes = $last.Count
        webview2 = @($last | Where-Object ProcessName -eq msedgewebview2).Count
        privateMiB = [math]::Round(($last | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB, 1)
        workingSetMiB = [math]::Round(($last | Measure-Object WorkingSet64 -Sum).Sum / 1MB, 1)
        cpuPercentOneCore = [math]::Round(100 * $seconds / $watch.Elapsed.TotalSeconds, 2)
    } | ConvertTo-Json -Compress
}

$watch = [Diagnostics.Stopwatch]::StartNew()
$app = Start-Process -FilePath $exePath -PassThru
try {
    $handle = Wait-ForList $app
    Write-Output "coldListMs=$($watch.ElapsedMilliseconds) exeBytes=$((Get-Item -LiteralPath $exePath).Length)"
    Start-Sleep -Seconds 2
    Measure-Resources $app 'main'
    # Exercise the same native close event as the title bar.
    if (-not [ToberuneSmokeWindow]::PostMessage($handle, 0x0010, [UIntPtr]::Zero, [IntPtr]::Zero)) {
        throw 'Could not post WM_CLOSE.'
    }
    $hideTimer = [Diagnostics.Stopwatch]::StartNew()
    while ([ToberuneSmokeWindow]::IsWindowVisible($handle) -and $hideTimer.Elapsed.TotalSeconds -lt 10) {
        Start-Sleep -Milliseconds 25
    }
    if ($app.HasExited -or [ToberuneSmokeWindow]::IsWindowVisible($handle)) { throw 'Default close-to-tray failed.' }
    Start-Sleep -Seconds 2
    Measure-Resources $app 'tray'
    $watch.Restart()
    $second = Start-Process -FilePath $exePath -PassThru
    try {
        [void](Wait-ForList $app)
        Write-Output "secondInstanceToListMs=$($watch.ElapsedMilliseconds)"
        if (-not $second.WaitForExit(10000)) { throw 'The second instance stayed resident.' }
    } finally {
        if (-not $second.HasExited) { $second.Kill() }
        $second.Dispose()
    }
} finally {
    if (-not $app.HasExited) { $app.Kill() }
    $app.Dispose()
}
