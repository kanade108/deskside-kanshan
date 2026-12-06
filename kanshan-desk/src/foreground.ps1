param([int]$Interval = 2000, [switch]$Once, [uint32]$BehindProcess = 0)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class KanshanForeground {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L,T,R,B; }
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int size; public Rect bounds, work; public int flags; }
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr h, ref MonitorInfo info);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    public static Point MonitorCentre(IntPtr h) {
        var info = new MonitorInfo {size=Marshal.SizeOf(typeof(MonitorInfo))};
        GetMonitorInfo(MonitorFromWindow(h,2),ref info);
        return new Point {X=(info.bounds.L+info.bounds.R)/2,Y=(info.bounds.T+info.bounds.B)/2};
    }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint cmd);
    [DllImport("user32.dll")] static extern int GetWindowTextLengthW(IntPtr h);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int attribute,out int value,int size);
    // The chat window may have focus when a one-off read is requested. Find
    // the first visible external window on its monitor, without switching focus.
    public static IntPtr BehindAssistant(IntPtr h,uint assistant) {
        uint owner;
        GetWindowThreadProcessId(h,out owner);
        if (owner!=assistant) return h;
        var monitor=MonitorFromWindow(h,2);
        for (var n=GetWindow(h,2);n!=IntPtr.Zero;n=GetWindow(n,2)) {
            GetWindowThreadProcessId(n,out owner);
            if (owner==assistant || !IsWindowVisible(n) || IsIconic(n) ||
                MonitorFromWindow(n,2)!=monitor || GetWindowTextLengthW(n)==0) continue;
            int cloaked;
            if (DwmGetWindowAttribute(n,14,out cloaked,4)==0 && cloaked!=0) continue;
            return n;
        }
        return IntPtr.Zero;
    }
    // During foreground handoffs Windows can temporarily return NULL. Reuse
    // the last window only if it is still visibly on top at its own centre.
    public static IntPtr VisibleForeground(IntPtr previous) {
        var h=GetForegroundWindow();
        if(h!=IntPtr.Zero) return h;
        Rect r;
        if(previous!=IntPtr.Zero && IsWindowVisible(previous) && !IsIconic(previous) && GetWindowRect(previous,out r)) {
            var hit=WindowFromPoint(new Point {X=(r.L+r.R)/2,Y=(r.T+r.B)/2});
            if(GetAncestor(hit,2)==previous) return previous;
        }
        return GetAncestor(WindowFromPoint(MonitorCentre(previous)),2);
    }
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr window, StringBuilder text, int maximum);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
}
'@

$previousWindow = [IntPtr]::Zero
[void][KanshanForeground]::SetProcessDPIAware()
do {
    $window = [KanshanForeground]::VisibleForeground($previousWindow)
    if ($BehindProcess) { $window = [KanshanForeground]::BehindAssistant($window,$BehindProcess) }
    $previousWindow = $window
    $owner = [uint32]0
    [void][KanshanForeground]::GetWindowThreadProcessId($window, [ref]$owner)
    $title = [System.Text.StringBuilder]::new(521)
    [void][KanshanForeground]::GetWindowText($window, $title, $title.Capacity)
    $process = Get-Process -Id $owner -ErrorAction SilentlyContinue
    $centre = [KanshanForeground]::MonitorCentre($window)
    @{
        handle = $window.ToInt64().ToString([System.Globalization.CultureInfo]::InvariantCulture)
        title = $title.ToString()
        app = [string]$process.ProcessName
        pid = $owner
        monitorPoint = @{x=$centre.X; y=$centre.Y}
    } | ConvertTo-Json -Compress | ForEach-Object { [Console]::Out.WriteLine($_) }
    [Console]::Out.Flush()
    if (!$Once) { Start-Sleep -Milliseconds $Interval }
} while (!$Once)
