using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Map = System.Collections.Generic.Dictionary<string, object>;

// A short-lived tool page inside the main window. A page can only send
// commands to its original host while it is the active local document.
internal sealed class ToolPane : WebView2 {
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly TaskCompletionSource<bool> shown = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
    readonly Uri page;
    readonly Action<ToolPane, Map> navigate;
    readonly int targetRequest;
    TaskCompletionSource<bool> leaving;
    int leaveRequest;
    bool failed;
    bool navigating;
    bool acceptsCommands;

    public ToolPane(Uri origin, int request, bool dark, Action<ToolPane, Map> navigate) {
        this.navigate = navigate;
        page = new Uri(origin, "desktop.html");
        targetRequest = request;
        DefaultBackgroundColor = dark ? System.Drawing.Color.FromArgb(32, 44, 55) : System.Drawing.Color.White;
    }

    public async Task LoadTool(Service service, CoreWebView2Environment env, object target) {
        await EnsureCoreWebView2Async(env);
        var core = CoreWebView2;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        service.ConnectPanel(core.CookieManager);
        core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e) {
            if (!navigating && e.Uri == page.AbsoluteUri) {
                navigating = true;
                return;
            }
            // File downloads use blob URLs created by the local export routine.
            if (e.Uri.StartsWith("blob:" + service.Origin.AbsoluteUri, StringComparison.Ordinal)) return;
            e.Cancel = true;
            if (e.IsUserInitiated) OpenExternal(e.Uri);
        };
        core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e) {
            e.Handled = true;
            if (e.IsUserInitiated) OpenExternal(e.Uri);
        };
        core.NavigationCompleted += delegate(object sender, CoreWebView2NavigationCompletedEventArgs e) {
            if (!e.IsSuccess && !acceptsCommands) Fail("工具页面加载失败，请返回笔记后重试。");
        };
        core.ProcessFailed += delegate(object sender, CoreWebView2ProcessFailedEventArgs e) {
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) {
                Fail("工具页面意外关闭，请重新打开。");
            }
        };
        core.WebMessageReceived += delegate(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
            if (e.Source != page.AbsoluteUri || failed) return;
            var data = json.DeserializeObject(e.WebMessageAsJson);
            if (data as string == "ready" && !acceptsCommands) {
                acceptsCommands = true;
                core.PostWebMessageAsJson(json.Serialize(target));
                return;
            }
            if (!acceptsCommands) return;
            if (data as string == "markdown") {
                OpenExternalFolder();
                return;
            }
            var message = data as Map;
            if (message == null) return;
            string type = message.Str("type");
            if (type == "leave") {
                if (leaving != null && message.Str("request") == leaveRequest.ToString())
                    leaving.TrySetResult(message.Yes("ok"));
                return;
            }
            if (message.ContainsKey("request") && message.Str("request") != targetRequest.ToString()) return;
            if (type == "error") {
                if (!shown.Task.IsCompleted) Fail(message.Str("message"));
                return;
            }
            if (type == "shown") {
                shown.TrySetResult(true);
            } else if (type == "openNote" || type == "view" || type == "insert" || type == "openPanel" ||
                       type == "back" || type == "lock" || type=="newNote" || type=="openFile" || type=="search" || type=="publish") {
                shown.TrySetResult(true);
                Dispatcher.BeginInvoke(new Action(delegate { navigate(this, message); }));
            }
        };
        core.Navigate(page.AbsoluteUri);
        if (await Task.WhenAny(shown.Task, Task.Delay(25000)) != shown.Task)
            throw new TimeoutException("工具加载超时，请检查本机笔记服务。");
        await shown.Task;
    }

    void OpenExternal(string url) {
        Uri uri;
        if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != "http" && uri.Scheme != "https")) return;
        if (uri.GetLeftPart(UriPartial.Authority) == page.GetLeftPart(UriPartial.Authority)) return;
        try { Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true }); }
        catch (Exception error) { System.Windows.MessageBox.Show(error.Message, "打开链接失败"); }
    }

    static void OpenExternalFolder() {
        var path = Path.Combine(Service.Data, "Markdown");
        if (Directory.Exists(path)) Process.Start("explorer.exe", "\"" + path + "\"");
    }

    void Fail(string message) {
        failed = true;
        shown.TrySetException(new IOException(message));
        if (leaving != null) leaving.TrySetResult(false);
    }

    public void ApplyTheme(bool dark) {
        if (acceptsCommands && !failed)
            CoreWebView2.PostWebMessageAsJson(json.Serialize(new { command = "theme", dark }));
    }

    public async Task<bool> CanLeave() {
        if (!acceptsCommands || failed) return true;
        if (leaving != null) return await leaving.Task;
        leaving = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        try {
            CoreWebView2.PostWebMessageAsJson(json.Serialize(new { command = "leave", request = ++leaveRequest }));
            if (await Task.WhenAny(leaving.Task, Task.Delay(35000)) != leaving.Task)
                throw new IOException("当前操作仍待确认，请保存后再离开。");
            return await leaving.Task;
        } finally {
            leaving = null;
        }
    }
}
