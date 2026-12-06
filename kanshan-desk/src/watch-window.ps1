param([string]$Handle,[switch]$Stream)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class WatchWindow {
  public delegate bool Callback(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback f,IntPtr arg);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h,int flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h,int a,out int v,int l);
  [DllImport("user32.dll",EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr h,int index);
  [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h,out uint affinity);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Bounds r);
  public static int[] Rectangle(IntPtr h){Bounds r;return GetWindowRect(h,out r)?new int[]{r.left,r.top,r.right,r.bottom}:null;}
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [StructLayout(LayoutKind.Sequential)] struct Bounds {public int left,top,right,bottom;}
  [StructLayout(LayoutKind.Sequential)] struct MonitorInfo {public int size;public Bounds bounds,work;public int flags;}
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor,ref MonitorInfo info);
  public static int[] MonitorCentre(IntPtr h){
    var info=new MonitorInfo{size=Marshal.SizeOf(typeof(MonitorInfo))};
    if(!GetMonitorInfo(MonitorFromWindow(h,2),ref info)) return null;
    return new int[]{(info.bounds.left+info.bounds.right)/2,(info.bounds.top+info.bounds.bottom)/2};
  }
  public static bool Utility(IntPtr h){
    int style=GetWindowLong(h,-20);
    return (style & 0x40000)==0 && (style & (0x80 | 0x08000000))!=0; // Unlisted TOOLWINDOW or NOACTIVATE
  }
  public static int Protection(IntPtr h){
    uint value;
    return GetWindowDisplayAffinity(h,out value) ? (value==0 ? 0 : 1) : -1;
  }
  public static string Snapshot(IntPtr h){
    if(!IsWindowVisible(h) || IsIconic(h) || Protection(h)!=0) return null;
    Bounds r;
    if(!GetWindowRect(h,out r)) return null;
    int w=r.right-r.left, height=r.bottom-r.top;
    if(w<2 || height<2 || (long)w*height>40000000) return null;
    using(var bitmap=new Bitmap(w,height,PixelFormat.Format32bppRgb)){
      using(var gfx=Graphics.FromImage(bitmap)){
        IntPtr dc=gfx.GetHdc();
        try{if(!PrintWindow(h,dc,2))return null;} finally{gfx.ReleaseHdc(dc);}
      }
      if(Protection(h)!=0)return null;
      double scale=Math.Min(1.0,Math.Min(2560.0/w,1600.0/height));
      using(var output=new MemoryStream()){
        if(scale<1){
          using(var resized=new Bitmap(bitmap,(int)Math.Max(1,w*scale),(int)Math.Max(1,height*scale)))resized.Save(output,ImageFormat.Png);
        } else bitmap.Save(output,ImageFormat.Png);
        return Convert.ToBase64String(output.GetBuffer(),0,(int)output.Length);
      }
    }
  }
  public static string Title(IntPtr h){var s=new StringBuilder(1024);GetWindowText(h,s,1024);return s.ToString();}
  public static IntPtr[] All(){var list=new List<IntPtr>();EnumWindows((h,p)=>{list.Add(h);return true;},IntPtr.Zero);return list.ToArray();}
}
'@
[void][WatchWindow]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
function Read-WatchWindow([string]$TargetHandle) {
$windows = if($TargetHandle) {[IntPtr]([long]$TargetHandle)} else {[WatchWindow]::All()}
foreach ($h in $windows) {
  if(![WatchWindow]::IsWindowVisible($h)){continue}
  $title=[WatchWindow]::Title($h)
  [uint32]$processId=0; [void][WatchWindow]::GetWindowThreadProcessId($h,[ref]$processId)
  $appName=$null; $born=$null
  try { $process=Get-Process -Id $processId -ErrorAction Stop; $appName=$process.ProcessName; $born=$process.StartTime.ToUniversalTime().Ticks.ToString() } catch {}
  [int]$cloaked=0; [void][WatchWindow]::DwmGetWindowAttribute($h,14,[ref]$cloaked,4)
  [pscustomobject]@{ handle=$h.ToInt64().ToString(); pid=$processId; born=$born; app=$appName;
    utility=[WatchWindow]::Utility($h); protection=[WatchWindow]::Protection($h); monitor=[WatchWindow]::MonitorFromWindow($h,2).ToInt64().ToString();
    bounds=[WatchWindow]::Rectangle($h);
    title=$title; minimized=[WatchWindow]::IsIconic($h); hidden=[bool]$cloaked; front=($h -eq [WatchWindow]::GetForegroundWindow()) }
}
}
if(!$Stream){
  [Console]::WriteLine((ConvertTo-Json -InputObject @(Read-WatchWindow $Handle) -Compress))
  return
}
while($null -ne ($line=[Console]::ReadLine())){
  if($line -notmatch '^(\d{1,12}),(frame:)?(\d{1,18}|list|foreground)$'){continue}
  $requestId=$Matches[1]; $frame=$Matches[2]; $target=$Matches[3]
  if($target -eq 'list'){$target=''}
  if($target -eq 'foreground'){
    $h=[WatchWindow]::GetForegroundWindow()
    $row=if($h -ne [IntPtr]::Zero){Read-WatchWindow $h.ToInt64().ToString()}
    $point=if($row){[WatchWindow]::MonitorCentre($h)}
    if($point -and $row.front){$row | Add-Member -NotePropertyName monitorPoint -NotePropertyValue @{x=$point[0];y=$point[1]}}
    $response=@{id=$requestId;windows=@($row | Where-Object { $_ -and $_.monitorPoint })}
  }else{
    $response=@{id=$requestId;windows=@(Read-WatchWindow $target)}
  }
  if($frame -and $target -and $response.windows.Count -eq 1) {
    $row=$response.windows[0]
    if(!$row.minimized -and !$row.hidden -and $row.protection -eq 0){
      try { $response.image=[WatchWindow]::Snapshot([IntPtr]([long]$target)) } catch { $response.image=$null }
    }
  }
  [Console]::WriteLine((ConvertTo-Json -InputObject $response -Compress -Depth 3))
  [Console]::Out.Flush()
}
