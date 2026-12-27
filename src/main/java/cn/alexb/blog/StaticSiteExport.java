package cn.alexb.blog;

import static cn.alexb.blog.Database.number;
import static cn.alexb.blog.Database.string;
import static cn.alexb.blog.Pages.escape;

import org.jsoup.Jsoup;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 将公开文章、独立页和项目生成可独立托管的只读站点。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Service
class StaticSiteExport {

    /** 控制同步归档请求的解压后体积。 */
    private static final int MAX_BYTES = 48 * 1024 * 1024;

    /** 读取公开内容和站点名称。 */
    private final Database db;

    /** 复用站内正文渲染与安全过滤。 */
    private final Markdown markdown;

    /** 与线上页面保持项目展示顺序及手填回退字段一致。 */
    private final BlogContent content;

    /** 读取本站公开根地址，用于导出本站名片。 */
    private final PublicAddress publicAddress;

    /**
     * 建立静态站生成服务。
     *
     * @param db 用于读取公开内容的数据源
     * @param markdown 站点 Markdown 渲染服务
     * @param content 复用线上项目展示顺序和字段回退
     * @param publicAddress 读取对外站点根地址
     */
    StaticSiteExport(Database db, Markdown markdown, BlogContent content, PublicAddress publicAddress) {
        this.db = db;
        this.markdown = markdown;
        this.content = content;
        this.publicAddress = publicAddress;
    }

    /**
     * 生成带本地入口、样式和互链的公开站点归档。
     *
     * @return 可独立解压部署的 ZIP 字节
     * @throws IOException 样式读取或归档写入失败时
     */
    byte[] archive() throws IOException {
        var posts =
                db.rows(
                        "select id,slug,title,excerpt,body from blog_post where "
                                + BlogContent.PUBLIC
                                + " order by publish_at desc,id desc",
                        Instant.now());
        var pages =
                db.rows(
                        "select id,slug,title,description,body from blog_page where public=true"
                            + " order by id");
        var projects = content.projects();
        var routes = new LinkedHashMap<String, String>();
        // 手写中文地址、改名前的旧地址和编辑器生成的编码链接都指向同一个静态文件。
        var articleFiles = new LinkedHashMap<Long, String>();
        for (var post : posts) {
            String target = "articles/" + post.get("id") + ".html";
            articleFiles.put(number(post.get("id")), target);
            routes.put("/post/" + BlogContent.path(post.get("slug")) + "/", target);
            routes.put("/post/" + post.get("slug") + "/", target);
        }
        for (var alias : db.rows("select slug,post_id from blog_postslug")) {
            var target = articleFiles.get(number(alias.get("post_id")));
            if (target != null) {
                routes.put("/post/" + BlogContent.path(alias.get("slug")) + "/", target);
                routes.put("/post/" + alias.get("slug") + "/", target);
            }
        }
        for (var page : pages) {
            String target = "pages/" + page.get("id") + ".html";
            routes.put("/page/" + BlogContent.path(page.get("slug")) + "/", target);
            routes.put("/page/" + page.get("slug") + "/", target);
        }
        routes.put("/about/", "about.html");
        routes.put("/links/", "links.html");
        routes.put("/projects/", "projects.html");
        var siteConfig = db.optional("select name,description from blog_site where id=1");
        String site = string(siteConfig.get("name"));
        var output = new ByteArrayOutputStream();
        int size = 0;
        try (var zip = new ZipOutputStream(output, StandardCharsets.UTF_8);
                var style =
                        new org.springframework.core.io.ClassPathResource(
                                        "static/blog/pwa/reader.css")
                                .getInputStream()) {
            var css = new String(style.readAllBytes(), StandardCharsets.UTF_8);
            size = write(zip, "style.css", css, size);
            try (var landscape = new org.springframework.core.io.ClassPathResource(
                    "static/blog/yunqi/lake-960.webp").getInputStream()) {
                size = writeBytes(zip, "landscape.webp", landscape.readAllBytes(), size);
            }
            var articleIndex = new StringBuilder("<h2>文章</h2><ul>");
            for (var post : posts) {
                var target = routes.get("/post/" + BlogContent.path(post.get("slug")) + "/");
                appendLink(articleIndex, target, post.get("title"));
                size =
                        write(
                                zip,
                                target,
                                page(
                                        site,
                                        string(post.get("title")),
                                        "../",
                                        "<p>"
                                                + escape(post.get("excerpt"))
                                                + "</p>"
                                                + body(string(post.get("body")), routes)),
                                size);
            }
            articleIndex.append("</ul><h2>独立页面</h2><ul>");
            for (var row : pages) {
                var target = routes.get("/page/" + BlogContent.path(row.get("slug")) + "/");
                appendLink(articleIndex, target, row.get("title"));
                size =
                        write(
                                zip,
                                target,
                                page(
                                        site,
                                        string(row.get("title")),
                                        "../",
                                        "<p>"
                                                + escape(row.get("description"))
                                                + "</p>"
                                                + body(string(row.get("body")), routes)),
                                size);
            }
            var about = db.optional("select author,introduction from blog_site where id=1");
            String aboutBody = "<p>作者：" + escape(about.get("author")) + "</p>"
                    + body(string(about.get("introduction")), routes);
            size = write(zip, "about.html", page(site, "关于", "", aboutBody), size);
            appendLink(articleIndex, "about.html", "关于");
            var catalog = new StringBuilder();
            for (var project : projects) {
                catalog.append("<section><h2 id=\"project-")
                        .append(project.get("id"))
                        .append("\">")
                        .append(escape(project.get("name")))
                        .append("</h2><p>")
                        .append(escape(project.get("display_description")))
                        .append("</p><p>")
                        .append(escape(project.get("display_technology")))
                        .append("</p>");
                String repository = string(project.get("repository_url"));
                String demo = string(project.get("demo_url"));
                if (!repository.isBlank()) {
                    catalog.append("<a rel=\"noopener noreferrer\" href=\"")
                            .append(escape(repository)).append("\">GitHub ↗</a> ");
                }
                if (Projects.validUsageUrl(demo)) {
                    catalog.append("<a rel=\"noopener noreferrer\" href=\"")
                            .append(escape(demo)).append("\">打开项目 ↗</a>");
                }
                catalog.append("</section>");
            }
            size = write(zip, "projects.html", page(site, "项目", "", catalog.toString()), size);
            var linksBody = new StringBuilder("<section><h2>本站信息</h2><p><strong>")
                    .append(escape(site)).append("</strong></p><p>")
                    .append(escape(siteConfig.get("description"))).append("</p><p><a href=\"")
                    .append(escape(publicAddress.configured().isBlank() ? "/" : publicAddress.configured()))
                    .append("\">")
                    .append(escape(publicAddress.configured().isBlank() ? "/" : publicAddress.configured()))
                    .append("</a></p></section><h2>交换友链</h2><ul>");
            for (var link : db.rows("select name,url,description from blog_link order by \"order\",id")) {
                String safe = ExternalUrls.normalize(string(link.get("url")));
                if (safe.isEmpty()) continue;
                linksBody.append("<li><a rel=\"noopener noreferrer\" href=\"")
                        .append(escape(safe)).append("\">").append(escape(link.get("name")))
                        .append("</a>");
                if (!string(link.get("description")).isBlank()) {
                    linksBody.append("<p>").append(escape(link.get("description"))).append("</p>");
                }
                linksBody.append("</li>");
            }
            linksBody.append("</ul>");
            size = write(zip, "links.html", page(site, "友链", "", linksBody.toString()), size);
            appendLink(articleIndex, "links.html", "友链");
            appendLink(articleIndex, "projects.html", "项目");
            articleIndex.append("</ul>");
            size = write(zip, "index.html", page(site, site, "", articleIndex.toString()), size);
        }
        return output.toByteArray();
    }

    /**
     * 生成可从磁盘打开的 HTML 文档，不依赖运行中的后端或脚本。
     *
     * @param site 站点标题
     * @param title 当前页面标题
     * @param prefix 从当前文件回到归档根目录的相对路径
     * @param body 经过安全过滤的 HTML 正文
     * @return 完整页面
     */
    private static String page(String site, String title, String prefix, String body) {
        return """
        <!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>%1$s</title><link rel="stylesheet" href="%2$sstyle.css"></head>
        <body><main class="offline-sheet"><nav><a href="%2$sindex.html">%3$s</a>
        <a href="%2$sprojects.html">项目</a><a href="%2$slinks.html">友链</a></nav><h1>%1$s</h1><article>%4$s</article></main>
        </body></html>
        """
                .formatted(escape(title), prefix, escape(site), body);
    }

    /**
     * 改写公开页面互链，不请求外部资源；图片只保留替代文字。
     *
     * @param source 正文原始 Markdown
     * @param routes 旧站公开路径到 ZIP 内路径的映射
     * @return 静态页面的正文
     */
    private String body(String source, Map<String, String> routes) {
        var parsed = Jsoup.parseBodyFragment(markdown.render(source).html());
        parsed.select("[src]:not(img),[srcset]:not(img),iframe,object,embed,video,audio,form")
                .remove();
        for (var image : parsed.select("img")) {
            image.before(new org.jsoup.nodes.TextNode(image.attr("alt")));
            image.remove();
        }
        for (var link : parsed.select("a[href]")) {
            String href = link.attr("href");
            if (href.startsWith("#")) {
                continue;
            }
            int fragment = href.indexOf('#');
            var path = fragment >= 0 ? href.substring(0, fragment) : href;
            String target = routes.get(path);
            if (target == null) {
                link.removeAttr("href");
            } else {
                link.attr("href", "../" + target + (fragment >= 0 ? href.substring(fragment) : ""));
            }
        }
        return parsed.body().html();
    }

    /**
     * 将一条目录项的标题按 HTML 文本转义。
     *
     * @param index 页面的目录列表
     * @param path 生成的安全相对路径
     * @param label 显示标题
     */
    private static void appendLink(StringBuilder index, String path, Object label) {
        index.append("<li><a href=\"")
                .append(path)
                .append("\">")
                .append(escape(label))
                .append("</a></li>");
    }

    /**
     * 写入一个静态文件并核算解压后体积。
     *
     * @param zip 当前归档输出
     * @param path ZIP 内文件名
     * @param content 文本内容
     * @param current 已写入的原始字节数
     * @return 当前归档的原始字节数
     * @throws IOException ZIP 写入失败时
     */
    private static int write(ZipOutputStream zip, String path, String content, int current)
            throws IOException {
        return writeBytes(zip, path, content.getBytes(StandardCharsets.UTF_8), current);
    }

    /**
     * 在容量范围内将文件写入归档。
     *
     * @param zip 当前归档输出
     * @param path ZIP 内文件名
     * @param data 原始文件内容
     * @param current 已写入的原始字节数
     * @return 当前归档的原始字节数
     * @throws IOException ZIP 写入失败时
     */
    private static int writeBytes(ZipOutputStream zip, String path, byte[] data, int current)
            throws IOException {
        if (data.length > MAX_BYTES - current) {
            throw new IllegalArgumentException("公开内容超过静态包的 48 MB 上限。");
        }
        zip.putNextEntry(new ZipEntry(path));
        zip.write(data);
        zip.closeEntry();
        return current + data.length;
    }
}
