using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Threading;
using Map=System.Collections.Generic.Dictionary<string,object>;

// Exercise the release assembly inside an extracted portable package. The
// account, database, network endpoints and Markdown folder are disposable.
class ReleaseAuthoring {
    const BindingFlags Flags=BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public;
    static Window window;
    static Type desk;
    static int exit=1;
    static object Field(string name) {return desk.GetField(name,Flags).GetValue(window);}
    static Task Call(string name,params object[] args) {return (Task)desk.GetMethod(name,Flags).Invoke(window,args);}
    static Task<Map> Api(string path,object body=null,string method=null) {
        var service=Field("service");
        return (Task<Map>)service.GetType().GetMethod("Call").Invoke(service,new object[]{path,body,method});
    }
    static T Find<T>(DependencyObject root,string name) where T:DependencyObject {
        if(root is T && AutomationProperties.GetName(root)==name)return (T)root;
        foreach(var child in LogicalTreeHelper.GetChildren(root).OfType<DependencyObject>()) {
            var found=Find<T>(child,name);
            if(found!=null)return found;
        }
        return null;
    }
    static void Check(bool condition,string description) {
        if(!condition)throw new InvalidOperationException(description);
    }
    static async Task Click(string field,string action) {
        var button=Find<Button>((DependencyObject)Field(field),action);
        Check(button!=null && button.IsEnabled && button.IsVisible,"找不到可用操作 "+action);
        button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        for(int step=0;step<700 && (bool)Field("busy");step++)await Task.Delay(50);
        Check(!(bool)Field("busy"),"等待超时 "+action);
        window.UpdateLayout();
        Check(Application.Current.Windows.Count==1,"额外的窗口 "+action);
    }
    static Map Current {get{return (Map)Field("current");}}
    static void Validate(string key,string expected) {
        Check(Convert.ToString(Current[key])==expected,key+" 与预期不符，"+((TextBlock)Field("status")).Text);
    }
    static async Task Test(string url) {
        for(int k=0;k<160 && !(bool)Field("started");k++)await Task.Delay(100);
        Check((bool)Field("started"),"启动超时");
        ((DispatcherTimer)Field("refresh")).Stop();
        await Api("sync/settings",new {autoSync=false},"PUT");
        await Api("sync/pair",new {serverUrl=url,username=Environment.GetEnvironmentVariable("QA_USER"),password=Environment.GetEnvironmentVariable("QA_PASS")});
        await Api("sync/now?wait=1",new {});
        await Call("Meta");
        await Call("Create","从编辑器投稿","## 一段正文\n\n写作测试。\n","article");
        window.UpdateLayout();
        var editor=Field("editor");
        var text=editor.GetType().GetProperty("Text");
        var document=editor.GetType().GetProperty("Document").GetValue(editor);
        Check(Find<Button>((DependencyObject)Field("groups"),"标签")==null,"标签入口残留");
        Check(Find<Button>((DependencyObject)Field("groups"),"知识库")==null,"旧栏目残留");
        await Click("top","上传到博客");
        await Click("publicationHost","选择博客分类");
        var filter=Find<TextBox>((DependencyObject)Field("publicationHost"),"搜索分类");
        Check(filter!=null,"未显示分类搜索");
        filter.Text="随笔归档";
        await Click("publicationHost","新建博客分类");
        Validate("remoteType","");
        await Click("publicationHost","预览正文");
        Check((string)Field("activeTool")=="preview","预览没有切回主窗口");
        await Click("toolTrail","返回笔记");
        await Click("publicationHost","上传草稿");
        Validate("status","draft");Validate("categoryName","随笔归档");Validate("kind","article");Validate("dirty","False");
        var id=Current["remoteId"].ToString();
        await Click("publicationHost","定时发布");
        await Click("publicationHost","明早九点");
        await Click("publicationHost","确认定时发布");
        Validate("status","scheduled");Validate("remoteId",id);Validate("dirty","False");
        await Click("publicationHost","笔记");
        await Click("publicationHost","公开发布");
        await Click("publicationHost","立即发布");
        Validate("status","published");Validate("kind","note");Validate("remoteId",id);Validate("dirty","False");
        await Click("publicationHost","关闭发布设置");
        text.SetValue(editor,"## 一段正文\n\n这是确认后的终稿。\n");
        await Call("Flush");
        Validate("reviewRequired","True");
        var previousVersion=Current["remoteVersion"].ToString();
        await Call("SyncBlog");
        Validate("reviewRequired","True");Validate("remoteVersion",previousVersion);
        await Click("top","提交修改");
        await Click("publicationHost","更新博客");
        Validate("remoteId",id);Validate("reviewRequired","False");Validate("dirty","False");
        Check(document==editor.GetType().GetProperty("Document").GetValue(editor),"编辑器撤销历史丢失");
        await Click("publicationHost","关闭发布设置");
        await Click("top","版本历史");
        await Click("toolTrail","返回笔记");
        File.WriteAllText("probe.txt","ok");
    }
    [STAThread]
    public static int Main() {
        var root=AppDomain.CurrentDomain.BaseDirectory;
        Directory.SetCurrentDirectory(root);
        Uri url;
        if(!Path.GetFileName(root.TrimEnd('\\')).StartsWith("alexnote-package-") ||
           Directory.Exists("data") || !Uri.TryCreate(Environment.GetEnvironmentVariable("QA_ORIGIN"),UriKind.Absolute,out url)
           || !url.IsLoopback)return 2;
        Environment.SetEnvironmentVariable("UPNOTE_DATA_DIR",Path.Combine(root,"data"));
        var app=new Application();
        desk=Assembly.LoadFrom("AlexNote.exe").GetType("Desk");
        window=(Window)Activator.CreateInstance(desk);
        window.Left=-24000;window.Top=-24000;window.ShowActivated=false;window.ShowInTaskbar=false;
        window.WindowStartupLocation=WindowStartupLocation.Manual;
        window.Loaded+=async delegate {
            try { await Test(url.GetLeftPart(UriPartial.Authority));exit=0; }
            catch(Exception ex) {File.WriteAllText("probe.txt",ex.ToString());}
            window.Close();
        };
        try {app.Run(window);}
        finally {((IDisposable)Field("service")).Dispose();}
        return exit;
    }
}
