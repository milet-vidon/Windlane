#Requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$Exe = (Resolve-Path -LiteralPath $Exe).Path
$outDir = [IO.Directory]::CreateDirectory($OutputDirectory).FullName
$report = Join-Path $outDir 'smoke.txt'
"SHA256 $((Get-FileHash -LiteralPath $Exe -Algorithm SHA256).Hash)" | Set-Content $report
function Write-Evidence([string]$Text) {
    Add-Content -LiteralPath $report -Value $Text
    Write-Host $Text
}
function Wait-Check([string]$Label, [scriptblock]$Condition, [int]$Seconds = 6) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if (& $Condition) { Write-Evidence "PASS $Label"; return }
        Start-Sleep -Milliseconds 250
    } while ($timer.Elapsed.TotalSeconds -lt $Seconds)
    throw "Timed out waiting for $Label"
}

function Assert-GuiExecutable([string]$Path) {
    $bytes = [IO.File]::ReadAllBytes($Path)
    $pe = [BitConverter]::ToInt32($bytes, 0x3c)
    if ([BitConverter]::ToUInt32($bytes, $pe) -ne 0x4550 -or
        [BitConverter]::ToUInt16($bytes, $pe + 4) -ne 0x8664 -or
        [BitConverter]::ToUInt16($bytes, $pe + 24 + 68) -ne 2) {
        throw 'Expected a Windows x64 GUI executable'
    }
}
Assert-GuiExecutable $Exe
Write-Evidence 'PASS launcher PE x64 Windows GUI subsystem'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WindlaneWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int how);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect rect);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
}
'@

function Save-Window([IntPtr]$Handle) {
    # Capture only our test window, never the runner's desktop or an unrelated window.
    $rect = [WindlaneWindow+Rect]::new()
    if (-not [WindlaneWindow]::GetWindowRect($Handle, [ref]$rect)) { return $false }
    $image = [Drawing.Bitmap]::new(($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
    try {
        $graphics = [Drawing.Graphics]::FromImage($image)
        try {
            $dc = $graphics.GetHdc()
            try { $captured = [WindlaneWindow]::PrintWindow($Handle, $dc, 2) }
            finally { $graphics.ReleaseHdc($dc) }
        } finally { $graphics.Dispose() }
        if ($captured) {
            $image.Save((Join-Path $outDir 'window.png'), [Drawing.Imaging.ImageFormat]::Png)
        }
        return $captured
    } finally { $image.Dispose() }
}

$tempPath = Join-Path ([IO.Path]::GetTempPath()) ('windlane-smoke-' + [Guid]::NewGuid().ToString('N'))
$dir = [IO.Directory]::CreateDirectory($tempPath).FullName
$start = [Diagnostics.ProcessStartInfo]::new($Exe)
$start.UseShellExecute = $false
$start.WorkingDirectory = $dir
foreach ($key in @($start.Environment.Keys)) {
    if ($key -like 'PACE_*') { [void]$start.Environment.Remove($key) }
}
$start.Environment['USERPROFILE'] = $dir
$local = [IO.Directory]::CreateDirectory((Join-Path $dir 'LocalAppData')).FullName
$start.Environment['LOCALAPPDATA'] = $local
$start.Environment['PACE_FORGE_DATA_DIR'] = [IO.Directory]::CreateDirectory((Join-Path $dir 'data')).FullName
$start.Environment['WEBVIEW2_USER_DATA_FOLDER'] = Join-Path $dir 'webview'
$launcher = $app = $again = $null
try {
    $launcher = [Diagnostics.Process]::Start($start)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($launcher.HasExited) { throw "Early launcher exit code $($launcher.ExitCode)" }
        $found = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($launcher.Id) AND Name = 'windlane.exe'")
        if ($found.Count -gt 0) { break }
        Start-Sleep -Milliseconds 250
    } while ($timer.Elapsed.TotalSeconds -lt 10)
    if ($found.Count -ne 1) { throw 'Expected the launcher to start one windlane.exe child' }
    $app = [Diagnostics.Process]::GetProcessById($found[0].ProcessId)
    # Retain a handle so ExitCode remains available after the child exits.
    $null = $app.Handle
    $runtime = [IO.Path]::GetDirectoryName($app.MainModule.FileName)
    if ([IO.Path]::GetDirectoryName($runtime) -ne (Join-Path $local 'Windlane\runtime') -or
        -not (Test-Path -LiteralPath (Join-Path $runtime 'WebView2Loader.dll') -PathType Leaf)) {
        throw 'Expected the private extracted runtime and WebView2 loader'
    }
    Assert-GuiExecutable $app.MainModule.FileName
    Write-Evidence 'PASS local runtime, WebView2 loader and child PE x64 GUI subsystem'
    Wait-Check 'native Windlane window' {
        $app.Refresh()
        if ($app.HasExited) { throw "Early exit code $($app.ExitCode)" }
        $app.MainWindowTitle -like '逐风 Windlane*' -and [WindlaneWindow]::IsWindowVisible($app.MainWindowHandle)
    } 18
    $hwnd = $app.MainWindowHandle
    Wait-Check 'WebView2 child process' {
        Get-CimInstance Win32_Process -Filter "ParentProcessId = $($app.Id) AND Name = 'msedgewebview2.exe'"
    } 15
    $listeners = @(Get-NetTCPConnection -OwningProcess $app.Id -State Listen)
    if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1' -or
        $listeners[0].LocalPort -lt 1024 -or $listeners[0].LocalPort -eq 9999) {
        throw 'Expected one private loopback listener on a dynamic port'
    }
    $port = $listeners[0].LocalPort
    $origin = "http://127.0.0.1:$port"
    $health = Invoke-RestMethod "$origin/api/health" -NoProxy -MaximumRedirection 0 -TimeoutSec 3
    $expectedVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo($Exe).ProductVersion
    if (!$expectedVersion -or $health.data.product -ne 'windlane' -or $health.data.version -ne $expectedVersion) { throw 'Unexpected app identity' }
    $accounts = Invoke-WebRequest "$origin/api/accounts" -NoProxy -MaximumRedirection 0 -TimeoutSec 3 -SkipHttpErrorCheck
    if ($accounts.StatusCode -ne 401) { throw 'Expected 401 for unauthenticated account access' }
    Write-Evidence "PASS loopback-only health $expectedVersion and protected accounts (401)"

    Start-Sleep -Seconds 3
    try {
        if (Save-Window $hwnd) { Write-Evidence 'PrintWindow saved window.png' }
        else { Write-Evidence 'PrintWindow unavailable on this runner' }
    } catch { Write-Evidence 'Window capture unsupported on this runner' }
    [void][WindlaneWindow]::ShowWindowAsync($hwnd, 3)
    Wait-Check 'maximize' { [WindlaneWindow]::IsZoomed($hwnd) }
    [void][WindlaneWindow]::ShowWindowAsync($hwnd, 6)
    Wait-Check 'minimize' { [WindlaneWindow]::IsIconic($hwnd) }
    $again = [Diagnostics.Process]::Start($start)
    if (-not $again.WaitForExit(8000) -or $again.ExitCode -ne 0) { throw 'Second launch did not exit cleanly' }
    Wait-Check 'repeat launch restored original window' {
        $app.Refresh()
        $app.MainWindowHandle -eq $hwnd -and [WindlaneWindow]::IsWindowVisible($hwnd) -and
            -not [WindlaneWindow]::IsIconic($hwnd)
    }
    if (-not $app.CloseMainWindow() -or -not $app.WaitForExit(8000) -or $app.ExitCode -ne 0) {
        throw 'Closing the native window did not exit cleanly'
    }
    if (-not $launcher.WaitForExit(4000) -or $launcher.ExitCode -ne 0) {
        throw 'The original launcher did not exit cleanly with its child'
    }
    Write-Evidence 'PASS child and launcher exited with code 0'
    Wait-Check 'local service stopped' {
        -not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    }
    Write-Evidence 'PASS desktop smoke test'
} finally {
    foreach ($child in @($again, $app, $launcher)) {
        if ($null -ne $child) {
            if (-not $child.HasExited) { $child.Kill($true); [void]$child.WaitForExit(3000) }
            $child.Dispose()
        }
    }
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}
