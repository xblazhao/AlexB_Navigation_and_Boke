using System;
using System.Collections.Generic;
using System.Data;
using System.IO;
using System.IO.Compression;
using System.Xml.Linq;
using System.Linq;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Forms.Integration;
using System.Windows.Input;
using ExcelReaderFactory=ExcelDataReader.ExcelReaderFactory;

internal static class Readers {
    static Button ReaderButton(string label) {
        return new Button {
            Content=label, Template=Desk.ButtonSkin, Background=Brushes.Transparent,
            Foreground=Brushes.SteelBlue, Cursor=Cursors.Hand, Padding=new Thickness(10,5,10,5)
        };
    }

    internal static FrameworkElement Markdown(string text, string name) {
        var preview=new Writer {
            IsReadOnly=true, Padding=new Thickness(24), MaxWidth=840,
            Background=Brushes.Transparent, VerticalScrollBarVisibility=ScrollBarVisibility.Auto
        };
        preview.SetBase(Path.GetDirectoryName(Path.GetFullPath(name)));
        preview.Text=text;
        return preview;
    }

    internal static FrameworkElement Open(string path) {
        path=Path.GetFullPath(path);
        FrameworkElement reader;
        switch (Path.GetExtension(path).ToLowerInvariant()) {
            case ".pdf": reader=Pdf.View(path); break;
            case ".ppt":
            case ".pptx": reader=Presentation(path); break;
            case ".xls":
            case ".xlsx":
            case ".xlsb":
            case ".csv": reader=Sheets(path); break;
            default: throw new IOException("无法预览此文件格式。");
        }
        // The notebook sidebar uses a custom vertical-only scroll bar. Keep
        // the system horizontal scroll bar for wide spreadsheets and PDFs.
        reader.Resources[typeof(ScrollBar)]=new Style(typeof(ScrollBar));
        return reader;
    }
    static string Column(int i) {
        return (i<26?"":Column(i/26-1))+((char)('A'+i%26)).ToString();
    }
    public static TabControl Sheets(string path) {
        var tabs=new TabControl {TabStripPlacement=Dock.Bottom,Foreground=Brushes.Black};
        using(var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite))
        using(var reader=Path.GetExtension(path).ToLowerInvariant()==".csv"?ExcelReaderFactory.CreateCsvReader(file):ExcelReaderFactory.CreateReader(file)) {
            do {
                var table=new DataTable();
                for(int i=0;i<reader.FieldCount;i++)table.Columns.Add(Column(i));
                while(reader.Read()) {
                    var row=table.NewRow();
                    for(int i=0;i<reader.FieldCount;i++)if(!reader.IsDBNull(i))row[i]=reader.GetValue(i);
                    table.Rows.Add(row);
                }
                var grid=new DataGrid {IsReadOnly=true,CanUserAddRows=false,CanUserDeleteRows=false,CanUserSortColumns=false,
                    EnableColumnVirtualization=true,EnableRowVirtualization=true,ColumnWidth=126,RowHeight=30,RowHeaderWidth=60,
                    Background=Brushes.White,Foreground=Brushes.Black,AlternatingRowBackground=Brushes.AliceBlue,HorizontalGridLinesBrush=Brushes.Gainsboro,
                    VerticalGridLinesBrush=Brushes.Gainsboro,ItemsSource=table.DefaultView};
                grid.LoadingRow+=delegate(object o,DataGridRowEventArgs e){e.Row.Header=e.Row.GetIndex()+1;};
                tabs.Items.Add(new TabItem {Header=reader.Name??"表格",Content=grid,Padding=new Thickness(12,6,12,6)});
            }while(reader.NextResult());
        }
        return tabs;
    }
    // Windows registers preview handlers for .ppt/.pptx with Office or WPS.
    // Use STGM_READ, never launch an editor or post the file to the blog.
    [StructLayout(LayoutKind.Sequential)]
    struct Rect {public int left,top,right,bottom;}
    [ComImport, Guid("8895B1C6-B41F-4C1C-A562-0D564250836F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPreviewHandler {
        void SetWindow(IntPtr hwnd,ref Rect rc);
        void SetRect(ref Rect rc);
        void DoPreview();
        void Unload();
        void SetFocus();
        void QueryFocus(out IntPtr hwnd);
        void TranslateAccelerator(IntPtr msg);
    }
    [ComImport,Guid("B7D14566-0509-4CCE-A71F-0A554233BD9B"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IInitializeWithFile { void Initialize([MarshalAs(UnmanagedType.LPWStr)]string file,uint mode); }

    static FrameworkElement Presentation(string path) {
        var panel=new DockPanel();
        var alt=ReaderButton("查看幻灯片文字");
        alt.HorizontalAlignment=HorizontalAlignment.Right;
        alt.Margin=new Thickness(8);
        DockPanel.SetDock(alt,Dock.Top);
        panel.Children.Add(alt);
        WindowsFormsHost host=null;
        IPreviewHandler preview=null;
        Action release=delegate {
            if (preview!=null) {
                try { preview.Unload(); } catch (COMException) { /* The preview process already exited. */ }
                Marshal.ReleaseComObject(preview);
                preview=null;
            }
            if (host!=null) {
                panel.Children.Remove(host);
                host.Dispose();
                host=null;
            }
        };
        panel.Unloaded+=delegate { release(); };
        Action text=delegate {
            if (alt.Visibility==Visibility.Collapsed) return;
            alt.Visibility=Visibility.Collapsed;
            release();
            var pages=new StackPanel {Margin=new Thickness(40),MaxWidth=880};
            try {
                var slides=SlideText(path);
                if(slides.Count==0) throw new IOException("没有可提取的文字，请安装 Office 或 WPS 的文件预览组件。");
                int i=0;
                foreach(var page in slides) {
                    pages.Children.Add(new TextBlock {Text="幻灯片  "+(++i),Foreground=Brushes.SteelBlue,Margin=new Thickness(0,15,0,10)});
                    pages.Children.Add(new TextBox {Text=page,IsReadOnly=true,TextWrapping=TextWrapping.Wrap,FontSize=18,BorderThickness=new Thickness(0),Padding=new Thickness(16),Background=Brushes.AliceBlue,Foreground=Brushes.Black});
                }
            }catch(Exception e) {pages.Children.Add(new TextBlock{Text=e.Message,TextWrapping=TextWrapping.Wrap});}
            panel.Children.Add(new ScrollViewer {Content=pages});
        };
        alt.Click+=delegate {text();};
        panel.Loaded+=delegate {
            if (host!=null || alt.Visibility==Visibility.Collapsed) return;
            try {
                string ext=Path.GetExtension(path).ToLowerInvariant();
                string cid=Microsoft.Win32.Registry.GetValue(@"HKEY_CLASSES_ROOT\"+ext+@"\shellex\{8895b1c6-b41f-4c1c-a562-0d564250836f}","",null) as string;
                preview=(IPreviewHandler)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid(cid),true));
                if (preview is IInitializeWithFile) ((IInitializeWithFile)preview).Initialize(path,0);
                else ((System.Runtime.InteropServices.ComTypes.IPersistFile)preview).Load(path,0);
                var canvas=new System.Windows.Forms.Panel();
                host=new WindowsFormsHost {Child=canvas};
                panel.Children.Add(host);
                panel.UpdateLayout();
                var r=new Rect {right=canvas.Width,bottom=canvas.Height};
                preview.SetWindow(canvas.Handle,ref r);preview.DoPreview();
                canvas.Resize+=delegate {
                    if(preview==null)return;
                    var rc=new Rect {right=canvas.Width,bottom=canvas.Height};try{preview.SetRect(ref rc);}catch{}
                };
            }catch {text();}
        };
        return panel;
    }
    internal static List<string> SlideText(string path) {
        var result=new List<string>();
        if(Path.GetExtension(path).ToLowerInvariant()==".pptx") {
            using(var zip=ZipFile.OpenRead(path)) {
                foreach(var e in zip.Entries.Where(e=>System.Text.RegularExpressions.Regex.IsMatch(e.FullName,@"^ppt/slides/slide\d+\.xml$")).OrderBy(e=>e.FullName.Length).ThenBy(e=>e.FullName)) {
                    if(e.Length>32000000)throw new IOException("幻灯片内容过大");
                    using(var stream=e.Open()) {
                        var doc=XDocument.Load(stream);
                        result.Add(string.Join("\n",doc.Descendants().Where(x=>x.Name.LocalName=="p").Select(p=>String.Concat(p.Descendants().Where(t=>t.Name.LocalName=="t").Select(t=>t.Value)))));
                    }
                }
            }
        } else {
            var info=new ProcessStartInfo(Path.Combine(Service.Root,@"runtime\node.exe"),"src/slides.js") {
                UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,StandardOutputEncoding=System.Text.Encoding.UTF8,WorkingDirectory=Service.Root
            };
            info.EnvironmentVariables["SLIDES_FILE"]=path;
            using(var p=Process.Start(info)) {
                var data=p.StandardOutput.ReadToEndAsync();
                if(!p.WaitForExit(12000)){p.Kill();throw new IOException("读取幻灯片超时");}
                result.AddRange(data.Result.Split(new[]{'\f'},StringSplitOptions.RemoveEmptyEntries));
            }
        }
        return result;
    }
    internal sealed class Pdf : IDisposable {
        const string Lib="pdfium.dll";
        [DllImport(Lib)] static extern void FPDF_InitLibrary();
        [DllImport(Lib)] static extern IntPtr FPDF_LoadMemDocument(IntPtr data,int size,IntPtr password);
        [DllImport(Lib)] static extern int FPDF_GetPageCount(IntPtr doc);
        [DllImport(Lib)] static extern IntPtr FPDF_LoadPage(IntPtr doc,int index);
        [DllImport(Lib)] static extern double FPDF_GetPageWidth(IntPtr page);
        [DllImport(Lib)] static extern double FPDF_GetPageHeight(IntPtr page);
        [DllImport(Lib)] static extern IntPtr FPDFBitmap_Create(int w,int h,int alpha);
        [DllImport(Lib)] static extern void FPDFBitmap_FillRect(IntPtr bitmap,int x,int y,int w,int h,uint color);
        [DllImport(Lib)] static extern IntPtr FPDFBitmap_GetBuffer(IntPtr bitmap);
        [DllImport(Lib)] static extern int FPDFBitmap_GetStride(IntPtr bitmap);
        [DllImport(Lib)] static extern void FPDF_RenderPageBitmap(IntPtr bitmap,IntPtr page,int x,int y,int w,int h,int rotate,int flags);
        [DllImport(Lib)] static extern void FPDFBitmap_Destroy(IntPtr bitmap);
        [DllImport(Lib)] static extern void FPDF_ClosePage(IntPtr page);
        [DllImport(Lib)] static extern void FPDF_CloseDocument(IntPtr doc);
        static Pdf(){FPDF_InitLibrary();}
        GCHandle memory;
        IntPtr doc;
        internal int Count;
        internal Pdf(string path) {
            byte[] b=File.ReadAllBytes(path);
            memory=GCHandle.Alloc(b,GCHandleType.Pinned);
            doc=FPDF_LoadMemDocument(memory.AddrOfPinnedObject(),b.Length,IntPtr.Zero);
            if(doc==IntPtr.Zero || (Count=FPDF_GetPageCount(doc))==0){Dispose();throw new IOException("PDF 已加密、损坏或没有页面");}
        }
        internal BitmapSource Render(int index,int width) {
            var page=FPDF_LoadPage(doc,index);
            if(page==IntPtr.Zero)throw new IOException("无法读取这一页");
            var bitmap=IntPtr.Zero;
            try {
                int height=(int)(width*FPDF_GetPageHeight(page)/FPDF_GetPageWidth(page));
                if (height<=0 || height>12000)throw new IOException("页面比例异常");
                bitmap=FPDFBitmap_Create(width,height,0);
                if(bitmap==IntPtr.Zero)throw new IOException("页面过大");
                FPDFBitmap_FillRect(bitmap,0,0,width,height,0xFFFFFFFF);
                FPDF_RenderPageBitmap(bitmap,page,0,0,width,height,0,1);
                int stride=FPDFBitmap_GetStride(bitmap);
                var src=BitmapSource.Create(width,height,120,120,PixelFormats.Bgr32,null,FPDFBitmap_GetBuffer(bitmap),stride*height,stride);
                src.Freeze();return src;
            }finally{ if(bitmap!=IntPtr.Zero)FPDFBitmap_Destroy(bitmap);FPDF_ClosePage(page); }
        }
        public void Dispose() {
            if(doc!=IntPtr.Zero)FPDF_CloseDocument(doc);
            doc=IntPtr.Zero;
            if(memory.IsAllocated)memory.Free();
        }
        internal static FrameworkElement View(string path) {
            Pdf pdf=null;
            var root=new DockPanel {Focusable=true};
            var row=new StackPanel {Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Center,Margin=new Thickness(8)};
            DockPanel.SetDock(row,Dock.Top);root.Children.Add(row);
            var image=new Image {Margin=new Thickness(12),VerticalAlignment=VerticalAlignment.Top};
            var scroll=new ScrollViewer {Content=image,Background=Brushes.LightGray,HorizontalScrollBarVisibility=ScrollBarVisibility.Auto};
            root.Children.Add(scroll);
            int index=0,width=1080;
            var num=new TextBlock {Margin=new Thickness(16,6,16,6)};
            Action<int,int> show=(delta,zoom)=>{
                if (pdf==null) return;
                int nextIndex=Math.Min(pdf.Count-1,Math.Max(0,index+delta));
                int nextWidth=Math.Min(3000,Math.Max(360,width+zoom));
                try {
                    image.Source=pdf.Render(nextIndex,nextWidth);
                    index=nextIndex;
                    width=nextWidth;
                    image.Width=width*.8;
                    scroll.ScrollToTop();
                    num.Text=(index+1)+" / "+pdf.Count;
                } catch(Exception ex) {
                    num.Text=ex.Message;
                }
            };
            foreach(var t in new[]{"上一页","页码","下一页","缩小","放大"}) {
                if(t=="页码"){row.Children.Add(num);continue;}
                var b=ReaderButton(t);
                b.Click+=delegate { show(t=="上一页"?-1:t=="下一页"?1:0,t=="放大"?160:t=="缩小"?-160:0); };
                row.Children.Add(b);
            }
            root.PreviewKeyDown+=delegate(object o, KeyEventArgs e) {
                if (Keyboard.Modifiers!=ModifierKeys.None || (e.Key!=Key.Left && e.Key!=Key.Right)) return;
                e.Handled=true;
                show(e.Key==Key.Left ? -1 : 1,0);
            };
            root.Loaded+=delegate {
                if (pdf!=null) return;
                try {
                    pdf=new Pdf(path);
                    show(0,0);
                    root.Focus();
                } catch(Exception ex) { num.Text=ex.Message; }
            };
            root.Unloaded+=delegate {
                image.Source=null;
                if (pdf!=null) pdf.Dispose();
                pdf=null;
            };
            return root;
        }
    }
}
