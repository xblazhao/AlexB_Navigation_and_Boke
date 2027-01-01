using System;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Map=System.Collections.Generic.Dictionary<string,object>;

// Compiled only into the temporary old client, never the public ZIP.
internal sealed partial class Desk {
    static int qaExit=1;
    [STAThread]
    public static int UpdateTest(string[] args) {
        Directory.SetCurrentDirectory(Service.Root);
        if(!Service.Root.Contains("alexnote-updater-test-") || !Service.Data.StartsWith(Service.Root))return 7;
        if(args.Length!=0 && args[0]=="--alexnote-rolled-back") {File.WriteAllText("restored.txt","ok");return 0;}
        return 8;
    }
    internal static int Exercise(string[] args) {
        var test=UpdateTest(args);
        if(test!=8)return test;
        var app=new Application();
        var desk=new Desk();
        desk.WindowStartupLocation=WindowStartupLocation.Manual;desk.ShowActivated=false;
        desk.Left=-24000;desk.Top=-24000;desk.ShowInTaskbar=false;
        desk.Loaded+=async delegate {
            try {
                for(int i=0;i<130 && !desk.started;i++)await Task.Delay(100);
                if(!desk.started)throw new Exception("startup timeout");
                await desk.ExerciseUpdate();
                qaExit=0;
            }catch(Exception e){File.WriteAllText("failure.txt",e.ToString());}
            if(!desk.closing)desk.Close();
        };
        try {app.Run(desk);}finally{desk.service.Dispose();}
        return qaExit;
    }
    static void Verify(bool ok,string message){if(!ok)throw new Exception(message);}
    async Task ExerciseUpdate() {
        refresh.Stop();updateTimer.Stop();
        await Create("尚未提交的文章","开头","article");
        var note=current.Str("id");
        await service.Call("todos/personal",new {op="add",rev=0,fields=new {text="更新后保留",priority="high"}});
        await service.Call("settings",new {fontSize=18,automaticUpdates=false},"PUT");
        await Meta();
        Verify(!boot.Child("settings").Yes("automaticUpdates"),"preference");
        await CheckUpdates(true);
        Verify(offer==null && !updateAction.IsVisible,"invalid signature offered");
        boot.Child("sync")["updateHint"]="8.0.0";
        CheckUpdateHint();
        Verify(offer==null && !checking,"disabled auto check");
        boot.Child("settings")["automaticUpdates"]=true;
        CheckUpdateHint();
        while(checking)await Task.Delay(50);
        Verify(offer!=null && updateAction.IsVisible,"offer failed "+updateHeading.Text+" "+updateDescription.Text);
        updateDismiss.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        await CheckUpdates(false);
        Verify(updateBar.Visibility==Visibility.Collapsed,"dismissed version");
        await CheckUpdates(true);
        Verify(updateBar.IsVisible && updateAction.IsVisible,"manual check after dismissal");
        await Task.Delay(250);
        UpdateLayout();
        var root=(FrameworkElement)Content;
        var shot=new RenderTargetBitmap((int)root.ActualWidth,(int)root.ActualHeight,96,96,PixelFormats.Pbgra32);
        shot.Render(root);
        var png=new PngBitmapEncoder();
        png.Frames.Add(BitmapFrame.Create(shot));
        using(var f=File.Create("update-preview.png"))png.Save(f);
        await InstallOffer();
        Verify(!closing && updateHeading.Text.Contains("未能更新"),"corruption");
        var slow=InstallOffer();
        for(int i=0;i<150 && download==null;i++)await Task.Delay(10);
        await Task.Delay(100);
        updateDismiss.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        await slow;
        Verify(!closing && updateHeading.Text.Contains("已取消"),"cancel "+updateHeading.Text);
        editor.CaretOffset=editor.Text.Length;
        editor.Insert("，最后一行。");
        File.WriteAllText("note-id.txt",note);
        await InstallOffer();
        Verify(applying && closing,"apply "+updateHeading.Text+" "+updateDescription.Text);
    }
}
class ExerciseEntry {
    [STAThread] public static int Main(string[] args){return Desk.Exercise(args);}
}
