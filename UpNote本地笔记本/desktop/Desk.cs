using System;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Microsoft.Win32;
using Map = System.Collections.Generic.Dictionary<string,object>;

[assembly:System.Reflection.AssemblyTitle("AlexNote")]
[assembly:System.Reflection.AssemblyProduct("AlexNote")]

internal sealed partial class Desk : Window {
    readonly Service service=new Service();
    readonly DispatcherTimer autosave=new DispatcherTimer { Interval=TimeSpan.FromMilliseconds(420) };
    readonly DispatcherTimer searchTimer=new DispatcherTimer { Interval=TimeSpan.FromMilliseconds(240) };
    readonly DispatcherTimer refresh=new DispatcherTimer { Interval=TimeSpan.FromSeconds(4) };
    Map boot,current;
    MarkdownFile file;
    string view="all",value="",sort="updated_desc";
    bool busy,dirty,loading,closing,started,blocked,refreshing;
    int generation, request,offset;
    Task save;
    [STAThread]
    public static int Main(string[] args) {
        Directory.SetCurrentDirectory(Service.Root);
        if(args.Length==1 && args[0]=="--alexnote-verify-install") {
            // The helper supplies an empty, isolated profile. Never test against a user's notes.
            if(Path.GetFileName(Service.Data)!="verification" ||
                !Path.GetFileName(Path.GetDirectoryName(Service.Data)).StartsWith(".alexnote-update-") ||
                Directory.Exists(Service.Data))return 3;
            try {
                using(var client=new Service()){
                    client.Start().GetAwaiter().GetResult();
                    var meta=client.Call("bootstrap").GetAwaiter().GetResult();
                    return meta.Child("app").Str("version")==ReleaseFeed.Installed.ToString(3)?0:4;
                }
            }catch{return 5;}
        }
        if(File.Exists(Path.Combine(Service.Root,".alexnote-applying")))return 6;
#if SMOKE
        if (!Service.Data.StartsWith(Path.Combine(Service.Root,"desktop","cache","qa-"))) throw new Exception("Unisolated test");
#endif
        bool first;
        using (var signal=new EventWaitHandle(false,EventResetMode.AutoReset,@"Local\AlexNote-"+Service.Data.ToUpperInvariant().GetHashCode().ToString("x"),out first)) {
            if (!first) { signal.Set();return 0; }
            var app=new Application();
            var desk=new Desk();
            var reg=ThreadPool.RegisterWaitForSingleObject(signal,delegate {desk.Dispatcher.BeginInvoke(new Action(delegate {
                if(desk.WindowState==WindowState.Minimized)desk.WindowState=WindowState.Normal;desk.Activate();
            }));},null,-1,false);
            try { return app.Run(desk); }
            finally { reg.Unregister(null);desk.service.Dispose(); }
        }
    }
    public Desk() {
        Layout();
        Icon=IconImage("mark").Source;
#if SMOKE
        ShowActivated=false;ShowInTaskbar=false;
        WindowStartupLocation=WindowStartupLocation.Manual;Left=-24000;Top=-24000;
#endif
        title.TextChanged+=Edited;editor.TextChanged+=Edited;
        autosave.Tick+=async delegate {
            autosave.Stop();
            try { await Flush(); } catch(Exception e) { SaveError(e); }
        };
        searchTimer.Tick+=delegate {
            if (busy) return;
            searchTimer.Stop();
            offset=0;
            noteIndex.ScrollToTop();
            Run(()=>List(),true);
        };
        refresh.Tick+=async delegate {
            if (!started || busy || dirty || save!=null || !IsActive || file!=null || refreshing) return;
            refreshing=true;
            try {
                var next=await service.Call("bootstrap");
                if(busy || dirty || !IsActive || save!=null || closing) return;
                var old=boot;boot=next;SyncLabel();
                CheckUpdateHint();
                if (next.Str("libraryRevision")!=old.Str("libraryRevision")) {
                    Groups();
                    if (middle.IsVisible) await List();
                    if (!busy && !PaneOpen) await RefreshSelectedNote();
                }
            } catch(Exception e) { status.Text=e.Message; }
            finally { refreshing=false; }
        };
        Loaded+=async delegate {
            busy=true; shell.IsEnabled=false;status.Text="正在打开本地笔记…";
            try {
                // 窗口依赖本机 Node 服务读取笔记。先启动服务并检查应用锁，再加载笔记列表，离线使用也经过这里。
                await service.Start();
                var l=await service.Call("lock/status");
                if (l.Yes("enabled") && !l.Yes("unlocked") && !await UnlockWorkspace()) return;
                await Meta();
                var settings=(Map)boot["settings"];
                sort=settings.Str("sort");
                ApplyEditorSettings(settings);
                if(settings.Yes("focusModeDefault"))ToggleFocus();
                await List(true);
                if (current==null) status.Text="仅在本机保存";
                started=true;refresh.Start();
                shell.IsEnabled=true;busy=false;
                StartUpdates();
                var args=Environment.GetCommandLineArgs();
                if(args.Length>1 && File.Exists(args[1])) Run(()=>OpenFile(args[1]));
#if SMOKE
                await Smoke();
#endif
            } catch(Exception e) {
#if SMOKE
                var failure=Environment.GetEnvironmentVariable("ALEXNOTE_TEST_BLOG_RESULT")
                    ?? Path.Combine(Service.Root,"desktop/cache/failure.txt");
                File.WriteAllText(failure,e.ToString());
#else
                MessageBox.Show(e.Message,"AlexNote");
#endif
                closing=true;Close();
            }
        };
        Closing+=async delegate(object o,System.ComponentModel.CancelEventArgs e) {
            if (closing) return;
            e.Cancel=true;
            if (promptResult!=null) { promptResult.TrySetResult("");return; }
            if (busy) return;
            busy=true;
            try {
                if (tool!=null && !await tool.CanLeave()) {
                    busy=false;
                    return;
                }
                shell.IsEnabled=false;
                await Flush();closing=true;
            } catch(Exception ex) {
                SaveError(ex);
                closing=MessageBox.Show(this,ex.Message+"\n放弃未保存的输入并退出？","保存失败",MessageBoxButton.YesNo,MessageBoxImage.Warning,MessageBoxResult.No)==MessageBoxResult.Yes;
            }
            if (closing) {
                if (PaneOpen) RemoveSurface();
                await Dispatcher.InvokeAsync(Close);
            }
            else {busy=false;shell.IsEnabled=true;}
        };
        PreviewKeyDown+=Keys;
        AllowDrop=true;
        PreviewDragOver+=delegate(object sender,DragEventArgs e) {
            if(activeTool!="importExport" && e.Data.GetDataPresent(DataFormats.FileDrop)) {
                e.Effects=DragDropEffects.Copy;
                e.Handled=true;
            }
        };
        PreviewDrop+=delegate(object sender,DragEventArgs e) {
            if(activeTool=="importExport" || !e.Data.GetDataPresent(DataFormats.FileDrop))return;
            e.Handled=true;
            var files=(string[])e.Data.GetData(DataFormats.FileDrop);
            if(files.Length>0) Run(()=>OpenFile(files[0]));
        };
    }
    async void Run(Func<Task> action, bool keepPane=false) {
        if (busy || !started || closing) return;
        busy=true;
        try {
            if (!keepPane && PaneOpen && !await LeaveSurface()) return;
            await action();
        }
        catch(Exception e) {
#if SMOKE
            if (Environment.GetEnvironmentVariable("ALEXNOTE_TEST_BLOG_URL")!=null) { smokeError=e;return; }
#endif
            if (!blocked) status.Text=e.Message;
            MessageBox.Show(this,e.Message,"AlexNote",MessageBoxButton.OK,MessageBoxImage.Warning);
        }
        finally {
            busy=false;
            if (pendingToolAction!=null) {
                var next=pendingToolAction;
                pendingToolAction=null;
                next();
            }
        }
    }
    void SaveError(Exception ex) {
        blocked=true;
        status.Foreground=Paint("#D15A47");
        var apiError=ex as NotebookApiException;
        status.Text=apiError!=null && apiError.Status==409?
            "正文版本已变更 · 可从编辑菜单保留未保存内容":"保存失败 · "+ex.Message;
        status.ToolTip=status.Text;
    }
    void Edited(object o,EventArgs e) {
        if(loading || (current==null && file==null))return;
        if(publication!=null)publication.Edited();
        dirty=true;generation++;status.Text="正在编辑…";
        autosave.Stop();if(!blocked)autosave.Start();
    }
    async Task Flush() {
        autosave.Stop();
        // dirty 表示还有输入没写完，save 表示上次写入仍在运行。切换笔记前要等两者都结束。
        while(dirty || save!=null) {
            if (save!=null) { await save; await Task.Yield(); continue; }
            var writing=Write();
            save=writing;
            try {await writing;}
            catch (Exception ex) { SaveError(ex);throw; }
            finally {save=null;}
        }
    }
    async Task Write() {
        var version=generation;
        var text=editor.Text.Replace("\r\n","\n");
        status.Text="正在保存…";
        // 直接打开的文件写回原路径。笔记本里的笔记则发给本地服务，并附上打开时的本机版本。
        if(file!=null) file.Save(text);
        else if(current!=null) {
            var n=await service.Call("notes/"+current.Str("id"),new {title=title.Text,body=text,expectedLocalRev=current["localRev"],holdForReview=true},"PUT");
            current=n;
        }
        if (current!=null && version==generation && (current.Str("title")!="" || title.Text!="")) {
            Title=title.Text==""?"AlexNote":title.Text+"  ·  AlexNote";
        }
        // 写入期间可能又敲了几个字。只有编辑次数没变时才能清除未保存标记，否则 Flush 还要再写一遍。
        if(version==generation) {
            dirty=false;blocked=false;
            UpdateDetails();
            if(current!=null) { try { await List(); } catch { /* library refresh retries */ } }
            status.Foreground=subtle; status.Text=current.Yes("reviewRequired")?"已存本机 · 待提交":"已保存到本地   "+DateTime.Now.ToString("HH:mm");status.ToolTip=status.Text;
            Stats();Outline();
        }
    }
    void Stats() {
        var chars=Regex.Matches(editor.Text,@"[\u3400-\u9fff]|[A-Za-z0-9]+").Count;
        stats.Text=chars+" 字    ·    "+Math.Max(1,(int)Math.Ceiling(chars/350.0))+" 分钟";
    }
    void LoadNote(Map note,MarkdownFile external=null) {
        ClosePublication(false);
        if (!travelling && current!=null && note!=null && current.Str("id")!=note.Str("id")) {
            previousNotes.Push(current.Str("id"));nextNotes.Clear();HistoryState();
        }
        loading=true;current=note;file=external;dirty=false;blocked=false;generation++;
        var label=file!=null?Path.GetFileName(file.FileName):note.Str("title");
        title.Text=label;Title=String.IsNullOrWhiteSpace(label)?"AlexNote":label+"  ·  AlexNote";
        editor.SetBase(file==null?null:Path.GetDirectoryName(file.FileName));
        editor.Document=new ICSharpCode.AvalonEdit.Document.TextDocument(file!=null?file.Text:note.Str("body"));
        editor.CaretOffset=0;editor.ScrollToHome();
        Display(file!=null || current!=null);loading=false;
        status.Foreground=subtle;status.Text=file!=null?"原文件 · UTF-8":note==null?"":"已保存到本地";status.ToolTip=file==null?null:file.FileName;
        UpdateDetails();Stats();Outline();Reveal(body);
    }
    void UpdateDetails() {
        bool fixedTop=pins.Contains(current.Str("id"));
        pin.Background=fixedTop?selected:Brushes.Transparent;
        pin.Content=Glyph("pin",fixedTop?"#0485D7":dark?"#A8C3DF":"#687481",18);
        star.Content=Glyph("star",current.Yes("favorite")?"#0485D7":dark?"#A8C3DF":"#687481",18);
        pin.ToolTip=fixedTop?"取消本地置顶":"在本地置顶";
        var nb=current==null?null:boot.Rows("notebooks").Cast<Map>().FirstOrDefault(m=>m.Str("source")!="category" && current.Rows("notebookIds").Contains(m.Str("id")));
        folder.Content=file!=null?"打开所在目录":nb==null?"＋  添加到笔记本":nb.Str("name");
        folder.MaxWidth=paper.ActualWidth<590?88:135;
        UpdatePublicationEntry();
        star.Background=current.Yes("favorite")?selected:Brushes.Transparent;
    }
    async Task Meta() {
        boot=await service.Call("bootstrap");
        pins.Clear();
        foreach(string id in ((Map)boot["settings"]).Rows("localPins"))pins.Add(id);
        Groups();SyncLabel();
    }
    void SyncLabel() {
        var s=(Map)boot["sync"];
        var f=(Map)((Map)boot["app"])["markdown"];
        syncButton.Content=SyncBadge(s);
        var message=SyncReport(s);
        syncButton.ToolTip=message;
        if(f.Str("error")!="")status.Text=f.Str("error");
    }
    async Task List(bool choose=false) {
        var id=++request;
        if (IsBlogCatalog) { await ListBlogCatalog(id); return; }
        var data=await service.Call(NoteListRequest());
        if (id!=request) return;
        var items=data.Rows("items").Cast<Map>().ToArray();
        if (choose && items.Length==0 && !dirty) LoadNote(null);
        if (choose && items.Length>0 && !dirty && items[0].Str("id")!=current.Str("id"))await SelectNote(items[0].Str("id"));
        if (id!=request) return;
        count.Text=data.Str("total");notes.Children.Clear();
        RenderBatchBar();
        RenderBlogListHeader();
        var pinned=UsesLocalPins ? items.Count(n=>pins.Contains(n.Str("id"))) : 0;
        if(pinned>0)PinnedHeader(pinned);
        foreach(var n in items)Card(n);
        if (items.Length==0) {
            if (IsBlogList) AddCatalogMessage(EmptyBlogList());
            else if(view=="syncPending")AddCatalogMessage("没有等待同步的笔记。");
            else notes.Children.Add(Btn(Label(search.Text==""?"新建第一篇笔记":"没有匹配的笔记",13,subtle),"新建笔记",NewNote));
        }
        AddListPager(Convert.ToInt32(data["total"]));
    }
    async Task SelectNote(string id) {
        await Flush();
        var n=await service.Call("notes/"+Uri.EscapeDataString(id));
        if (n.Yes("locked")) { if(!await Unlock())return;n=await service.Call("notes/"+Uri.EscapeDataString(id)); }
        if(!dirty && !n.Yes("locked"))LoadNote((Map)n["note"]);
    }
    async Task RefreshSelectedNote() {
        string id=current.Str("id");
        if (id=="" || dirty || save!=null) return;
        Map result;
        try { result=await service.Call("notes/"+Uri.EscapeDataString(id)); }
        catch (NotebookApiException ex) {
            if (ex.Status!=404) throw;
            if (!dirty && save==null && current.Str("id")==id) LoadNote(null);
            return;
        }
        if (result.Yes("locked") && !dirty && save==null && current.Str("id")==id) {
            LoadNote(null);
            return;
        }
        var note=result.Child("note");
        if (note==null || result.Yes("locked") || dirty || save!=null || current.Str("id")!=id ||
            Convert.ToInt64(note["localRev"])<Convert.ToInt64(current["localRev"])) return;
        if (note.Str("title")==current.Str("title") && note.Str("body")==current.Str("body")) {
            current=note;
            if(publication!=null)publication.Observe(note);
            UpdateDetails();
            return;
        }
        int caret=editor.CaretOffset;
        double scroll=editor.VerticalOffset;
        LoadNote(note);
        editor.CaretOffset=Math.Min(caret,editor.Text.Length);
        editor.ScrollToVerticalOffset(scroll);
    }
    void NewNote() { Run(()=>Create("","")); }
    async Task Create(string name,string text,string requestedKind="") {
        await Flush();
        ClearBatch();
        string kind=requestedKind!=""?requestedKind:DefaultKind();
        string category=view=="category"?value:view=="reading"?boot.Child("blogMeta").Str("readingCategoryId"):"";
        var n=await service.Call("notes",new { title=name,body=text,notebookId=view=="notebook"?value:null,
            kind,categoryId=category,libraryBookId=kind=="library" && view=="book"?value:null,syncToBlog=false });
        if(dirty)await Flush();
        if(view!="notebook") {view="all";value="";section.Text="全部笔记";}
        search.Clear();searchTimer.Stop();offset=0;
        LoadNote(n);await Meta();await List();title.Focus();title.SelectAll();
    }
    async Task Favorite() {
        if(current==null)return;
        await Flush();
        current=await service.Call("notes/"+current.Str("id"),new {favorite=!current.Yes("favorite"),expectedLocalRev=current["localRev"]},"PUT");
        UpdateDetails();await Meta();await List();
    }
    async Task SyncNonPost() {
        if(current.Str("remoteType")!="site" && current.Str("remoteType")!="page")return;
        await Flush();
        if(current.Yes("conflict") || !boot.Child("sync").Yes("configured")) {
            await OpenTools(current.Yes("conflict")?"conflicts":"syncSettings");
            return;
        }
        var id=current.Str("id");
        string response;
        try {
            var result=await service.Call("notes/"+id+"/upload?wait=1",new {wait=true});
            response=result.Yes("pending") || result.Yes("dirty") || result.Str("remoteId")==""?
                "已保存到本机，等待博客确认":"博客已确认";
        } catch (Exception ex) { response="上传未成功 · "+ex.Message; MessageBox.Show(this,ex.Message,"本地修改已保留"); }
        await Meta();await RefreshSelectedNote();await List();status.Text=response;
    }
}
