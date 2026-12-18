package cn.alexb.blog;

import static cn.alexb.blog.BlogContent.*;
import static cn.alexb.blog.CatalogPages.*;
import static cn.alexb.blog.Database.*;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * 提供文章阅读、评论、文件和订阅协议。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@RestController
class ReaderPages {
    /** 读取公开内容、保存待审评论并定位媒体记录的数据库服务。 */
    private final Database db;

    /** 读取文章和站点设置并转换页面数据的业务对象。 */
    private final BlogContent content;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 渲染 Vue 页面和错误页的响应工厂。 */
    private final Pages views;

    /** 文章正文及编辑器预览共用的 Markdown 渲染器。 */
    private final Markdown markdown;

    /** 验证会话、CSRF 与工作人员权限的过滤器。 */
    private final SessionGate access;

    /** 文章访问与后台工作台统计服务。 */
    private final Analytics analytics;

    /** 用已发布内容构建专栏和引用关系。 */
    private final ReadingMap readingMap;

    /** 对外生成订阅、索引和文章结构化数据使用的根地址。 */
    private final PublicAddress publicAddress;

    /** 登录评论归属、回复层级与撤回操作。 */
    private final CommentThreads comments;

    /**
     * 将文章查找、正文渲染、关系图与统计服务组合为阅读入口。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param content 统一装配文章、栏目和站点展示数据的服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param views 将页面上下文转换为 Vue 首屏响应的服务
     * @param markdown 生成正文 HTML、锚点和阅读时间的 Markdown 服务
     * @param access 当前账号和后台访问权限的查询入口
     * @param analytics 文章访问量的记录与汇总服务
     * @param readingMap 计算专栏章节及文章间引用关系的服务
     * @param publicAddress 生成对外链接时使用的站点地址服务
     * @param comments 维护评论所属账号及层级
     */
    ReaderPages(
            Database db,
            BlogContent content,
            BlogSettings settings,
            Pages views,
            Markdown markdown,
            SessionGate access,
            Analytics analytics,
            ReadingMap readingMap,
            PublicAddress publicAddress,
            CommentThreads comments) {
        this.publicAddress = publicAddress;
        this.readingMap = readingMap;
        this.db = db;
        this.content = content;
        this.settings = settings;
        this.views = views;
        this.markdown = markdown;
        this.access = access;
        this.analytics = analytics;
        this.comments = comments;
    }

    /**
     * 按别名定位文章，处理阅读、跳转和评论提交。
     *
     * @param req 本次页面或接口请求
     * @param slug 请求中的当前或历史文章别名
     * @return 公开文章、历史别名的永久跳转、评论处理结果或 404 页面
     */
    @RequestMapping(
            path = "/post/{slug}/",
            method = {RequestMethod.GET, RequestMethod.HEAD, RequestMethod.POST})
    ResponseEntity<String> post(HttpServletRequest req, @PathVariable String slug) {
        var alias = db.optional("select post_id from blog_postslug where slug=?", slug);
        var post =
                alias == null
                        ? null
                        : content
                                .posts(PUBLIC + " and id=?", Instant.now(), alias.get("post_id"))
                                .stream()
                                .findFirst()
                                .orElse(null);
        if (post == null) {
            return views.missing(req);
        }
        boolean sending = req.getMethod().equals("POST");
        if (!slug.equals(post.get("slug"))) {
            if (sending) {
                return ResponseEntity.status(405).header("Allow", "GET, HEAD").build();
            }
            return ResponseEntity.status(301)
                    .header("Cache-Control", "no-store")
                    .location(URI.create(string(post.get("get_absolute_url"))))
                    .build();
        }
        if (sending) {
            if (req.getParameter("withdraw") != null) {
                return withdrawComment(req, post);
            }
            return comment(req, post);
        }
        if (req.getMethod().equals("GET")
                && !access.user(req).staff()
                && !"1".equals(req.getHeader("DNT"))
                && !"1".equals(req.getHeader("Sec-GPC"))
                && !"received".equals(req.getParameter("comment"))
                && !"withdrawn".equals(req.getParameter("comment"))) {
            analytics.record(number(post.get("id")));
        }
        return article(req, post, false, Map.of(), 200);
    }

    /**
     * 校验访问频率和评论内容，再登记待审核评论。
     *
     * @param req 本次页面或接口请求
     * @param post 包含正文和关联字段的文章记录
     * @return 评论字段错误、访问限制提示或待审提交后的跳转
     */
    private ResponseEntity<String> comment(HttpServletRequest req, Map<String, Object> post) {
        if (!flag(post.get("allow_comments"))) {
            return text(403, "评论已关闭。");
        }
        var account = access.user(req);
        String accountName = CommentThreads.displayName(account.name());
        long postId = number(post.get("id"));
        var form = commentForm(req, post, accountName);
        if (!access.rate(req, "comment", 5, 600)) {
            form.put("non_field_errors", errors("评论发送过于频繁，请稍后再试。"));
            return article(req, post, false, form, 429);
        }
        if (flag(form.get("invalid"))) {
            return article(req, post, false, form, 400);
        }
        boolean allowed =
                db.transaction(
                        () -> {
                            if (!comments.lockArticle(postId)) {
                                return false;
                            }
                            if (string(req.getParameter("website")).isBlank()) {
                                String parent = param(req, "parent");
                                Long parentId = parent.isEmpty() ? null : Long.valueOf(parent);
                                if (parentId != null && !comments.canUseParent(postId, parentId, true)) {
                                    return false;
                                }
                                long created = db.insert(
                                        "blog_comment",
                                        map(
                                                "name",
                                                account.id() > 0 ? accountName : param(req, "name"),
                                                "email",
                                                account.id() > 0 ? "" : param(req, "email"),
                                                "body",
                                                param(req, "body"),
                                                "status",
                                                "pending",
                                                "created",
                                                Instant.now(),
                                                "post_id",
                                                postId,
                                                "parent_id",
                                                parentId));
                                comments.remember(created, account.id());
                            }
                            return true;
                        });
        if (!allowed) {
            return text(403, "文章或评论状态已变更，请刷新页面。");
        }
        return redirect(post.get("get_absolute_url") + "?comment=received#comments");
    }

    /**
     * 删除当前登录读者在本文提交的评论。
     *
     * @param req 本次表单请求
     * @param post 当前文章记录
     * @return 删除后的跳转，或登录和评论状态提示
     */
    private ResponseEntity<String> withdrawComment(HttpServletRequest req, Map<String, Object> post) {
        long owner = access.user(req).id();
        if (owner == 0) {
            return text(401, "请先登录。");
        }
        long id;
        try {
            id = Long.parseLong(req.getParameter("withdraw"));
        } catch (NumberFormatException ex) {
            return views.missing(req);
        }
        if (!comments.withdraw(number(post.get("id")), id, owner)) {
            return views.missing(req);
        }
        return redirect(post.get("get_absolute_url") + "?comment=withdrawn#comments");
    }

    /**
     * 组装文章正文、阅读导航、评论及索引元数据。
     *
     * @param req 本次页面或接口请求
     * @param post 包含正文和关联字段的文章记录
     * @param preview 是否处在作者的私密预览中
     * @param form 评论表单数据及字段错误
     * @param status 阅读页需要使用的 HTTP 状态码
     * @return 含正文和目录的阅读页，预览时排除面向普通读者的交互
     */
    ResponseEntity<String> article(
            HttpServletRequest req,
            Map<String, Object> post,
            boolean preview,
            Map<String, Object> form,
            int status) {
        var body = string(post.get("body"));
        var rendered = markdown.render(body);
        var article = new LinkedHashMap<>(post);
        article.remove("body");
        var data =
                map(
                        "post",
                        article,
                        "title",
                        post.get("title"),
                        "description",
                        post.get("excerpt"),
                        "html",
                        rendered.html(),
                        "headings",
                        rendered.headings(),
                        "minutes",
                        markdown.minutes(body),
                        "preview",
                        preview,
                        "noindex",
                        preview);
        if (!preview) {
            boolean readonlyComments = access.forwarded(req);
            var account = access.user(req);
            long postId = number(post.get("id"));
            long commentOwner = readonlyComments ? 0 : account.id();
            String accountName = CommentThreads.displayName(account.name());
            var published = content.publicPosts();
            data.putAll(readingMap.forArticle(req, published, number(post.get("id"))));
            summaries(published);
            var others =
                    select(
                            published,
                            p -> !sameId(p.get("id"), post.get("id")) && neighbor(post, p));
            var related = select(others, p -> related(post, p));
            data.putAll(
                    map(
                            "previous",
                            others.stream()
                                    .filter(p -> NEWEST.compare(p, post) > 0)
                                    .findFirst()
                                    .orElse(null),
                            "next",
                            others.stream()
                                    .filter(p -> NEWEST.compare(p, post) < 0)
                                    .reduce((a, b) -> b)
                                    .orElse(null),
                            "related",
                            take(related, 3),
                            "threads",
                            threads(postId, commentOwner),
                            "public_comments_readonly",
                            readonlyComments,
                            "comment_account_name",
                            accountName,
                            "own_hidden_comments",
                            comments.mine(postId, commentOwner),
                            "form",
                            form.isEmpty() ? commentForm(null, post, accountName) : form,
                            "article_schema",
                            map(
                                    "@context",
                                    "https://schema.org",
                                    "@type",
                                    "BlogPosting",
                                    "headline",
                                    post.get("title"),
                                    "description",
                                    post.get("excerpt"),
                                    "url",
                                    publicAddress.origin(req) + post.get("get_absolute_url"),
                                    "datePublished",
                                    time(post.get("publish_at")),
                                    "dateModified",
                                    time(post.get("updated")),
                                    "author",
                                    map("@type", "Person", "name", content.site().get("author")))));
        }
        return views.page(
                req,
                "blog-post",
                data,
                status,
                preview
                        ? Map.of(
                                "Cache-Control",
                                "private, no-store",
                                "X-Robots-Tag",
                                "noindex, nofollow")
                        : Map.of());
    }

    /**
     * 将已审核回复归入所属的顶级评论，供正文页分组展示。
     *
     * @param post 当前文章主键
     * @param owner 读者账号主键，访客及只读入口为 0
     * @return 按顶级评论汇集的已审核回复列表
     */
    private List<List<?>> threads(long post, long owner) {
        var rows = comments.published(post, owner);
        var children = new HashMap<String, List<Map<String, Object>>>();
        for (var row : rows) {
            keyed(row);
            if (row.get("parent_id") != null) {
                children.computeIfAbsent(string(row.get("parent_id")), unused -> new ArrayList<>())
                        .add(row);
            }
        }
        List<List<?>> result = new ArrayList<>();
        for (var row : rows) {
            if (row.get("parent_id") == null) {
                result.add(List.of(row, children.getOrDefault(string(row.get("id")), List.of())));
            }
        }
        return result;
    }

    /**
     * 判断另一篇文章是否应进入当前内容的前后导航。
     *
     * @param p 读者当前打开的文章
     * @param q 候选的相邻文章
     * @return 是否应将候选文章纳入相邻导航
     */
    private boolean neighbor(Map<String, Object> p, Map<String, Object> q) {
        return switch (string(p.get("kind"))) {
            case "reference" ->
                    "reference".equals(q.get("kind"))
                            && sameId(p.get("category_id"), q.get("category_id"));
            case "library" ->
                    "library".equals(q.get("kind"))
                            && (p.get("library_book_id") == null
                                    || sameId(p.get("library_book_id"), q.get("library_book_id")));
            default -> Set.of("article", "note").contains(q.get("kind"));
        };
    }

    /**
     * 按关联栏目、分类或标签筛选推荐文章。
     *
     * @param p 读者当前打开的文章
     * @param q 候选推荐文章
     * @return 候选内容是否与当前文章存在可展示的关联
     */
    private boolean related(Map<String, Object> p, Map<String, Object> q) {
        return "library".equals(p.get("kind")) && p.get("library_book_id") != null
                || p.get("category_id") != null
                        && sameId(p.get("category_id"), q.get("category_id"))
                || tags(p).stream()
                        .anyMatch(
                                t ->
                                        tags(q).stream()
                                                .anyMatch(u -> sameId(t.get("id"), u.get("id"))));
    }

    /**
     * 还原评论表单的提交值和字段错误。
     *
     * @param req 本次页面或接口请求
     * @param post 包含正文和关联字段的文章记录
     * @param accountName 登录账号的评论署名，访客为空
     * @return 已回填的评论字段及校验错误
     */
    private Map<String, Object> commentForm(HttpServletRequest req, Map<String, Object> post, String accountName) {
        var data = map();
        boolean invalid = false;
        for (var field : List.of("name", "email", "body", "website", "parent")) {
            if (!accountName.isEmpty() && Set.of("name", "email").contains(field)) {
                continue;
            }
            var value = req == null ? "" : param(req, field);
            String error = "";
            String label =
                    switch (field) {
                        case "name" -> "昵称";
                        case "email" -> "邮箱（选填，不公开）";
                        case "body" -> "评论";
                        case "website" -> "网站";
                        default -> "";
                    };
            if (req != null) {
                if (field.equals("name") || field.equals("body")) {
                    int max = field.equals("name") ? 40 : CommentThreads.MAX_BODY;
                    int size = value.codePointCount(0, value.length());
                    if (value.isBlank()) {
                        error = "这个字段是必填项。";
                    } else if (size > max) {
                        error = "请确认该值最多包含 " + max + " 个字符 (当前字符数 " + size + " )。";
                    }
                } else if (field.equals("email")
                        && !value.isBlank()
                        && (value.length() > 254
                                || !value.matches("[^\\s@]+@[^\\s@]+\\.[^\\s@]+"))) {
                    error = "输入一个有效的电子邮件地址。";
                } else if (field.equals("parent") && !value.isBlank()) {
                    try {
                        if (!comments.canUseParent(number(post.get("id")), Long.parseLong(value), false)) {
                            error = "该评论当前无法回复。";
                        }
                    } catch (NumberFormatException ex) {
                        error = "输入一个整数。";
                    }
                }
            }
            var base = " name=\"" + field + "\" id=\"id_" + field + "\"";
            var escaped = Pages.escape(value);
            String widget =
                    switch (field) {
                        case "body" ->
                                "<textarea"
                                        + base
                                        + " cols=\"40\" rows=\"4\" placeholder=\"写下你的想法…\""
                                        + " maxlength=\"1500\" required>"
                                        + escaped
                                        + "</textarea>";
                        case "name" ->
                                "<input type=\"text\""
                                        + base
                                        + " autocomplete=\"nickname\" maxlength=\"40\" required"
                                        + " value=\""
                                        + escaped
                                        + "\">";
                        case "email" ->
                                "<input type=\"email\""
                                        + base
                                        + " autocomplete=\"email\" maxlength=\"254\" value=\""
                                        + escaped
                                        + "\">";
                        case "website" ->
                                "<input type=\"text\""
                                        + base
                                        + " tabindex=\"-1\" autocomplete=\"off\" value=\""
                                        + escaped
                                        + "\">";
                        default -> "<input type=\"hidden\"" + base + " value=\"" + escaped + "\">";
                    };
            invalid |= !error.isBlank();
            data.put(
                    field,
                    map(
                            "widget",
                            widget,
                            "label_tag",
                            "<label for=\"id_" + field + "\">" + label + ":</label>",
                            "errors",
                            error.isEmpty() ? "" : errors(error)));
        }
        data.put("invalid", invalid);
        return data;
    }

    /**
     * 依据公开状态和后台权限返回 WebP 文件。
     *
     * @param req 本次页面或接口请求
     * @param key 媒体访问地址中的 UUID
     * @return 图片资源响应，无可见媒体时返回错误页
     */
    @GetMapping("/media/{key}/")
    ResponseEntity<?> image(HttpServletRequest req, @PathVariable UUID key) {
        var item = media(db.optional("select * from blog_media where \"key\"=?", db.uuid(key)));
        if (item == null) {
            return views.missing(req);
        }
        var url = "%" + item.get("get_absolute_url") + "%";
        var visible =
                flag(item.get("public"))
                        || db.optional(
                                        "select id from blog_post where "
                                                + PUBLIC
                                                + " and (cover_id=? or body like ?) limit 1",
                                        Instant.now(),
                                        item.get("id"),
                                        url)
                                != null
                        || db.optional(
                                        "select id from blog_page where public=true and body like ?"
                                                + " limit 1",
                                        url)
                                != null
                        || db.optional(
                                        "select id from blog_site where avatar_id=? or introduction"
                                                + " like ? limit 1",
                                        item.get("id"),
                                        url)
                                != null;
        if (!visible
                && !List.of("view_media", "view_post", "change_post", "add_post").stream()
                        .anyMatch(access.user(req)::can)) {
            return views.missing(req);
        }
        var file = checked(settings.data().resolve("media"), item.get("image"));
        if (file == null) {
            return views.missing(req);
        }
        return ResponseEntity.ok()
                .header("Cache-Control", "private, no-store")
                .contentType(MediaType.parseMediaType("image/webp"))
                .body(file);
    }

    /**
     * 检查分享令牌和有效期后发送网盘文件。
     *
     * @param req 本次页面或接口请求
     * @param token 分享链接中的标识
     * @return 有效期内的文件下载响应，分享不可用时返回错误页
     */
    @GetMapping("/share/{token}/")
    ResponseEntity<?> share(HttpServletRequest req, @PathVariable UUID token) {
        var item =
                db.optional(
                        "select * from blog_drivefile where share_token=? and share_until>?",
                        db.uuid(token),
                        Instant.now());
        return item == null ? views.missing(req) : download(req, item);
    }

    /**
     * 按下载协议发送原始内容并生成附件响应头。
     *
     * @param req 本次页面或接口请求
     * @param item 已经确认可下载的网盘记录
     * @return 带原始文件名的下载响应，磁盘文件不存在时返回错误页
     */
    ResponseEntity<?> download(HttpServletRequest req, Map<String, Object> item) {
        var file = checked(settings.data().resolve("drive"), item.get("blob"));
        if (file == null) {
            return views.missing(req);
        }
        return ResponseEntity.ok()
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .header(
                        "Content-Disposition",
                        ContentDisposition.attachment()
                                .filename(string(item.get("name")), StandardCharsets.UTF_8)
                                .build()
                                .toString())
                .header("Cache-Control", "private, no-store")
                .header("X-Robots-Tag", "noindex, nofollow")
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .body(file);
    }

    /**
     * 确认文件存在且真实路径在配置的上传目录中。
     *
     * @param parent 允许读取文件的根目录
     * @param name 媒体表或网盘记录中的相对文件名
     * @return 可读的文件资源，缺失或超出根目录时返回 {@code null}
     */
    static Resource checked(Path parent, Object name) {
        try {

            // 先解析真实路径，再检查父目录边界，避免通过符号链接读到上传目录之外。
            var root = parent.toRealPath();
            var path = root.resolve(string(name)).toRealPath();
            if (path.startsWith(root) && Files.isRegularFile(path)) {
                return new FileSystemResource(path);
            }
        } catch (java.io.IOException ignored) {
            // 已移除、不可读或无法解析真实路径的文件均按资源不存在处理。
        }
        return null;
    }

    /**
     * 按公开分类和标签返回 RSS 或 JSON Feed，可选渲染全文。
     *
     * @param req 本次页面或接口请求
     * @param topic 兼容原订阅地址中的分类筛选
     * @param category 指定分类名或路径标识，优先于旧分类参数
     * @param tag 指定标签名或路径标识
     * @param full 是否附加可供阅读器展示的全文 HTML
     * @return 所选范围内的公开订阅文档
     */
    @GetMapping({"/feed.xml", "/feed.json"})
    ResponseEntity<?> feed(
            HttpServletRequest req,
            @RequestParam(defaultValue = "") String topic,
            @RequestParam(defaultValue = "") String category,
            @RequestParam(defaultValue = "") String tag,
            @RequestParam(defaultValue = "false") boolean full) {
        String subject = (category.isBlank() ? topic : category).strip();
        String label = tag.strip();
        if (subject.length() > 70 || label.length() > 70) {
            return views.missing(req);
        }
        var posts =
                take(
                        select(
                                content.publicPosts(),
                                p ->
                                        (subject.isBlank()
                                                || subject.equals(category(p, "name"))
                                                || subject.equals(category(p, "slug")))
                                                && (label.isBlank() || tags(p).stream().anyMatch(t ->
                                                        label.equals(t.get("name")) || label.equals(t.get("slug"))))),
                        30);
        var site = content.site();
        var origin = publicAddress.origin(req);
        var title = site.get("name")
                + (subject.isBlank() ? "" : " · " + subject)
                + (label.isBlank() ? "" : " · " + label);
        var link =
                origin
                        + req.getRequestURI()
                        + (req.getQueryString() == null ? "" : "?" + req.getQueryString());
        if (req.getRequestURI().endsWith(".json")) {
            var items =
                    posts.stream()
                            .map(
                                    p -> {
                                        var item = map(
                                                    "id",
                                                    origin + "/#entry-" + p.get("id"),
                                                    "url",
                                                    origin + p.get("get_absolute_url"),
                                                    "title",
                                                    p.get("title"),
                                                    "summary",
                                                    p.get("excerpt"),
                                                    "content_text",
                                                    fallback(p, "body", "excerpt", "title"),
                                                    "date_published",
                                                    time(p.get("publish_at")),
                                                    "date_modified",
                                                    time(p.get("updated")),
                                                    "tags",
                                                    feedTopics(p));
                                        if (full) {
                                            item.put("content_html", feedArticle(p, origin));
                                        }
                                        return item;
                                    })
                            .toList();
            return xml(
                    "application/feed+json",
                    db.json(
                            map(
                                    "version",
                                    "https://jsonfeed.org/version/1.1",
                                    "title",
                                    title,
                                    "home_page_url",
                                    origin + "/",
                                    "feed_url",
                                    link,
                                    "description",
                                    site.get("description"),
                                    "language",
                                    "zh-CN",
                                    "authors",
                                    List.of(map("name", site.get("author"))),
                                    "items",
                                    items)));
        }
        var result =
                new StringBuilder(
                        "<?xml version=\"1.0\" encoding=\"utf-8\"?><rss version=\"2.0\""
                                + " xmlns:atom=\"http://www.w3.org/2005/Atom\""
                                + " xmlns:content=\"http://purl.org/rss/1.0/modules/content/\"><channel>");
        result.append(tag("title", title))
                .append(tag("link", origin + "/"))
                .append(tag("description", site.get("description")))
                .append(tag("language", "zh-hans"));
        result.append("<atom:link href=\"").append(Pages.escape(link))
                .append("\" rel=\"self\" type=\"application/rss+xml\"/>");
        posts.stream()
                .flatMap(post -> java.util.stream.Stream.of(post.get("updated"), post.get("publish_at")))
                .filter(Objects::nonNull)
                .map(Database::instant)
                .max(Comparator.naturalOrder())
                .ifPresent(updated -> result.append(tag("lastBuildDate", rfc(updated))));
        for (var post : posts) {
            result.append("<item>")
                    .append(tag("title", post.get("title")))
                    .append(tag("link", origin + post.get("get_absolute_url")))
                    .append(tag("description", post.get("excerpt")))
                    .append(tag("pubDate", rfc(post.get("publish_at"))))
                    .append(tag("guid", origin + post.get("get_absolute_url")));
            for (String name : feedTopics(post)) {
                result.append(tag("category", name));
            }
            if (full) {
                result.append(tag("content:encoded", feedArticle(post, origin)));
            }
            result.append("</item>");
        }
        return xml("application/rss+xml", result.append("</channel></rss>").toString());
    }

    /**
     * 汇总订阅条目的分类名和标签名，移除重复项。
     *
     * @param post 已装配分类和标签的文章
     * @return 可用于 RSS 和 JSON Feed 的主题名称
     */
    private static Set<String> feedTopics(Map<String, Object> post) {
        var names = new LinkedHashSet<String>();
        String subject = category(post, "name");
        if (!subject.isBlank()) {
            names.add(subject);
        }
        for (var label : tags(post)) {
            String name = string(label.get("name"));
            if (!name.isBlank()) {
                names.add(name);
            }
        }
        return names;
    }

    /**
     * 复用站内 Markdown 安全渲染，将图片与链接换为阅读器可访问的绝对地址。
     *
     * @param post 待输出全文的文章
     * @param origin 站点对外根地址
     * @return 带可独立访问的链接和媒体路径的 HTML
     */
    private String feedArticle(Map<String, Object> post, String origin) {
        var rendered = markdown.render(fallback(post, "body", "excerpt", "title")).html();
        var document = org.jsoup.Jsoup.parseBodyFragment(rendered, origin + post.get("get_absolute_url"));
        var links = document.select("[href], [src]");
        for (var element : links) {
            for (String attribute : List.of("href", "src")) {
                String absolute = element.absUrl(attribute);
                if (!absolute.isEmpty()) {
                    element.attr(attribute, absolute);
                }
            }
        }
        return document.body().html();
    }

    /**
     * 提供搜索引擎抓取规则和站点地图地址。
     *
     * @param req 本次页面或接口请求
     * @return 包含站点地图入口的 robots.txt 文本响应
     */
    @GetMapping("/robots.txt")
    ResponseEntity<String> robots(HttpServletRequest req) {
        return text(
                200,
                "User-agent: *\nDisallow: /admin/\nSitemap: "
                        + publicAddress.origin(req)
                        + "/sitemap.xml\n");
    }

    /**
     * 按当前来源生成公开文章和页面的站点地图。
     *
     * @param req 本次页面或接口请求
     * @return 含公开栏目、文章、书目与独立页地址的 XML 响应
     */
    @GetMapping("/sitemap.xml")
    ResponseEntity<String> sitemap(HttpServletRequest req) {
        var origin = publicAddress.origin(req);
        var result =
                new StringBuilder(
                        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><urlset"
                                + " xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">");
        for (var route :
                List.of(
                        "/",
                        "/articles/",
                        "/notes/",
                        "/knowledge/",
                        "/library/",
                        "/projects/",
                        "/archive/",
                        "/categories/",
                        "/tags/",
                        "/about/",
                        "/links/")) {
            result.append("<url>").append(tag("loc", origin + route)).append("</url>");
        }
        for (var row : db.rows("select slug from blog_librarybook order by title,id")) {
            result.append("<url>")
                    .append(tag("loc", origin + "/library/" + path(row.get("slug")) + "/"))
                    .append("</url>");
        }
        for (var post : content.publicPosts()) {
            result.append("<url>")
                    .append(tag("loc", origin + post.get("get_absolute_url")))
                    .append(tag("lastmod", time(post.get("updated"))))
                    .append("</url>");
        }
        for (var row : db.rows("select slug,updated from blog_page where public=true")) {
            result.append("<url>")
                    .append(tag("loc", origin + "/page/" + path(row.get("slug")) + "/"))
                    .append(tag("lastmod", time(row.get("updated"))))
                    .append("</url>");
        }
        return xml("application/xml", result.append("</urlset>").toString());
    }

    /**
     * 依次查找第一个非空显示字段。
     *
     * @param row 包含候选字段的记录
     * @param keys 按显示优先级排列的字段名
     * @return 首个非空文本，所有候选项都为空时返回空字符串
     */
    private String fallback(Map<String, Object> row, String... keys) {
        for (var k : keys) {
            if (!string(row.get(k)).isEmpty()) {
                return string(row.get(k));
            }
        }
        return "";
    }

    /**
     * 按 RSS 允许的日期格式生成时间。
     *
     * @param value 待写入 RSS 订阅的时间
     * @return UTC 时区的 RFC 1123 时间文本
     */
    private String rfc(Object value) {
        return DateTimeFormatter.RFC_1123_DATE_TIME.format(instant(value).atZone(ZoneOffset.UTC));
    }

    /**
     * 输出可用于页面机器读取的 ISO 时间。
     *
     * @param value 文章或页面的日期时间值
     * @return 带 UTC 偏移的 ISO 时间字符串，空输入返回空字符串
     */
    static String time(Object value) {
        return value == null
                ? ""
                : instant(value)
                        .atOffset(ZoneOffset.UTC)
                        .format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
                        .replace("Z", "+00:00");
    }

    /**
     * 对 XML 元素内容转义并组装元素。
     *
     * @param name 程序指定的元素名称
     * @param value 需要转义的元素内容
     * @return 包含转义文本和起止标签的 XML 片段
     */
    static String tag(String name, Object value) {
        return "<" + name + ">" + Pages.escape(value) + "</" + name + ">";
    }

    /**
     * 取得并去掉表单字段首尾空白。
     *
     * @param req 本次页面或接口请求
     * @param name 要读取的请求参数名
     * @return 去掉首尾空白的文本，字段缺失时返回空字符串
     */
    static String param(HttpServletRequest req, String name) {
        return string(req.getParameter(name)).strip();
    }

    /**
     * 返回站点使用的临时导航响应。
     *
     * @param url 调用方已确定的跳转目标
     * @return 带目标位置的 HTTP 302 响应
     */
    static ResponseEntity<String> redirect(String url) {
        return ResponseEntity.status(302).location(URI.create(url)).build();
    }

    /**
     * 返回指定状态的纯文本响应。
     *
     * @param code HTTP 状态码
     * @param value 响应正文
     * @return UTF-8 编码的纯文本响应
     */
    static ResponseEntity<String> text(int code, String value) {
        return ResponseEntity.status(code)
                .contentType(new MediaType("text", "plain", StandardCharsets.UTF_8))
                .body(value);
    }

    /**
     * 将校验信息转换为可安全渲染的错误列表。
     *
     * @param value 校验失败时给用户的提示文本
     * @return 可供表单展示的错误列表 HTML
     */
    static String errors(String value) {
        return "<ul class=\"errorlist\"><li>" + Pages.escape(value) + "</li></ul>";
    }

    /**
     * 为已经组装好的 XML 指定响应类型，不再重复转义文档。
     *
     * @param type RSS 或站点地图的媒体类型
     * @param value 已完成元素转义的 XML 文档
     * @return 带指定媒体类型和 XML 内容的成功响应
     */
    static ResponseEntity<String> xml(String type, String value) {
        return ResponseEntity.ok().contentType(MediaType.parseMediaType(type)).body(value);
    }
}
