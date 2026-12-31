using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace MachineProbe;

/// Can a borderless WPF window show Windows' acrylic through a transparent WebView2,
/// and how fast does it reopen when the page is kept warm?
static class Flyout
{
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(nint hwnd, int attr, ref int value, int size);
    [StructLayout(LayoutKind.Sequential)] struct Margins { public int L, R, T, B; }
    [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(nint hwnd, ref Margins m);

    static string Page(bool dark) => $$"""
        <!doctype html><style>
        :root{--ink:{{(dark ? "255,255,255" : "0,0,0")}}} body{margin:0;padding:16px;font:14px 'Segoe UI Variable Text';color:rgba(var(--ink),.85);background:transparent}
        h1{font:600 20px 'Segoe UI Variable Display';margin:0 0 16px} .row{display:flex;justify-content:space-between;font-variant-numeric:tabular-nums} small{font-size:12px;color:rgba(var(--ink),.62)}
        .bar{height:6px;border-radius:3px;background:rgba(var(--ink),.12);margin:6px 0 4px;position:relative} .bar i{position:absolute;inset:0 auto 0 0;border-radius:3px;background:rgba(var(--ink),{{(dark ? ".5" : ".55")}})}
        .bar b{position:absolute;top:0;width:6px;height:6px;border-radius:3px;background:rgb(var(--ink))} section{margin-bottom:20px}
        </style><h1>Claude</h1>
        <section><div class=row><span>5-Hour Window</span><span>42%</span></div><div class=bar><i style="width:42%"></i><b style="left:60%"></b></div><small>Resets in 3h 11m</small></section>
        <section><div class=row><span>7-Day Window</span><span>18%</span></div><div class=bar><i style="width:18%"></i><b style="left:35%"></b></div><small>Resets Sunday</small></section>
        """;

    public static void Run(bool dark, Action<string, object?> record)
    {
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var web = new WebView2 { DefaultBackgroundColor = System.Drawing.Color.Transparent };
        var area = SystemParameters.WorkArea;
        var window = new Window
        {
            WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, ShowInTaskbar = false, Topmost = true,
            Width = 360, Height = 260, Left = area.Right - 372, Top = area.Bottom - 272,
            Background = Brushes.Transparent, Content = web,
        };
        window.SourceInitialized += (_, _) =>
        {
            var hwnd = new WindowInteropHelper(window).Handle;
            HwndSource.FromHwnd(hwnd)!.CompositionTarget!.BackgroundColor = Colors.Transparent;
            int isDark = dark ? 1 : 0, round = 2, acrylic = 3;
            var all = new Margins { L = -1, R = -1, T = -1, B = -1 };
            record("dwm", new[]
            {
                DwmSetWindowAttribute(hwnd, 20, ref isDark, 4), DwmSetWindowAttribute(hwnd, 33, ref round, 4),
                DwmExtendFrameIntoClientArea(hwnd, ref all), DwmSetWindowAttribute(hwnd, 38, ref acrylic, 4),
            });
        };
        app.Startup += async (_, _) =>
        {
            try
            {
                var cold = Stopwatch.StartNew();
                window.Show();
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Path.GetTempPath(), "tokenomics-flyout-webview"));
                await web.EnsureCoreWebView2Async(env);
                var loaded = new TaskCompletionSource();
                web.NavigationCompleted += (_, _) => loaded.TrySetResult();
                web.NavigateToString(Page(dark));
                await loaded.Task;
                record("coldOpenMs", cold.ElapsedMilliseconds);

                var times = new List<long>();
                for (var i = 0; i < 20; i++)
                {
                    window.Hide();
                    await Task.Delay(150);
                    var warm = Stopwatch.StartNew();
                    window.Show();
                    window.Activate();
                    // Two animation frames: the first is scheduled, the second means one was painted.
                    var painted = new TaskCompletionSource();
                    void Done(object? s, CoreWebView2WebMessageReceivedEventArgs e) => painted.TrySetResult();
                    web.CoreWebView2.WebMessageReceived += Done;
                    await web.ExecuteScriptAsync("requestAnimationFrame(()=>requestAnimationFrame(()=>chrome.webview.postMessage(1)))");
                    await Task.WhenAny(painted.Task, Task.Delay(3000));
                    web.CoreWebView2.WebMessageReceived -= Done;
                    times.Add(painted.Task.IsCompleted ? warm.ElapsedMilliseconds : -1);
                }
                times.Sort();
                record("warmOpenMs", $"median {times[10]}, worst {times[^1]}, lowest {times[0]}");
            }
            catch (Exception e) { record("flyout", $"FAILED {e.GetType().Name}: {e.Message}"); }
            record("finished", true);
        };
        app.Run();
    }
}
