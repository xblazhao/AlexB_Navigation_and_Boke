using System;
using System.Linq;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Desk {
    Window Sheet(string label,StackPanel content) {
        var dialog=new Window {Title=label,Owner=this,Icon=Icon,Background=surface,Foreground=ink,
            WindowStartupLocation=WindowStartupLocation.CenterOwner,Width=500,Height=Math.Min(680,SystemParameters.WorkArea.Height-40),
            ResizeMode=ResizeMode.NoResize,FontFamily=FontFamily,FontSize=14,ShowInTaskbar=false};
        content.Margin=new Thickness(24,18,24,16);
        dialog.Content=new ScrollViewer { Content=content,VerticalScrollBarVisibility=ScrollBarVisibility.Auto };
        return dialog;
    }
    void Settings() {
        Run(async delegate {
            await Flush();
            var s=await service.Call("settings");
            var content=new StackPanel();
            var dialog=Sheet("AlexNote · 设置",content);
            dialog.Height=Math.Min(785,SystemParameters.WorkArea.Height-40);
            var heading=Label("写作与外观",19,ink,true);
            heading.Margin=new Thickness(0,0,0,12);
            content.Children.Add(heading);
            // 单独记录用户修改的选项，提交时避免用打开窗口时的快照覆盖其他设置。
            var changes=new Map();
            Action<string,string,string[],string[]> choice=(key,name,keys,names)=>{
                var row=new DockPanel {Height=52};
                var buttons=Row();
                var active=s.Str(key);
                Action update=delegate {
                    foreach(Button button in buttons.Children) {
                        bool on=(string)button.Tag==active;
                        button.Background=on?selected:Brushes.Transparent;
                        button.Foreground=on?blue:subtle;
                    }
                };
                for(int i=0;i<keys.Length;i++) {
                    string id=keys[i];
                    var b=Btn(names[i],names[i],delegate {
                        changes[key]=id;active=id;update();
                        if(key=="fontSize")editor.FontSize=int.Parse(id);
                    });
                    b.MinWidth=44;b.Tag=id;
                    buttons.Children.Add(b);
                }
                update();Add(row,buttons,Dock.Right);
                row.Children.Add(Label(name,14,ink));content.Children.Add(row);
            };
            choice("theme","外观",new[]{"system","light","dark"},new[]{"跟随系统","浅色","深色"});
            choice("fontSize","正文字号",new[]{"14","15","16","17","18","20"},new[]{"14","15","16","17","18","20"});
            choice("pageWidth","正文宽度",new[]{"normal","wide","full"},new[]{"标准","宽版","全宽"});
            choice("sort","默认排序",new[]{"updated_desc","updated_asc","created_desc","title_asc"},
                new[]{"最近修改","最早修改","最近创建","按标题"});
            var historyRow=new DockPanel { Height=46 };
            var historyLimit=new TextBox {
                Text=s.Str("historyLimit"), Width=75, Height=30, Padding=new Thickness(8,4,8,4),
                VerticalContentAlignment=VerticalAlignment.Center, Foreground=ink,Background=tint,BorderBrush=hairline
            };
            Add(historyRow,historyLimit,Dock.Right);
            historyRow.Children.Add(Label("每篇保留的历史版本数（0 为不限）",14,ink));
            content.Children.Add(historyRow);
            var toggles=new Dictionary<string,string> {
                {"typewriter","打字机模式，光标保持在中间"},
                {"focusModeDefault","打开时进入专注模式"},
                {"moveCompletedTodos","勾选后将已完成的任务移到列表底部"}
            };
            foreach (var option in toggles) {
                var key=option.Key;
                var cb=new CheckBox {Content=option.Value,Foreground=ink,
                    VerticalContentAlignment=VerticalAlignment.Center,IsChecked=s.Yes(key),Margin=new Thickness(0,10,0,10)};
                cb.Click+=delegate {changes[key]=cb.IsChecked==true;}; content.Children.Add(cb);
            }
            var sep=new Border {Height=1,Background=hairline,Margin=new Thickness(0,10,0,12)};content.Children.Add(sep);
            string next=null;
            var versionRow=new DockPanel();
            var checkNow=Btn("检查更新","检查更新",delegate {next="updates";dialog.DialogResult=true;});
            checkNow.Foreground=blue;Add(versionRow,checkNow,Dock.Right);
            versionRow.Children.Add(Label("AlexNote   "+ReleaseFeed.Installed,15,ink,true));
            content.Children.Add(versionRow);
            var automatic=new CheckBox {Content="启动时及每 30 分钟自动检查更新",IsChecked=s.Yes("automaticUpdates"),
                Foreground=ink,VerticalContentAlignment=VerticalAlignment.Center,Margin=new Thickness(0,7,0,6)};
            automatic.Click+=delegate{changes["automaticUpdates"]=automatic.IsChecked==true;};
            content.Children.Add(automatic);
            var checkedAt=Label(lastChecked==""?"发现新版时提醒，确认后才会下载安装。":"上次检查   "+lastChecked,12,subtle);
            checkedAt.Margin=new Thickness(0,0,0,12);content.Children.Add(checkedAt);
            foreach(var pair in new[]{"本地 Markdown 文件夹|folder","同步与配对|syncSettings","备份与密码锁|backup"}) {
                var parts=pair.Split('|');
                var b=Btn(parts[0],parts[0],delegate {next=parts[1];dialog.DialogResult=true;});
                b.Foreground=blue;b.HorizontalContentAlignment=HorizontalAlignment.Left;b.Padding=new Thickness(0,7,0,7);content.Children.Add(b);
            }
            var done=Btn("完成","应用更改",delegate{dialog.DialogResult=true;});
            done.Foreground=blue;done.HorizontalAlignment=HorizontalAlignment.Right;done.MinWidth=70;done.Margin=new Thickness(0,10,0,0);
            done.IsDefault=true;content.Children.Add(done);
            dialog.Closing+=delegate(object sender,System.ComponentModel.CancelEventArgs e) {
                if (dialog.DialogResult!=true) return;
                int limit;
                if (!Int32.TryParse(historyLimit.Text,out limit) || limit<0 || limit>5000) {
                    e.Cancel=true;
                    next=null;
                    MessageBox.Show(dialog,"请输入 0 到 5000 之间的整数。","历史版本数");
                    historyLimit.Focus();
                    return;
                }
                if (limit.ToString()!=s.Str("historyLimit")) changes["historyLimit"]=limit;
            };
            if (dialog.ShowDialog()!=true) {
                ApplyEditorSettings(s);
                return;
            }
            if (changes.Count!=0) {
                s=await service.Call("settings",changes,"PUT");
                if (changes.ContainsKey("sort")) { sort=s.Str("sort"); offset=0; }
            }
            ApplyEditorSettings(s);await Meta();await List();Outline();
            if(next=="updates")await CheckUpdates(true);
            else if(next=="folder")OpenFolder();
            else if(next!=null && next!=activeTool && await LeaveSurface()) await OpenTools(next);
        }, true);
    }

    void ChooseNotebook() {
        if(current==null)return;
        Run(async delegate {
            await Flush();
            var content=new StackPanel {Margin=new Thickness(28,24,28,24)};
            ShowSurface("membership","添加到笔记本",new ScrollViewer {
                Content=content,VerticalScrollBarVisibility=ScrollBarVisibility.Auto
            },false);
        });
    }

    void FillNotebookChoices(StackPanel content) {
        content.Children.Clear();
        content.Children.Add(Label(current.Str("title")==""?"无标题":current.Str("title"),18,ink,true));
        var local=boot.Rows("notebooks").OfType<Map>().Where(x=>x.Str("source")!="category").ToArray();
        var chosen=new HashSet<string>(current.Rows("notebookIds").OfType<string>());
        foreach(var n in local) {
            var id=n.Str("id");
            var named=Label(n.Str("name"),14,ink);
            named.Margin=new Thickness(9,0,0,0);
            var check=new CheckBox {
                Content=named,IsChecked=chosen.Contains(id),
                VerticalContentAlignment=VerticalAlignment.Center,Margin=new Thickness(0,16,0,0)
            };
            check.Click+=delegate {
                if (busy) { check.IsChecked=chosen.Contains(id);return; }
                Run(async delegate {
                    if (check.IsChecked==true) chosen.Add(id); else chosen.Remove(id);
                    content.IsEnabled=false;
                    try {
                        var ids=local.Select(x=>x.Str("id")).Where(chosen.Contains).ToArray();
                        current=await service.Call("notes/"+current.Str("id"),new {
                            notebookIds=ids,expectedLocalRev=current["localRev"]
                        },"PUT");
                        await Meta();
                        UpdateDetails();
                        await List();
                    } catch {
                        FillNotebookChoices(content);
                        throw;
                    } finally { content.IsEnabled=true; }
                },true);
            };
            content.Children.Add(check);
        }
        var plus=Btn("＋ 新建笔记本","新建笔记本",()=>Run(async delegate {
            await AddNotebook();
            FillNotebookChoices(content);
        },true));
        plus.Foreground=blue;
        plus.HorizontalAlignment=HorizontalAlignment.Left;
        plus.Margin=new Thickness(0,14,0,0);
        content.Children.Add(plus);
    }
}
