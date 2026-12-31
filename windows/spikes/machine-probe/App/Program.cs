using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Interop;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Win32;
using Windows.UI.Notifications;

namespace MachineProbe;

/// Throwaway Phase 0 probe: tries each Windows feature once and records what happened.
/// Results are rewritten after every step, so a hang still shows how far it got.
static class Program
{
    static readonly Dictionary<string, object?> Results = new();
    static string outDir = "";

    static void Record(string key, object? value)
    {
        Results[key] = value;
        File.WriteAllText(Path.Combine(outDir, "probe.json"),
            JsonSerializer.Serialize(Results, new JsonSerializerOptions { WriteIndented = true }));
    }

    static void Try(string key, Func<object?> step)
    {
        try { Record(key, step()); }
        catch (Exception e) { Record(key, $"FAILED {e.GetType().Name}: {e.Message}"); }
    }

    static string? PackageFamily()
    {
        try { return Windows.ApplicationModel.Package.Current.Id.FamilyName; }
        catch (InvalidOperationException) { return null; }
    }

    [STAThread]
    static void Main(string[] args)
    {
        var family = PackageFamily();
        // The real LocalState path, not redirected AppData: other programs must be able to read it.
        outDir = family is null
            ? Environment.GetEnvironmentVariable("PROBE_OUT") ?? Path.GetTempPath()
            : Windows.Storage.ApplicationData.Current.LocalFolder.Path;
        Directory.CreateDirectory(outDir);
        Record("packageFamily", family);
        Record("os", Environment.OSVersion.VersionString);
        Record("arch", RuntimeInformation.ProcessArchitecture.ToString());

        if (args is ["flyout", var theme]) { Flyout.Run(theme == "dark", Record); return; }

        var modeFile = Path.Combine(outDir, "mode.txt");
        if (File.Exists(modeFile) && File.ReadAllText(modeFile).Trim() == "cli") { CliInstall.Run(Record); return; }

        if (family is not null)
        {
            // First key is excluded from virtualization in the manifest; the second is the control.
            foreach (var host in new[] { "com.tokenomics.probe", "com.tokenomics.control" })
                Try($"registry:{host}", () =>
                {
                    using var k = Registry.CurrentUser.CreateSubKey($@"Software\Google\Chrome\NativeMessagingHosts\{host}");
                    k.SetValue("", Path.Combine(outDir, "host.json"));
                    return "written";
                });
            Try("toast", () =>
            {
                var xml = ToastNotificationManager.GetTemplateContent(ToastTemplateType.ToastText01);
                xml.GetElementsByTagName("text")[0].AppendChild(xml.CreateTextNode("Tokenomics probe toast"));
                var notifier = ToastNotificationManager.CreateToastNotifier();
                notifier.Show(new ToastNotification(xml));
                return $"shown, setting={notifier.Setting}";
            });
        }

        var app = new Application();
        var web = new WebView2();
        var window = new Window
        {
            Title = "Tokenomics machine probe", Width = 400, Height = 500, Topmost = true,
            Left = 40, Top = 40, Content = web,
        };
        window.Loaded += async (_, _) =>
        {
            Record("window", "loaded");
            Try("tray", () => TrayIcon.Add(new WindowInteropHelper(window).Handle));
            try
            {
                var env = await Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(
                    null, Path.Combine(Path.GetTempPath(), "tokenomics-probe-webview"),
                    new(Environment.GetEnvironmentVariable("PROBE_BROWSER_ARGS")));
                await web.EnsureCoreWebView2Async(env);
                Record("webviewVersion", env.BrowserVersionString);
                web.NavigationCompleted += async (_, e) =>
                {
                    Record("webviewNavigation", e.IsSuccess);
                    Record("webviewFont", await web.ExecuteScriptAsync(
                        "(() => { const c = document.createElement('canvas').getContext('2d'); const w = f => { c.font = `40px ${f}`; return c.measureText('Usage 42% resets').width; };" +
                        "return Object.fromEntries(['Segoe UI Variable','Segoe UI Variable Text','Segoe UI Variable Display','Segoe UI'].map(f => [f, w(`'${f}',monospace`) !== w('monospace')])); })()"));
                };
                web.NavigateToString("<title>probe</title><body style='font:20px Segoe UI Variable Text;background:#0b1a29;color:#fff'>WebView2 works <b>42%</b>");
            }
            catch (Exception ex) { Record("webview", $"FAILED {ex.GetType().Name}: {ex.Message}"); }
            await Task.Delay(TimeSpan.FromSeconds(5));
            Try("trayRect", TrayIcon.Rect);
            Record("finished", true);
            await Task.Delay(TimeSpan.FromSeconds(20)); // time for the script to take screenshots
            TrayIcon.Remove();
            app.Shutdown();
        };
        app.Run(window);
    }
}

static class TrayIcon
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Data
    {
        public int cbSize; public nint hWnd; public int uID; public int uFlags; public int uCallbackMessage; public nint hIcon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szTip;
        public int dwState; public int dwStateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szInfo;
        public int uVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string szInfoTitle;
        public int dwInfoFlags; public Guid guidItem; public nint hBalloonIcon;
    }
    [StructLayout(LayoutKind.Sequential)] struct Identifier { public int cbSize; public nint hWnd; public int uID; public Guid guidItem; }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern bool Shell_NotifyIconW(int msg, ref Data d);
    [DllImport("shell32.dll")] static extern int Shell_NotifyIconGetRect(ref Identifier id, out RECT r);
    [DllImport("user32.dll")] static extern nint LoadIconW(nint inst, nint name);

    static Data data;

    public static object Add(nint hwnd)
    {
        data = new Data
        {
            cbSize = Marshal.SizeOf<Data>(), hWnd = hwnd, uID = 1, uFlags = 0x2 | 0x4,
            hIcon = LoadIconW(0, 32516 /* IDI_INFORMATION */), szTip = "Tokenomics probe",
        };
        return Shell_NotifyIconW(0, ref data) ? "added" : "REFUSED (no taskbar?)";
    }

    public static object Rect()
    {
        var id = new Identifier { cbSize = Marshal.SizeOf<Identifier>(), hWnd = data.hWnd, uID = 1 };
        var hr = Shell_NotifyIconGetRect(ref id, out var r);
        return hr == 0 ? $"{r.L},{r.T},{r.R},{r.B}" : $"FAILED 0x{hr:X8}";
    }

    public static void Remove() => Shell_NotifyIconW(2, ref data);
}
