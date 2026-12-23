[CmdletBinding(DefaultParameterSetName = 'Tray')]
param(
  [Parameter(Mandatory = $true, ParameterSetName = 'Tray')]
  [ValidateRange(1, 65535)]
  [int]$Port,
  [Parameter(Mandatory = $true, ParameterSetName = 'Tray')]
  [Alias('Pid')]
  [ValidateRange(1, 2147483647)]
  [int]$AppPid,
  [Parameter(Mandatory = $true, ParameterSetName = 'Tray')]
  [ValidateNotNullOrEmpty()]
  [string]$StartTime,
  [Parameter(Mandatory = $true, ParameterSetName = 'Restore')]
  [switch]$RestoreOnly
)

$ErrorActionPreference = 'Stop'

if (-not ('AoNativeWindow' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class AoNativeWindow {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct NOTIFYICONIDENTIFIER {
    public uint cbSize;
    public IntPtr hWnd;
    public uint uID;
    public Guid guidItem;
  }
  [DllImport("kernel32.dll")]
  public static extern IntPtr GetConsoleWindow();
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint GetConsoleProcessList([Out] uint[] lpdwProcessList, uint dwProcessCount);
  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("shell32.dll")]
  public static extern int Shell_NotifyIconGetRect([In] ref NOTIFYICONIDENTIFIER identifier, [Out] out RECT iconLocation);
  public static uint[] GetConsoleProcessIds() {
    uint cap = 64;
    for (int attempt = 0; attempt < 4; attempt++) {
      uint[] buf = new uint[cap];
      uint count = GetConsoleProcessList(buf, cap);
      if (count == 0 || count > 65536) return null;
      if (count <= cap) {
        uint[] res = new uint[count];
        Array.Copy(buf, res, (int)count);
        return res;
      }
      cap = count + 16;
    }
    return null;
  }
  public static int CheckNotifyIconRect(IntPtr hWnd, uint uID) {
    if (hWnd == IntPtr.Zero) return unchecked((int)0x80070057);
    NOTIFYICONIDENTIFIER id = new NOTIFYICONIDENTIFIER();
    id.cbSize = (uint)Marshal.SizeOf(typeof(NOTIFYICONIDENTIFIER));
    id.hWnd = hWnd;
    id.uID = uID;
    id.guidItem = Guid.Empty;
    RECT rect;
    return Shell_NotifyIconGetRect(ref id, out rect);
  }
}
'@
}

function Get-AppConsoleHwnd {
  $hwnd = [AoNativeWindow]::GetConsoleWindow()
  if ($hwnd -ne [IntPtr]::Zero -and [AoNativeWindow]::IsWindow($hwnd)) {
    return $hwnd
  }
  return [IntPtr]::Zero
}

function Get-WindowClassName([IntPtr]$Hwnd) {
  $sb = New-Object System.Text.StringBuilder 256
  $len = [AoNativeWindow]::GetClassName($Hwnd, $sb, $sb.Capacity)
  if ($len -gt 0) { return $sb.ToString() }
  return ''
}

function Test-IsConPtyConsole([IntPtr]$Hwnd) {
  if (-not [string]::IsNullOrWhiteSpace($env:WT_SESSION)) { return $true }
  if ($Hwnd -eq [IntPtr]::Zero) { return $true }
  $cls = Get-WindowClassName $Hwnd
  if ($cls -eq 'PseudoConsoleWindow' -or $cls -ne 'ConsoleWindowClass') { return $true }
  return $false
}

if ($RestoreOnly) {
  try {
    $hwnd = [AoNativeWindow]::GetConsoleWindow()
    if ($hwnd -eq [IntPtr]::Zero) { exit 2 }
    $cls = Get-WindowClassName $hwnd
    if ($cls -ceq 'PseudoConsoleWindow') { exit 2 }
    if ($cls -cne 'ConsoleWindowClass') { exit 1 }
    [void][AoNativeWindow]::ShowWindow($hwnd, 5)
    if ([AoNativeWindow]::IsWindowVisible($hwnd)) {
      exit 0
    }
    Start-Sleep -Milliseconds 100
    if ([AoNativeWindow]::IsWindowVisible($hwnd)) {
      exit 0
    }
    exit 1
  } catch {
    exit 1
  }
}

try {
  $script:ExpectedStartUtc = [DateTimeOffset]::Parse(
    $StartTime,
    [Globalization.CultureInfo]::InvariantCulture,
    [Globalization.DateTimeStyles]::RoundtripKind
  ).UtcDateTime
} catch {
  exit 1
}

$script:QuitKey = $null
try {
  $line = [Console]::In.ReadLine()
  if (-not [string]::IsNullOrWhiteSpace($line)) {
    $script:QuitKey = $line.Trim()
  }
} catch {
  $script:QuitKey = $null
}
if ([string]::IsNullOrWhiteSpace($script:QuitKey)) { exit 1 }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$script:ObservedStartTicks = $null
$script:HiddenHwnd = [IntPtr]::Zero
$script:ConsoleDisabledLabel = $null
$script:SkipAutoHide = ($env:ORCHESTRA_SHOW_CONSOLE -eq '1')
$script:LabelTooltip = "AI Orchestra " + [char]0x2013 + " " + [char]0x0111 + "ang ch" + [char]0x1EA1 + "y"
$script:LabelOpen = "M" + [char]0x1EDF + " AO"
$script:LabelShow = "Hi" + [char]0x1EC7 + "n c" + [char]0x1EED + "a s" + [char]0x1ED5 + " nh" + [char]0x1EAD + "t k" + [char]0x00FD
$script:LabelHide = "" + [char]0x1EA8 + "n c" + [char]0x1EED + "a s" + [char]0x1ED5 + " nh" + [char]0x1EAD + "t k" + [char]0x00FD
$script:LabelUncontrollable = "C" + [char]0x1EED + "a s" + [char]0x1ED5 + " nh" + [char]0x1EAD + "t k" + [char]0x00FD + ": kh" + [char]0x00F4 + "ng " + [char]0x0111 + "i" + [char]0x1EC1 + "u khi" + [char]0x1EC3 + "n " + [char]0x0111 + [char]0x01B0 + [char]0x1EE3 + "c"
$script:LabelShared = "C" + [char]0x1EED + "a s" + [char]0x1ED5 + " nh" + [char]0x1EAD + "t k" + [char]0x00FD + ": d" + [char]0x00F9 + "ng chung, kh" + [char]0x00F4 + "ng " + [char]0x1EA9 + "n"
$script:LabelQuit = "Tho" + [char]0x00E1 + "t app"

function Get-VerifiedAppProcess {
  try {
    $proc = Get-Process -Id $AppPid -ErrorAction Stop
    $actualUtc = $proc.StartTime.ToUniversalTime()
    $diffSec = [Math]::Abs(($actualUtc - $script:ExpectedStartUtc).TotalSeconds)
    if ($diffSec -gt 5) { return $null }
    if ($null -ne $script:ObservedStartTicks -and $actualUtc.Ticks -ne $script:ObservedStartTicks) {
      return $null
    }
    return $proc
  } catch {
    return $null
  }
}

function Test-AppOwnsPort {
  if (-not (Get-VerifiedAppProcess)) { return $false }
  try {
    $owner = @(Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort $Port -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess })
    return ($owner -contains $AppPid)
  } catch {
    return $false
  }
}

function Write-TrayWarning([string]$Message) {
  try { [Console]::Error.WriteLine($Message) } catch { }
}

function Disable-ConsoleHide([string]$Label) {
  $script:ConsoleDisabledLabel = $Label
  if ($script:ToggleItem -and $script:HiddenHwnd -eq [IntPtr]::Zero) {
    $script:ToggleItem.Text = $Label
    $script:ToggleItem.Enabled = $false
  }
}

function Set-ConsoleUncontrollable([string]$Reason) {
  Disable-ConsoleHide $script:LabelUncontrollable
  Write-TrayWarning ("Khong dieu khien duoc cua so nhat ky ({0})." -f $Reason)
}

function Set-ConsoleShared([string]$Reason) {
  Disable-ConsoleHide $script:LabelShared
  Write-TrayWarning ("Cua so nhat ky dung chung, khong an ({0})." -f $Reason)
}

function Convert-WmiDateToUtc($Value) {
  if ($null -eq $Value) { return $null }
  if ($Value -is [DateTime]) { return $Value.ToUniversalTime() }
  $raw = [string]$Value
  if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
  try {
    return [System.Management.ManagementDateTimeConverter]::ToDateTime($raw).ToUniversalTime()
  } catch {
    return $null
  }
}

function Test-AppExclusiveConsole {
  $result = [PSCustomObject]@{ Exclusive = $false; Shared = $false; Reason = 'khong xac minh duoc tien trinh console' }
  $appProc = Get-VerifiedAppProcess
  if (-not $appProc) {
    $result.Reason = 'tien trinh app khong hop le'
    return $result
  }
  $appStartUtc = $appProc.StartTime.ToUniversalTime()

  $consolePids = [AoNativeWindow]::GetConsoleProcessIds()
  if ($consolePids -notcontains $AppPid -or $consolePids -notcontains $PID) {
    $result.Reason = 'GetConsoleProcessList khong xac nhan app va khay'
    return $result
  }
  if ($consolePids.Length -eq 2) {
    $result.Exclusive = $true
    $result.Reason = 'ok'
    return $result
  }

  $procMap = @{}
  try {
    $allProcs = Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, CreationDate -ErrorAction Stop
    foreach ($p in $allProcs) {
      $procId = [int]$p.ProcessId
      $parentId = [int]$p.ParentProcessId
      $createdUtc = Convert-WmiDateToUtc $p.CreationDate
      $procMap[$procId] = [PSCustomObject]@{
        ProcessId = $procId
        ParentProcessId = $parentId
        CreationUtc = $createdUtc
      }
    }
  } catch {
    $result.Reason = 'khong truy van duoc Win32_Process'
    return $result
  }

  if (-not $procMap.ContainsKey($AppPid)) {
    $result.Reason = 'khong thay tien trinh app trong Win32_Process'
    return $result
  }
  $appEntry = $procMap[$AppPid]
  if ($null -eq $appEntry.CreationUtc) {
    $result.Reason = 'thieu CreationDate cua app'
    return $result
  }
  if ([Math]::Abs(($appEntry.CreationUtc - $appStartUtc).TotalSeconds) -gt 2) {
    $result.Reason = 'CreationDate cua app khong khop'
    return $result
  }

  # Truy van CIM co the cham. Kiem lai danh sach PID sau khi lay cay tien trinh.
  $consolePids = [AoNativeWindow]::GetConsoleProcessIds()
  if ($consolePids -notcontains $AppPid -or $consolePids -notcontains $PID) {
    $result.Reason = 'GetConsoleProcessList khong xac nhan app va khay'
    return $result
  }

  $foreignPids = New-Object 'System.Collections.Generic.List[int]'
  foreach ($rawPid in $consolePids) {
    $candPid = [int]$rawPid
    if ($candPid -eq $PID -or $candPid -eq $AppPid) { continue }
    $isDescendant = $false
    $visited = New-Object 'System.Collections.Generic.HashSet[int]'
    $curPid = $candPid
    $depth = 0
    while ($depth -lt 64 -and $procMap.ContainsKey($curPid) -and $visited.Add($curPid)) {
      $curEntry = $procMap[$curPid]
      if ($null -eq $curEntry.CreationUtc) { break }
      $parentPid = $curEntry.ParentProcessId
      if ($parentPid -le 0 -or $parentPid -eq $curPid) { break }
      if (-not $procMap.ContainsKey($parentPid)) { break }
      $parentEntry = $procMap[$parentPid]
      if ($null -eq $parentEntry.CreationUtc) { break }
      if ($curEntry.CreationUtc -lt $parentEntry.CreationUtc) { break }
      if ($parentPid -eq $AppPid) {
        $isDescendant = $true
        break
      }
      $curPid = $parentPid
      $depth++
    }
    if (-not $isDescendant) { [void]$foreignPids.Add($candPid) }
  }

  if ($foreignPids.Count -gt 0) {
    $result.Shared = $true
    $result.Reason = ('console dung chung voi PID khac: ' + ($foreignPids -join ','))
    return $result
  }

  $result.Exclusive = $true
  $result.Reason = 'ok'
  return $result
}

function Get-NotifyIconIdentity([System.Windows.Forms.NotifyIcon]$Icon) {
  if ($null -eq $Icon) { return $null }
  try {
    $flags = [System.Reflection.BindingFlags]'Instance, NonPublic'
    $type = [System.Windows.Forms.NotifyIcon]
    $winField = $type.GetField('window', $flags)
    if ($null -eq $winField) { $winField = $type.GetField('_window', $flags) }
    $idField = $type.GetField('id', $flags)
    if ($null -eq $idField) { $idField = $type.GetField('_id', $flags) }
    if ($null -eq $winField -or $null -eq $idField) { return $null }
    $nativeWin = $winField.GetValue($Icon)
    $rawId = $idField.GetValue($Icon)
    if ($null -eq $nativeWin -or $null -eq $rawId) { return $null }
    $hwnd = [IntPtr]::Zero
    if ($nativeWin -is [System.Windows.Forms.NativeWindow]) {
      $hwnd = $nativeWin.Handle
    } elseif ($null -ne $nativeWin.Handle) {
      $hwnd = [IntPtr]$nativeWin.Handle
    }
    $uid = [int]$rawId
    if ($hwnd -eq [IntPtr]::Zero -or $uid -lt 0) { return $null }
    return [PSCustomObject]@{ Hwnd = $hwnd; UId = [uint32]$uid }
  } catch {
    return $null
  }
}

function Test-TrayIconRegistered([System.Windows.Forms.NotifyIcon]$Icon) {
  $ident = Get-NotifyIconIdentity $Icon
  if ($null -eq $ident) { return $false }
  return ([AoNativeWindow]::CheckNotifyIconRect($ident.Hwnd, $ident.UId) -eq 0)
}

function Wait-TrayIconRegistered([System.Windows.Forms.NotifyIcon]$Icon, [int]$MaxRetries = 5, [int]$DelayMs = 500) {
  $ident = Get-NotifyIconIdentity $Icon
  if ($null -eq $ident) { return $false }
  for ($attempt = 0; $attempt -le $MaxRetries; $attempt++) {
    $hr = [AoNativeWindow]::CheckNotifyIconRect($ident.Hwnd, $ident.UId)
    if ($hr -eq 0) { return $true }
    if ($attempt -lt $MaxRetries) {
      Start-Sleep -Milliseconds $DelayMs
      [System.Windows.Forms.Application]::DoEvents()
      $ident = Get-NotifyIconIdentity $Icon
      if ($null -eq $ident) { return $false }
    }
  }
  return $false
}

function Test-ConsoleControllable([IntPtr]$Hwnd) {
  if ($Hwnd -eq [IntPtr]::Zero) { return $false }
  if (Test-IsConPtyConsole $Hwnd) { return $false }
  if ($script:HiddenHwnd -eq [IntPtr]::Zero -and -not [AoNativeWindow]::IsWindowVisible($Hwnd)) { return $false }
  return $true
}

function Hide-AppConsole {
  if ($script:HiddenHwnd -ne [IntPtr]::Zero -or $script:ConsoleDisabledLabel) { return $false }
  $hwnd = Get-AppConsoleHwnd
  if (-not (Test-ConsoleControllable $hwnd)) {
    Set-ConsoleUncontrollable 'khong co cua so console co the an'
    return $false
  }
  if (-not (Test-TrayIconRegistered $script:TrayIcon)) {
    Write-TrayWarning 'Shell chua xac nhan bieu tuong khay he thong; khong an cua so console.'
    return $false
  }
  $ownership = Test-AppExclusiveConsole
  if (-not $ownership.Exclusive) {
    if ($ownership.Shared) {
      Set-ConsoleShared $ownership.Reason
    } else {
      Set-ConsoleUncontrollable $ownership.Reason
    }
    return $false
  }
  if ((Get-AppConsoleHwnd) -ne $hwnd) {
    Set-ConsoleUncontrollable 'HWND console da thay doi'
    return $false
  }
  [void][AoNativeWindow]::ShowWindow($hwnd, 0)
  if ([AoNativeWindow]::IsWindowVisible($hwnd)) { return $false }
  $script:HiddenHwnd = $hwnd
  if ($script:ToggleItem) {
    $script:ToggleItem.Text = $script:LabelShow
    $script:ToggleItem.Enabled = $true
  }
  return $true
}

function Show-AppConsole([switch]$Focus) {
  $hwnd = $script:HiddenHwnd
  if ($hwnd -eq [IntPtr]::Zero -or -not [AoNativeWindow]::IsWindow($hwnd)) { return $false }
  [void][AoNativeWindow]::ShowWindow($hwnd, 5)
  if (-not [AoNativeWindow]::IsWindowVisible($hwnd)) { return $false }
  $script:HiddenHwnd = [IntPtr]::Zero
  if ($Focus) { [void][AoNativeWindow]::SetForegroundWindow($hwnd) }
  if ($script:ConsoleDisabledLabel) {
    Disable-ConsoleHide $script:ConsoleDisabledLabel
  } elseif ($script:ToggleItem) {
    $script:ToggleItem.Text = $script:LabelHide
    $script:ToggleItem.Enabled = $true
  }
  return $true
}

function Open-Orchestra {
  if ([string]::IsNullOrWhiteSpace($script:QuitKey)) { return }
  if (-not (Test-AppOwnsPort)) { return }
  try {
    $uri = "http://127.0.0.1:{0}/api/app/open-link" -f $Port
    $resp = Invoke-WebRequest -UseBasicParsing -Method Post -Uri $uri -Headers @{ 'x-orchestra-quit' = $script:QuitKey } -MaximumRedirection 0 -TimeoutSec 5
    $data = $resp.Content | ConvertFrom-Json
    $url = [string]$data.url
    $prefix = "http://127.0.0.1:{0}/#launch=" -f $Port
    if ($url -cmatch ('^' + [regex]::Escape($prefix) + '[A-Za-z0-9_-]+$')) {
      $sysDir = [Environment]::GetFolderPath('System')
      if (-not [string]::IsNullOrWhiteSpace($sysDir)) {
        $rundll = Join-Path $sysDir 'rundll32.exe'
        Start-Process -FilePath $rundll -ArgumentList @('url.dll,FileProtocolHandler', $url) -WindowStyle Hidden
      }
    }
  } catch { }
}

function Quit-Orchestra {
  if ([string]::IsNullOrWhiteSpace($script:QuitKey)) { return }
  if (-not (Test-AppOwnsPort)) { return }
  if ($script:QuitItem) { $script:QuitItem.Enabled = $false }
  try {
    $uri = "http://127.0.0.1:{0}/local/quit" -f $Port
    Invoke-WebRequest -UseBasicParsing -Method Post -Uri $uri -Headers @{ 'x-orchestra-quit' = $script:QuitKey } -MaximumRedirection 0 -TimeoutSec 5 | Out-Null
  } catch {
    if ($script:QuitItem) { $script:QuitItem.Enabled = $true }
  }
}

$targetProc = Get-VerifiedAppProcess
if (-not $targetProc) { exit 0 }
$script:ObservedStartTicks = $targetProc.StartTime.ToUniversalTime().Ticks

$script:TrayIcon = $null
$menu = $null
$timer = $null
$extractedIcon = $null
$openFont = $null

try {
  try {
    if ($targetProc.MainModule -and $targetProc.MainModule.FileName) {
      $extractedIcon = [System.Drawing.Icon]::ExtractAssociatedIcon($targetProc.MainModule.FileName)
    }
  } catch {
    $extractedIcon = $null
  }

  $menu = New-Object System.Windows.Forms.ContextMenuStrip
  $openItem = New-Object System.Windows.Forms.ToolStripMenuItem($script:LabelOpen)
  $openFont = New-Object System.Drawing.Font($openItem.Font, [System.Drawing.FontStyle]::Bold)
  $openItem.Font = $openFont
  $openItem.add_Click({ Open-Orchestra })

  $script:ToggleItem = New-Object System.Windows.Forms.ToolStripMenuItem($script:LabelHide)
  $script:ToggleItem.add_Click({
    if ($script:HiddenHwnd -ne [IntPtr]::Zero) {
      [void](Show-AppConsole -Focus)
    } elseif (-not $script:ConsoleDisabledLabel) {
      [void](Hide-AppConsole)
    }
  })

  $sep = New-Object System.Windows.Forms.ToolStripSeparator

  $script:QuitItem = New-Object System.Windows.Forms.ToolStripMenuItem($script:LabelQuit)
  $script:QuitItem.add_Click({ Quit-Orchestra })

  [void]$menu.Items.Add($openItem)
  [void]$menu.Items.Add($script:ToggleItem)
  [void]$menu.Items.Add($sep)
  [void]$menu.Items.Add($script:QuitItem)

  $script:TrayIcon = New-Object System.Windows.Forms.NotifyIcon
  $script:TrayIcon.Icon = if ($extractedIcon) { $extractedIcon } else { [System.Drawing.SystemIcons]::Application }
  $script:TrayIcon.Text = $script:LabelTooltip
  $script:TrayIcon.ContextMenuStrip = $menu
  $script:TrayIcon.add_DoubleClick({ Open-Orchestra })
  $script:TrayIcon.Visible = $true
  [System.Windows.Forms.Application]::DoEvents()

  $iconReady = Wait-TrayIconRegistered $script:TrayIcon
  if (-not $iconReady) {
    Write-TrayWarning 'Shell chua xac nhan bieu tuong khay he thong; giu cua so console.'
  }

  $initHwnd = Get-AppConsoleHwnd
  if (-not (Test-ConsoleControllable $initHwnd)) {
    Set-ConsoleUncontrollable 'Windows Terminal/ConPTY hoac HWND=0'
  } else {
    $ownership = Test-AppExclusiveConsole
    if (-not $ownership.Exclusive) {
      if ($ownership.Shared) {
        Set-ConsoleShared $ownership.Reason
      } else {
        Set-ConsoleUncontrollable $ownership.Reason
      }
    } elseif ($iconReady -and $script:TrayIcon.Visible -and -not $script:SkipAutoHide) {
      [void](Hide-AppConsole)
    }
  }

  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 1000
  $timer.add_Tick({
    if (-not (Get-VerifiedAppProcess)) {
      $timer.Stop()
      [System.Windows.Forms.Application]::ExitThread()
      return
    }
    if ($script:HiddenHwnd -ne [IntPtr]::Zero) {
      if (-not $script:ConsoleDisabledLabel) {
        $ownership = Test-AppExclusiveConsole
        if ($ownership.Shared) {
          Set-ConsoleShared $ownership.Reason
        } elseif (-not $ownership.Exclusive) {
          Set-ConsoleUncontrollable $ownership.Reason
        }
      }
      if ($script:ConsoleDisabledLabel) { [void](Show-AppConsole) }
    }
  })
  $timer.Start()

  [System.Windows.Forms.Application]::Run()
} finally {
  try { [void](Show-AppConsole) } catch { }
  if ($timer) {
    try { $timer.Stop(); $timer.Dispose() } catch { }
  }
  if ($script:TrayIcon) {
    try { $script:TrayIcon.Visible = $false; $script:TrayIcon.Dispose() } catch { }
  }
  if ($menu) {
    try { $menu.Dispose() } catch { }
  }
  if ($openFont) {
    try { $openFont.Dispose() } catch { }
  }
  if ($extractedIcon) {
    try { $extractedIcon.Dispose() } catch { }
  }
}
