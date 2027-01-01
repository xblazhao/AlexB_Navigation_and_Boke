package cn.alexb.blog.view;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.LoginGuard;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.service.SitePresentation;
import cn.alexb.blog.web.ArticleShare;
import cn.alexb.blog.web.ReaderSync;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.*;
import org.springframework.stereotype.Component;
import org.springframework.web.util.HtmlUtils;

import java.time.Instant;
import java.util.*;

/**
 * 为前台和后台生成统一的 JSON 页面模型。
 *
 * <p>前端根据 view 和 shell 选择本地组件，响应仅包含当前用户可见的字段。
 *
 * <p>创建日期 2026-12-10。
 *
 * @author Codex
 * @since 1.0.0
 */
@Component
public class Pages {
    /** 读取公开文章路径、电子书目录和账号进度，并将页面模型编码为 JSON。 */
    private final Database db;

    /** 读取文章和站点设置并转换页面数据的业务对象。 */
    private final BlogContent content;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 验证会话、CSRF 与工作人员权限的过滤器。 */
    private final SessionGate access;

    /** 公开页面仅为已登录的当前用户读取跨设备进度。 */
    private final ReaderSync readerSync;

    /** 公开页面的规范链接和分享卡片使用同一根地址。 */
    private final PublicAddress publicAddress;

    /** 页面使用布尔值和模式说明指导用户填写登录和注册表单。 */
    private final LoginGuard loginGuard;

    /** 管理员配置的默认 SEO 和公开公告。 */
    private final SitePresentation presentation;

    /**
     * 协调公共模板、文章上下文和用户阅读状态，供前台与写作后台生成数据。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param content 统一装配文章、栏目和站点展示数据的服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param access 当前账号和后台访问权限的查询入口
     * @param readerSync 将当前账号的阅读记录提供给前端的服务
     * @param publicAddress 生成对外链接时使用的站点地址服务
     * @param loginGuard 登录和注册策略
     * @param presentation 默认元数据和公告
     */
    Pages(
            Database db,
            BlogContent content,
            BlogSettings settings,
            SessionGate access,
            ReaderSync readerSync,
            PublicAddress publicAddress,
            LoginGuard loginGuard,
            SitePresentation presentation) {
        this.publicAddress = publicAddress;
        this.loginGuard = loginGuard;
        this.presentation = presentation;
        this.readerSync = readerSync;
        this.db = db;
        this.content = content;
        this.settings = settings;
        this.access = access;
    }

    /**
     * 用默认成功状态和公共响应头渲染页面。
     *
     * @param req 本次页面或接口请求
     * @param view 布局内需要渲染的页面模板名
     * @param context 该页面独有的模板数据
     * @return HTTP 200 的页面 JSON
     */
    public ResponseEntity<String> page(HttpServletRequest req, String view, Map<String, Object> context) {
        return page(req, view, context, 200, Map.of());
    }

    /**
     * 为站点和请求组装页面模型、SEO 信息和缓存头。
     *
     * @param req 本次页面或接口请求
     * @param view 布局内需要渲染的页面模板名
     * @param context 该页面独有的模板数据
     * @param status 最终的 HTTP 状态码
     * @param headers 该页面要求附加的响应头
     * @return 携带原始 HTTP 状态和响应头的 JSON 模型
     */
    public ResponseEntity<String> page(
            HttpServletRequest req,
            String view,
            Map<String, Object> context,
            int status,
            Map<String, String> headers) {
        // 例如 blog-list 对应 views/blog-list.vue。名称以 admin- 开头的页面共用后台外壳和缓存规则。
        boolean admin = view.startsWith("admin-");
        var site = content.site();
        var display = admin ? Map.<String, Object>of() : presentation.read();
        var title = string(context.get("title"));
        var siteName = string(site.get("name"));
        var entry = context.get("post") instanceof Map<?, ?> data ? data : Map.of();
        var description = string(context.get("description"));
        if (description.isBlank() && !admin) {
            description = string(display.get("description"));
        }
        if (description.isBlank()) {
            description = string(site.get("description"));
        }
        Map<String, Object> query = new LinkedHashMap<>();
        if ("GET".equals(req.getMethod())) {
            req.getParameterMap()
                    .forEach(
                            (key, values) ->
                                    query.put(
                                            key,
                                            values.length == 0 ? "" : values[values.length - 1]));
        }
        var routeName = string(context.get("route_name"));
        var user = access.user(req);
        boolean guestView = access.guestView(req);
        var ctx =
                map(
                        "site",
                        site,
                        "zone",
                        settings.zone().getId(),
                        "view",
                        view,
                        "shell",
                        admin ? "admin-shell" : "blog-base",
                        "csrf",
                        access.csrf(req),
                        "request",
                        map(
                                "path",
                                req.getRequestURI(),
                                "GET",
                                query,
                                "resolver_match",
                                map("url_name", routeName),
                                "user",
                                map("pk", user.id())),
                        "has_permission",
                        user.staff(),
                        "signed_in",
                        user.id() > 0 && !guestView,
                        "registration_mode",
                        loginGuard.registration(),
                        "staff_totp_available",
                        loginGuard.usesTotp(),
                        "popup",
                        admin && req.getParameter("_popup") != null);
        if (admin) {
            ctx.put("user", map("get_username", user.name(), "has_usable_password", user.usable()));
        }
        if (admin || view.equals("blog-home")) {
            ctx.put("perms", user.templatePermissions());
        }
        // 控制器传来的字段合并到页面顶层。列表模板直接读取 page，新增字段前应检查是否覆盖了上面的公共字段。
        ctx.putAll(context);
        if (!admin && !flag(ctx.get("preview"))) {
            ctx.put("public_notice", display.get("notice"));
        }
        if (user.id() > 0
                && !flag(ctx.get("preview"))
                && !guestView
                && Set.of("blog-home", "blog-post", "blog-reading_list")
                        .contains(view)) {
            ctx.put("reader_state", readerSync.records(user.id()));
        }
        if (Set.of("blog-home", "blog-library", "blog-reading_list").contains(view)) {
            long owner = guestView ? 0 : user.id();
            ctx.put("book_owner", Long.toString(owner));
            ctx.put("book_index", db.rows("EbookMapper.readerIndex", owner));
        }
        if (view.equals("blog-reading_list")) {
            var paths = new ArrayList<String>();
            Instant now = Instant.now();
            db.rows("PagesMapper.pageSelectPost", now)
                    .forEach(row -> paths.add("/post/" + BlogContent.path(row.get("slug")) + "/"));
            db.rows(
                            "PagesMapper.pageSelectPostslug",
                            now)
                    .forEach(row -> paths.add("/post/" + BlogContent.path(row.get("slug")) + "/"));
            ctx.put("public_post_paths", String.join("|", paths));
        }
        // 页面、标题和分享信息都来自同一请求快照，浏览器按 view 选择本地组件。
        String origin = publicAddress.origin(req);
        String article = "blog-post".equals(view) && !flag(ctx.get("preview"))
                ? string(entry.get("get_absolute_url")) : "";
        ctx.put("metadata", map(
                "title", SitePresentation.title(display, title, siteName),
                "socialTitle", title.isBlank() ? siteName : title,
                "description", description,
                "url", origin + (article.isEmpty() ? req.getRequestURI() : article),
                "type", article.isEmpty() ? "website" : "article",
                "image", origin + (article.isEmpty() ? ArticleShare.SITE_IMAGE : ArticleShare.path(article))));
        var builder =
                ResponseEntity.status(status)
                        .contentType(MediaType.APPLICATION_JSON);
        // 前端网关用此响应头识别页面模型。普通 JSON 接口和文件下载不带它，浏览器会直接收到原始响应。
        builder.header("X-Blog-View", view)
                .header("X-Content-Type-Options", "nosniff")
                .header("X-Frame-Options", "DENY")
                .header("Referrer-Policy", "strict-origin-when-cross-origin");
        if (admin) {
            builder.header("X-Robots-Tag", "noindex, nofollow")
                    .header(
                            "Cache-Control",
                            "max-age=0, no-cache, no-store, must-revalidate, private");
        }
        if (!admin && (user.id() > 0 || view.equals("blog-home"))) {
            builder.header("Cache-Control", "private, no-store");
        } else if (!admin) {
            // 访客返回页面时先检查当前模板和浏览器脚本的版本。
            builder.cacheControl(CacheControl.noCache());
        }
        headers.forEach(builder::header);
        return builder.body(db.json(ctx));
    }

    /**
     * 使用网站原有的页面外壳返回找不到内容状态。
     *
     * @param req 本次页面或接口请求
     * @return 保留站点导航的 HTTP 404 页面
     */
    public ResponseEntity<String> missing(HttpServletRequest req) {
        return page(
                req,
                "html-error",
                map("title", "找不到页面", "error", "这个地址可能已更改，或页面尚未公开。", "noindex", true),
                404,
                Map.of());
    }

    /**
     * 将任意字段值安全转义为可嵌入页面的文本。
     *
     * @param value 即将写入页面的字段值
     * @return 用 HTML 实体替换特殊字符后的文本
     */
    public static String escape(Object value) {
        return HtmlUtils.htmlEscape(string(value), "UTF-8");
    }
}
