using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

// All user actions stay in the main window. This HTTP client is deliberately
// separate from sync, with no cookies, device ID, credentials or redirects.
internal sealed partial class Desk {
    static readonly HttpClient releases=new HttpClient(new HttpClientHandler{
        AllowAutoRedirect=false,UseCookies=false,UseDefaultCredentials=false
    }) {Timeout=TimeSpan.FromMinutes(12),MaxResponseContentBufferSize=ReleaseFeed.MaxManifest};
    readonly DispatcherTimer updateTimer=new DispatcherTimer {Interval=TimeSpan.FromSeconds(7)};
    readonly Border updateBar=new Border {Visibility=Visibility.Collapsed,BorderThickness=new Thickness(0,0,0,1)};
    readonly TextBlock updateHeading=new TextBlock {FontSize=14,FontWeight=FontWeights.SemiBold,TextTrimming=TextTrimming.CharacterEllipsis};
    readonly TextBlock updateDescription=new TextBlock {FontSize=13,TextWrapping=TextWrapping.Wrap,MaxHeight=64,TextTrimming=TextTrimming.CharacterEllipsis};
    readonly ProgressBar updateDownload=new ProgressBar {Height=3,Maximum=100,Margin=new Thickness(0,6,0,0)};
    Button updateAction,updateDismiss;
    ReleaseFeed offer;
    Uri updateBase;
    CancellationTokenSource download;
    bool checking,applying;
    string dismissed="",lastChecked="";
    DateTime nextHintCheck=DateTime.MinValue;
    async void CheckUpdateHint(){
        if(checking || busy || closing || applying || !started || DateTime.UtcNow<nextHintCheck ||
           !boot.Child("settings").Yes("automaticUpdates"))return;
        var value=boot.Child("sync").Str("updateHint");
        Version candidate;
        if(!Version.TryParse(value,out candidate) || candidate<=ReleaseFeed.Installed ||
           value==dismissed || (offer!=null && offer.Version>=candidate))return;
        nextHintCheck=DateTime.UtcNow.AddMinutes(5);
        await CheckUpdates(false);
    }
    void InstallUpdateBar() {
        var panel=new DockPanel {Margin=new Thickness(20,9,20,9)};
        updateDismiss=Btn("稍后","关闭更新提示",delegate{
            if(download!=null){download.Cancel();return;}
            if(offer!=null)dismissed=offer.Version.ToString();
            updateBar.Visibility=Visibility.Collapsed;
        });
        updateAction=Btn("更新并重启","更新并重启",delegate{Run(InstallOffer,true);});
        updateAction.FontWeight=FontWeights.SemiBold;
        updateAction.Margin=new Thickness(14,0,6,0);
        updateDismiss.VerticalAlignment=updateAction.VerticalAlignment=VerticalAlignment.Center;
        Add(panel,updateDismiss,Dock.Right);Add(panel,updateAction,Dock.Right);
        var content=new StackPanel();
        content.Children.Add(updateHeading);content.Children.Add(updateDescription);content.Children.Add(updateDownload);
        panel.Children.Add(content);
        updateBar.Child=panel;
        Add(mainLayout,updateBar,Dock.Top);
        updateTimer.Tick+=async delegate {
            updateTimer.Interval=busy?TimeSpan.FromSeconds(20):TimeSpan.FromMinutes(30);
            if(!closing && started && !busy && !checking && !applying && boot.Child("settings").Yes("automaticUpdates"))
                await CheckUpdates(false);
        };
        Closed+=delegate{updateTimer.Stop();if(download!=null)download.Cancel();};
    }
    void UpdatePalette(){
        updateBar.Background=tint;updateBar.BorderBrush=hairline;
        updateHeading.Foreground=ink;updateDescription.Foreground=updateDismiss.Foreground=subtle;
        updateAction.Background=selected;updateAction.Foreground=updateDownload.Foreground=blue;
    }
    void StartUpdates() {
        string[] args=Environment.GetCommandLineArgs();
        if(Array.IndexOf(args,"--alexnote-updated")>=0)
            UpdateMessage("已更新到 AlexNote "+ReleaseFeed.Installed,"本地笔记、偏好和配对已保留。",false);
        if(Array.IndexOf(args,"--alexnote-rolled-back")>=0) {
            var log=Path.Combine(Service.Root,".alexnote-update-error.txt");
            string why="原版本已恢复，请稍后重试。";
            try {if(File.Exists(log))why=File.ReadAllText(log);}catch{}
            UpdateMessage("更新未完成",why,false);
        }
        // The running helper cannot delete itself. Only remove completed,
        // specifically marked jobs; never touch a backup awaiting recovery.
        Task.Run(async delegate {
            await Task.Delay(2500);
            try {
                foreach(var dir in Directory.GetDirectories(Service.Root,".alexnote-update-*")){
                    var marker=Path.Combine(dir,"finished");
                    if((File.GetAttributes(dir)&FileAttributes.ReparsePoint)!=0 || !File.Exists(marker) ||
                        File.ReadAllText(marker)!="AlexNote")continue;
                    File.Delete(Path.Combine(dir,"Apply.exe"));File.Delete(marker);Directory.Delete(dir,false);
                }
            }catch{}
        });
#if !SMOKE
        updateTimer.Start();
#endif
    }
    void UpdateMessage(string titleText,string detail,bool install) {
        updateHeading.Text=titleText;
        updateDescription.Text=detail;updateDescription.ToolTip=detail;
        updateDescription.Visibility=detail==""?Visibility.Collapsed:Visibility.Visible;
        updateAction.Visibility=install?Visibility.Visible:Visibility.Collapsed;
        updateDismiss.Content=download!=null?"取消下载":install?"稍后":"关闭";
        updateDownload.Visibility=download!=null?Visibility.Visible:Visibility.Collapsed;
        if(!updateBar.IsVisible)Reveal(updateBar);
        updateBar.Visibility=Visibility.Visible;
    }
    Uri Channel() {
        var sync=boot.Child("sync");
        string address=sync.Yes("configured")?sync.Str("sourceUrl"):sync.Str("serverUrl");
        if(String.IsNullOrWhiteSpace(address))address=boot.Child("app").Str("defaultServerUrl");
        Uri site;
        if(!Uri.TryCreate(address,UriKind.Absolute,out site) || !String.IsNullOrEmpty(site.UserInfo) ||
            (site.Scheme!="http" && site.Scheme!="https"))throw new InvalidDataException("请先核对博客地址。");
        return new Uri(site.GetLeftPart(UriPartial.Authority)+"/"+ReleaseFeed.Route);
    }
    async Task CheckUpdates(bool manual) {
        if(download!=null || applying)return;
        if(checking){if(manual)status.Text="正在检查更新…";return;}
        checking=true;
        try {
            var channel=Channel();
            if(manual)UpdateMessage("正在检查更新…","当前版本 "+ReleaseFeed.Installed,false);
            ReleaseFeed next;
            using(var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(12)))
            using(var response=await releases.GetAsync(new Uri(channel,"latest.json"),deadline.Token)) {
                if(response.StatusCode==HttpStatusCode.NotFound)throw new InvalidDataException("此博客尚未发布 Windows 更新清单。");
                if(response.StatusCode!=HttpStatusCode.OK)throw new HttpRequestException("更新服务返回 "+(int)response.StatusCode);
                var manifest=await response.Content.ReadAsStringAsync();
                next=await Task.Run(()=>ReleaseFeed.Parse(manifest));
            }
            if(closing || channel!=Channel() || (!manual && !boot.Child("settings").Yes("automaticUpdates")))return;
            lastChecked=DateTime.Now.ToString("MM-dd HH:mm");
            if(next.Version<=ReleaseFeed.Installed) {
                if(offer!=null)updateBar.Visibility=Visibility.Collapsed;
                offer=null;
                if(manual)UpdateMessage("当前已是最新版本","AlexNote "+ReleaseFeed.Installed+"   ·   "+lastChecked,false);
                return;
            }
            if(!manual && (dismissed==next.Version.ToString() ||
                (offer!=null && offer.Version==next.Version && updateBar.IsVisible)))return;
            offer=next;updateBase=channel;
            ShowOffer();
        }catch(Exception ex){
            if(manual && !closing) {
                offer=null;
                UpdateMessage("暂时无法检查更新",ex is InvalidDataException?ex.Message:
                    ex is HttpRequestException || ex is TaskCanceledException?"请检查网络和博客地址，稍后重试。":"版本清单无效，已取消更新。",false);
            }
        }finally{checking=false;}
    }
    void ShowOffer(){
        UpdateMessage("AlexNote "+offer.Version+" 可更新    ·    "+(offer.Bytes/1048576.0).ToString("0.0")+" MB",
            offer.Notes,true);
    }
    async Task FetchPackage(ReleaseFeed release,Uri channel,string target,CancellationToken cancel){
        using(var response=await releases.GetAsync(new Uri(channel,release.Filename),HttpCompletionOption.ResponseHeadersRead,cancel)){
            if(response.StatusCode!=HttpStatusCode.OK)throw new IOException("下载地址不可用，请重新检查更新。");
            var size=response.Content.Headers.ContentLength;
            if(size.HasValue && size.Value!=release.Bytes)throw new InvalidDataException("安装包大小和清单不匹配。");
            using(var input=await response.Content.ReadAsStreamAsync())
            using(var registration=cancel.Register(()=>input.Dispose()))
            using(var output=new FileStream(target,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None,81920,true)){
                var buffer=new byte[81920];
                int n,previous=-1;
                while((n=await input.ReadAsync(buffer,0,buffer.Length,cancel))!=0) {
                    if(output.Length+n>release.Bytes)throw new InvalidDataException("安装包超出预期大小。");
                    await output.WriteAsync(buffer,0,n,cancel);
                    int percent=(int)(output.Position*100/release.Bytes);
                    if(percent!=previous){
                        updateHeading.Text="正在下载 AlexNote "+release.Version+"    "+percent+"%";
                        updateDownload.Value=previous=percent;
                    }
                }
                await output.FlushAsync(cancel);
                updateHeading.Text="正在校验安装包…";
                await Task.Run(()=>release.Validate(output),cancel);
            }
        }
    }
    async Task InstallOffer(){
        if(offer==null || checking || applying || download!=null)return;
        if(publication!=null){UpdateMessage("请先处理发布设置","请先提交或收起发布栏，再继续更新。",true);return;}
        if(!service.OwnsWorker){UpdateMessage("独立后台服务正在运行","请先停止独立后台服务并重新打开 AlexNote。",false);return;}
        var release=offer;
        var stage=Path.Combine(Service.Root,".alexnote-update-"+Guid.NewGuid().ToString("N"));
        bool launched=false;
        try {
            if(PaneOpen && !await LeaveSurface())return;
            await Flush();
            if(Channel()!=updateBase)throw new InvalidOperationException("博客地址已变更，请重新检查更新。");
            Directory.CreateDirectory(stage);
            File.Copy(Path.Combine(Service.Root,"runtime","AlexNote.Update.exe"),Path.Combine(stage,"Apply.exe"));
            File.WriteAllText(Path.Combine(stage,"latest.json"),release.Envelope,new UTF8Encoding(false));
            updateDownload.Value=0;
            download=new CancellationTokenSource(TimeSpan.FromMinutes(12));
            UpdateMessage("正在下载 AlexNote "+release.Version,"下载完成后会保存正文并重新启动。",false);
            await FetchPackage(release,updateBase,Path.Combine(stage,"package.zip"),download.Token);
            download.Token.ThrowIfCancellationRequested();
            mainLayout.IsEnabled=false;
            await Flush();
            download.Token.ThrowIfCancellationRequested();
            if(!service.OwnsWorker)throw new IOException("笔记服务已退出，请重新启动后检查更新。");
            // Keep no user content in the package. A local recovery snapshot
            // covers both the SQLite library and the independent task list.
            await service.Call("backup",new {});
            var info=new ProcessStartInfo(Path.Combine(stage,"Apply.exe"),Process.GetCurrentProcess().Id.ToString()) {
                WorkingDirectory=stage,UseShellExecute=false,WindowStyle=ProcessWindowStyle.Hidden
            };
            using(var helper=Process.Start(info)) {
                if(helper==null)throw new IOException("无法启动更新程序。");
                launched=true;
            }
            applying=true;closing=true;Close();
        }catch(Exception ex){
            var cancelled=download!=null && download.IsCancellationRequested;
            if(download!=null){download.Dispose();download=null;}
            if(!closing)UpdateMessage(cancelled?"下载已取消或超时":"未能更新，原版本仍可使用",
                cancelled?"可随时重试。":ex is UnauthorizedAccessException?"当前目录不可写，请将完整程序移至可写目录。":ex.Message,true);
        }finally{
            if(!launched){
                mainLayout.IsEnabled=true;
                try{
                    foreach(string part in new[]{"package.zip","latest.json","Apply.exe"})File.Delete(Path.Combine(stage,part));
                    Directory.Delete(stage,false);
                }catch{}
            }
        }
    }
}
