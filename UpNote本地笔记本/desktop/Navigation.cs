using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Desk {
    bool foldRail,travelling;
    Button pin,back,forward;
    readonly Stack<string> previousNotes=new Stack<string>(),nextNotes=new Stack<string>();
    readonly HashSet<string> folded=new HashSet<string> {"博客分类","博客管理"};
    readonly HashSet<string> pins=new HashSet<string>();
    void ToggleRail() {
        if (focus) {
            ToggleFocus();
            if (ActualWidth>=975) return;
        }
        foldRail=!foldRail;
        Resize();
        if (!PaneOpen) Reveal(paper);
    }
    void HistoryState() {
        back.IsEnabled=previousNotes.Count>0;
        forward.IsEnabled=nextNotes.Count>0;
        back.Opacity=back.IsEnabled?1:.4;forward.Opacity=forward.IsEnabled?1:.4;
    }
    void Travel(bool before) {
        if (PaneOpen) { ReturnToNote(); return; }
        Run(async delegate {
            var from=before?previousNotes:nextNotes;
            var to=before?nextNotes:previousNotes;
            if(from.Count==0)return;
            await Flush();string id=current.Str("id");
            travelling=true;
            try {
                // 打开目标成功后才移动历史记录，加载失败时保留原来的前进和后退位置。
                await SelectNote(from.Peek());
                if(current.Str("id")==from.Peek()) {from.Pop();if(id!="")to.Push(id);}
                await List();
            } finally {travelling=false;HistoryState();}
        });
    }
    async Task Pin() {
        if(current==null)return;
        await Flush();
        string id=current.Str("id");
        var updated=new HashSet<string>(pins);
        if(!updated.Remove(id))updated.Add(id);
        await service.Call("settings",new {localPins=updated.ToArray()},"PUT");
        folded.Remove("置顶");await Meta();UpdateDetails();offset=0;await List();Reveal(notes);
    }
    void IndexMenu() {
        var menu=new ContextMenu();
        Action<string,Action> add=(name,action)=>{var item=new MenuItem { Header=name,Padding=new Thickness(12,6,12,6) };item.Click+=delegate{action();};menu.Items.Add(item);};
        add("按最近修改排序",()=>{sort="updated_desc";Run(()=>List());});
        add("按创建时间排序",()=>{sort="created_desc";Run(()=>List());});
        add("按标题排序",()=>{sort="title_asc";Run(()=>List());});
        BatchMenu(menu);
        menu.IsOpen=true;
    }
    FrameworkElement Glyph(string glyph,string hex,int size=18) {
        return new Border {Width=size,Height=size,Background=Paint(hex),VerticalAlignment=VerticalAlignment.Center,
            OpacityMask=new ImageBrush(ImageSourceFor(glyph)),IsHitTestVisible=false};
    }
    FrameworkElement NotebookIcon(string name,int index) {
        string symbol=System.Text.RegularExpressions.Regex.IsMatch(name,"旅|游|行程")?"feather":
            System.Text.RegularExpressions.Regex.IsMatch(name,"读|书|摘录")?"book-open":
            System.Text.RegularExpressions.Regex.IsMatch(name,"项目|开发|编程")?"code":"book";
        var colors=dark ? new[]{"#F69992","#85CBF2","#69C7AD","#F0C18B"} :
            new[]{"#D95C58","#278BBF","#1B997F","#BE7838"};
        return Glyph(symbol,colors[index%colors.Length],19);
    }
    bool Group(string text,Action add=null,string symbol="plus") {
        bool closed=folded.Contains(text);
        var row=new DockPanel {Margin=new Thickness(0,9,0,1)};
        if(add!=null)Add(row,Btn(Glyph(symbol,dark?"#99D0FF":"#0679C9"),text+"管理",add),Dock.Right);
        var titleRow=Row();
        titleRow.Children.Add(Glyph(closed?"chevron-right":"chevron-down","#94A3B3",15));
        var caption=Label(text,15,blue,false);caption.Margin=new Thickness(6,0,0,0); titleRow.Children.Add(caption);
        var toggle=Btn(titleRow,text,delegate {if(!folded.Remove(text))folded.Add(text);Groups();});
        toggle.HorizontalContentAlignment=HorizontalAlignment.Left;toggle.Height=33;
        row.Children.Add(toggle);
        groups.Children.Add(row);return !closed;
    }
    void Groups() {
        groups.Children.Clear();
        var c=(Map)boot["counts"];
        Nav("all","全部笔记","files",c.Str("all"));
        if(!folded.Contains("全部笔记")){
        Nav("local","仅在本地","hard-drive",c.Str("local"));
        BlogAction("待办事项","square-check",()=>Tools("todos"));
        Nav("syncPending","待同步","cloud-off",c.Str("queuedNotes"));
        }
        if(Group("快速访问")) {
            foreach(var n in boot.Rows("quickAccess").Cast<Map>()) {
                var id=n.Str("id");
                var row=new DockPanel();
                var glyph=Glyph(n.Yes("favorite")?"star":"bookmark","#F49B23");
                glyph.Margin=new Thickness(0,0,12,0);Add(row,glyph,Dock.Left);
                row.Children.Add(Label(n.Str("title")==""?"无标题":n.Str("title"),14,ink));
                var b=Btn(row,n.Str("title"),()=>Run(async delegate {await SelectNote(id);await List();}));
                b.HorizontalContentAlignment=HorizontalAlignment.Stretch;b.Padding=new Thickness(28,8,12,8);groups.Children.Add(b);
            }
            if (boot.Rows("quickAccess").Length==0 || Convert.ToInt32(c["favorites"])>boot.Rows("quickAccess").Cast<Map>().Count(m=>m.Yes("favorite")))Nav("favorites","我的收藏","star",c.Str("favorites"));
            if (boot.Rows("quickAccess").Length==0 || Convert.ToInt32(c["bookmarked"])>0)Nav("bookmarked","书签","bookmark",c.Str("bookmarked"));
        }
        if(Group("笔记本",()=>Run(AddNotebook))) {
            int i=0;
            foreach(var n in boot.Rows("notebooks").Cast<Map>().Where(x=>x.Str("source")!="category"&&!x.Yes("hidden")))
                Nav("notebook",n.Str("name"),"book",n.Str("noteCount"),n.Str("id"),i++);
            if(i==0)groups.Children.Add(Btn(Label("创建第一个笔记本",13,subtle),"新建笔记本",()=>Run(AddNotebook)));
        }
        BlogNavigation(c);
        var tpl=Btn(Label("模板库",14,blue),"模板库",()=>Tools("templates"));
        if(activeTool=="templates")tpl.Background=selected;
        tpl.HorizontalContentAlignment=HorizontalAlignment.Left;tpl.Padding=new Thickness(28,8,8,8);groups.Children.Add(tpl);
        Nav("archived","归档","archive","");
        Nav("trash","回收站","trash-2",c.Str("trash"));
    }
    void Nav(string key,string text,string glyph,string n,string val="",int book=-1) {
        var row=new DockPanel();
        bool active=!toolTakesList && view==key && val==value;
        var color=key=="todo"?"#EB6462":key=="local"?"#11AD85":key=="favorites"?"#F29A1C":
            key=="syncPending"?"#D05A97":dark?"#A8C3DF":"#637588";
        var im=book>=0?NotebookIcon(text,book):Glyph(glyph,color,19);
        im.Margin=new Thickness(0,0,12,0);Add(row,im,Dock.Left);
        var captions=Row();
        var caption=Label(text,15,ink,active && book>=0);
        caption.MaxWidth=book>=0 ? 105 : 112;
        captions.Children.Add(caption);
        if(n!="" && n!="0") {
            var number=Label(n,12,key=="syncPending"?Paint("#E25760"):subtle);
            number.Margin=new Thickness(6,1,0,0);captions.Children.Add(number);
        }
        row.Children.Add(captions);
        var b=Btn(row,text,()=>Run(()=>NavigateList(key,text,val)));
        b.Background=active && key!="all"?tint:Brushes.Transparent;b.HorizontalContentAlignment=HorizontalAlignment.Stretch;
        b.Padding=new Thickness(key=="all"?0:key=="local"||key=="todo"||key=="syncPending"?44:28,4,8,4);b.Height=39;
        if(key=="all") {
            var all=new DockPanel();
            var toggle=Btn(Glyph(folded.Contains(text)?"chevron-right":"chevron-down","#95A4B3",15),"展开或收起笔记筛选",delegate {if(!folded.Remove(text))folded.Add(text);Groups();});
            toggle.Width=28;toggle.Height=36;toggle.Padding=new Thickness(0);
            Add(all,toggle,Dock.Left);all.Children.Add(b);groups.Children.Add(all);
        } else groups.Children.Add(b);
    }
    async Task NavigateList(string key,string label,string target="") {
        await Flush();
        ClosePublication(false);
        ClearBatch();
        section.Text=label;
        view=key;
        value=target;
        search.Clear();
        searchTimer.Stop();
        offset=0;
        noteIndex.ScrollToTop();
        if(ActualWidth<975 && foldRail)ToggleRail();
        Groups();
        await List(true);
        Reveal(notes);
    }
    void PinnedHeader(int n) {
        bool closed=folded.Contains("置顶");
        var row=new DockPanel();
        Add(row,IconImage(closed?"chevron-right":"chevron-down",15),Dock.Right);
        row.Children.Add(Label("置顶   "+n,13,subtle));
        var b=Btn(row,"折叠置顶笔记",delegate{if(!folded.Remove("置顶"))folded.Add("置顶");Run(()=>List());});
        b.HorizontalContentAlignment=HorizontalAlignment.Stretch;b.Background=tint;b.Padding=new Thickness(22,7,18,7);notes.Children.Add(b);
    }
    FrameworkElement Thumbnail(string id) {
        if(!System.Text.RegularExpressions.Regex.IsMatch(id,@"^[0-9a-f-]{36}$"))return null;
        try {
            var bitmap=new BitmapImage();bitmap.BeginInit();bitmap.CacheOption=BitmapCacheOption.OnLoad;
            bitmap.DecodePixelWidth=168;bitmap.UriSource=new Uri(Path.Combine(Service.Data,"attachments",id));bitmap.EndInit();bitmap.Freeze();
            return new Border {Width=62,Height=62,CornerRadius=new CornerRadius(7),Margin=new Thickness(12,0,0,0),VerticalAlignment=VerticalAlignment.Center,
                Background=new ImageBrush(bitmap) { Stretch=Stretch.UniformToFill }};
        }catch {return null;}
    }
    void Card(Map n) {
        string id=n.Str("id");
        bool active=id==current.Str("id"), pinned=UsesLocalPins && pins.Contains(id);
        if(pinned && folded.Contains("置顶"))return;
        string text=n.Yes("locked")?"已锁定笔记":n.Str("title");
        if (text=="")text="无标题";
        var outer=new DockPanel();
        var thumbnail=Thumbnail(n.Str("thumbnail"));
        if (thumbnail!=null && !n.Yes("locked"))Add(outer,thumbnail,Dock.Right);
        var card=new StackPanel();outer.Children.Add(card);
        var line=new DockPanel();
        if(pinned) {var p=Glyph("pin","#188BD8",16);p.Margin=new Thickness(0,0,6,0);Add(line,p,Dock.Left);}
        line.Children.Add(Label(text,15.5,ink,true));card.Children.Add(line);
        var preview=Label(n.Yes("locked")?"需要密码":n.Str("preview")==""?"暂无正文":n.Str("preview"),14,subtle);
        preview.Margin=new Thickness(0,8,0,10);card.Children.Add(preview);
        DateTime date;
        string stamp="";
        if(DateTime.TryParse(n.Str("updatedAt"),out date)) {
            date=date.ToLocalTime();stamp=(date.Date==DateTime.Today?"今天  ":date.ToString("M月d日  "))+date.ToString("HH:mm");
        }
        var hint=n.Yes("conflict")?"上传冲突":n.Yes("reviewRequired")?"待提交":n.Yes("dirty")?"待同步":BlogNoteState(n);
        var meta=Label(stamp+(hint==""?"":"   ·   "+hint)+(n.Str("remoteType")=="post"?"   ·   "+CategoryName(n):""),12,n.Yes("conflict")?Brushes.IndianRed:subtle);
        if(n.Str("remoteType")=="post")meta.ToolTip=KindName(n.Str("kind"))+" · "+CategoryName(n)+" · "+hint;
        card.Children.Add(meta);
        var button=Btn(outer,text,delegate {
            if (!ToggleBatchCard(id)) Run(async delegate {
                if (id!=current.Str("id")) await SelectNote(id);
                await List();
            });
        });
        ConfigureBatchCard(button,id);
        button.HorizontalContentAlignment=HorizontalAlignment.Stretch;button.Padding=new Thickness(14,15,14,15);
        button.Background=active?selected:Brushes.Transparent;button.Margin=new Thickness(10,5,10,5);
        notes.Children.Add(button);
        notes.Children.Add(new Border {Height=1,Margin=new Thickness(24,0,24,0),Background=active?Brushes.Transparent:hairline});
    }
}
