package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.string;

import cn.alexb.blog.dao.Database;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.view.Markdown;
import cn.alexb.blog.view.Pages;

import jakarta.servlet.http.HttpServletRequest;

import org.jsoup.Jsoup;
import org.springframework.core.io.ClassPathResource;
import org.springframework.core.io.Resource;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;

/**
 * 为可安装的站点提供离线书架和与账号隔离的访客文章副本。
 *
 * <p>与 {@code pwa/worker.js} 及 {@code static/blog/pwa/reader.js} 共同定义离线入口。
 * Service Worker 的脚本内容变化会触发浏览器更新，调整缓存或快照格式时要兼顾已有离线书架。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
class OfflinePages {
    /** 网站公用的 PostgreSQL 数据库。 */
    private final Database db;

    /** 为公开文章生成章节、表格等正文排版。 */
    private final Markdown markdown;

    /**
     * 单独处理离线入口，避免公开副本依赖网站的账号、CSRF 和 Vue 页面模型。
     *
     * @param db 用于读取当前公开文章的数据源
     * @param markdown 文章 Markdown 渲染服务
     */
    OfflinePages(Database db, Markdown markdown) {
        this.db = db;
        this.markdown = markdown;
    }

    /**
     * 以站点根路径发布 Service Worker，使其能够在断网时处理公开阅读链接。
     *
     * @return 需重新验证版本的 Service Worker 源码
     */
    @GetMapping(value = "/offline-worker.js", produces = "application/javascript")
    ResponseEntity<Resource> worker() {
        return ResponseEntity.ok()
                .header("Cache-Control", "no-cache")
                .header("X-Content-Type-Options", "nosniff")
                .body(new ClassPathResource("pwa/worker.js"));
    }

    /**
     * 返回离线书架的通用页面，由浏览器读取本地保存列表。
     *
     * @return 不含任何账号状态的书架 HTML
     */
    @GetMapping(value = "/offline/", produces = "text/html;charset=UTF-8")
    ResponseEntity<Resource> shelf() {
        return offlineHeaders().body(new ClassPathResource("pwa/shelf.html"));
    }

    /**
     * 将当前公开文章输出为专门用于离线阅读的访客正文。
     *
     * @param request 用于确认调用者明确请求访客模式
     * @param slug 当前文章的公开路径标识
     * @return 不包含会话、表单及个人阅读状态的 HTML，非公开或未指定模式时返回 404
     */
    @GetMapping(value = "/offline/entry/{slug}/", produces = "text/html;charset=UTF-8")
    ResponseEntity<String> entry(HttpServletRequest request, @PathVariable String slug) {
        if (!"mode=guest".equals(request.getQueryString()) || !slug.matches("(?U)[\\w-]{1,100}")) {
            return ResponseEntity.notFound().build();
        }
        var post =
                db.optional(
                        "OfflinePagesMapper.entrySelectPost",
                        slug,
                        Instant.now());
        if (post == null) {
            return ResponseEntity.notFound().build();
        }
        String title = string(post.get("title"));
        String excerpt = string(post.get("excerpt"));
        String body = snapshot(string(post.get("body")));
        return offlineHeaders()
                .header("X-AlexB-Offline", "public-v1")
                .header("X-AlexB-Offline-Title", BlogContent.path(title))
                .body(
                        """
                        <!doctype html>
                        <html lang="zh-CN">
                        <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
                        <title>%1$s</title><script src="/static/blog/theme.js"></script>
                        <link rel="icon" href="/static/blog/yunqi/favicon.png">
                        <link rel="stylesheet" href="/static/blog/palette.css">
                        <link rel="stylesheet" href="/static/blog/pwa/reader.css"></head>
                        <body><main class="offline-sheet">
                          <nav aria-label="离线阅读"><a href="/offline/">离线书架</a><a href="/post/%2$s/">在线文章</a></nav>
                          <header><p class="offline-kicker">公开文章离线副本</p><h1>%1$s</h1>%3$s</header>
                          <article>%4$s</article>
                        </main></body></html>
                        """
                                .formatted(
                                        Pages.escape(title),
                                        BlogContent.path(slug),
                                        excerpt.isBlank()
                                                ? ""
                                                : "<p>" + Pages.escape(excerpt) + "</p>",
                                        body));
    }

    /**
     * 保留正文排版和公共文章链接，去掉图片请求及可能指向私密入口的链接。
     *
     * @param source 当前公开文章的 Markdown 正文
     * @return 适合独立存储和阅读的 HTML
     */
    private String snapshot(String source) {
        var document = Jsoup.parseBodyFragment(markdown.render(source).html());
        for (var image : document.select("img")) {
            if (!image.attr("alt").isBlank() && image.closest("figure") == null) {
                image.before(new org.jsoup.nodes.TextNode(image.attr("alt")));
            }
            image.remove();
        }
        document.select("[src],[srcset],script,iframe,object,embed,video,audio,form").remove();
        for (var link : document.select("[href]")) {
            String href = link.attr("href");
            if (!href.startsWith("#") && !href.matches("/post/[\\p{L}\\p{M}\\p{N}_%-]+/")) {
                link.removeAttr("href");
            }
        }
        return document.body().html();
    }

    /**
     * 防止离线阅读文档被嵌入或加载外部内容。普通 HTTP 缓存不存这类页面。
     *
     * @return 仅接受站点自身样式和脚本的 HTML 响应基础对象
     */
    private static ResponseEntity.BodyBuilder offlineHeaders() {
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("text/html;charset=UTF-8"))
                .header("Cache-Control", "no-store")
                .header("X-Robots-Tag", "noindex, noarchive")
                .header("X-Content-Type-Options", "nosniff")
                .header("Referrer-Policy", "no-referrer")
                .header(
                        "Content-Security-Policy",
                        "default-src 'none'; script-src 'self'; font-src 'self';"
                                + " style-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self';"
                                + " base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    }
}
