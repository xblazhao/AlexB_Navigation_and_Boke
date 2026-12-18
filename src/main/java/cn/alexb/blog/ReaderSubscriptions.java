package cn.alexb.blog;

import static cn.alexb.blog.Database.flag;
import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.Database.string;
import static cn.alexb.blog.ReaderPages.redirect;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 向当前账号展示已审核的回复和已公开的新文章，并管理经验证邮箱的订阅。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
class ReaderSubscriptions {
    /** 用户中心链接到的站内通知地址。 */
    static final String PATH = "/account/subscriptions/";

    /** 文章及回复须通过同一公开状态判断。 */
    static final String PUBLIC_POST = "p.status in ('published','scheduled') and p.publish_at<=?";

    /** 限制首屏显示的新文章及评论回复条数。 */
    private static final int INBOX_LIMIT = 30;

    /** 管理通知偏好与邮箱订阅。 */
    private final Database db;

    /** 会话决定所属账号。 */
    private final SessionGate access;

    /** 渲染账户前台视图。 */
    private final Pages pages;

    /** 邮件地址与中转配置。 */
    private final AccountMail mail;

    /** 是否启用站内通知。 */
    private final boolean inboxEnabled;

    /** 是否允许部署后的定时任务投递邮件。 */
    private final boolean deliveryEnabled;

    /**
     * 站内通知与外部邮件订阅使用不同的持久化记录。
     *
     * @param db 应用数据库
     * @param access 前后台共用的登录检查
     * @param pages 应用页面渲染器
     * @param settings 部署配置
     * @param mail 邮箱配置
     */
    ReaderSubscriptions(
            Database db, SessionGate access, Pages pages, BlogSettings settings, AccountMail mail) {
        this.db = db;
        this.access = access;
        this.pages = pages;
        this.mail = mail;
        this.inboxEnabled = !"0".equals(settings.get("BLOG_INBOX_ENABLED", "1"));
        this.deliveryEnabled = "1".equals(settings.get("BLOG_NEWSLETTER_DELIVERY", "0"));
        db.execute(
                """
                create table if not exists blog_inbox_preferences (
                    owner_id bigint primary key references auth_user(id) on delete cascade,
                    replies boolean not null, articles boolean not null, article_since varchar(32) not null)
                """);
        db.execute(
                """
                create table if not exists blog_newsletter_subscription (
                    owner_id bigint primary key references auth_user(id) on delete cascade,
                    address varchar(254) not null, subscribed_at timestamp not null,
                    opt_out_key varchar(36) not null unique)
                """);
        db.execute(
                """
                create table if not exists blog_newsletter_outbox (
                    owner_id bigint not null references blog_newsletter_subscription(owner_id) on delete cascade,
                    post_id bigint not null references blog_post(id) on delete cascade, attempts integer not null,
                    available_at bigint not null, sent boolean not null, primary key(owner_id,post_id))
                """);
        db.execute(
                "create index if not exists blog_newsletter_pending on blog_newsletter_outbox(sent,available_at)");
    }

    /**
     * 展示当前账号的通知与订阅设置。
     *
     * @param request 当前浏览器
     * @return 独立账号页面
     */
    @GetMapping(PATH)
    ResponseEntity<String> view(HttpServletRequest request) {
        return view(request, 200, "");
    }

    /**
     * 保存当前账号的站内通知以及自愿订阅设置。
     *
     * @param request 当前浏览器
     * @return 更新状态或提交错误
     */
    @PostMapping(PATH)
    ResponseEntity<String> save(HttpServletRequest request) {
        long owner = access.user(request).id();
        if (owner == 0) {
            return view(request, 401, "请先登录。");
        }
        boolean replies = request.getParameter("replies") != null;
        boolean articles = request.getParameter("articles") != null;
        boolean newsletter = request.getParameter("newsletter") != null;
        boolean saved =
                db.transaction(
                        () -> {
                            if (newsletter) {
                                var contact =
                                        db.optional(
                                                """
                        select v.address from blog_verified_contact v join auth_user u on u.id=v.owner_id
                        where v.owner_id=? and u.is_active=true and lower(u.email)=v.address
                        """
                                                        + (db.postgres() ? " for update of u" : ""),
                                                owner);
                                if (contact == null) {
                                    return false;
                                }
                                db.execute(
                                        """
                        insert into blog_newsletter_subscription(owner_id,address,subscribed_at,opt_out_key)
                        values(?,?,?,?) on conflict(owner_id) do update set
                        address=excluded.address,subscribed_at=excluded.subscribed_at,opt_out_key=excluded.opt_out_key
                        where blog_newsletter_subscription.address<>excluded.address
                        """,
                                        owner,
                                        contact.get("address"),
                                        Instant.now(),
                                        UUID.randomUUID().toString());
                            } else {
                                db.execute(
                                        "delete from blog_newsletter_subscription where owner_id=?",
                                        owner);
                            }
                            if (inboxEnabled) {
                                db.execute(
                                        """
                        insert into blog_inbox_preferences(owner_id,replies,articles,article_since)
                        values(?,?,?,?) on conflict(owner_id) do update set
                        replies=excluded.replies,articles=excluded.articles,
                        article_since=case when blog_inbox_preferences.articles=true then
                            blog_inbox_preferences.article_since else excluded.article_since end
                        """,
                                        owner,
                                        replies,
                                        articles,
                                        Instant.now());
                            }
                            return true;
                        });
        return saved ? redirect(PATH + "?saved=1") : view(request, 400, "请先在用户中心验证邮箱。");
    }

    /**
     * 展示退订确认，邮件扫描器访问链接时不改动订阅状态。
     *
     * @param request 当前请求
     * @param key 随邮件发送的随机退订凭据
     * @return 退订确认或链接无效提示
     */
    @GetMapping(PATH + "unsubscribe/")
    ResponseEntity<String> unsubscribeForm(
            HttpServletRequest request, @RequestParam(defaultValue = "") String key) {
        boolean valid =
                key.matches("[a-f0-9-]{36}")
                        && db.optional(
                                        """
                select owner_id from blog_newsletter_subscription where opt_out_key=?
                """,
                                        key)
                                != null;
        return unsubscribeView(request, valid ? key : "", !valid);
    }

    /**
     * 持有退订凭据即可取消后续新文章邮件，无需登录。
     *
     * @param request 当前请求
     * @param key 随邮件发送的随机退订凭据
     * @return 退订状态页面
     */
    @PostMapping(PATH + "unsubscribe/")
    ResponseEntity<String> unsubscribe(HttpServletRequest request, @RequestParam String key) {
        if (key.matches("[a-f0-9-]{36}")) {
            db.execute("delete from blog_newsletter_subscription where opt_out_key=?", key);
        }
        return unsubscribeView(request, "", true);
    }

    /**
     * 生成退订页面，隐藏认证人与邮件地址。
     *
     * @param request 当前浏览器请求
     * @param key 有效的退订凭据，展示结果时为空
     * @param done 是否显示退订结果
     * @return 可直接访问的退订页面
     */
    private ResponseEntity<String> unsubscribeView(
            HttpServletRequest request, String key, boolean done) {
        return pages.page(
                request,
                "blog-account-subscriptions",
                map(
                        "title",
                        "退订新文章邮件",
                        "noindex",
                        true,
                        "unsubscribeMode",
                        true,
                        "optOutKey",
                        key,
                        "done",
                        done),
                200,
                Map.of("Referrer-Policy", "same-origin"));
    }

    /**
     * 仅向现行账号读取通知和邮件订阅。
     *
     * @param request 当前请求
     * @param status 响应状态码
     * @param error 可选的表单错误
     * @return 当前账号的通知页面
     */
    private ResponseEntity<String> view(HttpServletRequest request, int status, String error) {
        long owner = access.user(request).id();
        var model =
                map(
                        "title",
                        "订阅与通知",
                        "noindex",
                        true,
                        "unsubscribeMode",
                        false,
                        "ready",
                        owner > 0,
                        "inboxEnabled",
                        inboxEnabled,
                        "mailReady",
                        deliveryEnabled && mail.enabled(),
                        "saved",
                        request.getParameter("saved") != null,
                        "error",
                        error);
        if (owner > 0) {
            var settings =
                    db.optional("select * from blog_inbox_preferences where owner_id=?", owner);
            boolean replies = settings == null || flag(settings.get("replies"));
            boolean articles = settings != null && flag(settings.get("articles"));
            boolean verified =
                    db.optional(
                                    """
                    select v.address from blog_verified_contact v join auth_user u on u.id=v.owner_id
                    where v.owner_id=? and lower(u.email)=v.address
                    """,
                                    owner)
                            != null;
            boolean subscribed =
                    verified
                            && db.optional(
                                            """
                    select s.owner_id from blog_newsletter_subscription s join blog_verified_contact v
                    on s.owner_id=v.owner_id and s.address=v.address where s.owner_id=?
                    """,
                                            owner)
                                    != null;
            model.putAll(
                    map(
                            "repliesEnabled",
                            replies,
                            "articlesEnabled",
                            articles,
                            "emailVerified",
                            verified,
                            "newsletterEnabled",
                            subscribed,
                            "replyItems",
                            inboxEnabled && replies ? replies(owner) : List.of(),
                            "articleItems",
                            inboxEnabled && articles
                                    ? articles(string(settings.get("article_since")))
                                    : List.of()));
        }
        return pages.page(request, "blog-account-subscriptions", model, status, Map.of());
    }

    /**
     * 查询自己楼层上后来通过审核的回复。
     *
     * @param owner 当前读者的账号主键
     * @return 仍可以在文章正文公开访问的回复
     */
    private List<Map<String, Object>> replies(long owner) {
        var rows =
                db.rows(
                        """
                select c.id,p.title,p.slug,c.created,c.name from blog_comment_owner own
                join blog_comment parent on parent.id=own.comment_id and parent.status='approved'
                join blog_comment c on c.parent_id=parent.id and c.status='approved'
                join blog_post p on p.id=parent.post_id and p.id=c.post_id
                left join blog_comment_owner author on author.comment_id=c.id
                where own.owner_id=? and own.withdrawn=false
                    and coalesce(author.owner_id,0)<>? and coalesce(author.withdrawn,false)=false and
                """
                                + PUBLIC_POST
                                + " order by c.created desc,c.id desc limit ?",
                        owner,
                        owner,
                        Instant.now(),
                        INBOX_LIMIT);
        for (var row : rows) {
            row.put(
                    "path",
                    "/post/" + BlogContent.path(row.get("slug")) + "/#comment-" + row.get("id"));
        }
        return rows;
    }

    /**
     * 查找启用订阅之后公开发布的文章。
     *
     * @param since 当前账号启用站内新文章提醒的时间
     * @return 最新一批仍公开的文章
     */
    private List<Map<String, Object>> articles(String since) {
        var rows =
                db.rows(
                        """
                select p.id,p.title,p.slug,p.publish_at from blog_post p
                where p.kind='article' and p.publish_at>=? and
                """
                                + PUBLIC_POST
                                + " order by p.publish_at desc,p.id desc limit ?",
                        since,
                        Instant.now(),
                        INBOX_LIMIT);
        for (var row : rows) {
            row.put("path", "/post/" + BlogContent.path(row.get("slug")) + "/");
        }
        return rows;
    }
}
