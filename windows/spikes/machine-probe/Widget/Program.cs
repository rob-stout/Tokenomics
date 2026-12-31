using System.Runtime.InteropServices;
using Microsoft.Windows.Widgets.Providers;
using WinRT;

namespace ProbeWidget;

/// Phase 0: does Windows start our widget provider, and does it accept a card with a drawn ring?
static class Program
{
    public const string ProviderId = "7B0C5E0A-3C0F-4B53-9E0B-52C1D2F0A6E1";
    static readonly string LogPath = Path.Combine(Windows.Storage.ApplicationData.Current.LocalFolder.Path, "widget.log");

    public static void Log(string line)
    {
        lock (LogPath) File.AppendAllText(LogPath, line + Environment.NewLine);
    }

    [DllImport("ole32.dll")]
    static extern int CoRegisterClassObject([MarshalAs(UnmanagedType.LPStruct)] Guid id, [MarshalAs(UnmanagedType.IUnknown)] object factory, uint context, uint flags, out uint cookie);
    [DllImport("ole32.dll")] static extern int CoRevokeClassObject(uint cookie);

    [MTAThread]
    static void Main()
    {
        Log("started by Windows");
        try
        {
            ComWrappersSupport.InitializeComWrappers();
            Marshal.ThrowExceptionForHR(CoRegisterClassObject(Guid.Parse(ProviderId), new Factory(), 0x4, 0x1, out var cookie));
            Log("class registered");
            try { Log($"widget service reachable, pinned={WidgetManager.GetDefault().GetWidgetInfos()?.Length ?? 0}"); }
            catch (Exception e) { Log($"widget service: {e.GetType().Name} 0x{e.HResult:X8} {e.Message}"); }
            Thread.Sleep(TimeSpan.FromSeconds(60));
            CoRevokeClassObject(cookie);
        }
        catch (Exception e) { Log($"FAILED {e}"); }
    }
}

[ComImport, ComVisible(false), InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("00000001-0000-0000-C000-000000000046")]
interface IClassFactory
{
    [PreserveSig] int CreateInstance(nint outer, ref Guid iid, out nint instance);
    [PreserveSig] int LockServer(bool locked);
}

[ComVisible(true)]
sealed class Factory : IClassFactory
{
    public int CreateInstance(nint outer, ref Guid iid, out nint instance)
    {
        instance = 0;
        if (outer != 0) return unchecked((int)0x80040110); // CLASS_E_NOAGGREGATION
        var provider = MarshalInspectable<IWidgetProvider>.FromManaged(new Provider());
        try
        {
            var hr = Marshal.QueryInterface(provider, in iid, out instance);
            Program.Log($"provider created, hr=0x{hr:X8}");
            return hr;
        }
        finally { Marshal.Release(provider); }
    }

    public int LockServer(bool locked) => 0;
}

sealed partial class Provider : IWidgetProvider
{
    static void Send(string id)
    {
        var ring = Convert.ToBase64String(File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "ring.png")));
        var card = $$"""
            {"type":"AdaptiveCard","$schema":"http://adaptivecards.io/schemas/adaptive-card.json","version":"1.5","body":[
              {"type":"ColumnSet","columns":[
                {"type":"Column","width":"auto","items":[{"type":"Image","url":"data:image/png;base64,{{ring}}","width":"64px","altText":"Claude, 42% used"}]},
                {"type":"Column","width":"stretch","verticalContentAlignment":"Center","items":[
                  {"type":"TextBlock","text":"Claude","weight":"Bolder"},{"type":"TextBlock","text":"42% used","spacing":"None"}]}]}]}
            """;
        try
        {
            WidgetManager.GetDefault().UpdateWidget(new WidgetUpdateRequestOptions(id) { Template = card, Data = "{}" });
            Program.Log($"card sent, {card.Length} characters");
        }
        catch (Exception e) { Program.Log($"card refused: 0x{e.HResult:X8} {e.Message}"); }
    }

    public void CreateWidget(WidgetContext context) { Program.Log($"pinned {context.DefinitionId} {context.Size}"); Send(context.Id); }
    public void DeleteWidget(string widgetId, string customState) => Program.Log("unpinned");
    public void OnActionInvoked(WidgetActionInvokedArgs args) => Program.Log($"action {args.Verb}");
    public void OnWidgetContextChanged(WidgetContextChangedArgs args) { Program.Log($"resized {args.WidgetContext.Size}"); Send(args.WidgetContext.Id); }
    public void Activate(WidgetContext context) { Program.Log("visible"); Send(context.Id); }
    public void Deactivate(string widgetId) => Program.Log("hidden");
}
