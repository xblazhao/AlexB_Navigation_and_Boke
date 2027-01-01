using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Markup;
using System.Windows.Threading;
using System.Text.RegularExpressions;
using Map = System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Desk : Window {
    readonly Grid shell=new Grid();
    readonly DockPanel mainLayout=new DockPanel();
    readonly Border promptOverlay=new Border { Visibility=Visibility.Collapsed };
    readonly DockPanel index=new DockPanel(), paper=new DockPanel();
    readonly StackPanel groups=new StackPanel(), notes=new StackPanel(), outline=new StackPanel();
    readonly TextBlock section=new TextBlock(), count=new TextBlock(), status=new TextBlock(), stats=new TextBlock();
    readonly TextBox title=new TextBox(), search=new TextBox();
    readonly Writer editor=new Writer();
    readonly DockPanel top=new DockPanel(), bottom=new DockPanel();
    readonly Border left=new Border(), middle=new Border();
    readonly StackPanel welcome=new StackPanel();
    readonly Grid body=new Grid();
    readonly ScrollViewer outlineScroll=new ScrollViewer();
    readonly ScrollViewer noteIndex=new ScrollViewer { VerticalScrollBarVisibility=ScrollBarVisibility.Auto };
    readonly Dictionary<string,BitmapImage> images=new Dictionary<string,BitmapImage>();
    Button source, syncButton, info, star, folder, focusButton, publishButton, historyButton, previewButton;
    readonly TextBlock destination=new TextBlock { FontSize=12, TextTrimming=TextTrimming.CharacterEllipsis, VerticalAlignment=VerticalAlignment.Center };
    Brush rail,surface,ink,subtle,hairline,tint,selected,blue;
    bool dark,focus,showOutline;
    internal static readonly ControlTemplate ButtonSkin=(ControlTemplate)XamlReader.Parse(@"
<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml' TargetType='Button'>
 <Grid>
  <Border CornerRadius='8' Background='{TemplateBinding Background}'/>
  <Border x:Name='wash' CornerRadius='8' Background='#225A9CD5' Opacity='0'/>
  <ContentPresenter Margin='{TemplateBinding Padding}' VerticalAlignment='Center' HorizontalAlignment='{TemplateBinding HorizontalContentAlignment}'/>
 </Grid>
 <ControlTemplate.Triggers>
  <Trigger Property='IsMouseOver' Value='True'>
   <Trigger.EnterActions><BeginStoryboard><Storyboard><DoubleAnimation Storyboard.TargetName='wash' Storyboard.TargetProperty='Opacity' To='1' Duration='0:0:0.12'/></Storyboard></BeginStoryboard></Trigger.EnterActions>
   <Trigger.ExitActions><BeginStoryboard><Storyboard><DoubleAnimation Storyboard.TargetName='wash' Storyboard.TargetProperty='Opacity' To='0' Duration='0:0:0.1'/></Storyboard></BeginStoryboard></Trigger.ExitActions>
  </Trigger>
  <Trigger Property='IsPressed' Value='True'><Setter TargetName='wash' Property='Background' Value='#245A9CD5'/></Trigger>
  <Trigger Property='IsKeyboardFocused' Value='True'><Setter TargetName='wash' Property='BorderBrush' Value='#2876C7'/><Setter TargetName='wash' Property='BorderThickness' Value='1'/></Trigger>
 </ControlTemplate.Triggers>
</ControlTemplate>");
    static Brush Paint(string hex) { return (Brush)new BrushConverter().ConvertFromString(hex); }
    static StackPanel Row() { return new StackPanel { Orientation=Orientation.Horizontal, VerticalAlignment=VerticalAlignment.Center }; }
    static TextBlock Label(string text,double size,Brush brush,bool bold=false) {
        return new TextBlock { Text=text,FontSize=size,Foreground=brush,FontWeight=bold?FontWeights.SemiBold:FontWeights.Normal,
            VerticalAlignment=VerticalAlignment.Center,TextTrimming=TextTrimming.CharacterEllipsis };
    }
    readonly List<Tuple<Image,string>> icons=new List<Tuple<Image,string>>();
    BitmapImage ImageSourceFor(string name) {
        string key=(dark && name!="mark" && name!="lake"?"dark-":"")+name;
        if (!images.ContainsKey(key)) images[key]=new BitmapImage(new Uri(Path.Combine(Service.Root,"runtime/glyphs",key+".png")));
        return images[key];
    }
    Image IconImage(string name,int size=17) {
        var im=new Image {Source=ImageSourceFor(name),Width=size,Height=size,VerticalAlignment=VerticalAlignment.Center};
        RenderOptions.SetBitmapScalingMode(im,BitmapScalingMode.HighQuality);
        if (!started && boot==null) icons.Add(Tuple.Create(im,name));
        return im;
    }
    static void Add(DockPanel parent,UIElement child,Dock side) {
        DockPanel.SetDock(child,side); parent.Children.Add(child);
    }
    Button Btn(object content,string tip,Action action) {
        var b=new Button { Template=ButtonSkin,Content=content,ToolTip=tip,Background=Brushes.Transparent,Foreground=ink,
            Padding=new Thickness(7,6,7,6),Cursor=Cursors.Hand,HorizontalContentAlignment=HorizontalAlignment.Center,VerticalContentAlignment=VerticalAlignment.Center };
        b.Click+=delegate { action(); };
        System.Windows.Automation.AutomationProperties.SetName(b,tip);
        return b;
    }
    Button Tool(string name,string tip,Action action) {
        var b=Btn(IconImage(name),tip,action); b.MinWidth=32; b.Height=32; b.VerticalAlignment=VerticalAlignment.Center; return b;
    }
    static void Reveal(UIElement el) {
        if (SystemParameters.ClientAreaAnimation) el.BeginAnimation(OpacityProperty,new DoubleAnimation(.38,1,TimeSpan.FromMilliseconds(155)));
    }
    void Layout() {
        Title="AlexNote";
        Width=Math.Min(1400,SystemParameters.WorkArea.Width); Height=Math.Min(920,SystemParameters.WorkArea.Height);
        MinWidth=740; MinHeight=520; WindowStartupLocation=WindowStartupLocation.CenterScreen;
        TextOptions.SetTextFormattingMode(this,TextFormattingMode.Ideal);
        // 将滚动条样式限定在工作区，避免改变独立对话框的系统控件。
        shell.Resources[typeof(ScrollBar)]=(Style)XamlReader.Parse(@"
<Style TargetType='ScrollBar' xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'>
 <Setter Property='Width' Value='6'/><Setter Property='MinWidth' Value='0'/>
 <Setter Property='Template'><Setter.Value><ControlTemplate TargetType='ScrollBar'>
  <Track x:Name='PART_Track' IsDirectionReversed='True' IsEnabled='{TemplateBinding IsEnabled}'>
   <Track.Thumb><Thumb MinHeight='28'><Thumb.Template><ControlTemplate TargetType='Thumb'>
    <Border Margin='1,0' CornerRadius='3' Background='#36889DB3'/>
   </ControlTemplate></Thumb.Template></Thumb></Track.Thumb>
  </Track>
 </ControlTemplate></Setter.Value></Setter>
</Style>");
        UseLayoutRounding=true; FontFamily=new FontFamily("Segoe UI, Microsoft YaHei UI"); FontSize=14;
        for(int i=0;i<4;i++) shell.ColumnDefinitions.Add(new ColumnDefinition());
        var nav=new DockPanel();
        left.Child=nav;middle.Child=index;left.BorderThickness=middle.BorderThickness=new Thickness(0,0,1,0);
        var cols=new FrameworkElement[]{left,middle,paper,outlineScroll};
        for (int i=0;i<cols.Length;i++) { Grid.SetColumn(cols[i],i);shell.Children.Add(cols[i]); }
        Grid.SetColumn(publicationHost,3);shell.Children.Add(publicationHost);
        var root=mainLayout;
        var layers=new Grid();
        layers.Children.Add(root);
        layers.Children.Add(promptOverlay);
        Content=layers;
        var command=new DockPanel {Margin=new Thickness(15,0,18,0),Height=54};
        var commandFrame=new Border {Child=command,BorderThickness=new Thickness(0,0,0,1)};
        Add(root,commandFrame,Dock.Top);
        InstallUpdateBar();
        root.Children.Add(shell);
        var hamburger=Tool("panel-left","显示或隐藏侧栏   Ctrl+\\",ToggleRail);
        hamburger.Margin=new Thickness(0,0,10,0);
        Add(command,hamburger,Dock.Left);
        back=Tool("chevron-left","上一条   Alt+←",()=>Travel(true));
        forward=Tool("chevron-right","下一条   Alt+→",()=>Travel(false));
        Add(command,back,Dock.Left);Add(command,forward,Dock.Left);HistoryState();
        InstallToolHost(command);
        var create=Btn("新建笔记","新建本地笔记   Ctrl+N",NewNote);
        create.FontSize=15;create.Padding=new Thickness(19,0,19,0);create.Height=36;create.VerticalAlignment=VerticalAlignment.Center;
        create.Margin=new Thickness(18,0,16,0);create.Foreground=Brushes.White;
        var right=Row();
        right.Children.Add(create);
        right.Children.Add(Tool("folder-open","打开文件   Ctrl+O",PickFile));
        right.Children.Add(Tool("layout-grid","工具",ToolMenu));
        right.Children.Add(Tool("settings","设置",Settings));
        Add(command,right,Dock.Right);
        var field=new DockPanel { Margin=new Thickness(12,0,4,0) };
        Add(field,IconImage("search",18),Dock.Left);
        search.BorderThickness=new Thickness(0);search.Background=Brushes.Transparent;search.VerticalContentAlignment=VerticalAlignment.Center;
        search.Padding=new Thickness(8,0,4,0);search.FontSize=15;search.ToolTip="搜索标题和正文   Ctrl+L";
        var prompt=Label("搜索笔记",14,Brushes.Gray);prompt.Margin=new Thickness(10,0,0,0);prompt.IsHitTestVisible=false;
        var clear=Tool("x","清空搜索",()=>search.Clear());clear.Visibility=Visibility.Collapsed;
        var keys=Label("Ctrl  L",12,Brushes.Gray);keys.Margin=new Thickness(0,0,10,0);
        Add(field,keys,Dock.Right);Add(field,clear,Dock.Right);
        var box=new Grid();box.Children.Add(prompt);box.Children.Add(search);field.Children.Add(box);
        search.TextChanged+=delegate {
            ClearBatch();
            prompt.Visibility=keys.Visibility=search.Text==""?Visibility.Visible:Visibility.Collapsed;
            clear.Visibility=search.Text==""?Visibility.Collapsed:Visibility.Visible;
            searchTimer.Stop();searchTimer.Start();
        };
        var border=new Border { Child=field,Margin=new Thickness(16,0,0,0),CornerRadius=new CornerRadius(8),Height=37,BorderThickness=new Thickness(1) };
        command.SizeChanged+=delegate { searchWrap.Width=Math.Max(160,Math.Min(480,command.ActualWidth-402)); };
        search.GotKeyboardFocus+=delegate {border.BorderBrush=blue;};
        search.LostKeyboardFocus+=delegate {border.BorderBrush=hairline;};
        searchWrap.Children.Add(border);command.Children.Add(searchWrap);
        var foot=new DockPanel { Margin=new Thickness(14,8,14,12) };
        syncButton=Btn("同步设置","博客同步与配对",()=>Tools("syncSettings"));
        syncButton.HorizontalContentAlignment=HorizontalAlignment.Left;syncButton.FontSize=13;
        Add(foot,Tool("moon","切换明暗主题",ThemeSwitch),Dock.Right);
        Add(foot,Tool("folder-open","打开 Markdown 文件夹",OpenFolder),Dock.Right);
        foot.Children.Add(syncButton);Add(nav,foot,Dock.Bottom);
        groups.Margin=new Thickness(8,12,8,8);
        nav.Children.Add(new ScrollViewer { Content=groups, VerticalScrollBarVisibility=ScrollBarVisibility.Auto });
        var caption=new DockPanel { Height=46,Margin=new Thickness(21,0,14,0) };
        Add(caption,Tool("ellipsis","列表与导入选项",IndexMenu),Dock.Right);
        Add(caption,Tool("arrow-down-wide-narrow","切换排序",delegate { sort=sort=="updated_desc"?"title_asc":"updated_desc"; Run(()=>List()); }),Dock.Right);
        count.VerticalAlignment=VerticalAlignment.Center;count.Margin=new Thickness(8,0,9,0);count.FontSize=13;
        Add(caption,count,Dock.Right);
        section.Text="全部笔记";section.VerticalAlignment=VerticalAlignment.Center;section.FontSize=16;
        section.FontWeight=FontWeights.Medium;section.TextTrimming=TextTrimming.CharacterEllipsis;caption.Children.Add(section);
        var capBar=new Border {Child=caption,BorderThickness=new Thickness(0,0,0,1)};
        Add(index,capBar,Dock.Top);
        notes.Margin=new Thickness(0,0,0,0);
        noteIndex.Content=notes;
        index.Children.Add(noteIndex);
        top.Height=46; top.Margin=new Thickness(17,0,16,0);
        var actions=Row();
        publishButton=Btn("上传到博客","上传到博客   Ctrl+Shift+P",()=>Run(Upload));
        publishButton.Height=32;publishButton.Margin=new Thickness(0,0,7,0);
        actions.Children.Add(publishButton);
        focusButton=Tool("maximize","专注模式   F8",ToggleFocus);
        actions.Children.Add(focusButton);Add(top,actions,Dock.Right);
        var modes=Row();
        pin=Tool("pin","在本地置顶",()=>Run(Pin));modes.Children.Add(pin);
        star=Tool("star","加入收藏",()=>Run(Favorite));modes.Children.Add(star);
        historyButton=Tool("clock-3","版本历史",()=>Tools("history"));
        previewButton=Tool("eye","排版预览   Ctrl+P",()=>Tools("preview"));
        modes.Children.Add(historyButton);
        modes.Children.Add(previewButton);
        modes.Children.Add(Tool("ellipsis","文件与更多操作",MenuForNote));
        foreach(var c in modes.Children.OfType<Button>()) { c.Margin=new Thickness(0,0,8,0);c.Height=30; }
        top.Children.Add(modes);
        var tabBar=new Border {Child=top,BorderThickness=new Thickness(0,0,0,1)};
        Add(paper,tabBar,Dock.Top);
        var statusRow=new DockPanel { Height=45,Margin=new Thickness(16,0,14,0) };
        status.FontSize=stats.FontSize=12;status.VerticalAlignment=stats.VerticalAlignment=VerticalAlignment.Center;
        status.TextTrimming=TextTrimming.CharacterEllipsis;status.Margin=new Thickness(10,0,8,0);
        info=Tool("info","笔记信息",()=>Tools("info"));
        Add(statusRow,info,Dock.Right);
        Add(statusRow,Tool("list","大纲   Ctrl+Shift+O",ToggleOutline),Dock.Right);
        source=Btn("Aa","切换 Markdown 源码   Ctrl+/",Mode);
        source.FontSize=16;source.Height=30;source.VerticalAlignment=VerticalAlignment.Center;
        source.Margin=new Thickness(8,0,6,0);Add(statusRow,source,Dock.Right);
        Add(statusRow,stats,Dock.Right);
        folder=Btn("添加到笔记本","整理笔记本",delegate { if(file!=null) OpenFolder(); else ChooseNotebook(); });
        folder.FontSize=12;folder.Height=27;folder.VerticalAlignment=VerticalAlignment.Center;folder.Padding=new Thickness(9,0,9,0);
        Add(statusRow,folder,Dock.Left);
        destination.Margin=new Thickness(10,0,0,0);Add(statusRow,destination,Dock.Left);statusRow.Children.Add(status);
        statusRow.SizeChanged+=delegate {
            destination.MaxWidth=Math.Max(68,Math.Min(250,statusRow.ActualWidth*.27));
            stats.Visibility=statusRow.ActualWidth>=560 && (file!=null || current!=null)?Visibility.Visible:Visibility.Collapsed;
            folder.MaxWidth=statusRow.ActualWidth<560?88:135;
        };
        top.SizeChanged+=delegate {
            pin.Visibility=star.Visibility=top.ActualWidth<355?Visibility.Collapsed:Visibility.Visible;
        };
        Add(paper,statusRow,Dock.Bottom);
        var toolbar=new WrapPanel { HorizontalAlignment=HorizontalAlignment.Center,Margin=new Thickness(10,6,10,6) };
        string[] tools={"heading-1","heading-2","heading-3","bold","italic","strikethrough","highlighter","quote","list","list-ordered","square-check","link","code","code-xml","table-2","image"};
        string[] tips={"一级标题","二级标题","三级标题","加粗   Ctrl+B","斜体   Ctrl+I","删除线","高亮","引用","无序列表","有序列表","任务","链接   Ctrl+K","行内代码","代码块","表格","插入图片"};
        for (int i=0;i<tools.Length;i++) {
            var key=tools[i];
            if (i==3||i==7||i==11) toolbar.Children.Add(new Border {Width=1,Height=16,Background=Paint("#507692AD"),Margin=new Thickness(6,0,6,0)});
            toolbar.Children.Add(Tool(key,tips[i],delegate { if (key=="image") Picture(); else editor.Format(key); }));
        }
        bottom.SizeChanged+=delegate {
            bool compact=bottom.ActualWidth<592;
            for(int i=0;i<toolbar.Children.Count;i++) {
                var btn=toolbar.Children[i] as Button;if(btn==null)continue;
                btn.MinWidth=compact ? 24:32;
                btn.Padding=new Thickness(compact?4:7,4,compact?4:7,4);
                btn.Visibility=(bottom.ActualWidth<475 && (i==2||i==6||i==8||i==15||i==14))?Visibility.Collapsed:Visibility.Visible;
            }
        };
        bottom.Children.Add(toolbar);Add(paper,bottom,Dock.Bottom);
        bottom.Margin=new Thickness(0,4,0,0);
        var writing=new DockPanel {MaxWidth=826,Margin=new Thickness(0,28,0,0)};
        title.BorderThickness=new Thickness(0);title.Background=Brushes.Transparent;title.FontSize=27;title.FontWeight=FontWeights.SemiBold;
        title.Padding=new Thickness(0); title.ToolTip="笔记标题";title.MaxLength=500;title.Margin=new Thickness(0,0,0,8);
        title.PreviewKeyDown+=delegate(object o, KeyEventArgs e) { if(e.Key==Key.Enter){e.Handled=true;editor.Focus();} };
        var titleBox=new Grid();
        var titlePrompt=Label("无标题",28,Paint("#7488A0"),true);
        titlePrompt.IsHitTestVisible=false;titlePrompt.Margin=title.Margin;
        title.TextChanged+=delegate {titlePrompt.Visibility=String.IsNullOrEmpty(title.Text)?Visibility.Visible:Visibility.Collapsed;};
        titleBox.Children.Add(titlePrompt);titleBox.Children.Add(title);Add(writing,titleBox,Dock.Top);
        editor.Padding=new Thickness(2,4,5,8);editor.VerticalScrollBarVisibility=ScrollBarVisibility.Auto;
        writing.Children.Add(editor);body.Children.Add(writing);
        welcome.VerticalAlignment=VerticalAlignment.Center;welcome.HorizontalAlignment=HorizontalAlignment.Center;
        var art=IconImage("lake",300);art.Height=162;welcome.Children.Add(art);
        var call=Label("从一篇笔记开始",23,null,true);call.HorizontalAlignment=HorizontalAlignment.Center;
        call.Margin=new Thickness(0,14,0,16);welcome.Children.Add(call);
        var picks=Row();picks.HorizontalAlignment=HorizontalAlignment.Center;
        picks.Children.Add(Btn("新建笔记","新建本地笔记",NewNote));picks.Children.Add(Btn("打开文件","打开 Markdown 或只读文档",PickFile));
        welcome.Children.Add(picks);body.Children.Add(welcome);
        paper.Children.Add(body);
        outlineScroll.Content=outline;outlineScroll.VerticalScrollBarVisibility=ScrollBarVisibility.Auto;
        outline.Margin=new Thickness(12,20,12,12);
        SizeChanged+=delegate {Resize();};
        applyPalette=delegate {
            call.Foreground=ink; border.Background=surface;prompt.Foreground=keys.Foreground=subtle;
            border.BorderBrush=commandFrame.BorderBrush=tabBar.BorderBrush=capBar.BorderBrush=hairline;
            create.Background=Paint(dark?"#1975B6":"#087CC4");
            tabBar.Background=capBar.Background=bottom.Background=tint;
            commandFrame.Background=surface;
            source.Foreground=blue;source.Background=editor.Source?Brushes.Transparent:selected;
            folder.Background=tint;
            foreach(var c in picks.Children.OfType<Button>()) {c.Foreground=blue;c.Background=selected;c.Margin=new Thickness(4);}
        };
        Theme(false);Resize();Display(false);
    }
    Action applyPalette;
    void Theme(bool night) {
        dark=night;editor.Dark=night;
        ink=Paint(night?"#E8EFF6":"#20252D");subtle=Paint(night?"#B3C4D6":"#687481");
        hairline=Paint(night?"#344353":"#E7EAEE");blue=Paint(night?"#90CAFF":"#0877BE");
        rail=Paint(night?"#192530":"#FFFFFF");surface=Paint(night?"#202C37":"#FFFFFF");
        selected=Paint(night?"#25455E":"#E2F2FF");tint=Paint(night?"#263440":"#F7F8FA");
        Background=shell.Background=surface;Foreground=ink;left.Background=outlineScroll.Background=rail;left.BorderBrush=middle.BorderBrush=hairline;
        editor.Background=surface;editor.Foreground=title.Foreground=search.Foreground=section.Foreground=ink;
        editor.TextArea.Caret.CaretBrush=title.CaretBrush=search.CaretBrush=blue;
        count.Foreground=status.Foreground=stats.Foreground=folder.Foreground=subtle;
        syncButton.Foreground=publishButton.Foreground=destination.Foreground=blue;star.Background=current.Yes("favorite")?selected:Brushes.Transparent;
        if(publication!=null)publication.Repaint();
        applyPalette();ApplyToolColors();UpdatePalette();editor.TextArea.TextView.Redraw();
        foreach(var i in icons) i.Item1.Source=ImageSourceFor(i.Item2);
        if(boot!=null) {Groups();UpdateDetails();}
    }
    void Display(bool active) {
        body.Children[0].Visibility=bottom.Visibility=active?Visibility.Visible:Visibility.Collapsed;
        welcome.Visibility=active?Visibility.Collapsed:Visibility.Visible;
        source.IsEnabled=previewButton.IsEnabled=active;
        pin.IsEnabled=info.IsEnabled=star.IsEnabled=historyButton.IsEnabled=active && file==null;
        folder.Visibility=destination.Visibility=publishButton.Visibility=active?Visibility.Visible:Visibility.Collapsed;
        stats.Visibility=active && paper.ActualWidth>=590?Visibility.Visible:Visibility.Collapsed;
        title.IsReadOnly=file!=null;
    }
    void ApplyEditorSettings(Map cfg) {
        double width=cfg.Str("pageWidth")=="wide"?1060:cfg.Str("pageWidth")=="full"?double.PositiveInfinity:826;
        ((DockPanel)body.Children[0]).MaxWidth=width;
        editor.Typewriter=cfg.Yes("typewriter");
        int size;
        if(int.TryParse(cfg.Str("fontSize"),out size))editor.FontSize=Math.Max(13,Math.Min(24,size));
        Theme(IsDark(cfg.Str("theme")));
    }
    void Resize() {
        double w=ActualWidth;
        bool publishing=publication!=null && !PaneOpen;
        bool railOn=!focus && (w>=975 ? !foldRail : foldRail) && (!publishing || w>=1020);
        shell.ColumnDefinitions[0].Width=new GridLength(railOn?(w>1210?Math.Min(270,Math.Round(w*.19)):204):0);
        bool showList = !toolTakesList && !focus && (w>=975 || !foldRail) && (!publishing || w>=1460);
        shell.ColumnDefinitions[1].Width=new GridLength(showList?(w>1210?Math.Min(375,Math.Round(w*.255)):268):0);
        shell.ColumnDefinitions[3].Width=new GridLength(publishing?(w<880?310:344):showOutline && !PaneOpen?Math.Min(212,w*.21):0);
        publicationHost.Visibility=publishing?Visibility.Visible:Visibility.Collapsed;
        left.Visibility=railOn?Visibility.Visible:Visibility.Collapsed;
        middle.Visibility=showList?Visibility.Visible:Visibility.Collapsed;
        outlineScroll.Visibility=showOutline && !PaneOpen && !publishing?Visibility.Visible:Visibility.Collapsed;
        int pad=(w<1160 || showOutline || publishing)?24:32;
        body.Margin=new Thickness(pad,0,pad,0);
    }
    void ToggleOutline() {
        if(publication!=null) {ClosePublication(false);showOutline=true;} else showOutline=!showOutline;
        Outline();Resize();
    }
    void ToggleFocus() { focus=!focus;focusButton.Content=IconImage(focus?"minimize":"maximize");Resize();Reveal(paper);editor.Focus(); }
    void Mode() { editor.Mode(!editor.Source); source.Content=editor.Source?"MD":"Aa";source.Background=editor.Source?Brushes.Transparent:selected;editor.Focus(); }
    void Outline() {
        if (!showOutline) return;
        outline.Children.Clear();outline.Children.Add(Label("大纲",16,ink,true));
        foreach (Match m in Regex.Matches(editor.Text,@"(?m)^(#{1,6})\s+(.+)$")) {
            int at=m.Index;
            var b=Btn(Label(m.Groups[2].Value,13,ink),m.Groups[2].Value,delegate {
                editor.CaretOffset=Math.Min(editor.Text.Length,at);editor.ScrollToLine(editor.TextArea.Caret.Line);editor.Focus();
            });
            b.HorizontalContentAlignment=HorizontalAlignment.Stretch;b.Margin=new Thickness(10*(m.Groups[1].Length-1),6,0,0);
            outline.Children.Add(b);
        }
        if (outline.Children.Count==1) outline.Children.Add(Label("还没有标题",12,subtle));
    }
}
