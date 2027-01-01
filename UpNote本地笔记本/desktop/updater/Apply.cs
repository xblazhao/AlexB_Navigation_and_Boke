using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

// Run a copy from a unique child directory of the installation, after the
// original window and its embedded service have released their file handles.
internal static class Apply {
    static readonly string Stage=AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    static readonly string Root=Path.GetDirectoryName(Stage);
    static readonly string Zip=Path.Combine(Stage,"package.zip");
    static readonly string Next=Path.Combine(Stage,"next");
    static readonly string Old=Path.Combine(Stage,"previous");
    static readonly string App=Path.Combine(Root,"AlexNote.exe");
    static readonly HashSet<string> ProgramFiles=new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "AlexNote.exe","package.json","使用说明.md","ExcelDataReader.dll","ICSharpCode.AvalonEdit.dll",
        "Microsoft.Web.WebView2.Core.dll","Microsoft.Web.WebView2.Wpf.dll","WebView2Loader.dll","pdfium.dll"
    };
    static readonly HashSet<string> Folders=new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "runtime","public","src","node_modules","vendor"
    };

    static void Require(bool ok,string message) {if(!ok)throw new InvalidDataException(message);}
    // Windows indexing and on-access scanning can hold newly written files
    // briefly. Retry the exact same operation on both install and rollback.
    static void FileOperation(Action action,string name) {
        for(int attempt=0;;attempt++){
            try {action();return;}
            catch(Exception ex){
                if(attempt>=10 || !(ex is IOException || ex is UnauthorizedAccessException))
                    throw new IOException("无法更新 "+name+"。"+ex.Message,ex);
                Thread.Sleep(Math.Min(500,50*(attempt+1)));
            }
        }
    }
    static void PlainPath(string file) {
        if(File.Exists(file) || Directory.Exists(file))
            Require((File.GetAttributes(file)&FileAttributes.ReparsePoint)==0,"安装目录含重定向文件，已取消。");
    }

    // Only package-owned paths are eligible. In particular data/, exports,
    // user Markdown and anything outside the application cannot be replaced.
    internal static string CheckName(string name) {
        string path=name.Replace('/','\\');
        var parts=path.Split('\\');
        Require(path.Length<205 && (parts.Length==1?ProgramFiles.Contains(path):Folders.Contains(parts[0])),
            "更新包含未知程序路径。");
        foreach(string part in parts) {
            Require(part.Length>0 && part!="." && part!=".." && !part.EndsWith(" ") && !part.EndsWith(".") &&
                part.IndexOfAny(Path.GetInvalidFileNameChars())<0 &&
                !Regex.IsMatch(part,@"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)",RegexOptions.IgnoreCase),
                "更新包含无效路径。");
        }
        return path;
    }

    static List<string> Prepare(ReleaseFeed release) {
        var files=new List<string>();
        var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        Require(!Directory.Exists(Next) && !Directory.Exists(Old),"更新暂存区已被使用。");
        Directory.CreateDirectory(Next);
        long expanded=0;
        using(var stream=new FileStream(Zip,FileMode.Open,FileAccess.Read,FileShare.Read)) {
            release.Validate(stream);
            using(var archive=new ZipArchive(stream,ZipArchiveMode.Read)) {
                Require(archive.Entries.Count<=12000,"更新文件数量异常。");
                foreach(var entry in archive.Entries) {
                    if(entry.Name.Length==0 && entry.Length==0)continue;
                    var name=CheckName(entry.FullName);
                    Require(names.Add(name) && entry.Length>=0 && entry.Length<=536870912-expanded,"更新文件重复或超出大小限制。");
                    expanded+=entry.Length;
                    var outFile=Path.Combine(Next,name);
                    Directory.CreateDirectory(Path.GetDirectoryName(outFile));
                    using(var input=entry.Open())
                    using(var output=new FileStream(outFile,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                        input.CopyTo(output);
                        Require(output.Length==entry.Length,"文件解压不完整。");
                    }
                    files.Add(name);
                }
            }
        }
        foreach(var required in new[]{"AlexNote.exe","runtime\\node.exe","runtime\\AlexNote.Update.exe",
            "src\\server.js","public\\desktop.html","package.json"})
            Require(names.Contains(required),"安装包缺少程序文件。");
        var expected=release.Version.ToString(3)+".0";
        Require(FileVersionInfo.GetVersionInfo(Path.Combine(Next,"AlexNote.exe")).FileVersion==expected,"客户端版本号不匹配。");
        // Reject a customized data directory located inside a managed program folder.
        var custom=Environment.GetEnvironmentVariable("UPNOTE_DATA_DIR");
        var data=Path.GetFullPath(String.IsNullOrEmpty(custom)?Path.Combine(Root,"data"):custom).TrimEnd('\\')+"\\";
        foreach(var name in files) {
            string dest=Path.Combine(Root,name);
            Require(!dest.StartsWith(data,StringComparison.OrdinalIgnoreCase),"数据目录和程序文件重叠。");
            var current=Root;
            foreach(var part in name.Split('\\')){
                current=Path.Combine(current,part);
                PlainPath(current);
            }
            if(File.Exists(dest))FileOperation(delegate {
                using(var test=new FileStream(dest,FileMode.Open,FileAccess.ReadWrite,FileShare.None)){}
            },name);
        }
        return files.OrderBy(p=>p.Equals("AlexNote.exe",StringComparison.OrdinalIgnoreCase)?1:0).ToList();
    }

    static void Probe(string directory) {
        var start=new ProcessStartInfo(Path.Combine(directory,"AlexNote.exe"),"--alexnote-verify-install") {
            WorkingDirectory=directory,UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden
        };
        start.EnvironmentVariables["UPNOTE_DATA_DIR"]=Path.Combine(Stage,"verification");
        using(var probe=Process.Start(start)) {
            if(!probe.WaitForExit(55000)) {
                try {probe.Kill();probe.WaitForExit(4000);}catch{}
                throw new IOException("新版本启动检查超时。");
            }
            Require(probe.ExitCode==0,"新版本启动检查失败。");
        }
    }
    static void StartApp(string argument) {
        using(var child=Process.Start(new ProcessStartInfo(App,argument){WorkingDirectory=Root,UseShellExecute=false})) {
            if(child==null)throw new IOException("无法重新启动 AlexNote。");
        }
    }
    static void WaitForParent(int parentId) {
        try {
            using(var parent=Process.GetProcessById(parentId)) {
                Require(parent.WaitForExit(60000),"原程序还在运行，请关闭后重试。");
            }
        }catch(ArgumentException){/* already exited */}
    }
    static void Clean() {
        foreach(string dir in new[]{Old,Next,Path.Combine(Stage,"verification")}) {
            if(Directory.Exists(dir))Directory.Delete(dir,true);
        }
        File.Delete(Zip);File.Delete(Path.Combine(Stage,"latest.json"));
        File.WriteAllText(Path.Combine(Stage,"finished"),"AlexNote");
    }
    [STAThread]
    public static int Main(string[] args) {
        int parentId;
        if(args.Length!=1 || !Int32.TryParse(args[0],out parentId) || parentId<=0 ||
            !Regex.IsMatch(Path.GetFileName(Stage),@"^\.alexnote-update-[a-f0-9]{32}$") || !File.Exists(App))return 2;
        bool parentClosed=false,restored=true;
        var applied=new List<string>();
        try {
            PlainPath(Stage);
            WaitForParent(parentId);
            parentClosed=true;
            using(var gate=new FileStream(Path.Combine(Root,".alexnote-applying"),FileMode.CreateNew,
                FileAccess.Write,FileShare.None,4096,FileOptions.DeleteOnClose)){
                var manifest=Path.Combine(Stage,"latest.json");
                Require(new FileInfo(manifest).Length<=ReleaseFeed.MaxManifest,"版本清单无效。");
                var release=ReleaseFeed.Parse(File.ReadAllText(manifest));
                Require(release.Version>ReleaseFeed.Installed &&
                    FileVersionInfo.GetVersionInfo(App).FileVersion==ReleaseFeed.Installed.ToString(3)+".0",
                    "安装版本已改变，请重新检查更新。");
                var files=Prepare(release);
                Directory.CreateDirectory(Old);
                foreach(string name in files) {
                    string src=Path.Combine(Next,name),dest=Path.Combine(Root,name),backup=Path.Combine(Old,name);
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    if(File.Exists(dest)){
                        Directory.CreateDirectory(Path.GetDirectoryName(backup));
                        FileOperation(()=>File.Replace(src,dest,backup,true),name);
                    }else FileOperation(()=>File.Move(src,dest),name);
                    applied.Add(name);
                }
                Probe(Root);
            }
            StartApp("--alexnote-updated");
        } catch(Exception ex) {
            applied.Reverse();
            var issues=new List<string>();
            foreach(string name in applied) {
                var dest=Path.Combine(Root,name);
                var backup=Path.Combine(Old,name);
                try {
                    if(File.Exists(backup))FileOperation(()=>File.Replace(backup,dest,null,true),name);
                    else FileOperation(()=>File.Delete(dest),name);
                }catch(Exception issue){restored=false;issues.Add(issue.Message);}
            }
            var message=ex.Message+(restored?"\n已保留原版本。":"\n无法完全恢复，备份保留在 "+Old+"\n"+String.Join("\n",issues));
            try{File.WriteAllText(Path.Combine(Root,".alexnote-update-error.txt"),message,Encoding.UTF8);}catch{}
            if(restored && parentClosed) {
                try{StartApp("--alexnote-rolled-back");}catch{MessageBox.Show(message,"AlexNote 更新");}
            }else MessageBox.Show(message,"AlexNote 更新");
            if(restored)try{Clean();}catch{}
            return 1;
        }
        try{Clean();}catch{}
        return 0;
    }
}
