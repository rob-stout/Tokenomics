using System.Diagnostics;

namespace MachineProbe;

/// When the packaged app opens a terminal, do installs in it land on the real PC, or in the
/// package's private copy of AppData and the registry? Windows runs a packaged app's children outside
/// the package by default. (DESKTOP_APP_BREAKAWAY_OVERRIDE does the opposite of its name: it forces them in.)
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

        Try("viaCmdStart", () => Process.Start(new ProcessStartInfo("cmd.exe", "/c start \"\" powershell.exe " + Shell("viaCmdStart")) { UseShellExecute = false })!.Id);
        // The real thing: the official commands, in a visible window.
        Try("direct", () => Process.Start(new ProcessStartInfo("powershell.exe", Shell("direct",
            "irm https://claude.ai/install.ps1 | iex; Set-Content \"$d\\claude-done.txt\" $LASTEXITCODE; npm.cmd install -g @openai/codex; Set-Content \"$d\\codex-done.txt\" $LASTEXITCODE")) { UseShellExecute = false })!.Id);
        record("finished", true);
    }
}
