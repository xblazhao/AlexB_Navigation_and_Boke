using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Desk {
    const int ListPageSize=80;
    readonly HashSet<string> blogViews=new HashSet<string> {
        "blog","kind","reading","category","uncategorized","libraryCatalog","library",
        "book","seriesCatalog","series","about","status","review"
    };
    bool IsBlogList { get { return blogViews.Contains(view); } }
    bool IsBlogCatalog { get { return view=="libraryCatalog" || view=="seriesCatalog"; } }
    bool UsesLocalPins { get { return view!="series" && view!="book" && view!="library"; } }

    static int Number(Map values,string key) {
        int result;
        return Int32.TryParse(values.Str(key),out result) ? result : 0;
    }

    void BlogNavigation(Map counts) {
        if (!Group("博客")) return;
        if (activeTool!="syncSettings")
            BlogAction("立即同步","refresh-cw",()=>Run(SyncBlog));
        if (Number(counts,"review")>0 || view=="review")Nav("review","待提交修改","square-pen",counts.Str("review"));
        Nav("blog","全部博客内容","globe",counts.Str("blog"));
        Nav("kind","文章","file-text",counts.Str("articles"),"article");
        Nav("kind","博客笔记","notebook",counts.Str("notes"),"note");
        Nav("reading","阅读栏目","book-marked","");
        Nav("libraryCatalog","图书馆","library",counts.Str("books"));
        Nav("seriesCatalog","文章专栏","list","");
        BlogAction("知识图谱","network",()=>Tools("graph"));
        Nav("kind","独立页面","files",counts.Str("pages"),"page");
        Nav("about","关于我","info","");
        if (Group("博客分类")) {
            Nav("uncategorized","未分类文章","folders","");
            var categories=boot.Rows("notebooks").OfType<Map>()
                .Where(n=>n.Str("source")=="category" && n.Str("remoteCategoryId")!="" && !n.Yes("hidden"))
                .OrderBy(n=>n.Str("name"),StringComparer.CurrentCulture);
            foreach (var category in categories)
                Nav("category",category.Str("name"),"folder-closed","",category.Str("remoteCategoryId"));
        }
        Nav("status","草稿箱","archive",counts.Str("draft"),"draft");
        Nav("status","定时发布","clock-3",counts.Str("scheduled"),"scheduled");
        Nav("status","已发布","circle-check",counts.Str("published"),"published");
        if (Group("博客管理")) {
            foreach (var entry in recordNames) {
                string record=entry.Key;
                BlogAction(entry.Value,"file-text",()=>Tools("records",record),record);
            }
            BlogAction("在线后台工具","arrow-up-right",()=>Tools("onlineTools"));
        }
    }

    void BlogAction(string label,string icon,Action action,string record="") {
        var row=new DockPanel();
        var mark=Glyph(icon,icon=="square-check"?"#EB6462":dark?"#A8C3DF":"#637588",19);
        mark.Margin=new Thickness(0,0,12,0);
        Add(row,mark,Dock.Left);
        row.Children.Add(Label(label,15,ink));
        var button=Btn(row,label,action);
        if (PaneOpen && ((record!="" && record==activeRecord) ||
            (record=="" && toolNames.ContainsKey(activeTool) && toolNames[activeTool]==label))) {
            button.Background=selected;
        }
        button.Padding=new Thickness(icon=="square-check"?44:28,4,8,4);
        button.Height=39;
        button.HorizontalContentAlignment=HorizontalAlignment.Stretch;
        groups.Children.Add(button);
    }

    string NoteListRequest() {
        string selectedSort=view=="series"?"series":view=="book" || view=="library"?"book_default":sort;
        return "notes?view="+Uri.EscapeDataString(view)+"&value="+Uri.EscapeDataString(value)
            +"&q="+Uri.EscapeDataString(search.Text)+"&sort="+selectedSort
            +(view=="syncPending"?"&excludeReview=1":"")
            +(IsBlogList?"&blogOnly=1":"")+(UsesLocalPins?"&localPins=1":"")
            +"&limit="+ListPageSize+"&offset="+offset;
    }

    void AddListPager(int total) {
        if (offset>0)
            notes.Children.Add(Btn("上一页","上一页",()=>ChangeListPage(-ListPageSize)));
        if (total>offset+ListPageSize)
            notes.Children.Add(Btn("下一页","下一页",()=>ChangeListPage(ListPageSize)));
    }

    void ChangeListPage(int step) {
        Run(async delegate {
            offset=Math.Max(0,offset+step);
            noteIndex.ScrollToTop();
            await List();
        });
    }

    void RenderBlogListHeader() {
        if (view=="book" || view=="library") {
            CatalogBack("图书馆",()=>NavigateList("libraryCatalog","图书馆"));
        } else if (view=="series") {
            CatalogBack("文章专栏",()=>NavigateList("seriesCatalog","文章专栏"));
        } else if (view=="reading" && boot.Child("sync").Yes("configured") &&
            (boot.Child("capabilities").Yes("canEditSite") || boot.Child("capabilities").Yes("superuser"))) {
            var settings=Btn("阅读栏目设置","阅读栏目设置",()=>Run(async delegate {
                var response=await service.Call("notes?view=about&blogOnly=1&limit=1");
                var site=response.Rows("items").OfType<Map>().FirstOrDefault();
                if(site==null) {status.Text="请先核对博客内容，拉取站点介绍。";return;}
                await NavigateList("about","关于我");
                if(current.Str("id")==site.Str("id"))await OpenTools("info");
            }));
            settings.Foreground=blue;settings.HorizontalContentAlignment=HorizontalAlignment.Left;
            settings.Padding=new Thickness(18,8,12,8);notes.Children.Add(settings);
        }
    }

    void CatalogBack(string label,Func<Task> action) {
        var button=Btn("‹  "+label,label,()=>Run(action));
        button.Foreground=blue;
        button.Padding=new Thickness(18,8,12,8);
        button.HorizontalContentAlignment=HorizontalAlignment.Left;
        notes.Children.Add(button);
    }

    string EmptyBlogList() {
        if (!String.IsNullOrWhiteSpace(search.Text)) return "没有匹配的博客内容";
        if(view=="review")return "没有待提交的修改。";
        if (!boot.Child("sync").Yes("configured")) return "配对博客并完成同步后，这里会显示博客内容。";
        if (view=="reading" && boot.Child("blogMeta").Str("readingCategoryId")=="")
            return "博客尚未绑定阅读分类。绑定后，这个分类的文章和笔记会出现在这里。";
        if (view=="book") return "这本书暂无馆藏文章。可直接新建笔记，投稿时会自动关联这本书。";
        if (view=="series") return "这个专栏下暂无已同步的章节。";
        return "这里暂无已同步的博客内容。";
    }

    void AddCatalogMessage(string message) {
        notes.Children.Add(new TextBlock {
            Text=message,Foreground=subtle,FontSize=13,TextWrapping=TextWrapping.Wrap,
            Margin=new Thickness(18,14,16,14)
        });
    }

    static bool CatalogMatches(string query,params string[] fields) {
        return fields.Any(field=>field.IndexOf(query,StringComparison.CurrentCultureIgnoreCase)>=0);
    }

    async Task<IEnumerable<Map>> ReadCatalogRecords(string type) {
        var records=new List<Map>();
        const int batchSize=500;
        for (int from=0;;from+=batchSize) {
            var response=await service.Call("records?type="+type+"&limit="+batchSize+"&offset="+from);
            var page=response.Rows("items").OfType<Map>().ToArray();
            records.AddRange(page);
            if (page.Length<batchSize || records.Count>=Number(response,"total")) return records;
        }
    }

    async Task ListBlogCatalog(int requestId) {
        bool library=view=="libraryCatalog";
        string query=search.Text.Trim();
        int first=offset;
        var records=await ReadCatalogRecords(library?"library_book":"home_tools");
        // 查询期间用户可能已切换目录或搜索词，过期结果不能清空新列表。
        if (requestId!=request) return;
        notes.Children.Clear();
        if (library) {
            CatalogBack("全部馆藏文章",()=>NavigateList("library","全部馆藏文章"));
            var books=records.Where(record=>CatalogMatches(query,record.Child("data").Str("title"),
                record.Child("data").Str("author"),record.Child("data").Str("recommendation")))
                .OrderBy(record=>record.Child("data").Str("title"),StringComparer.CurrentCulture).ToArray();
            count.Text=books.Length.ToString();
            foreach (var record in books.Skip(first).Take(ListPageSize)) {
                var book=record.Child("data");
                string id=record.Str("remoteId");
                string name=book.Str("title");
                string summary=String.Join(" · ",new[]{book.Str("author"),ReadingStatus(book.Str("reading_status"))}
                    .Where(field=>field!=""));
                Func<Task> open=null;
                if (id!="") open=()=>NavigateList("book",name,id);
                CatalogEntry(name,summary,book.Str("recommendation"),open);
            }
            if (books.Length==0) AddCatalogMessage(query==""?"暂无已同步的书目。":"没有匹配的书目。");
            AddListPager(books.Length);
        } else {
            var series=records.FirstOrDefault(record=>record.Str("remoteId")=="1")
                ?? records.FirstOrDefault();
            var columns=series.Child("data").Rows("series").OfType<Map>()
                .Where(column=>CatalogMatches(query,column.Str("name"),column.Str("intro"))).ToArray();
            count.Text=columns.Length.ToString();
            foreach (var column in columns.Skip(first).Take(ListPageSize)) {
                string name=column.Str("name");
                string slug=column.Str("slug");
                CatalogEntry(name,column.Rows("post_ids").Length+" 个章节",column.Str("intro"),
                    ()=>NavigateList("series",name,slug));
            }
            if (columns.Length==0) AddCatalogMessage(query==""?"暂无已同步的专栏。":"没有匹配的专栏。");
            AddListPager(columns.Length);
        }
    }

    void CatalogEntry(string name,string context,string summary,Func<Task> open) {
        var text=new StackPanel();
        text.Children.Add(Label(name==""?"未命名":name,15.5,ink,true));
        if (summary!="") text.Children.Add(Label(summary,14,subtle));
        if (open==null) context+=(context==""?"":" · ")+"书目待同步";
        if (context!="") text.Children.Add(Label(context,12,subtle));
        if (open==null) {
            text.Margin=new Thickness(24,12,14,12);
            notes.Children.Add(text);
        } else {
            var button=Btn(text,name,()=>Run(open));
            button.HorizontalContentAlignment=HorizontalAlignment.Stretch;
            button.Padding=new Thickness(14,14,14,14);
            button.Margin=new Thickness(10,5,10,5);
            notes.Children.Add(button);
        }
        notes.Children.Add(new Border {Height=1,Margin=new Thickness(24,0,24,0),Background=hairline});
    }

    static string ReadingStatus(string state) {
        switch (state) {
            case "planned": return "待读";
            case "reading": return "在读";
            case "finished": return "已读";
            default: return "";
        }
    }

    static string BlogNoteState(Map note) {
        if (note.Str("remoteType")=="") return "";
        if (note.Str("remoteType")=="page")
            return note.Str("public")=="False" ? "私有页面" : "独立页面";
        if (note.Str("remoteType")=="site") return "关于我";
        switch (note.Str("status")) {
            case "published": return "已发布";
            case "draft": return "草稿";
            case "scheduled": return "定时发布";
            case "trash": return "回收站";
            default: return "博客";
        }
    }

    static string SyncBadge(Map sync) {
        int conflicts=Number(sync,"conflictCount");
        if (conflicts>0) return "上传冲突 · "+conflicts;
        if (!sync.Yes("configured")) return "连接博客";
        string state=sync.Str("state");
        if (state=="syncing") return "正在同步…";
        if (state=="error") return "博客同步异常";
        int pending=Number(sync,"pendingCount")+Number(sync,"actionPending");
        if (pending>0 && pending==Number(sync,"reviewCount")) return "待提交 · "+pending;
        if (pending>0) return "待同步 · "+pending;
        if (state=="idle" && !sync.Yes("online")) return "博客同步待命";
        return sync.Yes("online") ? "博客已连接" : "博客离线";
    }

    static string SyncReport(Map sync) {
        string message=sync.Str("message");
        if (message=="") message=SyncBadge(sync);
        int pending=Number(sync,"pendingCount")+Number(sync,"actionPending");
        int review=Number(sync,"reviewCount");
        if(review>0 && pending==review && sync.Str("state")!="error" && sync.Yes("online"))return review+" 篇待确认，请在「待提交修改」里核对。";
        return pending>0?"还有 "+pending+" 项未提交 · "+message:message;
    }

    async Task SyncBlog() {
        await Flush();
        if (!boot.Child("sync").Yes("configured")) {
            await OpenTools("syncSettings");
            return;
        }
        status.Text="正在同步博客…";
        var result=await service.Call("sync/now?wait=1",new {});
        await Meta();
        await List();
        await RefreshSelectedNote();
        status.Text=SyncReport(result);
        status.ToolTip=status.Text;
    }
}
