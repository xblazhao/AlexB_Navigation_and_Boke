using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Desk {
    readonly Border publicationHost=new Border {Visibility=Visibility.Collapsed,BorderThickness=new Thickness(1,0,0,0)};
    PublicationForm publication;

    string DefaultKind() {
        if(view=="kind" && (value=="article" || value=="note" || value=="library"))return value;
        if(view=="book" || view=="libraryCatalog" || view=="library")return "library";
        return IsBlogList?"article":"note";
    }
    static string KindName(string kind) {
        switch(kind) {
            case "article": return "文章";
            case "library":return "馆藏";
            default:return "博客笔记";
        }
    }
    static string CategoryName(Map note) {
        if(note.Str("categoryName")!="")return note.Str("categoryName");
        return note.Str("categoryId")==""?"未分类":"分类 #"+note.Str("categoryId");
    }

    void UpdatePublicationEntry() {
        bool external=file!=null, linked=current.Str("remoteType")!="";
        bool post=current.Str("remoteType")=="post";
        string caption=external?"存入笔记本":!linked?"上传到博客":!post?"同步此页":
            current.Yes("reviewRequired")?"提交修改":current.Yes("dirty")?"继续上传":"发布设置";
        if(publication!=null)caption="收起发布栏";
        string detail=current.Yes("conflict")?"上传冲突":current.Yes("reviewRequired")?"待提交":
            current.Yes("dirty")?"待同步":BlogNoteState(current);
        string where=KindName(current.Str("kind"))+" · "+CategoryName(current);
        destination.Text=external?"原文件":!linked?"仅本地":post?detail+" · "+CategoryName(current):detail;
        destination.ToolTip=external?file.FileName:post?where+" · "+detail:!linked?"仅保存在本机，上传前可选择博客类型和分类":detail;
        var line=Row();
        line.Children.Add(Glyph(publication!=null?"panel-right":external?"book":current.Yes("conflict")?"circle-alert":"cloud-upload",dark?"#90CAFF":"#0877BE",17));
        var text=Label(caption,13,blue,true);
        text.Margin=new Thickness(6,0,0,0);line.Children.Add(text);
        publishButton.Content=line;
        publishButton.IsEnabled=(external || current!=null) && !current.Yes("trashed") && !current.Yes("pendingDelete");
        publishButton.Background=publication==null?Brushes.Transparent:selected;
        publishButton.ToolTip=publishButton.IsEnabled?caption+"   Ctrl+Shift+P":"从回收站恢复后才能提交";
        AutomationProperties.SetName(publishButton,caption);
    }

    async Task Upload() {
        if(publication!=null) { ClosePublication();return; }
        if(file!=null) {
            await Create(Path.GetFileNameWithoutExtension(file.FileName),editor.Text);
            status.Text="已存为本地笔记 · 可选择上传到博客";
            return;
        }
        if(current.Str("remoteType")=="site" || current.Str("remoteType")=="page") {await SyncNonPost();return;}
        await OpenPublication();
    }
    async Task OpenPublication() {
        if(current==null || file!=null || current.Yes("trashed") || current.Yes("pendingDelete"))return;
        if(current.Str("remoteType")!="" && current.Str("remoteType")!="post")return;
        await Flush();
        await Meta();
        await RefreshSelectedNote();
        if(current==null || current.Yes("trashed") || current.Yes("pendingDelete"))return;
        if(current.Yes("conflict")) {
            var error=boot.Child("sync").Rows("uploadErrors").OfType<Map>().FirstOrDefault(m=>m.Str("noteId")==current.Str("id"));
            if(error.Str("code")!="VALIDATION_ERROR") {await OpenTools("conflicts");return;}
        }
        if(publication==null) {
            var options=await service.Call("publication");
            publication=new PublicationForm(this,options,current);
            publication.Repaint();
        }
        Resize();UpdatePublicationEntry();Reveal(publicationHost);
    }
    void ClosePublication(bool restoreFocus=true) {
        if(publication==null)return;
        publication=null;publicationHost.Child=null;
        Resize();UpdatePublicationEntry();
        if(restoreFocus)editor.Focus();
    }

    async Task RefreshPublication(PublicationForm form,bool pull) {
        if(form!=publication)return;
        form.Feedback(pull?"正在从博客核对分类和书目…":"正在刷新…");
        try {
            await Flush();
            Map result=pull?await service.Call("sync/recheck",new {}):null;
            await Meta();await RefreshSelectedNote();await List();
            if(form!=publication)return;
            form.Reload(await service.Call("publication"));
            if(pull && (result.Yes("pending") || !result.Yes("online") || result.Str("state")=="error"))
                form.Feedback(result.Yes("pending")?"正在后台核对，请稍后刷新。":SyncReport(result),true);
            else form.Feedback("分类和书目已刷新");
        } catch(Exception error) {form.Feedback(error.Message,true);}
    }

    async Task SubmitPublication(PublicationForm form) {
        if(form!=publication || current.Str("id")!=form.Id)return;
        form.ClosePicker();
        if(!form.Configured) {await OpenTools("syncSettings");return;}
        if(form.Conflict) {await OpenTools("conflicts");return;}
        if(form.Stale) {ClosePublication(false);await OpenPublication();return;}
        // 表单记录的是打开时选中的笔记。下面保存编辑内容后还会核对编号，避免切换笔记后误传另一篇。
        string topic="notes/"+Uri.EscapeDataString(form.Id);
        string response="";
        bool failed=false,confirmed=false;
        editor.IsReadOnly=title.IsReadOnly=true;
        publicationHost.IsEnabled=false;
        try {
            await Flush();
            if(form!=publication || form.Id!=current.Str("id"))throw new InvalidOperationException("当前笔记已改变，请重新选择。");
            var data=form.Request(current);
            form.Feedback("正在提交这一篇…");status.Text="正在提交到博客…";
            // 这里先调用本机服务。仓库和同步引擎负责与博客通信，桌面窗口根据回执更新投稿状态。
            var result=await service.Call(topic+"/upload?wait=1",data);
            confirmed=!result.Yes("pending") && !result.Yes("dirty") && result.Str("remoteId")!="";
            if(confirmed) {
                current=result;
                response=(result.Str("status")=="draft"?"博客草稿已保存":result.Str("status")=="scheduled"?"已设定发布":"已发布")
                    +" · "+KindName(result.Str("kind"))+" / "+CategoryName(result);
                // The current item no longer belongs to a local-only, draft or previous category list.
                if(view=="local" || view=="syncPending" || view=="review" || (view=="kind" && value!=current.Str("kind")) ||
                   (view=="status" && value!=current.Str("status")) || (view=="category" && value!=current.Str("categoryId")) ||
                   (view=="uncategorized" && current.Str("categoryId")!="") || (view=="book" && value!=current.Str("libraryBookId")) ||
                   (view=="reading" && (current.Str("kind")=="library" || current.Str("categoryId")!=boot.Child("blogMeta").Str("readingCategoryId"))) ||
                   (view=="library" && current.Str("kind")!="library")) {
                    view="kind";value=current.Str("kind");section.Text=KindName(value);
                    offset=0;search.Clear();searchTimer.Stop();noteIndex.ScrollToTop();
                }
            } else response="已存本机，仍在等待博客回执";
        } catch(Exception error) {
            var api=error as NotebookApiException;
            failed=true;response=error.Message;
            if(api!=null && (api.Code=="STALE_PUBLICATION" || api.Code=="NOTE_DETACHED"))form.Stale=true;
        }
        try {
            try {
                await Meta();await RefreshSelectedNote();await List();
                if(form==publication) {
                    if(confirmed)form.Accepted(current);
                    else form.Observe(current);
                    form.Feedback(response,failed);
                }
            } catch(Exception refreshError) {
                response+=(response==""?"":" · ")+"刷新失败，"+refreshError.Message;
                if(form==publication)form.Feedback(response,true);
            }
        } finally {
            editor.IsReadOnly=title.IsReadOnly=false;publicationHost.IsEnabled=true;
            status.Text=response;status.ToolTip=response;
            UpdatePublicationEntry();
        }
    }

    void OpenPublicPost() {
        Uri target;
        if(current.Str("status")!="published" || current.Str("remoteId")=="" || current.Yes("dirty") ||
            !Uri.TryCreate(current.Str("publicUrl"),UriKind.Absolute,out target) ||
            (target.Scheme!="http" && target.Scheme!="https"))return;
        try {Process.Start(new ProcessStartInfo(target.AbsoluteUri){UseShellExecute=true});}
        catch(Exception error) {status.Text=error.Message;}
    }
}
