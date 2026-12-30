package cn.alexb.blog.web;

import static cn.alexb.blog.service.BlogContent.*;
import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.HomeTools;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.util.ExternalUrls;
import cn.alexb.blog.view.Markdown;
import cn.alexb.blog.view.Pages;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.text.Collator;
import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.*;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * 处理前台各栏目列表、知识检索与独立页面。
 *
 * <p>首页模型由 {@link HomeTools} 与 {@link HomeAccounts} 补齐。搜索评分、筛选和高亮片段在本类组装，字段由 {@code blog-list.vue} 及其子组件消费。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@RestController
public class CatalogPages {
    /** 服务器维护的首页候选图片及署名，仅在加载类时读取。 */
    private static final String SCENES = readScenes();

    /** 只解析一次固定摄影目录，各次首页请求共享只读选项。 */
    private static final List<Map<String, Object>> SCENE_OPTIONS =
                org.jsoup.Jsoup.parse(SCENES)
                        .select("[data-scene-id]")
                        .stream()
                        .map(
                                el ->
                                        map(
                                                "id",
                                                el.attr("data-scene-id"),
                                                "src",
                                                el.attr("data-scene-src"),
                                                "label",
                                                el.attr("data-scene-label"),
                                                "credit",
                                                el.attr("data-scene-credit"),
                                                "url",
                                                el.attr("data-scene-url")))
                        .toList();

    /**
     * 从站点资源读取摄影目录，供首页生成场景列表。
     *
     * @return 带有场景属性的目录片段
     */
    private static String readScenes() {
        try (var input = new org.springframework.core.io.ClassPathResource("scenes.html").getInputStream()) {
            return new String(input.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        } catch (java.io.IOException failure) {
            throw new IllegalStateException("无法读取首页场景", failure);
        }
    }

    /** 热门搜索只累计已公开的分类和标签，站点进程保留近七天汇总。 */
    private final NavigableMap<LocalDate, Map<String, Integer>> topicCounts = new TreeMap<>();

    /** 沿用旧表结构的数据库访问对象。 */
    final Database db;

    /** 读取文章和站点设置并转换页面数据的业务对象。 */
    final BlogContent content;

    /** 运行端口、时区和上传目录的配置来源。 */
    final BlogSettings settings;

    /** 生成页面和错误响应数据的工厂。 */
    final Pages views;

    /** 文章正文及编辑器预览共用的 Markdown 渲染器。 */
    final Markdown markdown;

    /** 首页系统链接及网页搜索配置。 */
    final HomeTools homeTools;

    /** 在生成页面数据前过滤登录专用导航。 */
    private final SessionGate access;

    /** 首页用户的私有导航偏好，独立于站长维护的公共链接。 */
    private final HomeAccounts accounts;

    /** 生成与实际站点入口一致的本站友链名片地址。 */
    private final PublicAddress publicAddress;

    /**
     * 组合公开内容、首页设置和当前访问身份，用于生成各栏目页面。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param content 统一装配文章、栏目和站点展示数据的服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param views 组装页面 JSON 模型和响应头的服务
     * @param markdown 生成正文 HTML、锚点和阅读时间的 Markdown 服务
     * @param homeTools 提供首页导航、布局和搜索设置的服务
     * @param accounts 读取当前用户的个人导航设置
     * @param access 当前账号和后台访问权限的查询入口
     * @param publicAddress 生成与站点设置一致的对外地址
     */
    CatalogPages(
            Database db,
            BlogContent content,
            BlogSettings settings,
            Pages views,
            Markdown markdown,
            HomeTools homeTools,
            SessionGate access,
            HomeAccounts accounts,
            PublicAddress publicAddress) {
        this.accounts = accounts;
        this.access = access;
        this.db = db;
        this.content = content;
        this.settings = settings;
        this.views = views;
        this.markdown = markdown;
        this.homeTools = homeTools;
        this.publicAddress = publicAddress;
    }

    /**
     * 编排首页置顶、最近更新、笔记、项目和快捷入口。
     *
     * @param req 本次页面或接口请求
     * @return 按访客或工作人员可见范围编排的首页
     */
    @GetMapping("/")
    ResponseEntity<String> home(HttpServletRequest req) {
        var now = Instant.now();
        var latest = summaries(content.posts("BlogContentMapper.listLatest", now));
        // 首页展示栏只读取带有显式置顶时间的公开作品，覆盖全部文章类型。
        var pinned = content.pinnedPosts(now);
        var featured = (pinned.isEmpty() ? latest : pinned).stream().findFirst().orElse(null);
        var more = pinned.stream().skip(1).limit(2).toList();
        var shortcuts = homeTools.read();
        var engine = shortcuts.engine("");
        var profile = shortcuts.profile();
        var user = access.user(req);
        boolean guestView = access.guestView(req);
        boolean personal = user.staff() && !guestView;
        var links = shortcuts.links().stream().filter(link -> personal || !link.members()).toList();
        var notes = select(latest, p -> "note".equals(p.get("kind")));
        var day = java.time.LocalDate.now(settings.zone()).toEpochDay();
        return views.page(
                req,
                "blog-home",
                map(
                        "featured",
                        featured,
                        "more_pinned",
                        more,
                        "pinned_posts",
                        pinned,
                        "body_class",
                        "portal layout-" + profile.layout(),
                        "layout",
                        profile.layout(),
                        "modules",
                        profile.modules(),
                        "personal",
                        personal,
                        "navigationAccount",
                        user.id() > 0 && !guestView ? accounts.snapshot(user) : null,
                        "scenes",
                        SCENE_OPTIONS,
                        "rotation",
                        profile.rotation(),
                        "review",
                        notes.isEmpty() ? null : notes.get(Math.floorMod(day, notes.size())),
                        "notes",
                        take(select(latest, p -> "note".equals(p.get("kind"))), 3),
                        "projects",
                        take(content.projects(), 2),
                        "friend_links",
                        profile.modules().contains("projects") ? take(friendLinks(), 2) : List.of(),
                        "system_links",
                        links,
                        "links_configured",
                        homeTools.hasConfiguredLinks(),
                        "web_search_engines",
                        shortcuts.mode().engines.stream()
                                .map(value -> HomeTools.option(value.key(), value.label))
                                .toList(),
                        "web_search_default",
                        engine == null ? "" : engine.key(),
                        "web_search_max",
                        HomeTools.MAX_QUERY));
    }

    /**
     * 按栏目筛选公开文章、笔记或阅读内容。
     *
     * @param req 本次页面或接口请求
     * @return 对应请求路径的分页内容列表
     */
    @GetMapping({"/articles/", "/notes/", "/reading/"})
    ResponseEntity<String> list(HttpServletRequest req) {
        var posts = content.publicPosts();
        var readingBinding =
                db.optional("CatalogPagesMapper.listSelectSiteCategoryBinding");
        return switch (req.getRequestURI()) {
            case "/articles/" ->
                    listing(
                            req,
                            "文章",
                            "技术、实践与随想。",
                            select(posts, p -> "article".equals(p.get("kind"))),
                            Map.of());
            case "/notes/" ->
                    listing(
                            req,
                            "学习笔记",
                            "随手记下的知识、实验和复盘。",
                            select(posts, p -> "note".equals(p.get("kind"))),
                            Map.of());
            default ->
                    listing(
                            req,
                            "阅读",
                            "书页里读到的，也带回日常。",
                            select(
                                    posts,
                                    p ->
                                            readingBinding != null
                                                    && sameId(
                                                            p.get("category_id"),
                                                            readingBinding.get("category_id"))
                                                    && !"library".equals(p.get("kind"))),
                            Map.of());
        };
    }

    /**
     * 统一检索公开文章、独立页面和项目。分类和标签可进一步筛选文章。
     *
     * @param req 本次页面或接口请求
     * @param text 搜索框中的原始查询词
     * @param type 内容类型筛选值
     * @param requestedCategory 分类筛选的标识
     * @param requestedTag 标签筛选的标识
     * @param requestedSort 相关度、最新或标题顺序
     * @param format 命令面板请求精简结果时提交 quick
     * @return 带命中片段、筛选条件和内容推荐的分页结果
     */
    @GetMapping("/search/")
    ResponseEntity<String> search(
            HttpServletRequest req,
            @RequestParam(name = "q", defaultValue = "") String text,
            @RequestParam(name = "type", defaultValue = "") String type,
            @RequestParam(name = "category", defaultValue = "") String requestedCategory,
            @RequestParam(name = "tag", defaultValue = "") String requestedTag,
            @RequestParam(name = "sort", defaultValue = "") String requestedSort,
            @RequestParam(defaultValue = "") String format) {
        String query = limit(text.strip(), 100);
        String kind =
                KINDS.containsKey(type) || Set.of("page", "project").contains(type) ? type : "";
        String category = limit(requestedCategory.strip(), 100);
        String tag = limit(requestedTag.strip(), 100);
        String sort = Set.of("latest", "title").contains(requestedSort) ? requestedSort : "";
        boolean browsing =
                !query.isEmpty() || !kind.isEmpty() || !category.isEmpty() || !tag.isEmpty()
                        || !sort.isEmpty();

        var posts = content.publicPosts();
        var categories =
                searchOptions(
                        posts.stream()
                                .map(row -> row.get("category"))
                                .filter(Map.class::isInstance)
                                .map(row -> (Map<?, ?>) row));
        var availableTags = searchOptions(posts.stream().flatMap(row -> tags(row).stream()));
        var documents = searchDocuments(posts);
        var matches = new ArrayList<Map<String, Object>>();
        if (browsing) {
            var terms = terms(query);
            for (var row : documents) {
                if ((!kind.isEmpty() && !kind.equals(row.get("kind")))
                        || (!category.isEmpty() && !category.equals(category(row, "slug")))
                        || (!tag.isEmpty()
                                && tags(row).stream().noneMatch(t -> tag.equals(t.get("slug"))))) {
                    continue;
                }
                int rank = score(row, terms);
                if (rank >= 0) {
                    row.put("search_rank", rank);
                    matches.add(row);
                }
            }
            matches.sort(searchOrder(sort));
        }
        if ("quick".equals(format)) {
            var items = matches.stream().limit(6).map(row -> map("title", row.get("title"),
                    "url", row.get("get_absolute_url"), "kind", row.get("get_kind_display"))).toList();
            return ResponseEntity.ok()
                    .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                    .header("Cache-Control", "no-store")
                    .body(db.json(items));
        }
        boolean countTopic =
                !matches.isEmpty()
                        && kind.isEmpty()
                        && category.isEmpty()
                        && tag.isEmpty()
                        && sort.isEmpty()
                        && Set.of("", "1").contains(string(req.getParameter("page")));
        var hot = popularTopics(categories, availableTags, countTopic ? query : "");
        var suggested =
                matches.isEmpty()
                        ? take(documents.stream().sorted(NEWEST).toList(), 5).stream()
                                .map(
                                        row ->
                                                map(
                                                        "title",
                                                        row.get("title"),
                                                        "url",
                                                        row.get("get_absolute_url")))
                                .toList()
                        : List.of();
        return listing(
                req,
                "站内搜索",
                "",
                matches,
                map(
                        "query",
                        query,
                        "kind",
                        kind,
                        "selected_category",
                        category,
                        "selected_tag",
                        tag,
                        "selected_sort",
                        sort,
                        "categories",
                        categories,
                        "available_tags",
                        availableTags,
                        "browsing",
                        browsing,
                        "popular_topics",
                        hot,
                        "suggested",
                        suggested,
                        "show_search",
                        true,
                        "noindex",
                        true,
                        "kinds",
                        List.of(
                                List.of("", "全部内容"),
                                List.of("article", "文章"),
                                List.of("note", "笔记"),
                                List.of("reference", "知识库"),
                                List.of("library", "馆藏文章"),
                                List.of("page", "独立页面"),
                                List.of("project", "项目"))));
    }

    /**
     * 将独立页与项目投影为文章搜索使用的统一字段。
     *
     * @param posts 已公开的文章和笔记
     * @return 可匹配和排序的公开内容
     */
    private List<Map<String, Object>> searchDocuments(List<Map<String, Object>> posts) {
        var rows = new ArrayList<>(posts);
        for (var source :
                db.rows("CatalogPagesMapper.searchDocumentsSelectPage")) {
            rows.add(
                    map(
                            "id",
                            source.get("id"),
                            "title",
                            source.get("title"),
                            "slug",
                            source.get("slug"),
                            "excerpt",
                            source.get("description"),
                            "body",
                            source.get("body"),
                            "publish_at",
                            source.get("updated"),
                            "kind",
                            "page",
                            "get_kind_display",
                            "独立页面",
                            "tags",
                            Map.of("all", List.of()),
                            "get_absolute_url",
                            "/page/" + path(source.get("slug")) + "/"));
        }
        for (var source : content.projects()) {
            rows.add(
                    map(
                            "id",
                            source.get("id"),
                            "title",
                            source.get("name"),
                            "slug",
                            source.get("repository"),
                            "excerpt",
                            source.get("display_description"),
                            "body",
                            source.get("display_technology"),
                            "publish_at",
                            source.get("synced"),
                            "kind",
                            "project",
                            "get_kind_display",
                            "项目",
                            "tags",
                            Map.of("all", List.of()),
                            "get_absolute_url",
                            "/projects/#project-" + path(source.get("id"))));
        }
        return rows;
    }

    /**
     * 从公开文章中提取可用的分类和标签。
     *
     * @param rows 当前可见的分类或标签行
     * @return 由标识和名称组成的去重列表
     */
    private static List<List<String>> searchOptions(Stream<? extends Map<?, ?>> rows) {
        return rows.map(row -> List.of(string(row.get("slug")), string(row.get("name"))))
                .distinct()
                .sorted(Comparator.comparing(value -> value.get(1), String.CASE_INSENSITIVE_ORDER))
                .toList();
    }

    /**
     * 生成稳定的结果顺序。标题排序沿用简体中文语序，时间相同时继续按类型比较。
     *
     * @param sort 搜索表单选择的排序方式
     * @return 搜索结果比较器
     */
    private static Comparator<Map<String, Object>> searchOrder(String sort) {
        var stable = NEWEST.thenComparing(row -> string(row.get("kind")));
        return switch (sort) {
            case "latest" -> stable;
            case "title" ->
                    Comparator.<Map<String, Object>, String>comparing(
                                    row -> string(row.get("title")),
                                    Collator.getInstance(Locale.SIMPLIFIED_CHINESE))
                            .thenComparing(stable);
            default ->
                    Comparator.<Map<String, Object>>comparingInt(
                                    row -> -(int) row.get("search_rank"))
                            .thenComparing(stable);
        };
    }

    /**
     * 只为精确匹配公开标签或分类的标准名称记数。其余搜索词不进入热词统计。
     *
     * @param categories 当前有公开文章的分类
     * @param tags 当前有公开文章的标签
     * @param query 本次可累计的检索词，不累计时为空
     * @return 近七天累计至少三次的前六个公开热点词
     */
    private synchronized List<String> popularTopics(
            List<List<String>> categories, List<List<String>> tags, String query) {
        var today = LocalDate.now(settings.zone());
        topicCounts.headMap(today.minusDays(6), false).clear();
        var labels = new LinkedHashMap<String, String>();
        Stream.concat(categories.stream(), tags.stream())
                .forEach(
                        option ->
                                labels.putIfAbsent(
                                        option.get(1).toLowerCase(Locale.ROOT), option.get(1)));
        var normalized = query.toLowerCase(Locale.ROOT);
        if (!normalized.isEmpty() && labels.containsKey(normalized)) {
            topicCounts
                    .computeIfAbsent(today, ignored -> new HashMap<>())
                    .merge(
                            normalized,
                            1,
                            (previous, added) -> Math.min(previous + added, 1_000_000));
        }
        var totals = new HashMap<String, Integer>();
        for (var day : topicCounts.values()) {
            day.keySet().retainAll(labels.keySet());
            day.forEach((label, count) -> totals.merge(label, count, Integer::sum));
        }
        return totals.entrySet().stream()
                .filter(entry -> entry.getValue() >= 3)
                .sorted(
                        Map.Entry.<String, Integer>comparingByValue()
                                .reversed()
                                .thenComparing(Map.Entry.comparingByKey()))
                .limit(6)
                .map(entry -> labels.get(entry.getKey()))
                .toList();
    }

    /**
     * 返回浏览器本地阅读历史的页面容器。
     *
     * @param req 本次页面或接口请求
     * @return 由浏览器填充的收藏及最近阅读页面
     */
    @GetMapping("/reading-list/")
    ResponseEntity<String> readingList(HttpServletRequest req) {
        return views.page(req, "blog-reading_list", map("title", "我的阅读", "noindex", true));
    }

    /**
     * 说明认证 Cookie、设备数据、访问统计与读者可使用的设置。
     *
     * @param req 当前页面请求
     * @return 网站的隐私与浏览器存储说明
     */
    @GetMapping("/privacy/")
    ResponseEntity<String> privacy(HttpServletRequest req) {
        return views.page(req, "blog-privacy", map("title", "隐私与浏览器存储",
                "analytics_enabled", !"0".equals(settings.get("BLOG_ANALYTICS", "1"))));
    }

    /**
     * 按分类和关键词生成 Java 知识库索引。
     *
     * @param req 本次页面或接口请求
     * @param text 知识库检索词
     * @param rawTopic 技术分类的原始筛选值
     * @return 包含技术分类、关键词和条目列表的知识库页
     */
    @GetMapping("/knowledge/")
    ResponseEntity<String> knowledge(
            HttpServletRequest req,
            @RequestParam(name = "q", defaultValue = "") String text,
            @RequestParam(name = "topic", defaultValue = "") String rawTopic) {
        String query = limit(text.strip(), 100), topic = limit(rawTopic, 70);
        var terms = terms(query);
        var posts = select(content.publicPosts(), p -> "reference".equals(p.get("kind")));
        var categories =
                posts.stream()
                        .filter(p -> p.get("category") != null)
                        .map(p -> (Map<?, ?>) p.get("category"))
                        .distinct()
                        .sorted(Comparator.comparing(c -> string(c.get("slug"))))
                        .toList();
        var results =
                posts.stream()
                        .filter(
                                p ->
                                        (topic.isEmpty()
                                                        || "general".equals(topic)
                                                                && p.get("category") == null
                                                        || topic.equals(category(p, "slug")))
                                                && score(p, terms) >= 0)
                        .sorted(
                                Comparator.<Map<String, Object>, String>comparing(
                                                p -> category(p, "slug"))
                                        .thenComparingInt(p -> -score(p, terms))
                                        .thenComparingLong(p -> number(p.get("id"))))
                        .toList();
        summaries(results);
        var groups = new LinkedHashMap<Object, List<Map<String, Object>>>();
        results.forEach(
                p -> groups.computeIfAbsent(p.get("category"), key -> new ArrayList<>()).add(p));
        return views.page(
                req,
                "blog-knowledge",
                map(
                        "title",
                        "Java 全栈知识库",
                        "description",
                        "按技术栈检索 Java 全栈教程、速查示例和官方文档。",
                        "groups",
                        groups.entrySet().stream()
                                .map(e -> Arrays.asList(e.getKey(), e.getValue()))
                                .toList(),
                        "topics",
                        categories,
                        "entry_count",
                        results.size(),
                        "total_entries",
                        posts.size(),
                        "topic",
                        topic,
                        "query",
                        query,
                        "noindex",
                        !query.isEmpty() || !topic.isEmpty(),
                        "has_general",
                        posts.stream().anyMatch(p -> p.get("category") == null)));
    }

    /**
     * 展示公开的馆藏文章或指定书目的关联内容。
     *
     * @param req 本次页面或接口请求
     * @param slug 书目路径标识，缺省时列出整个书架
     * @return 书架或单本书的文章列表，找不到指定书目时返回 404
     */
    @GetMapping({"/library/", "/library/{slug}/"})
    ResponseEntity<String> library(
            HttpServletRequest req, @PathVariable(required = false) String slug) {
        var posts = summaries(content.posts("BlogContentMapper.listLibrary", Instant.now()));
        var item =
                slug == null
                        ? null
                        : book(db.optional("CatalogPagesMapper.librarySelectLibrarybook", slug));
        if (slug != null && item == null) {
            return oldSlug(req, "librarybook", slug);
        }
        List<Map<String, Object>> books = List.of();
        if (item == null) {
            books = db.rows("CatalogPagesMapper.librarySelectLibrarybook2");
            for (var row : books) {
                book(row);
                row.put(
                        "article_count",
                        posts.stream()
                                .filter(p -> sameId(p.get("library_book_id"), row.get("id")))
                                .count());
            }
        } else {
            posts = select(posts, p -> sameId(p.get("library_book_id"), item.get("id")));
        }
        return views.page(
                req,
                "blog-library",
                map(
                        "title",
                        item == null ? "图书馆" : item.get("title"),
                        "book",
                        item,
                        "books",
                        books,
                        "page",
                        page(posts, req.getParameter("page"), 12),
                        "route_name",
                        item == null ? "library" : "library_book"));
    }

    /**
     * 列出分类和标签，或显示一项所关联的公开内容。
     *
     * @param req 本次页面或接口请求
     * @param slug 可选的分类或标签标识
     * @return 分类或标签索引、匹配的文章列表，或标识不存在时的 404 页面
     */
    @GetMapping({"/categories/", "/categories/{slug}/", "/tags/", "/tags/{slug}/"})
    ResponseEntity<String> taxonomy(
            HttpServletRequest req, @PathVariable(required = false) String slug) {
        boolean category = req.getRequestURI().startsWith("/categories/");
        var title = category ? "分类" : "标签";
        var table = category ? "blog_category" : "blog_tag";
        var posts = content.publicPosts();
        if (slug != null) {
            var row = db.optional("CatalogPagesMapper.getTaxonomyEntry", table, slug);
            return row == null
                    ? oldSlug(req, category ? "category" : "tag", slug)
                    : listing(
                            req,
                            string(row.get("name")),
                            title,
                            select(
                                    posts,
                                    p ->
                                            category
                                                    ? slug.equals(category(p, "slug"))
                                                    : tags(p).stream()
                                                            .anyMatch(
                                                                    t ->
                                                                            slug.equals(
                                                                                    t.get(
                                                                                            "slug")))),
                            map("feed_query", (category ? "category=" : "tag=") + path(slug)));
        }
        var items = new ArrayList<Map<String, Object>>();
        for (var row : db.rows("CatalogPagesMapper.listTaxonomyEntries", table)) {
            long count =
                    posts.stream()
                            .filter(
                                    p ->
                                            category
                                                    ? sameId(p.get("category_id"), row.get("id"))
                                                    : tags(p).stream()
                                                            .anyMatch(
                                                                    t ->
                                                                            sameId(
                                                                                    t.get("id"),
                                                                                    row.get("id"))))
                            .count();
            if (count > 0) {
                row.put("entries", count);
                items.add(row);
            }
        }
        return views.page(
                req,
                "blog-taxonomy",
                map("title", title, "kind", category ? "category" : "tag", "items", items));
    }

    /**
     * 生成归档月份索引或指定月份的公开记录。
     *
     * @param req 本次页面或接口请求
     * @param year 可选的归档年份
     * @param month 与年份配套的月份
     * @return 月份索引或该月的文章列表，年月无效时返回 404
     */
    @GetMapping({"/archive/", "/archive/{year}/{month}/"})
    ResponseEntity<String> archive(
            HttpServletRequest req,
            @PathVariable(required = false) String year,
            @PathVariable(required = false) String month) {
        var posts = content.publicPosts();
        if (year != null) {
            try {
                var date = YearMonth.of(Integer.parseInt(year), Integer.parseInt(month));
                if (date.getYear() < 1 || date.getYear() > 9999) {
                    return views.missing(req);
                }
                return listing(
                        req,
                        date.getYear() + " 年 " + date.getMonthValue() + " 月",
                        "文章归档",
                        select(posts, p -> month(p).equals(date)),
                        Map.of());
            } catch (IllegalArgumentException | java.time.DateTimeException e) {
                return views.missing(req);
            }
        }
        return views.page(
                req,
                "blog-archive",
                map(
                        "title",
                        "归档",
                        "months",
                        posts.stream()
                                .map(this::month)
                                .distinct()
                                .sorted(Comparator.reverseOrder())
                                .map(
                                        date ->
                                                map(
                                                        "year",
                                                        date.getYear(),
                                                        "month",
                                                        date.getMonthValue()))
                                .toList()));
    }

    /**
     * 读取指定的独立页面或站点关于信息。
     *
     * @param req 本次页面或接口请求
     * @param slug 独立页标识，缺省时使用站点介绍
     * @return 已渲染的独立页，指定页面不可用时返回 404
     */
    @GetMapping({"/about/", "/page/{slug}/"})
    ResponseEntity<String> page(
            HttpServletRequest req, @PathVariable(required = false) String slug) {
        if (slug == null) {
            return views.page(
                    req,
                    "blog-page",
                    map(
                            "title",
                            "关于我",
                            "about",
                            true,
                            "html",
                            markdown.render(string(content.site().get("introduction"))).html()));
        }
        var page = db.optional("CatalogPagesMapper.pageSelectPage", slug);
        return page == null
                ? oldSlug(req, "page", slug)
                : views.page(
                        req,
                        "blog-page",
                        map(
                                "title",
                                page.get("title"),
                                "description",
                                page.get("description"),
                                "html",
                                markdown.render(string(page.get("body"))).html()));
    }

    /**
     * 已改名的栏目对象按历史地址跳转，普通未知地址仍返回站点 404。
     *
     * @param req 本次页面请求
     * @param model 记录历史地址的模型
     * @param slug 旧的地址标识
     * @return 永久跳转或站点 404 页面
     */
    private ResponseEntity<String> oldSlug(HttpServletRequest req, String model, String slug) {
        var redirect =
                db.optional(
                        "CatalogPagesMapper.oldSlugSelectSlugRedirect",
                        model,
                        slug);
        if (redirect == null) {
            return views.missing(req);
        }
        return ResponseEntity.status(301)
                .location(java.net.URI.create(string(redirect.get("target"))))
                .build();
    }

    /**
     * 展示公开项目与同步元数据。
     *
     * @param req 本次页面或接口请求
     * @return 按展示次序排列的项目页
     */
    @GetMapping("/projects/")
    ResponseEntity<String> projects(HttpServletRequest req) {
        return views.page(req, "blog-projects", map("title", "项目", "projects", content.projects()));
    }

    /**
     * 展示站长维护的友链。
     *
     * @param req 本次页面或接口请求
     * @return 按排序值和主键排列的友情链接页
     */
    @GetMapping("/links/")
    ResponseEntity<String> links(HttpServletRequest req) {
        var site = content.site();
        var ownUrl = publicAddress.origin(req);
        var name = string(site.get("name"));
        var description = string(site.get("description"));
        var copyText = "名称：" + name + "\n网址：" + ownUrl + "\n简介：" + description;
        return views.page(
                req,
                "blog-links",
                map(
                        "title",
                        "友链",
                        "links", friendLinks(),
                        "site_card", map(
                                "name", name,
                                "description", description,
                                "url", ownUrl,
                                "copy_text", copyText)));
    }

    /**
     * 按后台顺序读取友链，首页与友链页共用网址校验，过滤历史记录里的无效地址。
     *
     * @return 可公开展示的站点名称、简介与地址
     */
    private List<Map<String, Object>> friendLinks() {
        return db.rows("CatalogPagesMapper.friendLinksSelectLink").stream()
                        .map(
                                link -> {
                                    var safeUrl = ExternalUrls.normalize(string(link.get("url")));
                                    return map(
                                            "name", link.get("name"),
                                            "description", link.get("description"),
                                            "url", safeUrl);
                                })
                        .filter(link -> !string(link.get("url")).isEmpty())
                        .toList();
    }

    /**
     * 组装可分页的通用内容列表页面。
     *
     * @param req 本次页面或接口请求
     * @param title 列表标题
     * @param intro 列表开头的说明
     * @param posts 完成筛选和排序的全部候选文章
     * @param extra 调用方附加的模板字段
     * @return 带分页信息和可选搜索预览的栏目页
     */
    private ResponseEntity<String> listing(
            HttpServletRequest req,
            String title,
            String intro,
            List<Map<String, Object>> posts,
            Map<String, Object> extra) {
        var page = page(posts, req.getParameter("page"), 9);
        var parameters = new StringJoiner("&");
        req.getParameterMap()
                .forEach(
                        (k, values) -> {
                            if (!k.equals("page")) {
                                for (var value : values) {
                                    parameters.add(path(k) + "=" + path(value));
                                }
                            }
                        });
        var context =
                map("title", title, "intro", intro, "page", page, "params", parameters.toString());
        context.putAll(extra);
        if (flag(extra.get("show_search"))) {
            context.put("search_results", previews(pageRows(page), string(extra.get("query"))));
            // 搜索结果只传展示字段与命中片段，避免在首屏嵌入每篇文章的完整正文。
            page.put("object_list", List.of());
        } else {
            summaries(pageRows(page));
        }
        return views.page(req, "blog-list", context);
    }

    /**
     * 将有序列表切成一页，页码无法解析时取首页，数字越界时取末页。
     *
     * @param rows 全部待分页记录
     * @param raw 请求中的页码，从 1 开始
     * @param size 每页可容纳的记录数，必须大于零
     * @return 包含当前页数据、页数和前后翻页标志的模板对象
     */
    static Map<String, Object> page(List<Map<String, Object>> rows, String raw, int size) {
        int page, total = Math.max(1, (rows.size() + size - 1) / size);
        try {
            page = Integer.parseInt(string(raw));
        } catch (NumberFormatException e) {
            page = 1;
        }
        if (page < 1 || page > total) {
            page = total;
        }
        return map(
                "object_list",
                rows.subList(
                        Math.min(rows.size(), (page - 1) * size),
                        Math.min(rows.size(), page * size)),
                "number",
                page,
                "paginator",
                map("count", rows.size(), "num_pages", total),
                "has_previous",
                page > 1,
                "has_next",
                page < total,
                "has_other_pages",
                total > 1,
                "next_page_number",
                page + 1,
                "previous_page_number",
                page - 1);
    }

    /**
     * 取出分页对象的当前页记录。
     *
     * @param page 由分页方法建立的模板对象
     * @return 当前页对应的列表视图
     */
    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> pageRows(Map<String, Object> page) {
        return (List<Map<String, Object>>) page.get("object_list");
    }

    /**
     * 读取文章关联分类中的指定属性。
     *
     * @param row 已组装分类的文章
     * @param key 分类记录中的字段名
     * @return 指定分类字段的文本，未归类或缺失时为空字符串
     */
    public static String category(Map<String, Object> row, String key) {
        return row.get("category") instanceof Map<?, ?> value ? string(value.get(key)) : "";
    }

    /**
     * 比较不同 JDBC 数值类型表示的同一业务编号。
     *
     * @param a 待比较的第一个编号
     * @param b 待比较的第二个编号
     * @return 两个编号的字符串表示是否一致
     */
    public static boolean sameId(Object a, Object b) {
        return string(a).equals(string(b));
    }

    /**
     * 按 Unicode 码点截断站点搜索或展示字段。
     *
     * @param value 原始检索词或显示文本
     * @param max 允许保留的 Unicode 码点数
     * @return 原文或不拆分代理对的前缀
     */
    public static String limit(String value, int max) {
        return value.codePointCount(0, value.length()) <= max
                ? value
                : value.substring(0, value.offsetByCodePoints(0, max));
    }

    /**
     * 筛选符合当前栏目条件的记录。
     *
     * @param posts 当前可见的文章集合
     * @param rule 判断文章是否属于目标栏目的条件
     * @return 保持原有顺序的匹配文章列表
     */
    static List<Map<String, Object>> select(
            List<Map<String, Object>> posts, Predicate<Map<String, Object>> rule) {
        return posts.stream().filter(rule).toList();
    }

    /**
     * 按站点时区计算文章所属归档月份。
     *
     * @param p 包含发布时间的文章
     * @return 发布时间对应的本地年月
     */
    private YearMonth month(Map<String, Object> p) {
        return YearMonth.from(instant(p.get("publish_at")).atZone(settings.zone()));
    }

    /**
     * 将检索词拆分为可用于排序的关键词。
     *
     * @param raw 尚未按空白拆分的查询
     * @return 前十个非空词去重后的有序列表
     */
    private List<String> terms(String raw) {
        return Arrays.stream(raw.split("(?U)\\s+"))
                .filter(s -> !s.isBlank())
                .limit(10)
                .distinct()
                .toList();
    }

    /**
     * 判断正文或元数据是否包含检索词。
     *
     * @param text 待搜索的字段值
     * @param word 单个检索词
     * @return 忽略大小写时是否匹配
     */
    private boolean contains(Object text, String word) {
        return string(text).toLowerCase(Locale.ROOT).contains(word.toLowerCase(Locale.ROOT));
    }

    /**
     * 根据关键词命中字段计算内容相关度。
     *
     * @param p 待评分的公开内容
     * @param terms 已分词的查询条件
     * @return 所有词的字段权重之和，任一词未命中时为 -1
     */
    private int score(Map<String, Object> p, List<String> terms) {
        int score = 0;
        for (var term : terms) {
            boolean topic =
                    contains(category(p, "name"), term)
                            || contains(category(p, "slug"), term)
                            || tags(p).stream()
                                    .anyMatch(
                                            tag ->
                                                    contains(tag.get("name"), term)
                                                            || contains(tag.get("slug"), term));
            int value =
                    contains(p.get("title"), term)
                            ? 5
                            : contains(p.get("slug"), term)
                                    ? 4
                                    : topic ? 3 : contains(p.get("excerpt"), term) ? 2 : 0;

            // 必须命中全部搜索词。仅正文命中时保留结果，但不增加字段分值。
            if (value == 0 && !contains(p.get("body"), term)) {
                return -1;
            }
            score += value;
        }
        return score;
    }

    /**
     * 为结果准备命中片段与醒目标记。
     *
     * @param posts 当前搜索结果页的文章
     * @param text 用于构建高亮模式的搜索词
     * @return 带高亮标志的标题和摘要数据
     */
    private List<Map<String, Object>> previews(List<Map<String, Object>> posts, String text) {
        var terms = terms(text);
        var pattern =
                Pattern.compile(
                        terms.isEmpty()
                                ? "(?!)"
                                : terms.stream()
                                        .sorted(Comparator.comparingInt(String::length).reversed())
                                        .map(Pattern::quote)
                                        .collect(Collectors.joining("|")),
                        Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
        return posts.stream()
                .map(
                        p -> {
                            String teaser =
                                    string(p.get("excerpt")).strip().replaceAll("(?U)\\s+", " ");
                            var match = pattern.matcher(teaser);
                            boolean found = match.find();
                            if (!found) {
                                var body =
                                        string(p.get("body")).strip().replaceAll("(?U)\\s+", " ");
                                var candidate = pattern.matcher(body);
                                if (candidate.find()) {
                                    teaser = body;
                                    match = candidate;
                                    found = true;
                                }
                            }
                            int start = found ? Math.max(0, match.start() - 42) : 0;
                            int end =
                                    Math.min(
                                            teaser.length(),
                                            Math.max(start + 150, found ? match.end() + 20 : 0));
                            if (start > 0
                                    && Character.isLowSurrogate(teaser.charAt(start))
                                    && Character.isHighSurrogate(teaser.charAt(start - 1))) {
                                start--;
                            }
                            if (end < teaser.length()
                                    && end > 0
                                    && Character.isHighSurrogate(teaser.charAt(end - 1))
                                    && Character.isLowSurrogate(teaser.charAt(end))) {
                                end++;
                            }
                            var snippet =
                                    (start > 0 ? "…" : "")
                                            + teaser.substring(start, end)
                                            + (end < teaser.length() ? "…" : "");
                            return map(
                                    "post",
                                    map(
                                            "title",
                                            p.get("title"),
                                            "get_absolute_url",
                                            p.get("get_absolute_url"),
                                            "get_kind_display",
                                            p.get("get_kind_display"),
                                            "publish_at",
                                            p.get("publish_at"),
                                            "category",
                                            p.get("category")),
                                    "title",
                                    fragments(string(p.get("title")), pattern),
                                    "slug",
                                    pattern.matcher(string(p.get("slug"))).find()
                                            ? fragments(string(p.get("slug")), pattern)
                                            : List.of(),
                                    "snippet",
                                    fragments(snippet, pattern),
                                    "category",
                                    fragments(category(p, "name"), pattern),
                                    "tags",
                                    tags(p).stream()
                                            .map(
                                                    t ->
                                                            List.of(
                                                                    t,
                                                                    fragments(
                                                                            string(t.get("name")),
                                                                            pattern)))
                                            .toList());
                        })
                .toList();
    }

    /**
     * 生成需要高亮或按原样显示的文本片段。
     *
     * @param text 要分片的原始文本
     * @param pattern 匹配检索词的正则表达式
     * @return 按原顺序排列的文本和命中标志对
     */
    private List<List<?>> fragments(String text, Pattern pattern) {
        var parts = new ArrayList<List<?>>();
        var match = pattern.matcher(text);
        int end = 0;
        while (match.find()) {
            if (end < match.start()) {
                parts.add(List.of(text.substring(end, match.start()), false));
            }
            parts.add(List.of(match.group(), true));
            end = match.end();
        }
        if (end < text.length()) {
            parts.add(List.of(text.substring(end), false));
        }
        return parts;
    }
}
