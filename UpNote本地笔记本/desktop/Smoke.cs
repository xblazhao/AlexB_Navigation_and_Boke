#if SMOKE
using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Map=System.Collections.Generic.Dictionary<string,object>;
internal sealed partial class Desk {
    Exception smokeError;
    async Task Photo(string name) {
        await Task.Delay(325);
        UpdateLayout();
        var root=(FrameworkElement)Content;
        var shot=new RenderTargetBitmap((int)root.ActualWidth,(int)root.ActualHeight,96,96,PixelFormats.Pbgra32);
        shot.Render(root);
        if (tool!=null && tool.IsVisible) {
            // WPF does not capture the hosted HWND. Draw the browser's own frame
            // at its measured bounds in the client-area screenshot.
            using (var stream=new MemoryStream()) {
                await tool.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png,stream);
                stream.Position=0;
                var frame=BitmapFrame.Create(stream,BitmapCreateOptions.None,BitmapCacheOption.OnLoad);
                var origin=tool.TranslatePoint(new Point(0,0),root);
                var layer=new DrawingVisual();
                using (var dc=layer.RenderOpen())
                    dc.DrawImage(frame,new Rect(origin,new Size(tool.ActualWidth,tool.ActualHeight)));
                shot.Render(layer);
            }
        }
        var png=new PngBitmapEncoder();
        png.Frames.Add(BitmapFrame.Create(shot));
        using(var f=File.Create("desktop/cache/"+name+".png"))png.Save(f);
    }
    async Task Smoke() {
        refresh.Stop();
        Width=1320;Height=830;
        if (Environment.GetEnvironmentVariable("ALEXNOTE_TEST_BLOG_URL")!=null) {
            await SmokeBlogCatalog();
            Close();
            return;
        }
        await Photo("empty");
        var nb=await service.Call("notebooks",new { name="旅行札记" });
        await service.Call("notebooks",new {name="阅读摘录"});
        await service.Call("notebooks",new {name="项目手记"});
        foreach (string item in new[]{"四月的植物清单|窗台的薄荷开始抽出新芽。周六去花市找一盆迷迭香。","给明天的自己|写下今天想要记住的三件事，留出一个下午来散步。","周末的咖啡豆|埃塞俄比亚，浅烘。入口有李子的酸甜，降温后有花香。","读书笔记 · 瓦尔登湖|湖面像一张地图，记着一天里光影的变化。","年末整理计划|把散落在相册里的照片按地点分类，还有一卷胶片需要冲洗。","博客排版备忘|正文间距、配图比例，以及在小屏幕上阅读时的字体大小。" }) {
            var p=item.Split('|');
            await service.Call("notes",new {title=p[0],body=p[1]});
        }
        var n=await service.Call("notes",new {title="沿着洱海，骑到喜洲",favorite=true,notebookId=nb.Str("id"),tags=new[]{"旅行","大理"},
             body="清晨六点半，推开院门，苍山顶上还有一小片没散的云。\n\n## 从龙龛码头出发\n\n沿着海西的生态廊道慢慢往北骑。路过**才村**时，第一缕阳光刚好落在水面上，远处的船影被拉得很长。\n\n> 最好的一段路，在村子与村子之间。\n\n停下来喝一杯手冲，记下今天的 ==骑行路线== 和沿途的风景。\n\n## 出行清单\n\n- [x] 检查轮胎和刹车\n- [ ] 带上相机和备用电池\n- [ ] 傍晚前到达喜洲古镇\n\n"});
        var image=await service.Attach(File.ReadAllBytes("runtime/glyphs/lake.png"),"湖畔.png",n.Str("id"));
        await service.Call("notes/"+n.Str("id"),new {body=n.Str("body")+"\n"+image.Str("markdown")+"\n"},"PUT");
        await Meta();await List(true);await Pin();
        editor.CaretOffset=editor.Text.Length;editor.Focus();
        await Photo("writer");
        await service.Call("settings",new {theme="dark"},"PUT");Theme(true);await List();showOutline=true;Outline();Resize();await Photo("night");
        Mode();await Photo("source");Mode();
        editor.CaretOffset=editor.Text.Length;
        editor.Format("table-2");
        await Photo("table");
        await Flush();
        var samples="desktop/cache/fixtures/";
        if(File.Exists(samples+"sheet.xlsx")) {
            foreach(string ext in new[]{"xlsx","pdf","pptx"}) {
                string sample=ext=="xlsx"?"sheet.xlsx":ext=="pdf"?"example.pdf":"deck.pptx";
                await OpenFile(Path.GetFullPath(samples+sample));
                await Task.Delay(160);
                RequireOneWindow();
                Require(activeTool=="reader" && toolHost.Children.Count==1 && !paper.IsVisible,"阅读器在主窗口中打开失败");
                await ClickCatalog(toolTrail,"返回笔记");
                Require(!PaneOpen && paper.IsVisible && toolHost.Children.Count==0,"未释放阅读器");
            }
            foreach(string ext in new[]{"xls","xlsx"})if(Readers.Sheets(samples+"sheet."+ext).Items.Count!=2)throw new Exception(ext);
            foreach(string ext in new[]{"ppt","pptx"})if(Readers.SlideText(Path.GetFullPath(samples+"deck."+ext)).Count==0)throw new Exception(ext);
            using(var pdf=new Readers.Pdf(samples+"example.pdf"))if(pdf.Count!=2 || pdf.Render(1,480).PixelWidth!=480)throw new Exception("PDF");
            await OpenFile(Path.GetFullPath(samples+"word.doc"));
            if(!editor.Text.Contains("中文测试"))throw new Exception("doc");
        }
        string md=Path.Combine(Service.Data,"草稿.md");
        File.WriteAllText(md,"# 测试\r\n",new System.Text.UTF8Encoding(true));
        await OpenFile(md);
        editor.CaretOffset=editor.Text.Length;
        editor.Insert("外部文件");await Flush();
        if(File.ReadAllText(md)!="# 测试\r\n外部文件")throw new Exception("UTF-8");
        File.WriteAllText(md,"其他编辑器修改");
        try {file.Save("覆盖");throw new Exception("Conflict");}catch(IOException){}
        if(File.ReadAllText(md)!="其他编辑器修改")throw new Exception("External");
        await SelectNote(n.Str("id"));
        if(Environment.GetEnvironmentVariable("ALEXNOTE_TEST_PANEL")=="yes") {
            await CheckPanel("syncSettings","#panel-view [data-action=sync-recheck]");
            await ClickCatalog(toolTrail,"返回笔记");
        }
        editor.CaretOffset=editor.Text.Length;editor.Insert("关窗前最后一行");
        File.WriteAllText("desktop/cache/smoke.txt",Service.Data);
        Close();
    }

    static Button FindButton(DependencyObject root,string name) {
        var button=root as Button;
        if (button!=null && AutomationProperties.GetName(button)==name) return button;
        foreach (var child in LogicalTreeHelper.GetChildren(root).OfType<DependencyObject>()) {
            var found=FindButton(child,name);
            if (found!=null) return found;
        }
        return null;
    }

    async Task ClickCatalog(DependencyObject root,string name) {
        var button=FindButton(root,name);
        Require(button!=null,"缺少入口 "+name);
        button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        for (int step=0;busy && step<240;step++) await Task.Delay(100);
        Require(!busy,"入口操作超时 "+name);
        if (smokeError!=null) throw new InvalidOperationException("入口操作失败 "+name,smokeError);
    }

    static void Require(bool condition,string detail) {
        if (!condition) throw new InvalidOperationException(detail);
    }

    void RequireOneWindow() {
        Require(Application.Current.Windows.Count==1 && Application.Current.Windows[0]==this,
            "工具打开了额外的 WPF 窗口");
        Require(System.Windows.Forms.Application.OpenForms.Count==0,"工具打开了额外的 WinForms 窗口");
    }

    async Task CheckPanel(string panel,string selector,string record="") {
        if (!PaneOpen) await OpenTools(panel,record);
        RequireOneWindow();
        Require(activeTool==panel && tool!=null && tool.IsVisible,"工具没有显示在主窗口 "+panel);
        Require(!paper.IsVisible && toolTrail.IsVisible,"原生编辑区和工具重叠 "+panel);
        var valid=await tool.ExecuteScriptAsync(
            "!!document.querySelector('"+selector+"') && !document.querySelector('#sidebar, #topbar, #mobile-nav, #note-list-pane, #editor-input, .editor-title-input')");
        Require(valid=="true","工具缺少内容或出现了重复的导航、编辑器 "+panel+" "+selector);
    }

    async Task WaitForHandoff() {
        for(int i=0;i<160 && (busy || PaneOpen);i++) await Task.Delay(75);
        if (smokeError!=null) throw new InvalidOperationException("工具操作失败",smokeError);
        Require(!PaneOpen && paper.IsVisible,"没有返回主窗口编辑器");
        RequireOneWindow();
    }

    async Task SmokeBlogCatalog() {
        string origin=Environment.GetEnvironmentVariable("ALEXNOTE_TEST_BLOG_URL");
        Uri url;
        Require(Uri.TryCreate(origin,UriKind.Absolute,out url) && url.IsLoopback,"仅允许隔离回环模拟博客");
        await service.Call("notes",new { title="本地文章测试",body="不应进入博客文章",kind="article" });
        await service.Call("sync/settings",new { autoSync=false },"PUT");
        await service.Call("sync/pair",new { serverUrl=origin,token=Environment.GetEnvironmentVariable("ALEXNOTE_TEST_BLOG_TOKEN") });
        await Meta();
        await ClickCatalog(groups,"立即同步");
        Require(boot.Child("sync").Str("state")=="synced","手动同步未完成 "+status.Text);
        Require(FindButton(groups,"标签")==null,"侧栏仍显示标签");

        Require(FindButton(groups,"知识库")==null,"侧栏仍保留已取消的栏目");
        await ClickCatalog(groups,"文章");
        Require(count.Text=="2","旧版条目未归入文章，或混入了本地笔记");
        await ClickCatalog(groups,"阅读栏目");
        Require(count.Text=="1" && current.Str("title")=="归档阅读指南","阅读栏目未使用博客阅读分类");
        await ClickCatalog(notes,"阅读栏目设置");
        await CheckPanel("info","[data-site-field=reading_category_id]");
        Require(await tool.ExecuteScriptAsync("document.querySelector('[data-site-field=reading_category_id]').value==='11'")=="true","读取的阅读分类不正确");
        await ClickCatalog(toolTrail,"返回笔记");
        await ClickCatalog(groups,"博客分类");
        await ClickCatalog(groups,"同步测试分类");
        Require(count.Text=="2","分类未包含分类内两篇原始文章");

        await ClickCatalog(groups,"图书馆");
        Require(view=="libraryCatalog" && count.Text=="2" && boot.Child("counts").Str("books")==count.Text,"书目数量与侧栏不一致");
        await ClickCatalog(notes,"同步测试书目");
        Require(current.Str("title")=="同步测试馆藏" && count.Text=="1","书目未打开对应馆藏文章");
        await ClickCatalog(notes,"图书馆");
        await ClickCatalog(notes,"全部馆藏文章");
        Require(current.Str("title")=="同步测试馆藏" && count.Text=="1","全部馆藏入口未对齐馆藏类型");

        sort="title_asc";
        await ClickCatalog(groups,"文章专栏");
        await ClickCatalog(notes,"同步测试专栏");
        Require(current.Str("title")=="同步测试馆藏" && count.Text=="2","专题章节没有按博客顺序排列");
        await ClickCatalog(groups,"独立页面");
        Require(current.Str("title")=="同步测试页面" && current.Str("remoteType")=="page","独立页面入口未打开正文");
        await ClickCatalog(groups,"关于我");
        Require(current.Str("remoteType")=="site" && editor.Text=="同步测试简介","关于我入口未打开站点简介");
        await ClickCatalog(groups,"博客笔记");
        Require(current.Str("title")=="同步测试笔记" && count.Text=="1","博客笔记入口串入其他类别");
        await ClickCatalog(groups,"文章");
        Require(count.Text=="2","文章入口串入其他类别");
        await ClickCatalog(groups,"知识图谱");
        await CheckPanel("graph","#panel-view [data-action=graph-open-node]");
        const string follow="(()=>{const related=document.querySelector('.panel-card [data-action=graph-select-node]');"
            +"if(!related)return false;related.click();"
            +"const open=document.querySelector('[data-action=graph-open-node]');"
            +"if(!open)return false;open.click();return true;})()";
        Require(await tool.ExecuteScriptAsync(follow)=="true","图谱缺少关联的笔记");
        await WaitForHandoff();
        Require(current.Str("title")=="归档阅读指南" && view=="blog","图谱关联没有打开原生编辑器正文");
        editor.Select(1,3);
        var originalDocument=editor.Document;
        await ClickCatalog(top,"排版预览   Ctrl+P");
        await CheckPanel("preview","#ed-preview img");
        for(int attempt=0;attempt<40;attempt++) {
            if(await tool.ExecuteScriptAsync("Boolean(document.querySelector('#ed-preview img')?.naturalWidth)")=="true") break;
            await Task.Delay(75);
        }
        Require(await tool.ExecuteScriptAsync("Boolean(document.querySelector('#ed-preview img')?.naturalWidth)")=="true",
            "相对图片路径没有从博客载入");
        await ClickCatalog(toolTrail,"返回笔记");
        Require(editor.Document==originalDocument && editor.SelectionStart==1 && editor.SelectionLength==3,"回到笔记时选区丢失");

        await ClickCatalog(top,"版本历史");
        await CheckPanel("history","#ed-info-drawer .drawer-body");
        await ClickCatalog(groups,"模板库");
        await CheckPanel("templates","#panel-view [data-action=template-use]");
        await ClickCatalog(toolTrail,"返回笔记");
        await ClickCatalog(left,"博客同步与配对");
        await CheckPanel("syncSettings","#panel-view [data-action=sync-recheck]");
        await Photo("single-window");
        Require(await tool.ExecuteScriptAsync("document.querySelector('[data-sync-section=pair]').open")=="false","已配对时应收起登录区域");
        Require(await tool.ExecuteScriptAsync("document.documentElement.scrollWidth<=innerWidth")=="true","同步页存在横向溢出");
        Width=820;
        await Photo("single-window-small");
        Require(await tool.ExecuteScriptAsync("document.documentElement.scrollWidth<=innerWidth")=="true","窄屏同步页存在横向溢出");
        Width=1320;
        await ClickCatalog(toolTrail,"返回笔记");
        Require(editor.Document==originalDocument && current.Str("title")=="归档阅读指南","浏览工具改变了当前文档");

        await CheckPanel("info","#ed-info-drawer .drawer-body");
        Require(await tool.ExecuteScriptAsync("!document.querySelector('[data-prop=kind],[data-prop=status],[data-prop-array=tagIds]')")=="true","信息工具有多余的表单或标签区");
        await tool.ExecuteScriptAsync("document.querySelector('[data-action=note-sync]').click()");
        await WaitForHandoff();
        Require(publication!=null && publicationHost.IsVisible && editor.Document==originalDocument,"信息工具未返回当前文章的发布栏");
        await ClickCatalog(publicationHost,"关闭发布设置");
        await CheckPanel("records","#panel-view .records-toolbar","project");
        await ClickCatalog(toolTrail,"返回笔记");
        await CheckPanel("organize","#panel-view [data-action=new-notebook]");
        Require(await tool.ExecuteScriptAsync("!document.querySelector('[data-action=new-tag],.tag-row-wrap')")=="true","笔记本管理仍有标签区");
        await ClickCatalog(toolTrail,"返回笔记");

        await ClickCatalog(groups,"仅在本地");
        var localId=current.Str("id");
        editor.Text="去湖边散步\n\n- [ ] 读书";
        editor.CaretOffset=6;
        var before=editor.Document;
        await ClickCatalog(groups,"待办事项");
        await CheckPanel("todos","[data-todo-check]");
        var beforeTaskCount=(await service.Call("bootstrap")).Child("counts").Str("all");
        const string addTask="(()=>{const f=document.querySelector('[data-form=personal-task]');"
            +"f.elements.text.value='整理本周读书笔记';f.elements.due.value='2026-01-02';"
            +"f.elements.priority.value='high';f.requestSubmit()})()";
        await tool.ExecuteScriptAsync(addTask);
        for(int attempt=0;attempt<35;attempt++){
            if(await tool.ExecuteScriptAsync("!!document.querySelector('.task-line .late')")=="true")break;
            await Task.Delay(100);
        }
        Require(await tool.ExecuteScriptAsync("!!document.querySelector('.task-line .level-high')")=="true","独立待办未显示");
        Require((await service.Call("bootstrap")).Child("counts").Str("all")==beforeTaskCount,"添加任务时产生了笔记");
        await Photo("personal-tasks");
        await tool.ExecuteScriptAsync("document.querySelector('[data-action=task-tab][data-key=notes]').click()");
        Require(await tool.ExecuteScriptAsync("document.querySelector('[data-todo-check]').offsetWidth>0")=="true","原清单不可见");
        Require((await service.Call("notes/"+localId)).Child("note").Str("body")==editor.Text,"切换工具前未保存输入");
        await tool.ExecuteScriptAsync("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape', bubbles:true}))");
        await WaitForHandoff();
        Require(editor.Document==before && editor.CaretOffset==6,"待办返回丢失光标或撤销历史");
        var attachment=await service.Attach(File.ReadAllBytes("runtime/glyphs/lake.png"),"湖畔.png",localId);
        await CheckPanel("attachments","[data-action=att-insert-current]");
        var expected=editor.Text.Insert(6,attachment.Str("markdown"));
        await tool.ExecuteScriptAsync("document.querySelector('[data-action=att-insert-current]').click()");
        await WaitForHandoff();
        Require(expected==editor.Text && (await service.Call("notes/"+localId)).Child("note").Str("body")==expected,
            "附件未插入原生光标位置并保存");
        await ClickCatalog(groups,"模板库");
        await tool.ExecuteScriptAsync("document.querySelector('[data-action=template-use]').click()");
        await WaitForHandoff();
        Require(current.Str("id")!=localId && current.Str("remoteType")=="","模板未打开新的本地笔记");
        var secondId=current.Str("id");
        batchMode=true;
        Require(ToggleBatchCard(localId) && ToggleBatchCard(secondId) && selectedNotes.Count==2,"原生批量选择失败");
        await CheckPanel("importExport","select[name=scope]");
        Require(await tool.ExecuteScriptAsync("document.querySelector('select[name=scope]').value")=="\"selected\"","批量导出范围丢失");
        await ClickCatalog(toolTrail,"返回笔记");
        await ApplyBatch("bookmark");
        Require(selectedNotes.Count==0 && current.Yes("bookmarked"),"批量书签未刷新");
        await service.Call("lock/setup",new {passcode="local-smoke"});
        await service.Call("lock/enable",new {passcode="local-smoke",enabled=true});
        await CheckPanel("preview","#ed-preview");
        await ClickCatalog(toolTrail,"返回笔记");
        await service.Call("lock/enable",new {passcode="local-smoke",enabled=false});
        await ClickCatalog(groups,"阅读栏目");

        string conflictingNote=current.Str("id");
        await service.Call("notes/"+conflictingNote,new { body="另一窗口已保存的内容" },"PUT");
        editor.Text="仍在编辑器中的正文";
        try {
            await Flush();
            throw new InvalidOperationException("旧版本保存未报冲突");
        } catch (NotebookApiException ex) {
            Require(ex.Status==409 && blocked && editor.Text=="仍在编辑器中的正文","旧版本保存没有保留原生编辑器中的输入");
        }
        await PreserveUnsavedNote();
        var existing=await service.Call("notes/"+conflictingNote);
        Require(editor.Text=="仍在编辑器中的正文" && current.Str("remoteType")=="" &&
            existing.Child("note").Str("body")=="另一窗口已保存的内容","保留未保存文字时覆盖了另一份稿件");
        await SmokePublication();
        File.WriteAllText(Environment.GetEnvironmentVariable("ALEXNOTE_TEST_BLOG_RESULT"),"catalog-ok");
    }

    async Task SmokePublication() {
        await ClickCatalog(groups,"同步测试分类");
        await Create("如何写好一篇读书笔记","## 从一个好问题开始\n\n读完一章后，我会先把书合上，写下**最想追问的一件事**。\n\n## 留下可回溯的线索\n\n- 记录章节和页码\n- 用自己的话复述\n- 补上一个例子\n");
        Require(current.Str("remoteType")=="" && current.Str("categoryId")=="11" && current.Str("kind")=="article","新建未沿用当前分类或提前上传");
        var local=current.Str("id");
        var doc=editor.Document;
        editor.CaretOffset=11;
        await ClickCatalog(top,"上传到博客");
        RequireOneWindow();
        Require(publicationHost.IsVisible && paper.IsVisible && !PaneOpen,"未在编辑器内展示上传设置");
        Require(FindButton(publicationHost,"知识库")==null,"发布设置仍有旧栏目");
        await ClickCatalog(publicationHost,"笔记");
        await ClickCatalog(publicationHost,"文章");
        await ClickCatalog(publicationHost,"选择博客分类");
        await ClickCatalog(publicationHost,"未分类");
        await ClickCatalog(publicationHost,"选择博客分类");
        var filter=FindTextInput(publicationHost,"搜索分类");
        Require(filter!=null,"没有搜索分类入口");
        filter.Text="读书方法";
        await ClickCatalog(publicationHost,"新建博客分类");
        Require(publication.Request(current).Str("categoryId")!="" && publication.Request(current).Str("categoryId")!="11","新分类未自动选中");
        await Photo("publishing");
        await ClickCatalog(publicationHost,"选择博客分类");
        await ClickCatalog(publicationHost,"同步测试分类");
        await ClickCatalog(publicationHost,"定时发布");
        await ClickCatalog(publicationHost,"明早九点");
        await ClickCatalog(publicationHost,"存草稿");
        await Photo("authoring-choices");
        Width=754;Height=559;
        Theme(true);
        await ClickCatalog(publicationHost,"摘要、链接与互动");
        await Photo("publishing-small");
        Require(publishButton.ActualWidth>66 && publicationHost.ActualWidth>290,"窄屏上传入口被遮挡");
        Width=1320;Height=830;Theme(false);
        Require((await service.Call("notes/"+local)).Child("note").Str("remoteType")=="","修改发布选项时提前上传");
        await ClickCatalog(publicationHost,"上传草稿");
        Require(current.Str("remoteId")!="" && current.Str("status")=="draft" && current.Str("kind")=="article" &&
            current.Str("categoryName")=="同步测试分类" && !current.Yes("dirty"),"草稿提交错误 "+status.Text);
        Require(editor.Document==doc && editor.CaretOffset==11,"提交后丢失光标或撤销记录");
        var remote=current.Str("remoteId");
        await ClickCatalog(publicationHost,"馆藏");
        await ClickCatalog(publicationHost,"选择关联书目");
        await ClickCatalog(publicationHost,"同步测试书目");
        await ClickCatalog(publicationHost,"公开发布");
        await ClickCatalog(publicationHost,"立即发布");
        Require(current.Str("remoteId")==remote && current.Str("kind")=="library" && current.Str("status")=="published" &&
            current.Str("libraryBookId")=="12" && !current.Yes("dirty"),"馆藏发布错误 "+status.Text);
        await ClickCatalog(publicationHost,"关闭发布设置");
        editor.Text+="\n稍后补充参考资料。";
        await Flush();
        Require(current.Yes("reviewRequired"),"已公开文章的自动保存未等待提交");
        var rev=current.Str("remoteVersion");
        await SyncBlog();
        Require(current.Yes("reviewRequired") && current.Str("remoteVersion")==rev,"立即同步误发了半成稿");
        await ClickCatalog(top,"提交修改");
        await ClickCatalog(publicationHost,"笔记");
        await ClickCatalog(publicationHost,"更新博客");
        Require(current.Str("remoteId")==remote && current.Str("kind")=="note" && current.Str("libraryBookId")=="" &&
            !current.Yes("dirty") && current.Str("remoteVersion")!=rev,"更新原文失败 "+status.Text);
        await ClickCatalog(publicationHost,"关闭发布设置");
        await ClickCatalog(groups,"已发布");
        Require(count.Text=="5","已发布筛选包含错误类型");
        await ClickCatalog(groups,"草稿箱");
        Require(count.Text=="0","草稿箱混入了纯本地笔记或独立页面");
    }
    static TextBox FindTextInput(DependencyObject root,string name) {
        var field=root as TextBox;
        if(field!=null && AutomationProperties.GetName(field)==name)return field;
        foreach(var child in LogicalTreeHelper.GetChildren(root).OfType<DependencyObject>()) {
            var found=FindTextInput(child,name);
            if(found!=null)return found;
        }
        return null;
    }
}
#endif
