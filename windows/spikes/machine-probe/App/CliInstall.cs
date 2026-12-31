using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

namespace MachineProbe;

/// When the packaged app opens a terminal, do installs in it land on the real PC, or in the
/// package's private copy of AppData and the registry? Three ways of opening one are compared.
static class CliInstall
{
    const string Marker = "$n='NAME'; $d=\"$env:APPDATA\\tokenomics-probe\"; New-Item -ItemType Directory -Force $d | Out-Null; " +
        "Set-Content \"$d\\$n.txt\" ok; New-Item -Force \"HKCU:\\Software\\tokenomics-probe-$n\" | Out-Null; ";

    public static void Run(Action<string, object?> record)
    {
        void Try(string way, Func<object> start)
        {
            try { record($"start:{way}", start()); } catch (Exception e) { record($"start:{way}", $"FAILED {e.GetType().Name}: {e.Message}"); }
        }
        static string Shell(string name, string then = "") => $"-NoProfile -ExecutionPolicy Bypass -EncodedCommand " +
            Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(Marker.Replace("NAME", name) + then));

        Try("direct", () => Process.Start(new ProcessStartInfo("powershell.exe", Shell("direct")) { UseShellExecute = false })!.Id);
        Try("viaCmdStart", () => Process.Start(new ProcessStartInfo("cmd.exe", "/c start \"\" powershell.exe " + Shell("viaCmdStart")) { UseShellExecute = false })!.Id);
        // The real thing: Claude Code's official command, in a visible window, outside the package.
        Try("breakaway", () => StartOutsidePackage("powershell.exe " + Shell("breakaway",
            "irm https://claude.ai/install.ps1 | iex; Set-Content \"$d\\claude-done.txt\" $LASTEXITCODE; npm.cmd install -g @openai/codex; Set-Content \"$d\\codex-done.txt\" $LASTEXITCODE")));
        record("finished", true);
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo
    {
        public int cb; public nint r1, desktop, title; public int x, y, w, h, cw, ch, fill, flags; public short show, r2; public nint r3, i, o, e;
        public nint attributes;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public nint process, thread; public int pid, tid; }
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(nint list, int count, int flags, ref nint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(nint list, uint flags, nint attribute, ref int value, nint size, nint prev, nint ret);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string? app, System.Text.StringBuilder cmd, nint pa, nint ta, bool inherit, uint flags, nint env, string? dir, ref StartupInfo si, out ProcessInfo pi);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(nint handle);

    static object StartOutsidePackage(string command)
    {
        nint size = 0;
        InitializeProcThreadAttributeList(0, 1, 0, ref size); // first call only reports the size needed
        var list = Marshal.AllocHGlobal(size);
        try
        {
            if (!InitializeProcThreadAttributeList(list, 1, 0, ref size)) throw new System.ComponentModel.Win32Exception();
            var policy = 0x04; // PROCESS_CREATION_DESKTOP_APP_BREAKAWAY_OVERRIDE
            if (!UpdateProcThreadAttribute(list, 0, 0x00020012 /* PROC_THREAD_ATTRIBUTE_DESKTOP_APP_POLICY */, ref policy, 4, 0, 0)) throw new System.ComponentModel.Win32Exception();
            var si = new StartupInfo { cb = Marshal.SizeOf<StartupInfo>(), attributes = list };
            const uint newConsole = 0x10, extendedStartup = 0x80000;
            if (!CreateProcessW(null, new(command), 0, 0, false, newConsole | extendedStartup, 0, null, ref si, out var pi)) throw new System.ComponentModel.Win32Exception();
            CloseHandle(pi.process); CloseHandle(pi.thread);
            return pi.pid;
        }
        finally { Marshal.FreeHGlobal(list); }
    }
}
