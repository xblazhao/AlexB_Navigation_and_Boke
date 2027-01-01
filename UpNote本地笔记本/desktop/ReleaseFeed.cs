using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// Both the desktop and the installer use the public key embedded at build time.
// Never accept a key or an arbitrary executable URL from the server.
internal sealed class ReleaseFeed {
    internal const string Route="static/alexnote/windows-x64/";
    internal const int MaxManifest=16384;
    internal Version Version;
    internal string Notes, Hash, Envelope, PublishedAt;
    internal long Bytes;
    internal string Filename {get{return "AlexNote-"+Version.ToString(3)+"-"+Hash+".zip";}}
    internal static Version Installed {
        get {
            var v=Assembly.GetExecutingAssembly().GetName().Version;
            return new Version(v.Major,v.Minor,v.Build);
        }
    }
    static string Item(Dictionary<string,object> data,string name) {
        object value;
        if(data==null || !data.TryGetValue(name,out value) || !(value is string))throw new InvalidDataException("版本清单缺少字段。");
        return (string)value;
    }
    internal static ReleaseFeed Parse(string envelope) {
        if(String.IsNullOrWhiteSpace(envelope) || envelope.Length>MaxManifest)throw new InvalidDataException("更新清单不完整。");
        var json=new JavaScriptSerializer {MaxJsonLength=MaxManifest,RecursionLimit=6};
        var obj=json.Deserialize<Dictionary<string,object>>(envelope);
        var bytes=Convert.FromBase64String(Item(obj,"payload"));
        var signature=Convert.FromBase64String(Item(obj,"signature"));
        using(var input=Assembly.GetExecutingAssembly().GetManifestResourceStream("alexnote-key.json"))
        using(var reader=new StreamReader(input))
        using(var rsa=new RSACryptoServiceProvider()) {
            rsa.PersistKeyInCsp=false;
            var pin=json.Deserialize<Dictionary<string,object>>(reader.ReadToEnd());
            rsa.ImportParameters(new RSAParameters {Modulus=Convert.FromBase64String(Item(pin,"modulus")),
                Exponent=Convert.FromBase64String(Item(pin,"exponent"))});
            if(!rsa.VerifyData(bytes,"SHA256",signature))throw new InvalidDataException("更新签名无效，已停止安装。");
        }
        var data=json.Deserialize<Dictionary<string,object>>(new UTF8Encoding(false,true).GetString(bytes));
        var version=Item(data,"version");
        var hash=Item(data,"sha256");
        var notes=Item(data,"notes");
        var published=Item(data,"publishedAt");
        DateTime stamp;
        long size;
        if(Item(data,"product")!="AlexNote" || Item(data,"platform")!="windows-x64" ||
            !data.ContainsKey("schema") || !Object.Equals(data["schema"],1) ||
            !Regex.IsMatch(version,@"\A(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){2}\z") ||
            !Regex.IsMatch(hash,@"\A[a-f0-9]{64}\z") || notes.Length>1000 ||
            !DateTime.TryParse(published,out stamp) ||
            !data.ContainsKey("size") || !Int64.TryParse(data["size"].ToString(),out size) || size<1 || size>268435456)
            throw new InvalidDataException("更新清单与当前 Windows 客户端不匹配。");
        return new ReleaseFeed {Version=new Version(version),Bytes=size,Hash=hash,Notes=notes,PublishedAt=published,Envelope=envelope};
    }
    internal void Validate(Stream stream) {
        if(stream.Length!=Bytes)throw new InvalidDataException("下载不完整，请重新下载。");
        stream.Position=0;
        using(var sha=SHA256.Create()){
            var actual=BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
            if(actual!=Hash)throw new InvalidDataException("安装包校验失败，已保留原版本。");
        }
        stream.Position=0;
    }
}
