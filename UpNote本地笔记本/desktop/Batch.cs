using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using Map = System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Desk {
    readonly HashSet<string> selectedNotes = new HashSet<string>();
    readonly List<string> batchPage = new List<string>();
    readonly Dictionary<string,CheckBox> batchChecks = new Dictionary<string,CheckBox>();
    readonly DockPanel batchBar = new DockPanel();
    bool batchMode;
    string batchAnchor;

    void ClearBatch() {
        batchMode = false;
        batchAnchor = null;
        selectedNotes.Clear();
        batchBar.Visibility = Visibility.Collapsed;
        foreach (var check in batchChecks.Values) check.Visibility = Visibility.Collapsed;
    }

    void BatchMenu(ContextMenu menu) {
        if (IsBlogCatalog) return;
        var toggle = new MenuItem {
            Header = batchMode ? "退出多选" : "多选笔记",
            InputGestureText = batchMode ? "Esc" : "Ctrl + 单击",
            Padding = new Thickness(12,6,12,6)
        };
        toggle.Click += delegate {
            if (batchMode) ClearBatch();
            else {
                batchMode = true;
                UpdateBatchBar();
            }
        };
        menu.Items.Add(toggle);
    }

    void RenderBatchBar() {
        // Keep selections across pages, but only range-select rows visible here.
        batchPage.Clear();
        batchChecks.Clear();
        if (batchBar.Parent == null) {
            DockPanel.SetDock(batchBar,Dock.Top);
            index.Children.Insert(index.Children.IndexOf(noteIndex),batchBar);
        }
        if (selectedNotes.Count > 0) batchMode = true;
        UpdateBatchBar();
    }

    void ConfigureBatchCard(Button button,string id) {
        batchPage.Add(id);
        var check = new CheckBox {
            Focusable = false, IsHitTestVisible = false,
            VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0,0,10,0),
            IsChecked = selectedNotes.Contains(id),
            Visibility = batchMode ? Visibility.Visible : Visibility.Collapsed
        };
        batchChecks[id] = check;
        var content = (UIElement)button.Content;
        var row = new DockPanel();
        Add(row,check,Dock.Left);
        button.Content = null;
        row.Children.Add(content);
        button.Content = row;
    }

    bool ToggleBatchCard(string id) {
        bool range = Keyboard.Modifiers.HasFlag(ModifierKeys.Shift);
        if (!batchMode && !range && !Keyboard.Modifiers.HasFlag(ModifierKeys.Control)) return false;
        if (busy || !batchChecks.ContainsKey(id)) return true;
        batchMode = true;
        int first = batchPage.IndexOf(batchAnchor ?? current.Str("id"));
        int last = batchPage.IndexOf(id);
        if (range && first >= 0) {
            batchAnchor = batchPage[first];
            selectedNotes.UnionWith(batchPage.GetRange(Math.Min(first,last),Math.Abs(last-first)+1));
        } else {
            if (!selectedNotes.Remove(id)) selectedNotes.Add(id);
            batchAnchor = id;
        }
        UpdateBatchBar();
        return true;
    }

    void UpdateBatchBar() {
        batchBar.Visibility = batchMode ? Visibility.Visible : Visibility.Collapsed;
        if (!batchMode) return;
        foreach (var item in batchChecks) {
            item.Value.Visibility = Visibility.Visible;
            item.Value.IsChecked = selectedNotes.Contains(item.Key);
        }
        batchBar.Children.Clear();
        batchBar.Background = tint;
        var exit = Tool("x","退出多选",ClearBatch);
        exit.Margin = new Thickness(0,0,8,0);
        Add(batchBar,exit,Dock.Right);
        var actions = Btn("操作","批量操作",OpenBatchActions);
        actions.Foreground = blue;
        actions.IsEnabled = selectedNotes.Count > 0;
        Add(batchBar,actions,Dock.Right);
        Add(batchBar,Btn("全选本页","全选或取消本页选择",delegate {
            if (busy) return;
            if (batchPage.All(selectedNotes.Contains)) selectedNotes.ExceptWith(batchPage);
            else selectedNotes.UnionWith(batchPage);
            batchAnchor = null;
            UpdateBatchBar();
        }),Dock.Right);
        var summary = Label("已选 "+selectedNotes.Count,13,ink);
        summary.Margin = new Thickness(14,0,4,0);
        batchBar.Children.Add(summary);
    }

    void OpenBatchActions() {
        if (busy || selectedNotes.Count == 0) return;
        var menu = new ContextMenu { PlacementTarget = batchBar, Placement = PlacementMode.Bottom };
        Action<string,string> add = (label,action) => {
            var item = new MenuItem { Header = label };
            item.Click += delegate { Run(()=>ApplyBatch(action)); };
            menu.Items.Add(item);
        };
        var export = new MenuItem { Header = "导出选中笔记" };
        export.Click += delegate { Tools("importExport"); };
        menu.Items.Add(export);
        if (view == "trash") {
            add("恢复笔记","restore");
            add("彻底删除…","deleteForever");
        } else {
            if (UsesLocalPins) {
                if (!selectedNotes.All(pins.Contains)) add("本地置顶","localPin");
                if (selectedNotes.Any(pins.Contains)) add("取消本地置顶","localUnpin");
            }
            add("加入书签","bookmark");
            add("移出书签","unbookmark");
            add(view == "archived" ? "取消归档" : "归档",view == "archived" ? "unarchive" : "archive");
            BatchTargets(menu,"移入笔记本","setNotebook",boot.Rows("notebooks").OfType<Map>()
                .Where(n=>n.Str("source")!="category" && !n.Yes("hidden")));
            if (IsBlogList && view != "about" && !(view == "kind" && value == "page")) {
                add("博客公开置顶…","pin");
                add("取消博客公开置顶…","unpin");
            }
            add("移入回收站…","trash");
        }
        menu.IsOpen = true;
    }

    void BatchTargets(ContextMenu menu,string label,string action,IEnumerable<Map> options) {
        var group = new MenuItem { Header = label };
        foreach (var entry in options) {
            var id = entry.Str("id");
            var item = new MenuItem { Header = entry.Str("name") };
            item.Click += delegate { Run(()=>ApplyBatch(action,id)); };
            group.Items.Add(item);
        }
        group.IsEnabled = group.Items.Count > 0;
        menu.Items.Add(group);
    }

    async Task ApplyBatch(string action,string option = null) {
        var ids = selectedNotes.ToArray();
        if (ids.Length == 0) return;
        string warning = null;
        switch (action) {
            case "deleteForever": warning = "彻底删除所选笔记？关联的博客内容也会永久删除。"; break;
            case "trash": warning = "将所选笔记移入回收站？关联的文章也会移入博客回收站。"; break;
            case "restore": warning = "恢复所选笔记？博客回收站中的文章将恢复为草稿。"; break;
            case "setNotebook": warning = "移入此笔记本并替换原有的本地笔记本归属？"; break;
            case "pin": warning = "将所选文章在博客公开置顶？"; break;
            case "unpin": warning = "取消所选文章在博客的公开置顶？"; break;
        }
        if (warning != null && MessageBox.Show(this,warning,"已选 "+ids.Length+" 篇",
            MessageBoxButton.OKCancel,MessageBoxImage.Warning,MessageBoxResult.Cancel) != MessageBoxResult.OK) return;
        await Flush();
        if (action == "localPin" || action == "localUnpin") {
            var settings = await service.Call("settings");
            var updated = new HashSet<string>(settings.Rows("localPins").OfType<string>());
            if (action == "localPin") updated.UnionWith(ids);
            else updated.ExceptWith(ids);
            await service.Call("settings",new {localPins=updated.ToArray()},"PUT");
            folded.Remove("置顶");
            ClearBatch();
            offset = 0;
            noteIndex.ScrollToTop();
            await Meta();
            await List();
            UpdateDetails();
            return;
        }
        var result = await service.Call("notes/batch",new { ids,action,value=option,confirm=action=="deleteForever" });
        var failed = result.Rows("failed").OfType<Map>().ToArray();
        int completed = Number(result,"okCount");
        if (completed + failed.Length != ids.Length) throw new IOException("批量操作结果不完整，请刷新后核对。");
        bool active = selectedNotes.Contains(current.Str("id"));
        ClearBatch();
        selectedNotes.UnionWith(failed.Select(entry=>entry.Str("id")));
        bool removed = active && !selectedNotes.Contains(current.Str("id")) &&
            (action == "trash" || action == "deleteForever" || action == "restore");
        if (removed && !dirty && save == null) LoadNote(null);
        offset = 0;
        noteIndex.ScrollToTop();
        await Meta();
        await List(removed);
        if (!removed) await RefreshSelectedNote();
        status.Text = "已处理 "+completed+" 篇";
        if (failed.Length > 0) {
            string reasons = String.Join("\n",failed.Select(entry=>entry.Str("message")).Distinct().Take(3));
            MessageBox.Show(this,reasons,"有 "+failed.Length+" 篇处理失败",MessageBoxButton.OK,MessageBoxImage.Warning);
        }
    }
}
