param([Parameter(Mandatory)][string]$Executable, [switch]$MeasureIdle)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ToberuneSmokeWindow {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, UIntPtr w, IntPtr l);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll", SetLastError=true)] private static extern uint SendInput(uint count, [In] Input[] keys, int size);

    // INPUT's union is sized for MOUSEINPUT even when sending KEYBDINPUT.
    [StructLayout(LayoutKind.Sequential)] private struct Mouse {
        public int x, y; public uint data, flags, time; public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Sequential)] private struct Keyboard {
        public ushort key, scan; public uint flags, time; public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Explicit)] private struct Payload {
        [FieldOffset(0)] public Mouse mouse;
        [FieldOffset(0)] public Keyboard keyboard;
    }
    [StructLayout(LayoutKind.Sequential)] private struct Input { public uint type; public Payload payload; }

    public static bool IsOwnedForeground(IntPtr window, uint pid) {
        uint owner;
        return window != IntPtr.Zero && GetWindowThreadProcessId(window, out owner) != 0 &&
            owner == pid && IsWindowVisible(window) && GetForegroundWindow() == window;
    }

    public static void ActivateOwned(IntPtr window, uint pid) {
        uint owner;
        if (window != IntPtr.Zero && GetWindowThreadProcessId(window, out owner) != 0 &&
            owner == pid && IsWindowVisible(window)) SetForegroundWindow(window);
    }

    private static Input Key(ushort key, bool release) {
        return new Input { type = 1, payload = new Payload {
            keyboard = new Keyboard { key = key, flags = release ? 2u : 0u }
        }};
    }

    public static void SendChecked(IntPtr window, uint pid, bool escape) {
        var keys = escape ? new[] { Key(0x1b, false), Key(0x1b, true) } :
            new[] { Key(0x11, false), Key(0x12, false), Key(0x20, false),
                    Key(0x20, true), Key(0x12, true), Key(0x11, true) };
        foreach (int key in new[] { 0x10, 0x11, 0x12, 0x5b, 0x5c, 0x20, 0x1b }) {
            if (GetAsyncKeyState(key) < 0) throw new InvalidOperationException("A test key is already held. Input cancelled.");
        }
        if (!IsOwnedForeground(window, pid)) throw new InvalidOperationException("The test-owned window lost focus. Input cancelled.");
        // One batch keeps modifier presses and releases together.
        uint count = SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(Input)));
        if (count != keys.Length) throw new InvalidOperationException("SendInput inserted " + count + "/" + keys.Length +
            " keyboard events (Win32 " + Marshal.GetLastWin32Error() + ").");
    }
}
'@

$exePath = (Resolve-Path -LiteralPath $Executable).Path
if (Get-Process -Name 'toberune' -ErrorAction SilentlyContinue) {
    throw 'Run the smoke test from a fresh Windows account with Toberune closed.'
}

function Wait-ForList($Process, $SinceLaunch) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $visibleMs = $null
    $byName = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::NameProperty, 'すべて')
    do {
        $Process.Refresh()
        if ($Process.HasExited) { throw "Toberune exited before its list opened ($($Process.ExitCode))." }
        $handle = $Process.MainWindowHandle
        if ($handle -ne [IntPtr]::Zero -and [ToberuneSmokeWindow]::IsWindowVisible($handle)) {
            if ($null -eq $visibleMs) { $visibleMs = $SinceLaunch.ElapsedMilliseconds }
            try {
                $window = [Windows.Automation.AutomationElement]::FromHandle($handle)
                $heading = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $byName)
                if ($heading) { return @{ handle = $handle; visibleMs = $visibleMs; listMs = $SinceLaunch.ElapsedMilliseconds } }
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
        hostWorkingSetMiB = [math]::Round(($last | Where-Object Id -eq $App.Id).WorkingSet64 / 1MB, 1)
        processes = $last.Count
        webview2 = @($last | Where-Object ProcessName -eq msedgewebview2).Count
        privateMiB = [math]::Round(($last | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB, 1)
        workingSetMiB = [math]::Round(($last | Measure-Object WorkingSet64 -Sum).Sum / 1MB, 1)
        cpuPercentOneCore = [math]::Round(100 * $seconds / $watch.Elapsed.TotalSeconds, 2)
    } | ConvertTo-Json -Compress
}

function Test-GlobalQuickSearch($App, [IntPtr]$MainWindow) {
    # SendInput uses the interactive desktop. Run this part only on an isolated hosted Windows runner.
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
        Write-Output 'globalHotkey=skipped (requires a disposable GitHub-hosted Windows runner)'
        return
    }

    $focusTimer = [Diagnostics.Stopwatch]::StartNew()
    [ToberuneSmokeWindow]::ActivateOwned($MainWindow, $App.Id)
    while (-not [ToberuneSmokeWindow]::IsOwnedForeground($MainWindow, $App.Id)) {
        if ($App.HasExited) { throw 'The first instance exited before the global shortcut test.' }
        if ($focusTimer.Elapsed.TotalSeconds -ge 10) { throw 'Restored Toberune did not acquire the foreground within 10 seconds. No shortcut sent.' }
        Start-Sleep -Milliseconds 50
    }
    $shortcutWatch = [Diagnostics.Stopwatch]::StartNew()
    [ToberuneSmokeWindow]::SendChecked($MainWindow, $App.Id, $false)

    $title = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, '高速検索 — Toberune')
    $owner = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$App.Id)
    $ownedWindow = [Windows.Automation.AndCondition]::new($title, $owner)
    $fieldName = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'リンクを検索')
    $root = [Windows.Automation.AutomationElement]::RootElement
    $quickHandle = [IntPtr]::Zero
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($App.HasExited) { throw 'Toberune exited after Ctrl+Alt+Space.' }
        try {
            $quick = $root.FindFirst([Windows.Automation.TreeScope]::Children, $ownedWindow)
            if ($quick) {
                $field = $quick.FindFirst([Windows.Automation.TreeScope]::Descendants, $fieldName)
                if ($field -and $field.Current.IsEnabled -and -not $field.Current.IsOffscreen -and
                    $field.Current.ControlType -in @([Windows.Automation.ControlType]::Edit, [Windows.Automation.ControlType]::ComboBox)) {
                    $quickHandle = [IntPtr]$quick.Current.NativeWindowHandle
                    if ([ToberuneSmokeWindow]::IsOwnedForeground($quickHandle, $App.Id)) { break }
                }
            }
        } catch [Windows.Automation.ElementNotAvailableException] {}
        Start-Sleep -Milliseconds 50
    } while ($timer.Elapsed.TotalSeconds -lt 20)
    if (-not [ToberuneSmokeWindow]::IsOwnedForeground($quickHandle, $App.Id)) {
        throw 'Ctrl+Alt+Space did not expose a visible search input in the foreground Toberune quick window within 20 seconds. Esc was not sent.'
    }
    Write-Output "warmHotkeyToQuickInputMs=$($shortcutWatch.ElapsedMilliseconds)"
    [ToberuneSmokeWindow]::SendChecked($quickHandle, $App.Id, $true)
    $timer.Restart()
    while ([ToberuneSmokeWindow]::IsWindowVisible($quickHandle)) {
        if ($App.HasExited) { throw 'Esc terminated Toberune instead of dismissing quick search.' }
        if ($timer.Elapsed.TotalSeconds -ge 10) { throw 'The Toberune quick-search window remained visible 10 seconds after Esc.' }
        Start-Sleep -Milliseconds 50
    }
    if ($App.HasExited) { throw 'Toberune exited while closing quick search.' }
    Write-Output 'globalHotkey=Ctrl+Alt+Space quickSearchInput=visible escape=closed'
}

function Test-TrayReturn($app, $handle, $TraySeconds) {
    # Exercise the same native close event as the title bar.
    if (-not [ToberuneSmokeWindow]::PostMessage($handle, 0x0010, [UIntPtr]::Zero, [IntPtr]::Zero)) {
        throw 'Could not post WM_CLOSE.'
    }
    $hideTimer = [Diagnostics.Stopwatch]::StartNew()
    while ([ToberuneSmokeWindow]::IsWindowVisible($handle) -and $hideTimer.Elapsed.TotalSeconds -lt 10) {
        Start-Sleep -Milliseconds 25
    }
    if ($app.HasExited -or [ToberuneSmokeWindow]::IsWindowVisible($handle)) { throw 'Default close-to-tray failed.' }
    Start-Sleep -Seconds $TraySeconds
    Measure-Resources $app "tray-${TraySeconds}s" | Out-Host
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $second = Start-Process -FilePath $exePath -PassThru
    try {
        $restored = Wait-ForList $app $watch
        Write-Host "secondInstanceToListMs=$($restored.listMs) restoredVisibleWindowMs=$($restored.visibleMs)"
        if (-not $second.WaitForExit(10000)) { throw 'The second instance stayed resident.' }
    } finally {
        if (-not $second.HasExited) { $second.Kill() }
        $second.Dispose()
    }
    return $restored.handle
}

$watch = [Diagnostics.Stopwatch]::StartNew()
$app = Start-Process -FilePath $exePath -PassThru
try {
    $opened = Wait-ForList $app $watch
    $handle = $opened.handle
    Write-Output "coldListMs=$($opened.listMs) firstVisibleWindowMs=$($opened.visibleMs) exeBytes=$((Get-Item -LiteralPath $exePath).Length)"
    Start-Sleep -Seconds 2
    Measure-Resources $app 'main'
    if ($MeasureIdle) {
        Start-Sleep -Seconds 18
        Measure-Resources $app 'main-idle'
    }
    $handle = Test-TrayReturn $app $handle 2
    if ($MeasureIdle) { $handle = Test-TrayReturn $app $handle 35 }
    Test-GlobalQuickSearch $app $handle
} finally {
    if (-not $app.HasExited) { $app.Kill() }
    $app.Dispose()
}
