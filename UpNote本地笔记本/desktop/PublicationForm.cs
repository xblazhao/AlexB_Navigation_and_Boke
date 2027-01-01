using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Desk {
    // Form values never write through to the note on selection. Only the footer
    // action submits them, together with the version the author has reviewed.
    sealed class PublicationForm {
        readonly Desk desk;
        readonly Map draft=new Map();
        Map options,baseline;
        string kind,category,book,mode,notice="";
        bool danger,expanded;
        Button submit;
        TextBlock summary,hint,feedback;
        StackPanel picker;
        readonly List<Action> refreshChoices=new List<Action>();
        StackPanel bookBlock,dateBlock;
        const string DateFormat="yyyy-MM-dd HH:mm";
        public readonly string Id;
        public bool Stale,Conflict;
        public bool Configured { get {return options.Yes("configured");} }

        public PublicationForm(Desk owner,Map targets,Map note) {
            desk=owner;Id=note.Str("id");options=targets;
            SetValues(note);
        }
        void SetValues(Map note) {
            baseline=note;
            Stale=Conflict=false;
            kind=note.Str("kind");
            category=note.Str("categoryId");
            book=note.Str("libraryBookId");
            mode=note.Str("remoteType")==""?"draft":note.Str("status");
            draft["slug"]=note.Str("slug");
            draft["excerpt"]=note.Str("excerpt");
            draft["pinned"]=note.Yes("pinned");
            draft["allowComments"]=note.Yes("allowComments");
            DateTimeOffset due;
            var scheduled=mode=="scheduled" && DateTimeOffset.TryParse(note.Str("publishAt"),out due)
                ?due.LocalDateTime:DateTime.Now.AddHours(1);
            draft["due"]=scheduled.ToString(DateFormat,CultureInfo.InvariantCulture);
        }
        public void Accepted(Map note) {
            SetValues(note);Repaint();
        }
        public void Reload(Map targets) {
            options=targets;Observe(desk.current);Repaint();
        }
        public void Observe(Map note) {
            if(note.Str("id")!=Id)return;
            if(note.Yes("conflict")) {
                var error=desk.boot.Child("sync").Rows("uploadErrors").OfType<Map>().FirstOrDefault(m=>m.Str("noteId")==Id);
                Conflict=error.Str("code")!="VALIDATION_ERROR";
            } else Conflict=false;
            if(note.Str("remoteVersion")!=baseline.Str("remoteVersion")) {
                var same=new[]{"kind","categoryId","libraryBookId","slug","status","excerpt","allowComments","pinned","publishAt"}
                    .All(key=>note.Str(key)==baseline.Str(key));
                if(same)baseline=note;
                else Stale=true;
            }
            if(submit!=null)Update();
        }
        public void Feedback(string message,bool error=false) {
            notice=message;danger=error;Update();
        }
        public void Edited() {
            if(notice!=""){notice="";danger=false;Update();}
        }
        public bool ClosePicker() {
            if(picker==null)return false;
            picker.Visibility=Visibility.Collapsed;picker.Children.Clear();picker=null;
            return true;
        }
        void Changed() {
            notice="";danger=false;
            ClosePicker();Update();
        }
        public Map Request(Map note) {
            if(Stale || note.Str("remoteVersion")!=baseline.Str("remoteVersion")) {
                Stale=true;throw new InvalidOperationException("博客版本有变化，请重新核对发布设置。");
            }
            string publishAt=null;
            if(mode=="scheduled") {
                DateTime due;
                if(!DateTime.TryParseExact(draft.Str("due").Trim(),DateFormat,CultureInfo.InvariantCulture,DateTimeStyles.None,out due)
                    || TimeZoneInfo.Local.IsInvalidTime(due) || due<=DateTime.Now)
                    throw new InvalidOperationException("请按 2027-03-08 09:30 的格式填写未来的本机时间。");
                publishAt=due.ToUniversalTime().ToString("o");
                DateTimeOffset prior;
                if(baseline.Str("status")=="scheduled" && DateTimeOffset.TryParse(baseline.Str("publishAt"),out prior)
                    && draft.Str("due")==prior.LocalDateTime.ToString(DateFormat,CultureInfo.InvariantCulture))
                    publishAt=baseline.Str("publishAt");
            }
            return new Map {
                {"kind",kind},{"categoryId",category},{"libraryBookId",kind=="library"?book:""},
                {"status",mode},{"publishAt",publishAt},{"slug",draft.Str("slug").Trim()},
                {"excerpt",draft.Str("excerpt")},{"pinned",draft.Yes("pinned")},{"allowComments",draft.Yes("allowComments")},
                {"expectedLocalRev",note["localRev"]},{"expectedRemoteVersion",note["remoteVersion"]},{"wait",true}
            };
        }
        static Visibility Visible(bool show) {return show?Visibility.Visible:Visibility.Collapsed;}
        TextBlock Paragraph(string text,double size,Brush color) {
            var label=Label(text,size,color);
            label.TextWrapping=TextWrapping.Wrap;label.TextTrimming=TextTrimming.None;
            return label;
        }
        Button Link(string label,string tip,Action run) {
            var button=desk.Btn(label,tip,run);button.Foreground=desk.blue;button.FontSize=13;
            button.Padding=new Thickness(7,5,7,5);
            return button;
        }
        DockPanel Heading(string name,string link="",Action run=null) {
            var row=new DockPanel {Margin=new Thickness(0,15,0,6),MinHeight=26};
            if(run!=null)Add(row,Link(link,link,run),Dock.Right);
            row.Children.Add(Label(name,13,desk.ink,true));return row;
        }
        Border Field(UIElement content) {
            return new Border {CornerRadius=new CornerRadius(7),BorderThickness=new Thickness(1),
                Background=desk.surface,BorderBrush=desk.hairline,Child=content};
        }
        TextBox Input(StackPanel parent,string key,string title,bool multi=false) {
            var field=new TextBox {Text=draft.Str(key),Foreground=desk.ink,CaretBrush=desk.blue,
                BorderThickness=new Thickness(0),Padding=new Thickness(9,7,9,7),FontSize=13.5,Background=Brushes.Transparent,
                AcceptsReturn=multi,TextWrapping=multi?TextWrapping.Wrap:TextWrapping.NoWrap,ToolTip=title};
            if(multi){field.MinHeight=74;field.MaxHeight=144;field.VerticalScrollBarVisibility=ScrollBarVisibility.Auto;}
            AutomationProperties.SetName(field,title);
            field.TextChanged+=delegate{draft[key]=field.Text;Changed();};
            parent.Children.Add(Field(field));return field;
        }
        Border Choices(string[] keys,string[] labels,Func<string> active,Action<string> choose) {
            var grid=new UniformGrid {Rows=1,Columns=keys.Length,Margin=new Thickness(3)};
            for(int i=0;i<keys.Length;i++) {
                var key=keys[i];
                var item=desk.Btn(labels[i],labels[i],delegate {choose(key);Changed();});
                item.Margin=new Thickness(1,0,1,0);item.FontSize=13;item.Padding=new Thickness(1,8,1,8);
                refreshChoices.Add(delegate {
                    bool on=active()==key;
                    item.Foreground=on?desk.blue:desk.subtle;
                    item.FontWeight=on?FontWeights.SemiBold:FontWeights.Normal;
                    item.Background=on?desk.selected:Brushes.Transparent;
                    AutomationProperties.SetItemStatus(item,on?"已选择":"");
                });
                grid.Children.Add(item);
            }
            return new Border {Background=desk.tint,CornerRadius=new CornerRadius(9),Child=grid};
        }
        IEnumerable<Map> Targets(bool library) {return options.Rows(library?"books":"categories").OfType<Map>();}
        string SelectedName(bool library) {
            string key=library?book:category;
            if(key=="")return library?"暂不关联书目":"未分类";
            var entry=Targets(library).FirstOrDefault(m=>m.Str("id")==key);
            return entry==null?"已失效，请重新选择":entry.Str("name");
        }

        void Selector(StackPanel parent,bool library) {
            string label=library?"关联书目":"博客分类";
            var header=Heading(label,"管理",()=>desk.Tools("records",library?"library_book":"category"));
            parent.Children.Add(header);
            var line=new DockPanel();
            Add(line,desk.IconImage("chevron-down",15),Dock.Right);
            var selected=Label("",14,desk.ink);line.Children.Add(selected);
            var holder=new StackPanel {Visibility=Visibility.Collapsed,Margin=new Thickness(0,5,0,0)};
            var choose=desk.Btn(line,"选择"+label,delegate {
                bool opened=holder==picker;
                ClosePicker();
                if(!opened)ShowPicker(holder,library);
            });
            choose.HorizontalContentAlignment=HorizontalAlignment.Stretch;choose.Padding=new Thickness(11,9,11,9);
            refreshChoices.Add(delegate {
                selected.Text=SelectedName(library);
                choose.ToolTip=selected.Text;
            });
            parent.Children.Add(Field(choose));parent.Children.Add(holder);
        }
        void ShowPicker(StackPanel holder,bool library) {
            picker=holder;holder.Visibility=Visibility.Visible;
            var box=new TextBox {Background=Brushes.Transparent,Foreground=desk.ink,CaretBrush=desk.blue,
                Padding=new Thickness(8,6,8,6),BorderThickness=new Thickness(0),FontSize=13};
            AutomationProperties.SetName(box,library?"搜索书名或作者":"搜索分类");
            var wrap=new DockPanel {Margin=new Thickness(9,0,0,0)};
            Add(wrap,desk.IconImage("search",15),Dock.Left);
            var input=new Grid();
            var placeholder=Label(library?"搜索书名或作者":"搜索分类",13,desk.subtle);
            if(!library && Configured)placeholder.Text="查找或新建博客分类";
            placeholder.Margin=new Thickness(10,0,0,0);placeholder.IsHitTestVisible=false;
            input.Children.Add(placeholder);input.Children.Add(box);wrap.Children.Add(input);
            holder.Children.Add(Field(wrap));
            var matches=new StackPanel();
            var scroll=new ScrollViewer {Content=matches,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,MaxHeight=156};
            holder.Children.Add(scroll);
            var create=Link("新建博客分类","新建博客分类",()=>desk.Run(()=>CreateCategory(box.Text.Trim())));
            create.HorizontalContentAlignment=HorizontalAlignment.Left;
            holder.Children.Add(create);
            Action fill=delegate {
                matches.Children.Clear();
                string q=box.Text.Trim();
                placeholder.Visibility=Visible(box.Text.Length==0);
                create.Visibility=Visible(!library && Configured && q!="" && !Targets(false).Any(m=>String.Equals(m.Str("name"),q,StringComparison.CurrentCultureIgnoreCase)));
                create.Content=Label("＋  在博客新建「"+q+"」",13,desk.blue);
                var entries=Targets(library).Where(m=>(m.Str("name")+" "+m.Str("detail")).IndexOf(q,StringComparison.CurrentCultureIgnoreCase)>=0);
                if(q=="")entries=new[]{new Map {{"id",""},{"name",library?"暂不关联书目":"未分类"}}}.Concat(entries);
                var duplicates=Targets(library).GroupBy(m=>m.Str("name")).Where(g=>g.Count()>1).Select(g=>g.Key).ToArray();
                foreach(var entry in entries.Take(100)) {
                    string key=entry.Str("id"),name=entry.Str("name");
                    bool distinguish=library || duplicates.Contains(name);
                    string details=distinguish?entry.Str("detail"):"";
                    var title=Label(name+(details!=""?"  ·  "+details:"")+(duplicates.Contains(name)?"  #"+key:""),13,desk.ink);
                    var item=desk.Btn(title,name,delegate{
                        if(library)book=key;else category=key;
                        Changed();
                    });
                    item.HorizontalContentAlignment=HorizontalAlignment.Stretch;
                    item.ToolTip=title.Text;
                    if(key==(library?book:category))item.Background=desk.selected;
                    matches.Children.Add(item);
                }
                if(matches.Children.Count==0)matches.Children.Add(Label("没有匹配项",13,desk.subtle));
                if(matches.Children.Count==100)matches.Children.Add(Paragraph("可输入更多关键词缩小范围",12,desk.subtle));
                scroll.ScrollToHome();
            };
            box.TextChanged+=delegate {fill();};
            box.PreviewKeyDown+=delegate(object o,KeyEventArgs e) {
                if(e.Key!=Key.Enter && e.Key!=Key.Down)return;
                var first=matches.Children.OfType<Button>().FirstOrDefault();
                if(first==null)return;
                if(e.Key==Key.Enter)first.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                else first.Focus();
                e.Handled=true;
            };
            fill();box.Focus();holder.BringIntoView();
        }
        async Task CreateCategory(string name) {
            if(desk.publication!=this || name=="")return;
            desk.publicationHost.IsEnabled=false;
            Feedback("正在创建博客分类…");
            try {
                var result=await desk.service.Call("publication/categories",new {name});
                var targets=await desk.service.Call("publication");
                if(desk.publication!=this)return;
                options=targets;category=result.Str("id");Changed();
                Feedback("已选中「"+result.Str("name")+"」，正文尚未提交。");
                await desk.Meta();
            } catch(Exception error) {Feedback(error.Message,true);}
            finally {desk.publicationHost.IsEnabled=true;}
        }

        void Update() {
            foreach(var action in refreshChoices)action();
            dateBlock.Visibility=Visible(mode=="scheduled");
            bookBlock.Visibility=Visible(kind=="library");
            bool linked=baseline.Str("remoteType")=="post";
            bool changingPublic=linked && baseline.Str("confirmedStatus")=="published";
            string detail=kind=="library" && book!=""?" / "+SelectedName(true):
                kind!="library" && category!="" && options.Str("readingCategoryId")==category?" / 阅读栏目":"";
            summary.Text=KindName(kind)+" / "+SelectedName(false)+detail;
            summary.ToolTip=summary.Text;
            string target=mode=="scheduled"?"确认定时发布":mode=="published"?(changingPublic?"更新博客":"立即发布"):
                changingPublic?"撤回为草稿":linked && baseline.Str("confirmedStatus")=="scheduled"?"取消定时并存草稿":linked?"保存博客草稿":"上传草稿";
            string effect=mode=="scheduled"?"将按本机时间 "+draft.Str("due")+" 公开。":mode=="published"?
                (changingPublic?"将直接更新这篇已公开的文章。":"提交后所有读者都能看到这篇内容。"):
                changingPublic?"提交后这篇内容将不再公开。":linked?"仅更新博客草稿，读者不可见。":"草稿不公开。上传后此篇草稿参与博客同步。";
            if(!Configured) {target="配对博客";effect="配对后可选择博客分类。正文保存在本机。";}
            else if(Conflict) {target="处理冲突";effect="博客也有修改，请先核对两个版本。";}
            else if(Stale) {target="重新载入发布设置";effect="博客版本有变化，请核对后再提交。";}
            else if(changingPublic && mode=="scheduled")effect="将暂时撤下，按本机时间 "+draft.Str("due")+" 再次公开。";
            hint.Text=effect;
            var caps=options.Child("capabilities");
            bool creating=baseline.Str("remoteId")=="" && caps!=null && caps.ContainsKey("canAddPosts");
            bool allowed=!Configured || Conflict || Stale || !caps.Yes("loaded") || caps.Yes("superuser") ||
                (caps.Yes(creating?"canAddPosts":"canEditPosts") && (mode=="draft" || caps.Yes("canPublish")));
            if(!allowed)hint.Text=mode!="draft" && !caps.Yes("canPublish")?"当前账号没有发布权限，可先存草稿。":"当前账号没有保存此篇内容的权限。";
            submit.IsEnabled=allowed;submit.Opacity=allowed?1:.55;
            submit.Content=target;submit.ToolTip=target;AutomationProperties.SetName(submit,target);
            feedback.Text=notice;feedback.Visibility=Visible(notice!="");
            feedback.ToolTip=notice;
            feedback.Foreground=danger?(desk.dark?Paint("#FFA68B"):Paint("#BD422A")):desk.blue;
        }
        void AddCheck(StackPanel panel,string key,string label) {
            var check=new CheckBox {Content=label,IsChecked=draft.Yes(key),Foreground=desk.ink,
                VerticalContentAlignment=VerticalAlignment.Center,FontSize=13,Padding=new Thickness(5,0,0,0),Margin=new Thickness(2,12,0,0)};
            check.Click+=delegate{draft[key]=check.IsChecked==true;Changed();};
            panel.Children.Add(check);
        }
        public void Repaint() {
            picker=null;
            refreshChoices.Clear();
            var host=desk.publicationHost;
            host.Background=desk.surface;host.BorderBrush=desk.hairline;
            var shell=new DockPanel();
            var bar=new DockPanel {Height=46,Margin=new Thickness(20,0,10,0)};
            Add(bar,desk.Tool("x","关闭发布设置",()=>desk.ClosePublication()),Dock.Right);
            if(Configured)Add(bar,desk.Tool("refresh-cw","从博客刷新分类和书目",()=>desk.Run(()=>desk.RefreshPublication(this,true))),Dock.Right);
            bar.Children.Add(Label("发布到博客",16,desk.ink,true));
            Add(shell,new Border {Child=bar,BorderThickness=new Thickness(0,0,0,1),BorderBrush=desk.hairline,Background=desk.tint},Dock.Top);
            var foot=new StackPanel {Margin=new Thickness(19,13,19,14)};
            summary=Label("",14,desk.ink,true);foot.Children.Add(summary);
            hint=Paragraph("",12.5,desk.subtle);hint.Margin=new Thickness(0,5,0,3);foot.Children.Add(hint);
            feedback=Paragraph("",12.5,desk.blue);feedback.Margin=new Thickness(0,5,0,3);feedback.MaxHeight=80;feedback.TextTrimming=TextTrimming.CharacterEllipsis;
            foot.Children.Add(feedback);
            var actions=new DockPanel {Margin=new Thickness(0,9,0,0),LastChildFill=false};
            submit=Link("上传草稿","上传草稿",()=>desk.Run(()=>desk.SubmitPublication(this)));
            submit.Background=desk.selected;submit.FontSize=14;submit.FontWeight=FontWeights.SemiBold;
            submit.Padding=new Thickness(16,8,16,8);
            Add(actions,submit,Dock.Right);
            Add(actions,Link("预览","预览正文",()=>desk.Tools("preview")),Dock.Left);
            foot.Children.Add(actions);
            Add(shell,new Border {Child=foot,BorderBrush=desk.hairline,BorderThickness=new Thickness(0,1,0,0)},Dock.Bottom);
            var fields=new StackPanel {Margin=new Thickness(20,5,20,22)};
            var info=desk.current;
            if(info.Str("remoteId")!="" && info.Str("status")=="published" && info.Str("publicUrl")!="" && !info.Yes("dirty")) {
                var online=new DockPanel {Margin=new Thickness(0,12,0,0)};
                Add(online,Link("查看原文 ↗","在浏览器查看已发布的文章",desk.OpenPublicPost),Dock.Right);
                online.Children.Add(Label("博客已发布",13,desk.subtle));fields.Children.Add(online);
            }
            fields.Children.Add(Heading("内容类型"));
            fields.Children.Add(Choices(new[]{"article","note","library"},new[]{"文章","笔记","馆藏"},()=>kind,x=>kind=x));
            Selector(fields,false);
            bookBlock=new StackPanel();Selector(bookBlock,true);fields.Children.Add(bookBlock);
            fields.Children.Add(Heading("发布方式"));
            fields.Children.Add(Choices(new[]{"draft","published","scheduled"},new[]{"存草稿","公开发布","定时发布"},()=>mode,x=>mode=x));
            dateBlock=new StackPanel();fields.Children.Add(dateBlock);
            dateBlock.Children.Add(Heading("发布时间 · 本机时区"));
            var due=Input(dateBlock,"due","发布时间 yyyy-MM-dd HH:mm");
            var shortcuts=Row();
            shortcuts.Children.Add(Link("一小时后","一小时后",()=>due.Text=DateTime.Now.AddHours(1).ToString(DateFormat,CultureInfo.InvariantCulture)));
            shortcuts.Children.Add(Link("明早九点","明早九点",()=>due.Text=DateTime.Today.AddDays(1).AddHours(9).ToString(DateFormat,CultureInfo.InvariantCulture)));
            dateBlock.Children.Add(shortcuts);
            var extras=new StackPanel {Visibility=Visible(expanded)};
            var more=desk.Btn("","摘要、链接与互动",delegate {expanded=!expanded;extras.Visibility=Visible(expanded);Update();});
            more.HorizontalContentAlignment=HorizontalAlignment.Left;
            more.Margin=new Thickness(0,16,0,0);more.Padding=new Thickness(1,7,4,7);more.FontSize=13;
            refreshChoices.Add(delegate {
                var row=Row();var label=Label("摘要、链接与互动",13,desk.subtle);
                row.Children.Add(desk.IconImage(expanded?"chevron-down":"chevron-right",14));
                label.Margin=new Thickness(6,0,0,0);row.Children.Add(label);
                more.Content=row;
            });
            fields.Children.Add(more);fields.Children.Add(extras);
            var excerptHeading=Heading("摘要");
            var limit=Label("",12,desk.subtle);
            excerptHeading.Children.Insert(0,limit);DockPanel.SetDock(limit,Dock.Right);
            extras.Children.Add(excerptHeading);
            var excerpt=Input(extras,"excerpt","摘要",true);
            Action updateLimit=delegate {
                int length=excerpt.Text.Count(ch=>!Char.IsLowSurrogate(ch));
                limit.Text=length+" / 300";limit.Foreground=length>300?Brushes.IndianRed:desk.subtle;
            };
            excerpt.TextChanged+=delegate{updateLimit();};updateLimit();
            extras.Children.Add(Heading("链接别名"));
            Input(extras,"slug","链接别名");
            var tip=Paragraph(info.Str("remoteId")==""?"留空将自动生成文章链接。":"留空沿用原来的文章链接。",12,desk.subtle);
            tip.Margin=new Thickness(0,5,0,0);extras.Children.Add(tip);
            AddCheck(extras,"allowComments","允许读者评论");
            AddCheck(extras,"pinned","在博客置顶");
            shell.Children.Add(new ScrollViewer {Content=fields,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled});
            host.Child=shell;Update();
        }
    }
}
