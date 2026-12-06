using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("桌边有山")]
[assembly: AssemblyProduct("桌边有山")]

internal static class Launcher {
    private const string Product = "桌边有山";
    private const string Engine = "KanshanDesk.exe";

    private sealed class Entry {
        internal string Relative;
        internal string Hash;
        internal long Size;

        internal Entry(string line) {
            string[] parts = line.Split(new[] { '\t' }, 3);
            Hash = parts[0];
            Size = Int64.Parse(parts[1], System.Globalization.CultureInfo.InvariantCulture);
            Relative = parts[2].Replace('/', Path.DirectorySeparatorChar);
        }

        internal bool Matches(string root) {
            var file = new FileInfo(Path.Combine(root, Relative));
            if (!file.Exists || file.Length != Size) return false;
            using (var input = file.OpenRead())
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").Equals(Hash, StringComparison.OrdinalIgnoreCase);
        }
    }

    private static string PrepareRuntime(string version, string inventory, out bool usingTemp) {
        var entries = inventory.Split(new[] { '\r','\n' }, StringSplitOptions.RemoveEmptyEntries).Select(s => new Entry(s)).ToArray();
        string build;
        using (var sha = SHA256.Create())
            build = version + "-" + BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(inventory)), 0, 8).Replace("-", "");
        var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KanshanDesk", "releases");
        usingTemp = false;
        try { return Install(root, entries, build); }
        catch (UnauthorizedAccessException) { /* A restricted account may only be able to write to its own Temp. */ }
        catch (System.Security.SecurityException) { }
        usingTemp = true;
        try {
            using (var identity = WindowsIdentity.GetCurrent()) {
                string privateTemp = Path.Combine(Path.GetTempPath(), "KanshanDesk-" + identity.User.Value);
                var folder = Directory.CreateDirectory(privateTemp);
                var owner = (SecurityIdentifier)folder.GetAccessControl().GetOwner(typeof(SecurityIdentifier));
                if ((folder.Attributes & FileAttributes.ReparsePoint) == 0 && owner.Equals(identity.User))
                    return Install(Path.Combine(privateTemp, "releases"), entries, build);
            }
        } catch (UnauthorizedAccessException) { }
        catch (System.Security.SecurityException) { }
        // Read-only installation with a runnable bundle. Windows enforces
        // the same integrity level and ordinary Chromium sandbox at launch.
        var bundled = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "runtime");
        if (!entries.All(entry => entry.Matches(bundled)))
            throw new IOException("运行文件不完整。请将原始 ZIP 完整解压到「下载」文件夹。");
        return Path.Combine(bundled, Engine);
    }

    private static string Install(string root, Entry[] entries, string build) {
        Directory.CreateDirectory(root);
        using (var install = new Mutex(false, @"Local\KanshanDesk.Install." + build)) {
            try { if (!install.WaitOne(TimeSpan.FromMinutes(2))) throw new IOException("另一个窗口还在准备看山，请稍后再打开。"); }
            catch (AbandonedMutexException) { /* The abandoned lock is now ours. */ }
            try {
                // Never replace files that a running instance could be using.
                string target = Path.Combine(root, build);
                for (int i = 1; Directory.Exists(target); i++) {
                    if (entries.All(entry => entry.Matches(target))) return Path.Combine(target, Engine);
                    target = Path.Combine(root, build + "-repair-" + i);
                }
                var source = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "runtime");
                if (!Directory.Exists(source)) throw new IOException("没有找到同目录的 runtime 文件夹。请完整解压下载包后再打开。");
                var staging = Directory.CreateDirectory(Path.Combine(root, ".prepare-" + Guid.NewGuid().ToString("N")));
                try {
                    foreach (var entry in entries) {
                        var to = Path.Combine(staging.FullName, entry.Relative);
                        Directory.CreateDirectory(Path.GetDirectoryName(to));
                        File.Copy(Path.Combine(source, entry.Relative), to);
                        if (!entry.Matches(staging.FullName)) throw new IOException("发布包文件不完整：" + entry.Relative + "。请重新下载并完整解压。");
                    }
                    Directory.Move(staging.FullName, target);
                } finally {
                    if (Directory.Exists(staging.FullName)) Directory.Delete(staging.FullName, true);
                }
                return Path.Combine(target, Engine);
            } finally { install.ReleaseMutex(); }
        }
    }

    // .NET Framework exposes the Windows argument string, not an ArgumentList.
    private static string Quote(string value) {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char ch in value) {
            if (ch == '\\') { slashes++; continue; }
            result.Append('\\', ch == '"' ? slashes * 2 + 1 : slashes);
            result.Append(ch);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }

    [STAThread]
    private static int Main(string[] args) {
        Application.EnableVisualStyles();
        bool quiet = args.Contains("--quiet-start");
        try {
            var assembly = Assembly.GetExecutingAssembly();
            string inventory;
            using (var reader = new StreamReader(assembly.GetManifestResourceStream("runtime-files"), Encoding.UTF8))
                inventory = reader.ReadToEnd();
            string version = assembly.GetName().Version.ToString(3);
            bool usingTemp;
            string exe = PrepareRuntime(version, inventory, out usingTemp);
            if (usingTemp) args = args.Concat(new[] { "--kanshan-release-launcher=" + assembly.Location }).ToArray();
            using (var child = Process.Start(new ProcessStartInfo(exe, String.Join(" ", args.Select(Quote))) {
                UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe)
            })) {
                if (child == null) throw new IOException("Windows 未能启动看山运行环境。");
                if (!child.WaitForExit(2000)) return 0;
                if (child.ExitCode == 71) return 71; // Electron already explained the startup error.
                if (child.ExitCode == 0) return 0;
                if (child.ExitCode != 72) throw new IOException("运行环境已退出，错误码 0x" + child.ExitCode.ToString("X8") +
                    "。\n请将原始 ZIP 完整解压到「下载」或「桌面」，再打开「" + Product + ".exe」。\n位置：" + exe);
                // A genuine second launch hands off to the current instance. An
                // older copy may own the profile and must retain any unsent draft.
                if (!quiet && !Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Engine)).Any(p => {
                    using (p) { try { return String.Equals(p.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase); }
                    catch (System.ComponentModel.Win32Exception) { return false; } catch (InvalidOperationException) { return false; } }
                })) MessageBox.Show("另一个看山实例已接到打开请求。要使用这次下载的版本，请先保存草稿，从托盘退出旧看山，再双击启动。", Product);
                return 0;
            }
        } catch (Exception error) {
            MessageBox.Show(Product + "启动失败。\n\n" + error.Message, Product, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
