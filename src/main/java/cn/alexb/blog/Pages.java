package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.core.io.ClassPathResource;
import org.springframework.http.*;
import org.springframework.stereotype.Component;
import org.springframework.util.DigestUtils;
import org.springframework.web.util.HtmlUtils;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 为前台和写作后台生成统一的 Vue 页面响应。
 *
 * <p>创建日期 2026-12-10。
 *
 * @author Codex
 * @since 1.0.0
 */
@Component
class Pages {
    /** 页头、弹窗和动效的脚本与样式使用同一缓存版本。 */
    private static final String MOTION_REVISION = "?v=20261218-ink";

    /** 阅读页的分享脚本版本，避免旧缓存缺失新按钮的行为。 */
    private static final String SITE_SCRIPT = "blog/site.js?v=20261227-links";

    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 读取文章和站点设置并转换页面数据的业务对象。 */
    private final BlogContent content;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 验证会话、CSRF 与工作人员权限的过滤器。 */
    private final SessionGate access;

    /** 运行 Vue 首屏或正文转换的渲染服务。 */
    private final VueRenderer renderer;

    /** 公开页面仅为已登录的当前用户读取跨设备进度。 */
    private final ReaderSync readerSync;

    /** 公开页面的规范链接和分享卡片使用同一根地址。 */
    private final PublicAddress publicAddress;

    /** 页面使用布尔值和模式说明指导用户填写登录和注册表单。 */
    private final LoginGuard loginGuard;

    /** 管理员配置的默认 SEO 和公开公告。 */
    private final SitePresentation presentation;

    /** 与当前服务端模板一同构建的浏览器脚本，通过内容摘要区分各次发布。 */
    private final String vuePagesScript;

    /** 按名称缓存的模板源码，用于首屏和水合。 */
    private final Map<String, String> templates = new ConcurrentHashMap<>();

    /**
     * 协调公共模板、文章上下文和用户阅读状态，供前台与写作后台生成页面。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param content 统一装配文章、栏目和站点展示数据的服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param access 当前账号和后台访问权限的查询入口
     * @param renderer 用于 Vue 首屏渲染的工作进程管理器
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
            VueRenderer renderer,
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
        this.renderer = renderer;
        var path = "blog/vue-pages.js";
        try (var input = new ClassPathResource("static/" + path).getInputStream()) {
            vuePagesScript = path + "?v=" + DigestUtils.md5DigestAsHex(input);
        } catch (IOException e) {
            throw new IllegalStateException("Cannot read browser bundle " + path, e);
        }
    }

    /**
     * 用默认成功状态和公共响应头渲染页面。
     *
     * @param req 本次页面或接口请求
     * @param view 布局内需要渲染的页面模板名
     * @param context 该页面独有的模板数据
     * @return HTTP 200 的完整 HTML 页面
     */
    ResponseEntity<String> page(HttpServletRequest req, String view, Map<String, Object> context) {
        return page(req, view, context, 200, Map.of());
    }

    /**
     * 为站点和请求组装 Vue 首屏、模板、SEO 信息和缓存头。
     *
     * @param req 本次页面或接口请求
     * @param view 布局内需要渲染的页面模板名
     * @param context 该页面独有的模板数据
     * @param status 最终的 HTTP 状态码
     * @param headers 该页面要求附加的响应头
     * @return 包含首屏 HTML、浏览器初始化数据和指定响应头的页面
     */
    ResponseEntity<String> page(
            HttpServletRequest req,
            String view,
            Map<String, Object> context,
            int status,
            Map<String, String> headers) {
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
        if (view.equals("blog-reading_list")) {
            var paths = new ArrayList<String>();
            Instant now = Instant.now();
            db.rows("select slug from blog_post where " + BlogContent.PUBLIC, now)
                    .forEach(row -> paths.add("/post/" + BlogContent.path(row.get("slug")) + "/"));
            db.rows(
                            "select s.slug from blog_postslug s join blog_post p on p.id=s.post_id where "
                                    + "p." + BlogContent.PUBLIC,
                            now)
                    .forEach(row -> paths.add("/post/" + BlogContent.path(row.get("slug")) + "/"));
            ctx.put("public_post_paths", String.join("|", paths));
        }
        var shell = new LinkedHashMap<String, String>();
        var components = new ArrayList<>(List.of(view, string(ctx.get("shell")), "site-wordmark"));
        if (admin) {
            components.add("admin-header");
        } else if (view.equals("blog-list")) {
            components.addAll(List.of("blog-entry", "blog-search_result", "blog-search_fragments"));
        }
        for (var name : components) {
            shell.put(name, resource(name + ".html"));
        }
        var result = new StringBuilder("<!doctype html>\n<html lang=\"");
        result.append(admin ? "zh-hans" : "zh-CN")
                .append("\"><head><meta charset=\"utf-8\">")
                .append("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">")
                .append("<title>")
                .append(escape(SitePresentation.title(display, title, siteName)))
                .append("</title>")
                .append(
                        "<link rel=\"icon\" type=\"image/png\""
                                + " href=\"/static/blog/yunqi/favicon.png\">")
                .append("<script src=\"/static/blog/theme.js")
                .append(MOTION_REVISION)
                .append("\"></script>");
        if (admin) {
            if (view.equals("admin-form")) {
                css(result, "admin/css/widgets.css");
            }
            css(result, "blog/palette.css", "blog/studio.css");
            if (view.equals("admin-list")) {
                css(result, "blog/studio-list.css");
            }
            if (view.equals("admin-version_diff") || view.equals("admin-shared_preview") || flag(ctx.get("authoring"))) {
                css(result, "blog/editorial.css");
            }
            if (flag(ctx.get("authoring"))) {
                css(result, "blog/authoring.css");
            }
            result.append("<meta name=\"robots\" content=\"NONE,NOARCHIVE\">");
        } else {
            // 仅用于对外元数据，导航、资源与表单仍使用站内路径。
            var origin = publicAddress.origin(req);
            result.append("<meta name=\"color-scheme\" content=\"light dark\">");
            meta(result, "name", "description", description);
            boolean preview = flag(ctx.get("preview"));
            if (!preview) {
                result.append("<link rel=\"manifest\" href=\"/static/blog/pwa/app.webmanifest\">")
                        .append("<meta name=\"theme-color\" content=\"#274b45\">")
                        .append("<script src=\"/static/blog/pwa/reader.js\" defer></script>");
            }
            String article = "blog-post".equals(view) && !preview ? string(entry.get("get_absolute_url")) : "";
            String canonical = origin + (article.isEmpty() ? req.getRequestURI() : article);
            if (flag(context.get("noindex"))) {
                meta(result, "name", "robots", "noindex,nofollow");
            } else {
                result.append("<link rel=\"canonical\" href=\"")
                        .append(escape(canonical))
                        .append("\">");
            }
            if (!preview) {
                meta(result, "property", "og:type", article.isEmpty() ? "website" : "article");
                meta(result, "property", "og:title", title.isBlank() ? siteName : title);
                meta(result, "property", "og:description", description);
                meta(result, "property", "og:url", canonical);
                String social = article.isEmpty() ? ArticleShare.SITE_IMAGE : ArticleShare.path(article);
                meta(result, "property", "og:image", origin + social);
                meta(result, "name", "twitter:card", "summary_large_image");
            }
            result.append(
                            "<link rel=\"alternate\" href=\"/feed.xml\""
                                    + " type=\"application/rss+xml\" title=\"")
                    .append(escape(siteName))
                    .append("\">");
            result.append("<script src=\"/static/blog/hero-background.js\"></script>");
            css(
                    result,
                    "blog/palette.css",
                    "blog/site.css" + MOTION_REVISION,
                    "blog/hero-background.css",
                    "blog/motion.css" + MOTION_REVISION);
            if (Set.of("blog-home", "blog-post", "blog-map").contains(view)) {
                css(result, "blog/portal.css" + MOTION_REVISION);
            }
            switch (view) {
                case "blog-library" -> css(result, "blog/library.css");
                case "blog-reading_list" -> css(result, "blog/reading-list.css");
                case "blog-list" -> {
                    if (flag(ctx.get("show_search"))) {
                        css(result, "blog/search.css");
                    }
                }
            }
            // 让缓存中的旧页头样式与新版导航模板分开。
            css(result, "blog/yunqi.css?v=20261217-presentation");
            if (view.startsWith("blog-account-")) {
                css(result, "blog/account-center.css");
            }
            if (view.equals("blog-moyu")) {
                css(result, "blog/moyu.css");
            }
            if (view.equals("blog-kanju")) {
                css(result, "blog/kanju.css");
            }
            if (view.equals("blog-home")) {
                css(result, "blog/yunqi-home.css" + MOTION_REVISION);
            }
            if (view.equals("blog-post")) {
                css(result, "blog/yunqi-reader.css");
            }
            if (ctx.get("article_schema") != null) {
                result.append("<script type=\"application/ld+json\">")
                        .append(db.json(ctx.get("article_schema")))
                        .append("</script>");
            }
        }
        if (view.equals("admin-home_tools")) {
            css(result, "blog/portal-admin.css");
        }
        result.append("</head><body class=\"")
                .append(escape(string(ctx.get("body_class"))))
                .append(flag(ctx.get("popup")) ? " popup" : "")
                .append("\"><div id=\"vue-root\" style=\"display:contents\">")
                .append(renderer.render(ctx, shell))
                .append("</div>");
        result.append("<script id=\"view-data\" type=\"application/json\">")
                .append(db.json(ctx))
                .append("</script>");
        result.append("<script id=\"view-templates\" type=\"application/json\">")
                .append(db.json(shell))
                .append("</script>");
        if (view.equals("blog-reading_list") || flag(ctx.get("authoring"))) {
            var fragment = view.equals("blog-reading_list") ? "data-reading-template" : "editor";
            var templatesByKey = db.jsonMap(resource("native.json"));
            result.append("<script id=\"native-templates\" type=\"application/json\">")
                    .append(db.json(Map.of(fragment, templatesByKey.get(fragment))))
                    .append("</script>");
        }
        if (view.equals("blog-kanju")) {
            result.append("<script type=\"module\" src=\"/static/blog/watch-player.js?v=20261217-fallback\"></script>");
        }
        scripts(result, "vendor/vue/vue.global.prod.js", vuePagesScript);
        if (!admin) {
            scripts(result, SITE_SCRIPT, "blog/motion.js" + MOTION_REVISION);
            if (view.equals("blog-reading_list")
                    || view.equals("blog-post") && !flag(ctx.get("preview"))) {
                scripts(result, "blog/reading-list.js");
            }
        } else if (view.equals("admin-form")) {
            scripts(
                    result,
                    "blog/admin-i18n.js",
                    "admin/js/vendor/jquery/jquery.min.js",
                    "admin/js/jquery.init.js",
                    "admin/js/core.js",
                    "admin/js/admin/RelatedObjectLookups.js");
            if (flag(ctx.get("authoring"))) {
                scripts(
                        result,
                        "admin/js/calendar.js",
                        "admin/js/admin/DateTimeShortcuts.js",
                        "admin/js/SelectBox.js",
                        "admin/js/SelectFilter2.js",
                        "blog/editor.js",
                        "blog/editorial.js");
            }
        }
        if (admin && view.equals("admin-list")) {
            scripts(result, "blog/admin-i18n.js", "admin/js/actions.js");
        }
        result.append("</body></html>");
        var builder =
                ResponseEntity.status(status)
                        .contentType(new MediaType("text", "html", StandardCharsets.UTF_8));
        builder.header("X-Content-Type-Options", "nosniff")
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
        return builder.body(result.toString());
    }

    /**
     * 使用网站原有的页面外壳返回找不到内容状态。
     *
     * @param req 本次页面或接口请求
     * @return 保留站点导航的 HTTP 404 页面
     */
    ResponseEntity<String> missing(HttpServletRequest req) {
        return page(
                req,
                "html-error",
                map("title", "找不到页面", "error", "这个地址可能已更改，或页面尚未公开。", "noindex", true),
                404,
                Map.of());
    }

    /**
     * 从 JAR 读取并缓存供 SSR 与浏览器共享的模板。
     *
     * @param name 类路径中的资源名称
     * @return 模板或原生片段的 UTF-8 源码
     */
    String resource(String name) {
        return templates.computeIfAbsent(
                name,
                path -> {
                    try (var input = new ClassPathResource("vue/" + path).getInputStream()) {
                        return new String(input.readAllBytes(), StandardCharsets.UTF_8);
                    } catch (IOException e) {
                        throw new IllegalStateException("Missing view " + path, e);
                    }
                });
    }

    /**
     * 添加按页面区分的样式资源。
     *
     * @param output 正在构造的页面 HTML 缓冲区
     * @param files 相对于静态资源目录的样式路径，按层叠顺序排列
     */
    private static void css(StringBuilder output, String... files) {
        for (String file : files) {
            output.append("<link rel=\"stylesheet\" href=\"/static/").append(file).append("\">");
        }
    }

    /**
     * 按原有初始化顺序添加浏览器脚本。
     *
     * @param output 正在构造的页面 HTML 缓冲区
     * @param files 相对于静态资源目录的脚本路径，按依赖顺序排列
     */
    private static void scripts(StringBuilder output, String... files) {
        for (String file : files) {
            output.append("<script src=\"/static/").append(file).append("\"></script>");
        }
    }

    /**
     * 按调用方提供的属性名称追加并转义 SEO 字段。
     *
     * @param output 正在构造的页面 HTML 缓冲区
     * @param type 元数据使用的属性名，如 name 或 property
     * @param key 元数据键，例如 description
     * @param value 该元数据的内容
     */
    private static void meta(StringBuilder output, String type, String key, String value) {
        output.append("<meta ")
                .append(type)
                .append("=\"")
                .append(key)
                .append("\" content=\"")
                .append(escape(value))
                .append("\">");
    }

    /**
     * 将任意字段值安全转义为可嵌入页面的文本。
     *
     * @param value 即将写入页面的字段值
     * @return 用 HTML 实体替换特殊字符后的文本
     */
    static String escape(Object value) {
        return HtmlUtils.htmlEscape(string(value), "UTF-8");
    }
}
