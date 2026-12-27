package cn.alexb.blog;

import static cn.alexb.blog.BlogContent.PUBLIC;
import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.Database.number;
import static cn.alexb.blog.Database.string;
import static cn.alexb.blog.ReaderPages.redirect;
import static cn.alexb.blog.Studio.forbidden;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 绑定登录读者的评论所有权，处理撤回和后台回复。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
class CommentThreads {
    /** 读者与后台回复采用相同的正文长度限制。 */
    static final int MAX_BODY = 1500;

    /** 评论表中的署名长度限制。 */
    private static final int MAX_NAME = 40;

    /** 评论所有权和文章可见性查询。 */
    private final Database db;

    /** 当前前后台账号和模型权限。 */
    private final SessionGate access;

    /** 后台页面渲染器。 */
    private final Studio studio;

    /** 找不到评论时渲染通用错误页。 */
    private final Pages pages;

    /**
     * 建立新增登录评论的所有权表，沿用历史评论的原有存储。
     *
     * @param db 站点数据库
     * @param access 当前请求的身份服务
     * @param studio 后台页面渲染器
     * @param pages 站点错误页面渲染器
     */
    CommentThreads(Database db, SessionGate access, Studio studio, Pages pages) {
        this.db = db;
        this.access = access;
        this.studio = studio;
        this.pages = pages;
        db.execute(
                """
                create table if not exists blog_comment_owner(
                    comment_id bigint primary key references blog_comment(id) on delete cascade,
                    owner_id bigint references auth_user(id) on delete set null,
                    withdrawn boolean not null default false)
                """);
        db.execute(
                "create index if not exists blog_comment_owner_user on blog_comment_owner(owner_id)");
    }

    /**
     * 评论中的账号署名使用登录名，并兼容旧后台账号的长度。
     *
     * @param username 已登录账号的用户名
     * @return 满足评论字段长度的用户名
     */
    static String displayName(String username) {
        return username.substring(
                0,
                username.offsetByCodePoints(
                        0, Math.min(MAX_NAME, username.codePointCount(0, username.length()))));
    }

    /**
     * 将刚提交的评论与登录账号绑定。
     *
     * @param id 已持久化评论主键
     * @param owner 登录账号主键
     */
    void remember(long id, long owner) {
        if (owner > 0) {
            db.execute(
                    """
                    insert into blog_comment_owner(comment_id,owner_id) select ?,id from auth_user
                    where id=? and is_active=true
                    """,
                    id,
                    owner);
        }
    }

    /**
     * 已审核的顶级评论可以接受第二层回复。
     *
     * @param post 评论所属文章主键
     * @param parent 候选父评论主键
     * @param lock 是否在提交事务中保护父评论行
     * @return 传入的楼层仍可回复时为 true
     */
    boolean canUseParent(long post, long parent, boolean lock) {
        return db.optional(
                        """
                select c.id from blog_comment c left join blog_comment_owner o on c.id=o.comment_id
                where c.id=? and c.post_id=? and c.status='approved' and c.parent_id is null
                    and coalesce(o.withdrawn,false)=false
                """
                                + (lock && db.postgres() ? " for update of c" : ""),
                        parent,
                        post)
                != null;
    }

    /**
     * 读取评论楼层及当前读者的删除标识。
     *
     * @param post 文章主键
     * @param owner 当前读者，访客或只读时为 0
     * @return 已通过审核的评论，包括为回复保留的已撤回楼层
     */
    List<Map<String, Object>> published(long post, long owner) {
        return db.rows(
                """
                select c.id,c.parent_id,c.name,c.body,c.created,
                    coalesce(o.withdrawn,false) withdrawn, coalesce(o.owner_id=? and o.withdrawn=false,false) mine
                from blog_comment c left join blog_comment_owner o on c.id=o.comment_id
                where c.post_id=? and c.status='approved' and
                    (c.parent_id is null or exists (select p.id from blog_comment p
                        where p.id=c.parent_id and p.status='approved'))
                order by c.created,c.id
                """,
                owner,
                post);
    }

    /**
     * 仅向登录账号本人显示未公开的评论。
     *
     * @param post 文章主键
     * @param owner 当前读者，访客或只读时为 0
     * @return 当前账号未公开且尚可删除的评论
     */
    List<Map<String, Object>> mine(long post, long owner) {
        if (owner <= 0) {
            return List.of();
        }
        return db.rows(
                """
                select c.id,c.body,c.created from blog_comment_owner o join blog_comment c on c.id=o.comment_id
                where c.post_id=? and o.owner_id=? and o.withdrawn=false and
                    (c.status!='approved' or (c.parent_id is not null and not exists (
                        select p.id from blog_comment p where p.id=c.parent_id and p.status='approved')))
                order by created desc,id desc limit 50
                """,
                post,
                owner);
    }

    /**
     * 删除本人评论；楼层仍有回复时清除作者和正文，保留回复引用。
     *
     * @param post 当前页面文章主键
     * @param comment 需删除的评论主键
     * @param owner 当前登录读者主键
     * @return 当前读者确为所有者且已删除时为 true
     */
    boolean withdraw(long post, long comment, long owner) {
        return db.transaction(
                () -> {
                    int matching =
                            db.execute(
                                    """
                    update blog_comment_owner set owner_id=null,withdrawn=true
                    where owner_id=? and comment_id=? and withdrawn=false
                        and exists (select id from blog_comment where id=? and post_id=?)
                    """,
                                    owner,
                                    comment,
                                    comment,
                                    post);
                    if (matching != 1) {
                        return false;
                    }
                    anonymizeOrDelete(comment);
                    return true;
                });
    }

    /**
     * 注销时删除待审评论，并匿名化仍被公开回复引用的楼层。
     *
     * @param owner 已注销账号主键
     */
    void withdrawOwner(long owner) {
        db.transaction(
                () -> {
                    var ids =
                            db.rows(
                                    "select o.comment_id from blog_comment_owner o join blog_comment c"
                                            + " on c.id=o.comment_id where o.owner_id=? and o.withdrawn=false"
                                            + " order by case when c.parent_id is null then 1 else 0 end,c.id",
                                    owner)
                                    .stream()
                                    .map(row -> number(row.get("comment_id")))
                                    .toList();
                    for (long id : ids) {
                        int changed =
                                db.execute(
                                        "update blog_comment_owner set owner_id=null,withdrawn=true where owner_id=? and comment_id=? and withdrawn=false",
                                        owner,
                                        id);
                        if (changed == 1) {
                            anonymizeOrDelete(id);
                        }
                    }
                    return null;
                });
    }

    /**
     * 仅在仍有已公开回复时保留匿名楼层。
     *
     * @param comment 需要清理的评论主键
     */
    private void anonymizeOrDelete(long comment) {
        boolean publicReplies =
                db.optional(
                                "select id from blog_comment where parent_id=? and status='approved' limit 1",
                                comment)
                        != null;
        if (publicReplies) {
            db.execute(
                    "update blog_comment set name='已删除',email='',body='' where id=?",
                    comment);
            db.execute(
                    "delete from blog_comment_owner where comment_id in (select id from blog_comment where parent_id=? and status<>'approved')",
                    comment);
            db.execute(
                    "delete from blog_comment where parent_id=? and status<>'approved'",
                    comment);
        } else {
            db.execute(
                    "delete from blog_comment_owner where comment_id in (select id from blog_comment where parent_id=?)",
                    comment);
            db.execute("delete from blog_comment where parent_id=?", comment);
            db.execute("delete from blog_comment_owner where comment_id=?", comment);
            db.execute("delete from blog_comment where id=?", comment);
        }
    }

    /**
     * 在同一事务内维护父评论和回复的公开状态约束。
     *
     * @param id 需要审核的评论编号
     * @param status 目标审核状态
     * @return 存在目标评论且状态已更新时为真
     */
    boolean moderate(long id, String status) {
        if (!Set.of("pending", "approved", "rejected").contains(status)) {
            return false;
        }
        return db.transaction(
                () -> {
                    var row = db.optional("select id,parent_id from blog_comment where id=?", id);
                    if (row == null) {
                        return false;
                    }
                    Object parent = row.get("parent_id");
                    if (parent != null
                            && "approved".equals(status)
                            && db.optional(
                                            "select id from blog_comment where id=? and status='approved'",
                                            parent)
                                    == null) {
                        throw new IllegalArgumentException("请先通过父评论，再通过这条回复。");
                    }
                    db.execute("update blog_comment set status=? where id=?", status, id);
                    if (parent == null && !"approved".equals(status)) {
                        db.execute(
                                "update blog_comment set status='rejected' where parent_id=? and status='approved'",
                                id);
                    }
                    return true;
                });
    }

    /**
     * 判断后台评论详情是否可提供回复操作。
     *
     * @param account 当前后台操作人员
     * @param id 正在查看的评论主键
     * @return 权限与楼层状态均满足时返回目标评论
     */
    Map<String, Object> replyTarget(SessionGate.Account account, long id) {
        if (!account.can("add_comment") || !account.view("comment")) {
            return null;
        }
        return db.optional(
                """
                select c.id,c.post_id,c.name,c.body,p.title from blog_comment c join blog_post p on c.post_id=p.id
                left join blog_comment_owner o on c.id=o.comment_id
                where c.id=? and c.parent_id is null and c.status='approved' and p.allow_comments=true
                    and coalesce(o.withdrawn,false)=false and
                """
                        + " p."
                        + PUBLIC,
                id,
                Instant.now());
    }

    /**
     * 允许具备权限的后台人员用当前账号回复已审核的顶级评论。
     *
     * @param request 后台表单请求
     * @param id 被回复评论主键
     * @return 回复表单、拒绝页或添加成功跳转
     */
    @RequestMapping(
            path = "/admin/blog/comment/{id}/reply/",
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> reply(HttpServletRequest request, @PathVariable long id) {
        var actor = access.user(request);
        if (!actor.can("add_comment") || !actor.view("comment")) {
            return forbidden();
        }
        var target = replyTarget(actor, id);
        if (target == null) {
            return pages.missing(request);
        }
        String body = string(request.getParameter("body")).strip();
        String error = "";
        if ("POST".equals(request.getMethod())) {
            if (body.isEmpty() || body.codePointCount(0, body.length()) > MAX_BODY) {
                error = "请输入 1～1500 字的回复。";
            } else if (publishReply(number(target.get("post_id")), id, actor, body)) {
                Studio.flash(request, "success", "回复已发布。");
                return redirect("/admin/blog/comment/" + id + "/change/");
            } else {
                error = "评论状态已变更，请刷新页面。";
            }
        }
        return studio.view(
                request,
                "comment_reply",
                map(
                        "title",
                        "回复评论",
                        "comment_parent",
                        target,
                        "reply_body",
                        body,
                        "reply_error",
                        error,
                        "crumb_model",
                        "评论审核",
                        "crumb_url",
                        "/admin/blog/comment/"));
    }

    /**
     * 在同一个事务中检查文章及父评论，再以已审核状态发布后台回复。
     *
     * @param post 文章主键
     * @param parent 顶级评论主键
     * @param actor 发布回复的工作人员
     * @param body 已校验的回复内容
     * @return 仍可回复且成功发布时为 true
     */
    private boolean publishReply(long post, long parent, SessionGate.Account actor, String body) {
        return db.transaction(
                () -> {
                    if (!lockArticle(post) || !canUseParent(post, parent, true)) {
                        return false;
                    }
                    long id =
                            db.insert(
                                    "blog_comment",
                                    map(
                                            "name",
                                            displayName(actor.name()),
                                            "body",
                                            body,
                                            "email",
                                            "",
                                            "status",
                                            "approved",
                                            "created",
                                            Instant.now(),
                                            "post_id",
                                            post,
                                            "parent_id",
                                            parent));
                    remember(id, actor.id());
                    return true;
                });
    }

    /**
     * 在新增评论事务中锁定仍然开放评论的公开文章。
     *
     * @param post 文章主键
     * @return 文章当前允许提交评论时为 true
     */
    boolean lockArticle(long post) {
        return db.optional(
                        "select id from blog_post where id=? and allow_comments=true and "
                                + PUBLIC
                                + (db.postgres() ? " for no key update" : ""),
                        post,
                        Instant.now())
                != null;
    }
}
