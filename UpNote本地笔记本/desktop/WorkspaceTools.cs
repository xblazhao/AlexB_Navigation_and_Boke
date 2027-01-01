using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Map = System.Collections.Generic.Dictionary<string, object>;

internal sealed partial class Desk {
    readonly Grid toolHost = new Grid { Visibility = Visibility.Collapsed };
    readonly StackPanel toolTrail = Row();
    readonly TextBlock toolTitle = new TextBlock { FontSize = 14, TextTrimming = TextTrimming.CharacterEllipsis };
    readonly Grid searchWrap = new Grid { MaxWidth = 495, HorizontalAlignment = HorizontalAlignment.Left, Width = 460 };
    CoreWebView2Environment toolEnvironment;
    ToolPane tool;
    string activeTool = "";
    string activeRecord = "";
    int toolRequest;
    bool toolTakesList;
    bool returnToTitle;
    Action pendingToolAction;

    static readonly Dictionary<string,string> toolNames = new Dictionary<string,string> {
        {"graph","知识图谱"}, {"templates","模板库"}, {"backup","备份与密码锁"},
        {"organize","笔记本与空间"}, {"attachments","附件库"}, {"onlineTools","在线后台工具"},
        {"syncSettings","同步与配对"}, {"conflicts","同步冲突"}, {"importExport","导入与导出"},
        {"preview","排版预览"}, {"history","版本历史"}, {"info","笔记信息"},
        {"help","使用帮助"}, {"todos","待办事项"},
    };

    static readonly Dictionary<string,string> recordNames = new Dictionary<string,string> {
        {"category","分类管理"}, {"library_book","书目管理"}, {"home_tools","专栏与首页设置"},
        {"project","项目"}, {"link","友链"}, {"drive_file","网盘文件"},
        {"comment","评论审核"}, {"reader_progress","阅读进度与订阅"},
        {"editor_draft","博客工作副本"}, {"navigation","个人导航"},
        {"site_presentation","公告与站点显示"}, {"redirect","地址重定向"},
    };

    bool PaneOpen { get { return activeTool.Length > 0; } }

    void InstallToolHost(DockPanel command) {
        Grid.SetColumn(toolHost, 1);
        Grid.SetColumnSpan(toolHost, 3);
        shell.Children.Add(toolHost);
        var backRow = Row();
        backRow.Children.Add(IconImage("chevron-left", 16));
        var text = new TextBlock { Text="返回笔记", Margin=new Thickness(5,0,2,0) };
        backRow.Children.Add(text);
        var leave = Btn(backRow,"返回笔记",ReturnToNote);
        leave.Margin = new Thickness(0,0,8,0);
        toolTrail.Children.Add(leave);
        toolTitle.VerticalAlignment = VerticalAlignment.Center;
        toolTitle.Margin = new Thickness(8,0,0,0);
        toolTrail.Children.Add(toolTitle);
        toolTrail.Visibility = Visibility.Collapsed;
        Add(command,toolTrail,Dock.Left);
        command.SizeChanged += delegate { toolTitle.MaxWidth = Math.Max(72,command.ActualWidth - 460); };
    }

    void ApplyToolColors() {
        toolHost.Background = surface;
        toolTitle.Foreground = subtle;
        ((Button)toolTrail.Children[0]).Foreground = blue;
        if (tool != null) tool.ApplyTheme(dark);
        syncButton.Background = activeTool=="syncSettings" || activeTool=="conflicts" ? selected : Brushes.Transparent;
        if (toolHost.Children.Count == 1) {
            if (activeTool=="membership") {
                var scroll=(ScrollViewer)toolHost.Children[0];
                FillNotebookChoices((StackPanel)scroll.Content);
            }
            var preview = toolHost.Children[0] as Writer;
            if (preview != null) {
                preview.Dark = dark;
                preview.Foreground = ink;
                preview.FontSize = editor.FontSize;
                preview.TextArea.TextView.Redraw();
            }
        }
    }

    void SetToolLayout() {
        toolTrail.Visibility = toolHost.Visibility = PaneOpen ? Visibility.Visible : Visibility.Collapsed;
        paper.Visibility = back.Visibility = forward.Visibility = PaneOpen ? Visibility.Collapsed : Visibility.Visible;
        searchWrap.Visibility = PaneOpen && toolTakesList ? Visibility.Collapsed : Visibility.Visible;
        Grid.SetColumn(toolHost, toolTakesList ? 1 : 2);
        Grid.SetColumnSpan(toolHost, toolTakesList ? 3 : 2);
        Resize();
    }

    void Tools(string panel, string record = "") {
        if (panel == activeTool && record == activeRecord) return;
        Run(() => OpenTools(panel,record));
    }

    async Task OpenTools(string panel, string record = "", bool exportCurrent = false) {
        string label;
        bool valid = panel=="records" ? recordNames.TryGetValue(record,out label) : toolNames.TryGetValue(panel,out label);
        if (!valid) throw new InvalidOperationException("无法打开所选工具。");
        bool isNote = panel=="preview" || panel=="info" || panel=="history";
        if (isNote && current==null && !(panel=="preview" && file!=null)) return;

        await Flush();
        if (file!=null && panel=="preview") {
            ShowSurface("preview",label,Readers.Markdown(editor.Text,file.FileName),false);
            return;
        }
        int ticket = ++toolRequest;
        var target = new {
            panel, recordType=record, note=current.Str("id"), dark, request=ticket,
            view, value, viewLabel=section.Text, q=search.Text, blogOnly=IsBlogList,
            sort, exportCurrent, selectedIds=selectedNotes.ToArray(),
        };
        var browser = new ToolPane(service.Origin,ticket,dark,ReceiveToolAction);
        browser.AllowExternalDrop = panel=="importExport";
        tool = browser;
        activeRecord = panel=="records" ? record : "";
        ShowSurface(panel,label,browser,!isNote);
        try {
            if (toolEnvironment==null)
                toolEnvironment = await CoreWebView2Environment.CreateAsync(null,Path.Combine(Service.Data,"WebView2"));
            await browser.LoadTool(service,toolEnvironment,target);
            if (browser == tool && pendingToolAction==null) browser.Focus();
        } catch {
            RemoveSurface();
            throw;
        }
    }

    void ShowSurface(string name, string caption, FrameworkElement control, bool wide) {
        returnToTitle = title.IsKeyboardFocusWithin;
        searchTimer.Stop();
        activeTool = name;
        toolTakesList = wide;
        toolTitle.Text = caption;
        toolHost.Children.Add(control);
        SetToolLayout();
        ApplyToolColors();
        Groups();
    }

    void RemoveSurface() {
        var prior = tool;
        tool = null;
        activeTool = "";
        activeRecord = "";
        toolTakesList = false;
        pendingToolAction = null;
        toolHost.Children.Clear();
        if (prior != null) prior.Dispose();
        SetToolLayout();
        ApplyToolColors();
    }

    async Task<bool> LeaveSurface() {
        if (!PaneOpen) return true;
        var prior = tool;
        if (prior != null && !await prior.CanLeave()) return false;
        RemoveSurface();
        // Keep the same AvalonEdit document (and undo stack) when only metadata
        // changed. The local revision check in RefreshSelectedNote protects edits.
        if (prior != null) {
            await Meta();
            await RefreshSelectedNote();
            if(publication!=null)publication.Reload(await service.Call("publication"));
            await List();
        } else Groups();
        if (returnToTitle) title.Focus();
        else if (current != null || file != null) editor.Focus();
        return true;
    }

    void ReturnToNote() {
        if (PaneOpen) Run(LeaveSurface,true);
    }

    void ReceiveToolAction(ToolPane sender, Map data) {
        if (sender != tool || closing) return;
        if (busy) {
            pendingToolAction = delegate { ReceiveToolAction(sender,data); };
            return;
        }
        string type = data.Str("type");
        string id = data.Str("id");
        switch(type) {
            case "back":
                ReturnToNote();
                break;
            case "newNote":
                NewNote();
                break;
            case "publish":
                if(id!="" && id==current.Str("id")) Run(OpenPublication);
                break;
            case "openFile":
                PickFile();
                break;
            case "search":
                Run(delegate { FocusSearch();return Task.CompletedTask; });
                break;
            case "openPanel":
                Tools(data.Str("panel"),data.Str("recordType"));
                break;
            case "openNote":
                if (id.Length==0) return;
                bool fromGraph = activeTool=="graph";
                Run(async delegate {
                    await OpenFromPane(id,fromGraph);
                    if(data.Yes("showPublication") && id==current.Str("id"))await OpenPublication();
                });
                break;
            case "view":
                Run(async delegate {
                    string key = data.Str("view");
                    string label = data.Str("label");
                    if (key=="") key="all";
                    await NavigateList(key,label==""?"全部笔记":label,data.Str("value"));
                    var imported = data.Rows("selectedIds").OfType<string>().ToArray();
                    if (imported.Length==0) return;
                    selectedNotes.UnionWith(imported);
                    await List();
                });
                break;
            case "insert":
                string before = current.Str("body");
                Run(async delegate {
                    if (id=="" || id!=current.Str("id") || file!=null || before!=current.Str("body"))
                        throw new IOException("笔记内容已更新，请重新选择插入位置。");
                    editor.Insert(data.Str("text"));
                    await Flush();
                });
                break;
            case "lock":
                Run(LockWorkspace, true);
                break;
        }
    }

    async Task OpenFromPane(string id,bool fromGraph) {
        if (current.Str("id")!=id) await SelectNote(id);
        if (current.Str("id")!=id) return;
        bool blog = fromGraph && current.Str("remoteType")!="";
        if (blog || !batchPage.Contains(id)) {
            view = blog?"blog":"all";
            value = "";
            section.Text = blog?"全部博客内容":"全部笔记";
            search.Clear();
            searchTimer.Stop();
            ClearBatch();
            offset = 0;
            noteIndex.ScrollToTop();
        }
        await List();
        editor.Focus();
    }

    async Task LockWorkspace() {
        if (tool!=null) RemoveSurface();
        var config = await service.Call("lock/status");
        if (!config.Yes("hasPasscode")) {
            await OpenTools("backup");
            return;
        }
        await Flush();
        await service.Call("lock/lock",new {});
        mainLayout.Visibility = Visibility.Hidden;
        Title = "AlexNote";
        if (!await UnlockWorkspace()) return;
        mainLayout.Visibility = Visibility.Visible;
        await Meta();
        await RefreshSelectedNote();
        await List();
        Title = title.Text==""?"AlexNote":title.Text+"  ·  AlexNote";
    }

    async Task<bool> UnlockWorkspace() {
        while (true) {
            try {
                if (!await Unlock()) {
                    closing = true;
                    Close();
                    return false;
                }
                return true;
            } catch (NotebookApiException error) {
                MessageBox.Show(this,error.Message,"解锁笔记本");
            }
        }
    }
}
