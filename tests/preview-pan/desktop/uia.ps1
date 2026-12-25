# 通过系统无障碍接口操作指定进程的窗口，不移动鼠标。
param([int]$TargetPid, [string]$Op = 'list', [string]$Name = '', [int]$W = 0, [int]$H = 0, [string]$Path = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class W { public struct R { public int L,T,Ri,B; }
[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
[DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out R r);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
[DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
[DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
[DllImport("user32.dll")] public static extern uint MapVirtualKey(uint c, uint t);
public delegate bool E(IntPtr h, IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(E e, IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, E e, IntPtr l);
public static string Class(IntPtr h){var s=new StringBuilder(80);GetClassName(h,s,80);return s.ToString();}
public static List<IntPtr> Tops(uint pid){var o=new List<IntPtr>();EnumWindows((h,l)=>{uint p;GetWindowThreadProcessId(h,out p);if(p==pid&&IsWindowVisible(h))o.Add(h);return true;},IntPtr.Zero);return o;}
[DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")] public static extern IntPtr GetText(IntPtr h, uint m, IntPtr w, StringBuilder l);
[DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
public static IntPtr Edit(IntPtr p){IntPtr o=IntPtr.Zero;EnumChildWindows(p,(h,l)=>{if(Class(h)=="Edit"&&Class(GetParent(h))=="ComboBox"&&IsWindowVisible(h)){o=h;return false;}return true;},IntPtr.Zero);return o;}
public static IntPtr Child(IntPtr p,string c){IntPtr o=IntPtr.Zero;EnumChildWindows(p,(h,l)=>{if(Class(h)==c&&IsWindowVisible(h)){o=h;return false;}return true;},IntPtr.Zero);return o;} }
'@
[void][W]::SetProcessDpiAwarenessContext([IntPtr]-4)
$tops = [W]::Tops([uint32]$TargetPid)
$dialog = $tops | Where-Object { [W]::Class($_) -eq '#32770' } | Select-Object -First 1
if ($Op -eq 'dialog') {
  # 系统保存窗口。W=0 查看，W=1 用 Path 保存，W=2 取消。
  for ($i = 0; $i -lt 40 -and -not $dialog; $i++) { Start-Sleep -Milliseconds 150; $dialog = [W]::Tops([uint32]$TargetPid) | Where-Object { [W]::Class($_) -eq '#32770' } | Select-Object -First 1 }
  if (-not $dialog) { '{"open":false}'; exit }
  Start-Sleep -Milliseconds 700
  $edit = [W]::Edit($dialog)
  $text = New-Object Text.StringBuilder 1000; [void][W]::GetText($edit, 0xD, [IntPtr]1000, $text); $suggested = $text.ToString()
  $caption = [Windows.Automation.AutomationElement]::FromHandle($dialog).Current.Name
  if ($W -eq 1) { [void][W]::SendMessage($edit, 0xC, [IntPtr]::Zero, $Path); Start-Sleep -Milliseconds 200; [void][W]::PostMessage($dialog, 0x111, [IntPtr]1, [W]::GetDlgItem($dialog, 1)) }
  if ($W -eq 2) { [void][W]::PostMessage($dialog, 0x111, [IntPtr]2, [IntPtr]::Zero) }
  Start-Sleep -Milliseconds 300
  @{ open = $true; suggested = $suggested; title = $caption } | ConvertTo-Json -Compress; exit
}
$hwnd = $tops | Where-Object { [W]::Class($_) -ne '#32770' } | Select-Object -First 1
if (-not $hwnd) { throw 'no window' }
if ($Op -eq 'close') { [void][W]::PostMessage($hwnd, 0x10, [IntPtr]::Zero, [IntPtr]::Zero); '{}'; exit }
if ($Op -eq 'size') { [void][W]::SetWindowPos($hwnd, [IntPtr]::Zero, 0, 0, $W, $H, 0x16); Start-Sleep -Milliseconds 700 }
if ($Op -eq 'minimize') { [void][W]::ShowWindow($hwnd, 6); Start-Sleep -Milliseconds 600; [void][W]::ShowWindow($hwnd, 9); Start-Sleep -Milliseconds 600 }
$root = [Windows.Automation.AutomationElement]::FromHandle($hwnd)
# 只取 CPUI 自绘的控件；WebView2 与标题栏的 FrameworkId 不同。
$all = @($root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.FrameworkId -notin 'Chrome', 'Win32' })
if ($Op -in 'invoke') {
  $b = $null
  # 界面刷新的瞬间，控件树可能不完整，所以重试几次。
  for ($i = 0; $i -lt 6 -and -not $b; $i++) {
    if ($i) { Start-Sleep -Milliseconds 250; $all = @($root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.FrameworkId -notin 'Chrome', 'Win32' }) }
    $b = $all | Where-Object { $_.Current.Name -eq $Name } | Select-Object -First 1
  }
  if (-not $b) { throw "not found: $Name" }
  $patterns = @($b.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName })
  $p = $null
  if ($b.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke() }
  elseif ($b.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { $p.Expand() }
  elseif ($b.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select() }
  elseif ($b.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle() }
  else { throw "no pattern: $Name $($patterns -join ',')" }
  Start-Sleep -Milliseconds 500
  $all = @($root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.FrameworkId -notin 'Chrome', 'Win32' })
}
if ($Op -eq 'keys') {
  # 先用无障碍接口聚焦控件，再向窗口投递按键（虚拟键码，逗号分隔，写在 Path 中）。
  if ($Name) {
    $b = $all | Where-Object { $_.Current.Name -eq $Name -and $_.Current.ControlType.ProgrammaticName -notmatch 'Text' } | Select-Object -First 1
    if (-not $b) { throw "not found: $Name" }
    $b.SetFocus(); Start-Sleep -Milliseconds 250
  }
  foreach ($k in $Path -split ',') {
    $scan = [W]::MapVirtualKey([uint32]$k, 0); $l = 1 -bor ($scan -shl 16); if ([int]$k -in 33..40) { $l = $l -bor 0x1000000 }
    [void][W]::PostMessage($hwnd, 0x100, [IntPtr][int]$k, [IntPtr]$l); Start-Sleep -Milliseconds 40
    [void][W]::PostMessage($hwnd, 0x101, [IntPtr][int]$k, [IntPtr]([long]$l -bor 0xC0000000L)); Start-Sleep -Milliseconds 90
  }
  Start-Sleep -Milliseconds 450
  $all = @($root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.FrameworkId -notin 'Chrome', 'Win32' })
}
if ($Op -eq 'shot' -or ($Path -and $Op -in 'size', 'invoke')) {
  $r = New-Object W+R; [void][W]::GetWindowRect($hwnd, [ref]$r)
  $bmp = New-Object Drawing.Bitmap(($r.Ri - $r.L), ($r.B - $r.T)); $g = [Drawing.Graphics]::FromImage($bmp)
  $dc = $g.GetHdc(); [void][W]::PrintWindow($hwnd, $dc, 2); $g.ReleaseHdc($dc); $bmp.Save($Path); $g.Dispose(); $bmp.Dispose()
}
$r = New-Object W+R; [void][W]::GetClientRect($hwnd, [ref]$r)
$items = @($all | ForEach-Object { $c = $_.Current; $q = $c.BoundingRectangle; $n = $c.Name; $v = $null; if (-not $n -and $_.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$v)) { $n = $v.Current.Value }; if (-not $q.IsEmpty) { @{ type = $c.ControlType.ProgrammaticName.Replace('ControlType.', ''); name = $n; enabled = $c.IsEnabled; x = [int]$q.X; y = [int]$q.Y; w = [int]$q.Width; h = [int]$q.Height } } })
$web = [W]::Child($hwnd, 'Chrome_WidgetWin_0'); $wr = New-Object W+R; if ($web -ne [IntPtr]::Zero) { [void][W]::GetWindowRect($web, [ref]$wr) }
@{ client = @($r.Ri, $r.B); dpi = [W]::GetDpiForWindow($hwnd); left = [int]$root.Current.BoundingRectangle.Left; web = @($wr.L, $wr.T, $wr.Ri, $wr.B); items = $items } | ConvertTo-Json -Depth 4 -Compress
