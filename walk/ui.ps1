# Clicks, types and looks at the screen like a person. One JSON command per line on stdin.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class M {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  public static void Click(int x, int y, bool right) { SetCursorPos(x - 3, y); System.Threading.Thread.Sleep(60); SetCursorPos(x, y); System.Threading.Thread.Sleep(60);
    mouse_event(right ? 8u : 2u, 0, 0, 0, IntPtr.Zero); System.Threading.Thread.Sleep(40); mouse_event(right ? 16u : 4u, 0, 0, 0, IntPtr.Zero); }
}
'@
try {
  $prov = [Reflection.Assembly]::LoadWithPartialName('UIAutomationClientsideProviders')
  [Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($prov.GetName())
} catch { [Console]::Error.WriteLine("providers: $_") }
$A = [Windows.Automation.AutomationElement]
$T = [Windows.Automation.TreeScope]
$all = [Windows.Automation.Condition]::TrueCondition
function Wins($title) { @($A::RootElement.FindAll($T::Children, $all)) | Where-Object { try { -not $title -or $_.Current.Name -match $title } catch { $false } } }
function Find($c) {
  foreach ($w in (Wins $c.win)) {
    try {
      $cond = if ($c.name) { [Windows.Automation.PropertyCondition]::new($A::NameProperty, [string]$c.name, [Windows.Automation.PropertyConditionFlags]::IgnoreCase) } else { $all }
      foreach ($e in @($w.FindAll($T::Descendants, $cond))) {
        try {
          if ($c.match -and $e.Current.Name -notmatch $c.match) { continue }
          $kind = $e.Current.ControlType.ProgrammaticName.Substring(12)
          if ($c.role -and $kind -ne $c.role -and -not ($c.role -eq 'Button' -and $kind -eq 'Pane')) { continue }
          if ($e.Current.IsOffscreen -or $e.Current.BoundingRectangle.IsEmpty) { continue }
          return $e
        } catch { [Console]::Error.WriteLine("element: $_") }
      }
    } catch { [Console]::Error.WriteLine("find: $_") }
  }
}
function WaitFor($c) {
  $end = (Get-Date).AddSeconds($(if ($c.wait) { $c.wait } else { 8 }))
  do { $e = Find $c; if ($e) { return $e }; Start-Sleep -Milliseconds 250 } while ((Get-Date) -lt $end)
}
function Do-It($c) {
  switch ($c.op) {
    'shot' {
      $b = [Windows.Forms.SystemInformation]::VirtualScreen
      $bmp = New-Object Drawing.Bitmap $b.Width, $b.Height
      $g = [Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size)
      $bmp.Save($c.path); $g.Dispose(); $bmp.Dispose(); return "$($b.Width)x$($b.Height)"
    }
    'click' {
      $e = WaitFor $c; if (-not $e) { throw "not found: $($c.name)$($c.match)" }
      $r = $e.Current.BoundingRectangle
      [M]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2), [bool]$c.right); return $e.Current.Name
    }
    'xy' { [M]::Click($c.x, $c.y, [bool]$c.right); return 'ok' }
    'has' { $e = WaitFor $c; if ($e) { return $e.Current.Name }; return $null }
    'treesel' {
      $e = WaitFor $c; if (-not $e) { throw "no tree item $($c.name)" }
      try { $e.GetCurrentPattern([Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView() } catch { }
      $r = $e.Current.BoundingRectangle; [M]::Click([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2), $false); return 'ok'
    }
    'keys' { [Windows.Forms.SendKeys]::SendWait($c.keys); return 'ok' }
    'front' { $w = @(Wins $c.win)[0]; if (-not $w) { throw 'no window' }; [void][M]::ShowWindow([IntPtr]$w.Current.NativeWindowHandle, $(if ($c.max) { 3 } else { 5 })); [void][M]::SetForegroundWindow([IntPtr]$w.Current.NativeWindowHandle); return $w.Current.Name }
    'wins' { return @(Wins $c.win | ForEach-Object { $_.Current.Name }) -join ' | ' }
    'names' { $o = foreach ($w in (Wins $c.win)) { foreach ($e in @($w.FindAll($T::Descendants, $all))) { try { if ($e.Current.Name) { "$($e.Current.ControlType.ProgrammaticName.Substring(12)):$($e.Current.Name)$(if ($e.Current.IsOffscreen) { ' (off)' })" } } catch { } } }; return ($o | Select-Object -Unique -First 250) -join "`n" }
  }
}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try { $o = @{ ok = $true; r = (Do-It ($line | ConvertFrom-Json)) } } catch { $o = @{ ok = $false; r = "$_" } }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush()
}
