package cn.alexb.blog;

import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.Database.number;
import static cn.alexb.blog.Database.string;
import static cn.alexb.blog.ReaderPages.redirect;
import static cn.alexb.blog.Studio.forbidden;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;

import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * 管理限时、可撤销的已保存文章预览，使用摘要识别分享凭证。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
class SharedPostPreview {
    /** 预览凭证使用独立的随机来源。 */
    private static final SecureRandom RANDOM = new SecureRandom();

    /** 页面中允许选择的预览时长，单位为秒。 */
    private static final Set<Long> DURATIONS = Set.of(900L, 3_600L, 86_400L);

    /** 保存预览快照、过期时间和访问凭证摘要。 */
    private final Database db;

    /** 提供与当前文章编辑相同的后台操作权限。 */
    private final SessionGate access;

    /** 读取分享创建时刻保存的文章。 */
    private final BlogContent content;

    /** 用同一阅读布局渲染预览。 */
    private final ReaderPages reader;

    /** 生成后台管理页和预览错误页。 */
    private final Studio studio;

    /** 生成访问失败时的公开页面。 */
    private final Pages pages;

    /** 站点设置中已确认的对外访问地址。 */
    private final PublicAddress address;

    /**
     * 准备预览分享表及相关服务。
     *
     * @param db 应用数据库
     * @param access 后台访问、表单校验与会话服务
     * @param content 文章查询与页面模型服务
     * @param reader 文章预览的统一响应入口
     * @param studio 后台页面服务
     * @param pages 公开页面服务
     * @param address 分享地址服务
     */
    SharedPostPreview(
            Database db,
            SessionGate access,
            BlogContent content,
            ReaderPages reader,
            Studio studio,
            Pages pages,
            PublicAddress address) {
        this.db = db;
        this.access = access;
        this.content = content;
        this.reader = reader;
        this.studio = studio;
        this.pages = pages;
        this.address = address;
        db.execute(
                """
                create table if not exists blog_post_preview (
                  id varchar(36) primary key, digest varchar(64) unique not null,
                  post_id bigint not null references blog_post(id) on delete cascade,
                  owner_id bigint not null references auth_user(id) on delete cascade,
                  expires bigint not null, snapshot text not null)
                """);
        db.execute(
                "create index if not exists blog_post_preview_expiry on blog_post_preview(expires)");
    }

    /**
     * 在已有文章编辑权限下生成或撤销指定文章的预览。
     *
     * @param req 后台管理请求
     * @param id 被分享的文章主键
     * @return 管理页及刚生成的链接，或相应访问错误
     */
    @RequestMapping(
            path = "/admin/blog/post/{id}/share-preview/",
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> manage(HttpServletRequest req, @PathVariable long id) {
        var actor = access.user(req);
        if (!actor.can("change_post")) {
            return forbidden();
        }
        var post = content.post(id);
        if (post == null || "trash".equals(post.get("status"))) {
            return pages.missing(req);
        }
        long now = Instant.now().getEpochSecond();
        String url = "";
        String feedback = "";
        if (req.getMethod().equals("POST")) {
            String revoke = string(req.getParameter("revoke"));
            if (!revoke.isEmpty()) {
                db.execute("delete from blog_post_preview where post_id=? and id=?", id, revoke);
                return redirect("/admin/blog/post/" + id + "/share-preview/");
            }
            long duration = number(req.getParameter("duration"));
            if (DURATIONS.contains(duration)) {
                url = create(req, id, actor.id(), now, duration, post);
            } else {
                feedback = "请选择预览有效期。";
            }
        }
        List<Map<String, Object>> active =
                db.rows(
                        "select id,expires from blog_post_preview where post_id=? and expires>? order by expires desc",
                        id,
                        now);
        active.forEach(
                entry ->
                        entry.put(
                                "expires_at",
                                Instant.ofEpochSecond(number(entry.get("expires"))).toString()));
        var response =
                studio.view(
                        req,
                        "shared_preview",
                        map(
                                "title",
                                "分享限时预览",
                                "article_title",
                                post.get("title"),
                                "article_id",
                                id,
                                "preview_links",
                                active,
                                "preview_url",
                                url,
                                "feedback",
                                feedback,
                                "crumb_model",
                                "文章与笔记",
                                "crumb_url",
                                "/admin/blog/post/"));
        return noStore(response, "same-origin");
    }

    /**
     * 创建限时快照，原始凭证只返回给创建页面。
     *
     * @param req 当前页面请求，用于生成对外访问地址
     * @param postId 文章主键
     * @param owner 创建账号主键
     * @param now 当前时间戳，单位为秒
     * @param duration 有效时长，单位为秒
     * @param post 用于阅读页的已保存文章快照
     * @return 通过浏览器片段承载凭证的分享地址
     */
    private String create(
            HttpServletRequest req,
            long postId,
            long owner,
            long now,
            long duration,
            Map<String, Object> post) {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        db.transaction(
                () -> {
                    db.execute("delete from blog_post_preview where expires<=?", now);
                    db.execute(
                            """
                    insert into blog_post_preview(id,digest,post_id,owner_id,expires,snapshot)
                    values(?,?,?,?,?,?)
                    """,
                            UUID.randomUUID().toString(),
                            AccountDevices.digest(token),
                            postId,
                            owner,
                            now + duration,
                            db.json(post));
                    return null;
                });
        return address.origin(req) + "/preview/post/#" + token;
    }

    /**
     * 提供凭证接收入口。浏览器从片段读取凭证，经请求体传给站点。
     *
     * @param req 访问分享页面的请求
     * @return 只加载本站凭证处理脚本的私有落地页
     */
    @GetMapping("/preview/post/")
    ResponseEntity<String> landing(HttpServletRequest req) {
        String html =
                """
                <!doctype html><html lang="zh-CN"><meta charset="utf-8">
                <meta name="viewport" content="width=device-width,initial-scale=1">
                <title>文章限时预览</title>
                <link rel="icon" href="/static/blog/yunqi/favicon.png">
                <script src="/static/blog/theme.js"></script>
                <link rel="stylesheet" href="/static/blog/palette.css">
                <link rel="stylesheet" href="/static/blog/pwa/reader.css">
                <script src="/static/blog/post-preview.js" defer></script>
                <main class="offline-sheet"><nav><a href="/">回首页</a></nav>
                <header><h1>文章限时预览</h1></header><p id="preview-status" role="status">正在打开文章预览…</p>
                <noscript>请启用 JavaScript 后重新打开分享链接。</noscript>
                <form id="preview-unlock" action="/account/preview/post/" hidden>
                <input type="hidden" name="csrfmiddlewaretoken" value="%s">
                <input type="hidden" name="token"></form></main></html>
                """
                        .formatted(Pages.escape(access.csrf(req)));
        return noStore(
                ResponseEntity.ok()
                        .contentType(MediaType.TEXT_HTML)
                        .header(
                                "Content-Security-Policy",
                                "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; script-src 'self';"
                                        + " connect-src 'self'; base-uri 'none'; frame-ancestors 'none'")
                        .body(html),
                "no-referrer");
    }

    /**
     * 核对请求体中的凭证，并在当前浏览器会话内建立临时访问授权。
     *
     * @param req 包含原始凭证的 POST 请求
     * @return 只能由当前会话使用的阅读地址或不可用状态
     */
    @PostMapping("/account/preview/post/")
    ResponseEntity<String> unlock(HttpServletRequest req) {
        String token = string(req.getParameter("token"));
        if (!token.matches("[A-Za-z0-9_-]{43}")) {
            return noStore(ResponseEntity.notFound().build(), "no-referrer");
        }
        String digest = AccountDevices.digest(token);
        if (preview(digest) == null) {
            return noStore(ResponseEntity.notFound().build(), "no-referrer");
        }
        String grant = UUID.randomUUID().toString();
        req.getSession(true).setAttribute("alexb.preview." + grant, digest);
        return noStore(
                ResponseEntity.ok()
                        .contentType(MediaType.TEXT_PLAIN)
                        .body("/preview/post/view/" + grant + "/"),
                "no-referrer");
    }

    /**
     * 在有效、未撤销且文章仍可预览时显示保存的快照。
     *
     * @param req 带临时访问会话的阅读请求
     * @param grant 当前会话中用于定位预览的随机标识
     * @return 与普通阅读共用布局的预览页或不可用错误
     */
    @GetMapping("/preview/post/view/{grant:[a-f0-9-]{36}}/")
    ResponseEntity<String> view(HttpServletRequest req, @PathVariable String grant) {
        var session = req.getSession(false);
        String digest =
                session == null ? "" : string(session.getAttribute("alexb.preview." + grant));
        var entry = digest.isEmpty() ? null : preview(digest);
        if (entry == null) {
            if (session != null) {
                session.removeAttribute("alexb.preview." + grant);
            }
            return noStore(pages.missing(req), "no-referrer");
        }
        return noStore(
                reader.article(req, db.jsonMap(entry.get("snapshot")), true, Map.of(), 200),
                "no-referrer");
    }

    /**
     * 检查分享是否到期、被撤销、文章被移除或发布者已失去工作人员身份。
     *
     * @param digest 分享凭证摘要
     * @return 当前有效的快照或 null
     */
    private Map<String, Object> preview(String digest) {
        return db.optional(
                """
                select link.snapshot from blog_post_preview link
                join blog_post post on post.id=link.post_id
                join auth_user owner on owner.id=link.owner_id
                where link.digest=? and link.expires>? and post.status<>'trash'
                  and owner.is_active=true and owner.is_staff=true and (
                    owner.is_superuser=true or exists (
                      select 1 from auth_user_user_permissions up
                      join auth_permission p on p.id=up.permission_id
                      join django_content_type c on c.id=p.content_type_id
                      where up.user_id=owner.id and c.app_label='blog' and c.model='post'
                        and p.codename='change_post') or exists (
                      select 1 from auth_user_groups ug
                      join auth_group_permissions gp on gp.group_id=ug.group_id
                      join auth_permission p on p.id=gp.permission_id
                      join django_content_type c on c.id=p.content_type_id
                      where ug.user_id=owner.id and c.app_label='blog' and c.model='post'
                        and p.codename='change_post'))
                """,
                digest,
                Instant.now().getEpochSecond());
    }

    /**
     * 对预览地址、个人链接及错误页应用一致的缓存和外链保护。
     *
     * @param response 尚未提交给浏览器的页面响应
     * @param referrer 当前页面可用的来源策略
     * @return 用于本次请求的私有响应
     */
    private ResponseEntity<String> noStore(ResponseEntity<String> response, String referrer) {
        var headers = new HttpHeaders();
        headers.putAll(response.getHeaders());
        headers.set("Cache-Control", "private, no-store");
        headers.set("X-Robots-Tag", "noindex, nofollow");
        headers.set("Referrer-Policy", referrer);
        return ResponseEntity.status(response.getStatusCode())
                .headers(headers)
                .body(response.getBody());
    }
}
