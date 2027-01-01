using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Map = System.Collections.Generic.Dictionary<string,object>;

internal static class Json {
    internal static string Str(this Map m, string name) {
        object v;
        return m!=null && m.TryGetValue(name,out v) && v!=null ? v.ToString() : "";
    }
    internal static bool Yes(this Map m, string name) { return m.Str(name)=="True"; }
    internal static Map Child(this Map m,string name) {
        object value;
        return m!=null && m.TryGetValue(name,out value) ? value as Map : null;
    }
    internal static object[] Rows(this Map m,string name) {
        object value;
        if (m==null || !m.TryGetValue(name,out value)) return new object[0];
        var items=value as System.Collections.IEnumerable;
        return items!=null && !(value is string) ? System.Linq.Enumerable.ToArray(System.Linq.Enumerable.Cast<object>(items)) : new object[0];
    }
}

internal sealed class NotebookApiException : IOException {
    public readonly int Status;
    public readonly string Code;
    public NotebookApiException(int status,string message,string code=""):base(message) {
        Status=status;
        Code=code;
    }
}

internal sealed class Service : IDisposable {
    public static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
#if SMOKE
    public static readonly string Data = Path.Combine(Root,"desktop","cache","qa-"+Guid.NewGuid().ToString("N"));
#else
    public static readonly string Data = Path.GetFullPath(Environment.GetEnvironmentVariable("UPNOTE_DATA_DIR") ?? Path.Combine(Root,"data"));
#endif
    readonly HttpClientHandler transport = new HttpClientHandler { UseProxy=false, AllowAutoRedirect=false };
    readonly HttpClient http;
    public Service() { http = new HttpClient(transport); }
    // Both parts of the desktop app share the local service's unlock lifetime.
    internal void ConnectPanel(Microsoft.Web.WebView2.Core.CoreWebView2CookieManager manager) {
        var session = transport.CookieContainer.GetCookies(Origin)["nb_session"];
        if (session == null) throw new IOException("本地笔记会话已失效，请重新打开应用。");
        var cookie = manager.CreateCookie(session.Name, session.Value, Origin.Host, "/");
        cookie.IsHttpOnly = true;
        cookie.SameSite = Microsoft.Web.WebView2.Core.CoreWebView2CookieSameSiteKind.Strict;
        manager.AddOrUpdateCookie(cookie);
    }
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength=64000000 };
    Process worker;
    public bool OwnsWorker {get{return worker!=null && !worker.HasExited;}}
    public Uri Origin { get {return http.BaseAddress;} }
    public async Task Start() {
        Directory.CreateDirectory(Data);
        var start = new ProcessStartInfo(Path.Combine(Root,@"runtime\node.exe"),"src/server.js --desktop") {
            WorkingDirectory=Root,UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true
        };
        start.EnvironmentVariables["UPNOTE_DATA_DIR"]=Data;
        worker = Process.Start(start);
        var listen = worker.StandardOutput.ReadLineAsync();
        if (await Task.WhenAny(listen,Task.Delay(45000))!=listen) throw new IOException("本地服务启动超时");
        string line=await listen;
        if (line=="LEGACY") throw new IOException("旧版仍在运行。请保存并关闭旧窗口，运行“停止笔记本.bat”后再打开 AlexNote。");
        int port;
        if (line==null || !line.StartsWith("PORT ") || !int.TryParse(line.Substring(5),out port))
            throw new IOException("无法打开笔记库，请查看 data/logs/server.log");
        http.BaseAddress=new Uri("http://127.0.0.1:"+port+"/");
        http.DefaultRequestHeaders.Add("X-Requested-With","XMLHttpRequest");
        http.Timeout=TimeSpan.FromSeconds(35);
        await http.GetStringAsync("desktop.html");
    }
    public async Task<Map> Call(string url,object payload=null,string method=null) {
        using (var req=new HttpRequestMessage(new HttpMethod(method??(payload==null?"GET":"POST")),"local-api/"+url)) {
            if (payload!=null) req.Content=new StringContent(json.Serialize(payload),Encoding.UTF8,"application/json");
            using (var resp=await http.SendAsync(req)) {
                var m=json.Deserialize<Map>(await resp.Content.ReadAsStringAsync());
                if (!resp.IsSuccessStatusCode) throw new NotebookApiException((int)resp.StatusCode,m.Str("message"),m.Str("code"));
                return m;
            }
        }
    }
    public async Task<Map> Attach(byte[] contents,string name,string note) {
        using (var bytes=new ByteArrayContent(contents)) {
            bytes.Headers.ContentType=new System.Net.Http.Headers.MediaTypeHeaderValue("image/png");
            using (var resp=await http.PostAsync("local-api/attachments?name="+Uri.EscapeDataString(name)+"&noteId="+note,bytes)) {
                resp.EnsureSuccessStatusCode();
                return json.Deserialize<Map>(await resp.Content.ReadAsStringAsync());
            }
        }
    }
    public void Dispose() {
        http.Dispose();
        if (worker!=null) {
            if (!worker.HasExited) { worker.StandardInput.Close(); worker.WaitForExit(15000); }
            worker.Dispose();
        }
    }
}

// Keep separately opened files outside the notebook and its sync queue.
internal sealed class MarkdownFile {
    internal readonly string FileName;
    internal string Text;
    readonly bool bom, crlf;
    byte[] last;
    internal MarkdownFile(string name) {
        FileName=Path.GetFullPath(name);
        last=File.ReadAllBytes(FileName);
        bom=last.Length>=3 && last[0]==239 && last[1]==187 && last[2]==191;
        Text=new UTF8Encoding(false,true).GetString(last,bom?3:0,last.Length-(bom?3:0));
        crlf=Text.Contains("\r\n");
        Text=Text.Replace("\r\n","\n");
    }
    internal void Save(string text) {
        var tmp=FileName+"."+Guid.NewGuid().ToString("N")+".tmp";
        try {
            File.WriteAllText(tmp,crlf?text.Replace("\n","\r\n"):text,new UTF8Encoding(bom));
            var bytes=File.ReadAllBytes(tmp);
            if (!File.Exists(FileName) || !System.Linq.Enumerable.SequenceEqual(File.ReadAllBytes(FileName),last))
                throw new IOException("原文件已在外部修改或移动。请用 Ctrl+Shift+S 另存后再打开原文件。");
            File.Replace(tmp,FileName,null);
            last=bytes;
            Text=text;
        } finally { if (File.Exists(tmp)) File.Delete(tmp); }
    }
}
