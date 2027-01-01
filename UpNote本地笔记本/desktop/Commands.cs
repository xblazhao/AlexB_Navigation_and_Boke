using System;
using Map = System.Collections.Generic.Dictionary<string,object>;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;
using ICSharpCode.AvalonEdit.Search;

internal sealed partial class Desk {
    void Keys(object sender,KeyEventArgs e) {
        if (promptResult!=null) {
            if (e.Key==Key.Escape) {
                e.Handled=true;
                promptResult.TrySetResult("");
            }
            return;
        }
        if (publication!=null && !PaneOpen && e.Key==Key.Escape) {
            if(busy) {e.Handled=true;return;}
            if(!publication.ClosePicker()) ClosePublication();
            e.Handled=true; return;
        }
        if (PaneOpen && e.Key==Key.Escape) {
            // The web document handles escape for its own modal and search fields.
            if (tool==null || !tool.IsKeyboardFocusWithin) { ReturnToNote(); e.Handled=true; }
            return;
        }
        if (e.Key==Key.Escape && batchMode) { ClearBatch(); e.Handled=true; return; }
        if (PaneOpen && tool!=null && tool.IsKeyboardFocusWithin) return;
        if (!PaneOpen && (e.Key==Key.F8 || (e.Key==Key.Escape && focus))) {ToggleFocus();e.Handled=true;return;}
        if (e.Key==Key.System && (e.SystemKey==Key.Left || e.SystemKey==Key.Right)) {
            e.Handled=true; Travel(e.SystemKey==Key.Left);return;
        }
        if (!Keyboard.Modifiers.HasFlag(ModifierKeys.Control)) return;
        bool shift=Keyboard.Modifiers.HasFlag(ModifierKeys.Shift);
        if (PaneOpen) {
            if (e.Key==Key.P && activeTool=="preview") { ReturnToNote(); e.Handled=true; return; }
            if (e.Key==Key.L) {
                Run(delegate { FocusSearch();return Task.CompletedTask; });
                e.Handled=true;
                return;
            }
            if (e.Key!=Key.N && !(e.Key==Key.O && !shift) && e.Key!=Key.Oem5) return;
        }
        switch(e.Key) {
            case Key.Oem5: ToggleRail();break;
            case Key.N: NewNote();break;
            case Key.O: if(!shift) PickFile();else ToggleOutline();break;
            case Key.S: if(shift) SaveAs();else Run(Flush);break;
            case Key.L: FocusSearch();break;
            case Key.P: if(shift) Run(Upload); else Tools("preview");break;
            case Key.OemQuestion: Mode();break;
            case Key.OemPlus: editor.FontSize=Math.Min(36,editor.FontSize+1);break;
            case Key.OemMinus: editor.FontSize=Math.Max(12,editor.FontSize-1);break;
            case Key.V: if (editor.IsKeyboardFocusWithin && Clipboard.ContainsImage()) PastePng(Clipboard.GetImage());else return;break;
            default:
                if (!editor.IsKeyboardFocusWithin)return;
                var formats=new Dictionary<Key,string>{{Key.B,"bold"},{Key.I,"italic"},{Key.K,"link"},{Key.D1,"heading-1"},{Key.D2,"heading-2"},{Key.D3,"heading-3"},{Key.Oem3,"code"}};
                if (!formats.ContainsKey(e.Key))return;
                editor.Format(formats[e.Key]);break;
        }
        e.Handled=true;
    }
    void FocusSearch() {
        if (focus) ToggleFocus();
        if (ActualWidth<975 && foldRail) ToggleRail();
        search.Focus();
        search.SelectAll();
    }
    static bool IsDark(string mode) {
        if (mode=="light"||mode=="dark")return mode=="dark";
        return Convert.ToInt32(Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize","AppsUseLightTheme",1))==0;
    }
    void ThemeSwitch() {
        Run(async delegate {
            Theme(!dark);
            await service.Call("settings",new {theme=dark?"dark":"light"},"PUT");
            await List();
            Outline();
        },true);
    }
    TaskCompletionSource<string> promptResult;

    async Task<string> Prompt(string head,bool password=false) {
        if (promptResult!=null) return "";
        promptResult=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var panel=new StackPanel {Width=328};
        panel.Children.Add(Label(head,17,ink,true));
        var pass=new PasswordBox();
        var input=new TextBox();
        Control field=password ? (Control)pass : input;
        field.Background=surface;
        field.Foreground=ink;
        field.BorderBrush=blue;
        field.Padding=new Thickness(9,8,9,8);
        field.Margin=new Thickness(0,16,0,16);
        panel.Children.Add(field);
        var actions=Row();
        actions.HorizontalAlignment=HorizontalAlignment.Right;
        var cancel=Btn("取消","取消",delegate {promptResult.TrySetResult("");});
        var accept=Btn("确定",head,delegate {
            var result=password ? pass.Password : input.Text.Trim();
            if (result.Length>0) promptResult.TrySetResult(result);
            else field.Focus();
        });
        accept.Background=selected;
        accept.Foreground=blue;
        accept.Padding=cancel.Padding=new Thickness(18,7,18,7);
        actions.Children.Add(cancel);
        actions.Children.Add(accept);
        panel.Children.Add(actions);
        promptOverlay.Child=new Border {
            Child=panel,Padding=new Thickness(24),CornerRadius=new CornerRadius(14),
            BorderBrush=hairline,BorderThickness=new Thickness(1),Background=surface,
            VerticalAlignment=VerticalAlignment.Center,HorizontalAlignment=HorizontalAlignment.Center
        };
        promptOverlay.Background=password ? surface : Paint("#40162C45");
        promptOverlay.Visibility=Visibility.Visible;
        mainLayout.IsEnabled=false;
        field.PreviewKeyDown+=delegate(object sender,KeyEventArgs e) {
            if (e.Key==Key.Enter) {
                e.Handled=true;
                accept.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            }
        };
        field.Focus();
        try { return await promptResult.Task; }
        finally {
            pass.Clear();
            promptOverlay.Visibility=Visibility.Collapsed;
            promptOverlay.Child=null;
            mainLayout.IsEnabled=true;
            promptResult=null;
        }
    }

    async Task<bool> Unlock() {
        string code=await Prompt("输入笔记本密码",true);
        if (code=="")return false;
        await service.Call("lock/unlock",new {passcode=code});return true;
    }
    async Task AddNotebook() {
        var name=await Prompt("新建本地笔记本");
        if (name!=""){await service.Call("notebooks",new {name});await Meta();}
    }
    void OpenFolder() {
        var dir=file==null?Path.Combine(Service.Data,"Markdown"):Path.GetDirectoryName(file.FileName);
        if(Directory.Exists(dir))Process.Start("explorer.exe","\""+dir+"\"");
    }
    void PickFile() {
        var d=new OpenFileDialog {Title="打开本地文件",Filter="支持的文件|*.md;*.markdown;*.txt;*.doc;*.docx;*.xls;*.xlsx;*.xlsb;*.csv;*.ppt;*.pptx;*.pdf|Markdown|*.md;*.markdown;*.txt|导入为笔记|*.doc;*.docx|只读文档|*.xls;*.xlsx;*.xlsb;*.csv;*.ppt;*.pptx;*.pdf"};
        if (d.ShowDialog(this)==true)Run(()=>OpenFile(d.FileName));
    }
    async Task OpenFile(string path) {
        var ext=Path.GetExtension(path).ToLowerInvariant();
        if (new[]{".xls",".xlsx",".xlsb",".csv",".ppt",".pptx",".pdf"}.Contains(ext)) {
            await Flush();
            ShowSurface("reader",Path.GetFileName(path)+" · 只读",Readers.Open(path),true);
            return;
        }
        if (!new[]{".md",".markdown",".txt",".doc",".docx"}.Contains(ext)) throw new IOException("不支持的文件类型");
        await Flush();
        ClearBatch();
        if (ext==".doc" || ext==".docx") {
            if(new FileInfo(path).Length>32000000)throw new IOException("Word 文件超过 32 MB，请拆分后导入。");
            var data=await service.Call("import",new { filename=Path.GetFileName(path),contentBase64=Convert.ToBase64String(File.ReadAllBytes(path)),syncEnabled=false });
            if(data.Rows("imported").Length==0)throw new IOException("没有可导入的 Word 正文。");
            await SelectNote(((Dictionary<string,object>)data.Rows("imported")[0]).Str("id"));
            view="all";value="";section.Text="全部笔记";search.Clear();offset=0;await Meta();await List();
        } else {
            if(String.Equals(Path.GetDirectoryName(Path.GetFullPath(path)),Path.Combine(Service.Data,"Markdown"),StringComparison.OrdinalIgnoreCase) && ext==".md") {
                var data=await service.Call("markdown/open",new {name=Path.GetFileName(path)});
                await SelectNote(data.Str("id"));
            } else LoadNote(null,new MarkdownFile(path));
            await List();editor.Focus();
        }
    }
    void SaveAs() {
        if(file==null && current==null)return;
        var d=new SaveFileDialog {Filter="Markdown 文件|*.md|文本文件|*.txt",DefaultExt=".md",FileName=String.Join("_",Path.GetFileNameWithoutExtension(title.Text).Split(Path.GetInvalidFileNameChars()))};
        if(d.ShowDialog(this)!=true)return;
        try {
            string text=editor.Text.Replace("\r\n","\n");
            if (File.Exists(d.FileName)) new MarkdownFile(d.FileName).Save(text);
            else using(var w=new StreamWriter(new FileStream(d.FileName,FileMode.CreateNew,FileAccess.Write),new UTF8Encoding(false)))w.Write(text);
            if (file!=null || blocked) LoadNote(null,new MarkdownFile(d.FileName));
            status.Text="已另存为 "+Path.GetFileName(d.FileName);
        }catch(Exception ex) {MessageBox.Show(this,ex.Message);}
    }
    void Picture() {
        var d=new OpenFileDialog {Filter="图片|*.png;*.jpg;*.jpeg;*.bmp;*.gif"};
        if (d.ShowDialog(this)==true) Run(async delegate {await InsertPng(new BitmapImage(new Uri(d.FileName)));});
    }
    void PastePng(BitmapSource img) { Run(()=>InsertPng(img)); }
    async Task InsertPng(BitmapSource image) {
        var encoder=new PngBitmapEncoder();encoder.Frames.Add(BitmapFrame.Create(image));
        using(var memory=new MemoryStream()) {
            encoder.Save(memory);var bytes=memory.ToArray();var name="image-"+DateTime.Now.ToString("yyyyMMdd-HHmmss-fff")+".png";
            if(file!=null) {
                var dir=Path.Combine(Path.GetDirectoryName(file.FileName),"assets");Directory.CreateDirectory(dir);
                using(var stream=new FileStream(Path.Combine(dir,name),FileMode.CreateNew,FileAccess.Write))stream.Write(bytes,0,bytes.Length);
                editor.Insert("!["+name+"](assets/"+name+")");
            } else if(current!=null) {
                if(current.Str("remoteType")!="")throw new IOException("本地图片无法在博客显示。请先从附件库上传到博客网盘并插入公开地址。");
                var res=await service.Attach(bytes,name,current.Str("id"));editor.Insert(res.Str("markdown"));
            }
        }
    }
    void MenuForNote() {
        var menu=new ContextMenu();
        Action<string,Action> add=(text,f)=>{var item=new MenuItem {Header=text,Padding=new Thickness(12,6,12,6)};item.Click+=delegate{f();};menu.Items.Add(item);};
        add("另存为                 Ctrl+Shift+S",SaveAs);
        add("打开所在文件夹",OpenFolder);
        if(current!=null) {
            if (blocked && dirty)
                add("保留未保存内容为本地副本",()=>Run(PreserveUnsavedNote));
            add("导出本篇…",()=>Run(()=>OpenTools("importExport","",true)));
            add(current.Yes("bookmarked")?"移出书签":"加入书签",()=>Run(()=>ToggleFlag("bookmarked")));
            add(current.Yes("archived")?"取消归档":"归档",()=>Run(()=>ToggleFlag("archived")));
            add(current.Yes("locked")?"取消笔记锁":"锁定笔记",()=>Run(()=>ToggleFlag("locked")));
            if (current.Str("remoteType")=="post")
                add("解除本篇博客同步…",()=>Run(DetachPost));
            add("创建本地副本",()=>Run(()=>Create(title.Text+" - 副本",editor.Text)));
            bool trashed=current.Yes("trashed");
            add(trashed?"恢复笔记":"移入回收站",()=>Run(async delegate {
                if(!trashed && MessageBox.Show(this,current.Str("remoteType")==""?"移入回收站？":"这也会将博客文章移入回收站。确定吗？","AlexNote",MessageBoxButton.OKCancel)!=MessageBoxResult.OK)return;
                await Flush();
                await service.Call("notes/"+current.Str("id")+(trashed?"/restore":"/trash"),new {});
                LoadNote(null);await Meta();await List(true);
            }));
        }
        menu.IsOpen=true;
    }
    async Task PreserveUnsavedNote() {
        if (!blocked || !dirty || current==null) return;
        var previous=editor.IsReadOnly;
        editor.IsReadOnly=title.IsReadOnly=true;
        try {
            var copy=await service.Call("notes",new { title=title.Text+"（未保存修改）",body=editor.Text,syncToBlog=false });
            LoadNote(copy);
        } finally {
            editor.IsReadOnly=previous;
            title.IsReadOnly=false;
        }
        view="local";
        value="";
        section.Text="仅在本地";
        offset=0;
        search.Clear();
        searchTimer.Stop();
        await Meta();
        await List();
        status.Text="未保存的内容已保留为本地笔记";
    }
    void ToolMenu() {
        var menu=new ContextMenu();
        Action<string,Action> add=(label,action)=>{
            var item=new MenuItem {Header=label,Padding=new Thickness(12,6,12,6)};
            item.Click+=delegate { action(); };
            menu.Items.Add(item);
        };
        add("笔记本与空间",()=>Tools("organize"));
        add("附件库",()=>Tools("attachments"));
        add("导入与导出",()=>Tools("importExport"));
        add("备份与密码锁",()=>Tools("backup"));
        add("锁定应用",()=>Run(LockWorkspace));
        menu.Items.Add(new Separator());
        add("新建博客文章草稿",()=>Run(()=>CreateBlog("article")));
        add("新建博客笔记草稿",()=>Run(()=>CreateBlog("note")));
        add("新建馆藏草稿",()=>Run(()=>CreateBlog("library")));
        add("新建私有页面",()=>Run(()=>CreateBlog("page")));
        add("同步冲突",()=>Tools("conflicts"));
        add("检查更新",()=>Run(()=>CheckUpdates(true),true));
        add("使用帮助",()=>Tools("help"));
        menu.IsOpen=true;
    }

    async Task ToggleFlag(string flag) {
        if (current==null) return;
        await Flush();
        if (flag=="locked" && !(await service.Call("lock/status")).Yes("hasPasscode")) {
            await OpenTools("backup");
            return;
        }
        var change=new Map { { flag,!current.Yes(flag) }, { "expectedLocalRev",current["localRev"] } };
        current=await service.Call("notes/"+current.Str("id"),change,"PUT");
        await Meta();
        await RefreshSelectedNote();
        await List();
    }

    async Task DetachPost() {
        if (current==null || current.Str("remoteType")!="post") return;
        if (MessageBox.Show(this,"保留本机副本并停止此篇同步？博客上的文章仍会保留。","解除同步",
            MessageBoxButton.OKCancel, MessageBoxImage.Question, MessageBoxResult.Cancel)!=MessageBoxResult.OK) return;
        await Flush();
        var note=await service.Call("notes/"+current.Str("id")+"/detach",new {});
        await OpenCreated(note,false);
    }

    async Task CreateBlog(string kind) {
        if(kind!="page") {await Create("","",kind);return;}
        string name=await Prompt("新建私有页面");
        if (name=="") return;
        await Flush();
        var note=await service.Call("notes",new {
            title=name, body="", kind, page=kind=="page", @public=false, syncToBlog=true, status="draft"
        });
        await OpenCreated(note,true);
    }

    async Task OpenCreated(Map note,bool blog) {
        if (dirty || save!=null) await Flush();
        ClearBatch();
        view=blog ? "blog" : "local";
        value="";
        section.Text=blog ? "全部博客内容" : "仅在本地";
        offset=0;
        search.Clear();
        searchTimer.Stop();
        noteIndex.ScrollToTop();
        LoadNote(note);
        await Meta();
        await List();
        editor.Focus();
    }
}
