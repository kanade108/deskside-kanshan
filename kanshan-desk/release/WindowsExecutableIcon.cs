using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

// The pinned Windows x64 Electron runtime uses application icon group 1, en-US.
// Supply a staged copy. The build keeps all of Electron's other PE resources.
public static class WindowsExecutableIcon {
    [DllImport("version.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFileVersionInfoSize(string file, out uint handle);
    [DllImport("version.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool GetFileVersionInfo(string file, uint handle, uint size, byte[] data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name,
        ushort language, byte[] data, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EndUpdateResource(IntPtr update, bool discard);

    private static void Set(IntPtr update, int type, int id, byte[] bytes) {
        if (!UpdateResource(update, (IntPtr)type, (IntPtr)id, 1033, bytes, (uint)bytes.Length))
            throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    private static byte[] BrandVersion(string executable) {
        uint unused;
        uint size = GetFileVersionInfoSize(executable, out unused);
        if (size == 0) throw new Win32Exception(Marshal.GetLastWin32Error());
        byte[] buffer = new byte[size];
        if (!GetFileVersionInfo(executable, 0, size, buffer))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        // GetFileVersionInfo can append MUI bookkeeping after VS_VERSION_INFO.
        Array.Resize(ref buffer, BitConverter.ToUInt16(buffer, 0));
        foreach (string key in new[] { "FileDescription", "ProductName" }) {
            byte[] label = Encoding.Unicode.GetBytes(key + "\0");
            // The new title fits inside the pinned runtime's existing "Electron" leaf.
            // Keep all parent lengths, file versions, copyright and translations intact.
            byte[] title = Encoding.Unicode.GetBytes("\u684c\u8fb9\u6709\u5c71\0");
            bool found = false;
            for (int block = 0; block + 6 + label.Length < buffer.Length; block += 4) {
                if (BitConverter.ToUInt16(buffer, block + 4) != 1 ||
                    Encoding.Unicode.GetString(buffer, block + 6, label.Length) != key + "\0") continue;
                int offset = (block + 6 + label.Length + 3) & ~3;
                int oldLength = BitConverter.ToUInt16(buffer, block + 2) * 2;
                if (offset + oldLength > buffer.Length || oldLength < title.Length ||
                    Encoding.Unicode.GetString(buffer, offset, oldLength).TrimEnd('\0') != "Electron")
                    throw new InvalidDataException("Unexpected Electron version field: " + key);
                Array.Clear(buffer, offset, oldLength);
                Buffer.BlockCopy(title, 0, buffer, offset, title.Length);
                Buffer.BlockCopy(BitConverter.GetBytes((ushort)(title.Length / 2)), 0, buffer, block + 2, 2);
                found = true;
                break;
            }
            if (!found) throw new InvalidDataException("Missing Electron version field: " + key);
        }
        return buffer;
    }

    public static void Write(string executable, string iconFile) {
        byte[] icon = File.ReadAllBytes(iconFile);
        if (icon.Length < 6 || BitConverter.ToUInt32(icon, 0) != 0x00010000)
            throw new InvalidDataException("Expected a Windows ICO file.");
        int count = BitConverter.ToUInt16(icon, 4);
        if (count == 0 || 6 + 16 * count > icon.Length)
            throw new InvalidDataException("Invalid icon directory.");

        byte[] version = BrandVersion(executable);
        byte[] group = new byte[6 + 14 * count];
        Buffer.BlockCopy(icon, 0, group, 0, 6);
        IntPtr update = BeginUpdateResource(executable, false);
        if (update == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        bool commit = false;
        try {
            for (int i = 0; i < count; ++i) {
                int entry = 6 + i * 16;
                uint size = BitConverter.ToUInt32(icon, entry + 8);
                uint start = BitConverter.ToUInt32(icon, entry + 12);
                if (size == 0 || (long)start + size > icon.Length)
                    throw new InvalidDataException("Invalid icon image.");
                byte[] frame = new byte[size];
                Buffer.BlockCopy(icon, (int)start, frame, 0, (int)size);
                Set(update, 3, i + 1, frame);
                // ICO stores a 32-bit file offset; RT_GROUP_ICON stores a 16-bit RT_ICON ID.
                int target = 6 + i * 14;
                Buffer.BlockCopy(icon, entry, group, target, 12);
                Buffer.BlockCopy(BitConverter.GetBytes((ushort)(i + 1)), 0, group, target + 12, 2);
            }
            Set(update, 14, 1, group);
            // Electron also uses this resource to name its Windows notification shortcut.
            Set(update, 16, 1, version);
            commit = true;
        } finally {
            if (!EndUpdateResource(update, !commit) && commit)
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }
}
