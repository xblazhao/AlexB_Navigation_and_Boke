using System;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Windows.Media.Imaging;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Input;
using ICSharpCode.AvalonEdit;
using ICSharpCode.AvalonEdit.Document;
using ICSharpCode.AvalonEdit.Rendering;
using ICSharpCode.AvalonEdit.Search;

// Formatting only changes AvalonEdit's visual runs. Copy, undo, find, and file
// writes always see the original Markdown, including the hidden delimiters.
internal sealed class Writer : TextEditor {
    internal bool Source, Dark;
    public bool Typewriter;
    public string BaseDirectory;
    readonly Dictionary<string,BitmapSource> cache = new Dictionary<string,BitmapSource>();
    public void SetBase(string path) { BaseDirectory=path;cache.Clear(); }
    static FontFamily PaperFont() {
        var family=new FontFamily { LineSpacing=1.63, Baseline=1.21 };
        family.FamilyMaps.Add(new FontFamilyMap {Target="Microsoft YaHei UI, Segoe UI"});
        return family;
    }
    readonly HashSet<int> fenced = new HashSet<int>();
    int previous;
    public Writer() {
        FontFamily = PaperFont();
        FontSize = 16;
        WordWrap = true;
        SizeChanged+=delegate(object o, SizeChangedEventArgs e) {
            if (e.WidthChanged) TextArea.TextView.Redraw();
        };
        Options.EnableEmailHyperlinks = false;
        Options.EnableHyperlinks = false;
        Options.ConvertTabsToSpaces = true;
        Options.IndentationSize = 4;
        TextArea.TextView.LineTransformers.Add(new Ink(this));
        TextArea.TextView.ElementGenerators.Insert(0,new Tasks(this));
        TextArea.TextView.ElementGenerators.Insert(0,new Embedded(this));
        SearchPanel.Install(TextArea);
        TextArea.Caret.PositionChanged += delegate {
            int line = TextArea.Caret.Line;
            if (line == previous) return;
            if (!Source) {
                RedrawLine(previous);
                RedrawLine(line);
            }
            previous = line;
            if (Typewriter && IsKeyboardFocusWithin) Dispatcher.BeginInvoke(new Action(delegate { ScrollToLine(TextArea.Caret.Line); }));
        };
        TextChanged += delegate {
            if (Document == null) return;
            var old = fenced.Count;
            fenced.Clear();
            var fence = "";
            foreach (var line in Document.Lines) {
                if (fence.Length > 0) fenced.Add(line.LineNumber);
                if (line.Length < 3) continue;
                var mark = Document.GetText(line.Offset, Math.Min(7, line.Length)).TrimStart();
                if (!mark.StartsWith("```") && !mark.StartsWith("~~~")) continue;
                var key = mark.Substring(0,3);
                if (fence.Length == 0) { fence = key; fenced.Add(line.LineNumber); }
                else if (key == fence && Document.GetText(line).Trim().Trim(key[0]) == "") fence = "";
            }
            if (old != fenced.Count) TextArea.TextView.Redraw();
        };
        PreviewKeyDown += delegate(object sender, KeyEventArgs e) {
            if (IsReadOnly || e.Key != Key.Enter || Keyboard.Modifiers != ModifierKeys.None || SelectionLength != 0) return;
            var line = Document.GetLineByOffset(CaretOffset);
            if (fenced.Contains(line.LineNumber)) return;
            var m = Regex.Match(Document.GetText(line), @"^(\s*)([-+*]>?|>|(\d+)\.)(\s+)(\[[ xX]\] )?");
            if (!m.Success || CaretOffset < line.Offset + m.Length) return;
            e.Handled = true;
            if (line.Length == m.Length) { Document.Remove(line.Offset,line.Length); return; }
            int n;
            string prefix = m.Groups[2].Value;
            if (int.TryParse(m.Groups[3].Value,out n)) prefix = (n+1)+".";
            Insert("\n" + m.Groups[1].Value + prefix + " " + (m.Groups[5].Success ? "[ ] " : ""));
        };
    }
    void RedrawLine(int n) {
        if (Document != null && n > 0 && n <= Document.LineCount) TextArea.TextView.Redraw(Document.GetLineByNumber(n));
    }
    public void Mode(bool source) {
        Source = source;
        ShowLineNumbers = source;
        FontFamily = source ? new FontFamily("Cascadia Mono, Consolas, Microsoft YaHei") : PaperFont();
        TextArea.TextView.Redraw();
    }
    public void Insert(string text) {
        if (IsReadOnly) return;
        int start = SelectionStart;
        Document.Replace(start, SelectionLength, text);
        Select(start+text.Length,0);
        CaretOffset = start+text.Length;
        ScrollToLine(TextArea.Caret.Line);
        Focus();
    }
    public void Format(string key) {
        if (IsReadOnly) return;
        string a="", b="", body=SelectedText;
        switch (key) {
            case "bold": a=b="**"; break;
            case "italic": a=b="*"; break;
            case "strikethrough": a=b="~~"; break;
            case "highlighter": a=b="=="; break;
            case "code": a=b="`"; break;
            case "code-xml": a="```\n"; b="\n```"; break;
            case "link": a="["; b="](https://)"; break;
            case "image": a="!["; b="]()"; break;
            case "table-2": Insert("\n| 列一 | 列二 |\n| --- | --- |\n|  |  |\n"); return;
            default:
                var prefix = key=="heading-1" ? "# " : key=="heading-2" ? "## " : key=="heading-3" ? "### " :
                             key=="quote" ? "> " : key=="list-ordered" ? "1. " : key=="square-check" ? "- [ ] " : "- ";
                var first = Document.GetLineByOffset(SelectionStart);
                var last = Document.GetLineByOffset(SelectionStart + Math.Max(0,SelectionLength-1));
                using (Document.RunUpdate()) {
                    for (int i=last.LineNumber; i>=first.LineNumber; --i) {
                        var l = Document.GetLineByNumber(i);
                        var current = Document.GetText(l);
                        var p = key=="list-ordered" ? (i-first.LineNumber+1)+". " : prefix;
                        var len = key.StartsWith("heading") ? Regex.Match(current,@"^#{1,6} ").Length : 0;
                        if (current.StartsWith(p)) Document.Remove(l.Offset,p.Length);
                        else Document.Replace(l.Offset,len,p);
                    }
                }
                Focus(); return;
        }
        int start = SelectionStart;
        if (body.Length >= a.Length+b.Length && body.StartsWith(a) && body.EndsWith(b)) {
            body = body.Substring(a.Length,body.Length-a.Length-b.Length);
            a=b="";
        } else if (start >= a.Length && start+SelectionLength+b.Length <= Document.TextLength &&
            Document.GetText(start-a.Length,a.Length)==a && Document.GetText(start+SelectionLength,b.Length)==b) {
            start -= a.Length;
            Select(start,body.Length+a.Length+b.Length);
            a=b="";
        }
        Document.Replace(start,SelectionLength,a+body+b);
        CaretOffset = start+a.Length+body.Length;
        Select(start+a.Length,body.Length);
        Focus();
    }
    // Use an inline visual on inactive lines. Entering the line always restores
    // the actual Markdown and the original caret offsets.
    sealed class Embedded : VisualLineElementGenerator {
        readonly Writer w;
        public Embedded(Writer writer) {w=writer;}
        public override int GetFirstInterestedOffset(int offset) {
            var line=CurrentContext.VisualLine.FirstDocumentLine;
            if (w.Source || line.Offset<offset || line.Length<3 || line.Length>4096 || w.fenced.Contains(line.LineNumber) ||
                !w.IsReadOnly && line.LineNumber==w.TextArea.Caret.Line) return -1;
            char c=w.Document.GetCharAt(line.Offset);
            return c=='!' || c=='|' || c=='>' || c=='-' && line.Length==3 ? line.Offset : -1;
        }
        public override VisualLineElement ConstructElement(int offset) {
            var line=w.Document.GetLineByOffset(offset);
            string text=w.Document.GetText(line);
            var el=new Border { Margin=new Thickness(1,4,1,4),Cursor=Cursors.IBeam };
            double width=w.ActualWidth>200? w.ActualWidth-42 : 500;
            if (text.StartsWith("![")) {
                var m=Regex.Match(text,@"^!\[([^\]]*)\]\(([^)]+)\)\s*$");
                if(!m.Success)return null;
                try {
                    string url=Uri.UnescapeDataString(m.Groups[2].Value);
                    string path;
                    if(w.BaseDirectory==null && Regex.IsMatch(url,@"^attachment://[0-9a-f-]{36}$"))
                        path=Path.Combine(Service.Data,"attachments",url.Substring(13));
                    else if(w.BaseDirectory!=null && !Path.IsPathRooted(url) && !url.Contains(":") && !url.Contains("..")) {
                        path=Path.GetFullPath(Path.Combine(w.BaseDirectory,url));
                        if(!path.StartsWith(w.BaseDirectory+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))return null;
                    }else return null;
                    BitmapSource source;
                    if(!w.cache.TryGetValue(path,out source)){
                        var bi=new BitmapImage();bi.BeginInit();bi.CacheOption=BitmapCacheOption.OnLoad;
                        bi.DecodePixelWidth=1024;bi.UriSource=new Uri(path);bi.EndInit();bi.Freeze();
                        source=bi;
                        if(w.cache.Count>=12)w.cache.Clear();
                        w.cache[path]=source;
                    }
                    el.Child=new Image {Source=source,MaxWidth=width,MaxHeight=400,Stretch=Stretch.Uniform,ToolTip=m.Groups[1].Value};
                }catch(Exception){return null;}
            } else if(text=="---") {
                el.Width=width;el.Height=1;el.Background=Brushes.LightSlateGray;
            } else if(text.StartsWith("> ")) {
                el.BorderBrush=Brushes.SteelBlue;el.BorderThickness=new Thickness(3,0,0,0);
                el.Padding=new Thickness(12,4,12,4);
                el.Child=new TextBlock {Text=text.Substring(2),Foreground=w.Dark?Brushes.LightSkyBlue:Brushes.SteelBlue,FontSize=w.FontSize,MaxWidth=width-28,TextWrapping=TextWrapping.Wrap};
            } else if(text.StartsWith("|") && text.EndsWith("|") && text.Length>4) {
                if(Regex.IsMatch(text,@"^\|[\s:|\-]+\|$")) {el.Width=width;el.Height=1;el.Background=Brushes.SteelBlue;}
                else {
                    var values=text.Substring(1,text.Length-2).Split('|');
                    if(values.Length>12 || values.Length<2)return null;
                    var grid=new System.Windows.Controls.Primitives.UniformGrid {Rows=1,Columns=values.Length,Width=width};
                    foreach(var v in values)grid.Children.Add(new Border {BorderBrush=Brushes.LightSlateGray,BorderThickness=new Thickness(.5),Padding=new Thickness(6),
                        Child=new TextBlock {Text=v.Trim(),FontSize=w.FontSize-1,Foreground=w.Foreground,TextWrapping=TextWrapping.Wrap}});
                    el.Child=grid;
                }
            } else return null;
            el.MouseLeftButtonDown+=delegate(object sender,MouseButtonEventArgs e){
                if(w.IsReadOnly || offset>w.Document.TextLength)return;
                e.Handled=true;w.Focus();w.CaretOffset=offset;
            };
            return new InlineObjectElement(line.Length,el);
        }
    }
    sealed class Tasks : VisualLineElementGenerator {
        readonly Writer writer;
        public Tasks(Writer w) { writer=w; }
        public override int GetFirstInterestedOffset(int start) {
            var l = CurrentContext.VisualLine.FirstDocumentLine;
            if (writer.Source || writer.fenced.Contains(l.LineNumber) || !writer.IsReadOnly && l.LineNumber==writer.TextArea.Caret.Line || start>l.Offset || l.Length<6) return -1;
            return Regex.IsMatch(writer.Document.GetText(l.Offset,6), @"^[-*+] \[[ xX]\] ") ? l.Offset : -1;
        }
        public override VisualLineElement ConstructElement(int offset) {
            var d = writer.Document;
            var check = new CheckBox { IsChecked=d.GetCharAt(offset+3)!=' ', Margin=new Thickness(0,1,8,0), IsEnabled=!writer.IsReadOnly, Cursor=Cursors.Hand };
            check.Click += delegate {
                if (writer.Document==d && d.TextLength>offset+3) d.Replace(offset+3,1,check.IsChecked==true ? "x":" ");
            };
            return new InlineObjectElement(6,check);
        }
    }
    sealed class Ink : DocumentColorizingTransformer {
        readonly Writer w;
        static readonly Regex Head = new Regex(@"^(#{1,6})\s+");
        static readonly Regex Marks = new Regex(@"(?<!\\)(\*\*|~~|==|`|\*)(.+?)\1|\[([^\]]+)\]\([^\)]*\)", RegexOptions.None,TimeSpan.FromMilliseconds(30));
        public Ink(Writer writer) { w = writer; }
        bool Hide { get {return w.IsReadOnly || CurrentContext.VisualLine.FirstDocumentLine.LineNumber!=w.TextArea.Caret.Line;} }
        void Marker(int start,int len) {
            if (len<=0) return;
            ChangeLinePart(start,start+len,e=>{
                e.TextRunProperties.SetForegroundBrush(Hide?Brushes.Transparent:Brushes.SteelBlue);
                if (Hide) e.TextRunProperties.SetFontRenderingEmSize(.1);
            });
        }
        protected override void ColorizeLine(DocumentLine line) {
            if (w.Source || line.Length==0 || line.Length>12000 || CurrentContext.VisualLine.Elements.Any(e=>e is InlineObjectElement && ((InlineObjectElement)e).Element is Border)) return;
            int start = line.Offset;
            var text = w.Document.GetText(line);
            if (w.fenced.Contains(line.LineNumber)) {
                ChangeLinePart(start,line.EndOffset,e=>{
                    e.TextRunProperties.SetTypeface(new Typeface("Consolas"));
                    e.TextRunProperties.SetForegroundBrush(w.Dark?Brushes.LightSkyBlue:Brushes.Teal);
                    e.BackgroundBrush=w.Dark?Brushes.DarkSlateGray:Brushes.AliceBlue;
                });
                return;
            }
            var head=Head.Match(text);
            if (head.Success) {
                ChangeLinePart(start,line.EndOffset,e=>{
                    var p=e.TextRunProperties;
                    p.SetTypeface(new Typeface(w.FontFamily, FontStyles.Normal,FontWeights.Bold,FontStretches.Normal));
                    p.SetFontRenderingEmSize(w.FontSize * Math.Max(1.04,1.72-head.Groups[1].Length*.20));
                });
                Marker(start,head.Length);
            } else if (text.StartsWith("> ")) {
                ChangeLinePart(start,line.EndOffset,e=>e.TextRunProperties.SetForegroundBrush(w.Dark?Brushes.LightBlue:Brushes.SteelBlue));
            }
            try {
                foreach (Match m in Marks.Matches(text)) {
                    var mark=m.Groups[1].Value;
                    var inner=m.Groups[mark==""?3:2];
                    var left=start+inner.Index;
                    var right=left+inner.Length;
                    Marker(start+m.Index,inner.Index-m.Index);
                    Marker(right,m.Index+m.Length-inner.Index-inner.Length);
                    ChangeLinePart(left,right,e=>{
                        var p=e.TextRunProperties;
                        if (mark=="**" || mark=="*") p.SetTypeface(new Typeface(w.FontFamily,mark=="*"?FontStyles.Italic:FontStyles.Normal,mark=="**"?FontWeights.Bold:FontWeights.Normal,FontStretches.Normal));
                        if (mark=="~~") p.SetTextDecorations(TextDecorations.Strikethrough);
                        if (mark=="==") { e.BackgroundBrush=Brushes.PaleGoldenrod;p.SetForegroundBrush(Brushes.Black); }
                        if (mark=="`" || mark=="") p.SetForegroundBrush(w.Dark?Brushes.LightSkyBlue:Brushes.SteelBlue);
                        if (mark=="") p.SetTextDecorations(TextDecorations.Underline);
                    });
                }
            } catch (RegexMatchTimeoutException) { /* Keep long unmatched runs as literal text. */ }
        }
    }
}
