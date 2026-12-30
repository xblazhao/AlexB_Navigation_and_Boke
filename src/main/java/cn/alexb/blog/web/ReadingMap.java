package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.HomeTools;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.view.Markdown;
import cn.alexb.blog.view.Pages;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.net.URI;
import java.util.*;
import java.util.concurrent.ThreadLocalRandom;

/**
 * 从当前可见文章构造知识关系图、双向引用和专栏，避免把撤稿或尚未发布的章节带入页面。
 *
 * <p>{@link BlogContent} 提供公开文章，旧别名用于解析正文引用。连线结构改动时，联查 {@code reading.js} 和 {@code blog-map.vue}。
 *
 * <p>创建日期 2026-12-14。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
class ReadingMap {
    /** 公开内容查询。 */
    private final BlogContent content;

    /** 从历史文章别名解析引用目标的数据库服务。 */
    private final Database db;

    /** 页面和错误响应。 */
    private final Pages pages;

    /** 复用正文的 Markdown 链接解析器。 */
    private final Markdown markdown;

    /** 站点公开域名用于识别绝对链接。 */
    private final BlogSettings settings;

    /** 按管理员配置的顺序读取专栏和章节。 */
    private final HomeTools tools;

    /** 本机打开知识图谱时也识别使用公网域名写入的站内引用。 */
    private final PublicAddress publicAddress;

    /** 当前访问者的账号，为订阅和阅读进度提供隔离。 */
    private final SessionGate access;

    /** 复用跨设备同步的章节阅读位置与专栏订阅。 */
    private final ReaderSync progress;

    /**
     * 将专栏配置与公开内容、历史别名和正文链接组织为同一组阅读关系。
     *
     * @param content 统一装配文章、栏目和站点展示数据的服务
     * @param db 站点业务数据的 JDBC 访问服务
     * @param pages 组装页面 JSON 模型和响应头的服务
     * @param markdown 生成正文 HTML、锚点和阅读时间的 Markdown 服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param tools 读取首页专栏配置的服务
     * @param publicAddress 生成对外链接时使用的站点地址服务
     * @param access 查询当前访问者的会话
     * @param progress 查询与更新账号的跨设备阅读记录
     */
    ReadingMap(
            BlogContent content,
            Database db,
            Pages pages,
            Markdown markdown,
            BlogSettings settings,
            HomeTools tools,
            PublicAddress publicAddress,
            SessionGate access,
            ReaderSync progress) {
        this.publicAddress = publicAddress;
        this.content = content;
        this.db = db;
        this.pages = pages;
        this.markdown = markdown;
        this.settings = settings;
        this.tools = tools;
        this.access = access;
        this.progress = progress;
    }

    /**
     * 从公开条目随机挑选一篇，空站进入归档。
     *
     * @return 跳向随机公开内容或空站归档页的响应
     */
    @GetMapping("/random/")
    ResponseEntity<Void> random() {
        var posts = content.publicPosts();
        String url =
                posts.isEmpty()
                        ? "/archive/"
                        : string(
                                posts.get(ThreadLocalRandom.current().nextInt(posts.size()))
                                        .get("get_absolute_url"));
        return ResponseEntity.status(302)
                .header("Cache-Control", "no-store")
                .location(URI.create(url))
                .build();
    }

    /**
     * 图节点只携带导航所需的公开摘要。
     *
     * @param post 包含正文和关联字段的文章记录
     * @return 供图谱展示的文章主键、标题、分类与站内链接
     */
    static Map<String, Object> summary(Map<String, Object> post) {
        return map(
                "id",
                number(post.get("id")),
                "title",
                post.get("title"),
                "url",
                post.get("get_absolute_url"),
                "category",
                CatalogPages.category(post, "name"),
                "kind",
                post.get("kind"));
    }

    /**
     * 从正文的站内链接找到目标主键，保留改名后的历史别名。
     *
     * @param req 本次页面或接口请求
     * @param posts 构图时允许出现的公开文章
     * @return 从文章主键到所引用公开文章主键集合的有向关系
     */
    private Map<Long, Set<Long>> edges(HttpServletRequest req, List<Map<String, Object>> posts) {
        var aliases = new HashMap<String, Long>();
        for (var row : db.rows("ReadingMapMapper.edgesSelectPostslug")) {
            aliases.put(string(row.get("slug")), number(row.get("post_id")));
        }
        var graph = new LinkedHashMap<Long, Set<Long>>();
        for (var post : posts) {
            graph.put(number(post.get("id")), new LinkedHashSet<>());
        }
        var origin = settings.origin(req);
        // 只比较主机和端口，避免把外站恰好相同的文章路径当成本站关系。
        var published = URI.create(publicAddress.origin(req)).getAuthority();
        for (var post : posts) {
            long id = number(post.get("id"));
            var base = URI.create(origin + post.get("get_absolute_url"));
            for (var link : markdown.references(string(post.get("body")))) {
                try {
                    var target = base.resolve(link);
                    if (!base.getAuthority().equalsIgnoreCase(target.getAuthority())
                            && !published.equalsIgnoreCase(target.getAuthority())) {
                        continue;
                    }
                    var path = target.getPath();
                    if (path == null || !path.matches("/post/[^/]+/?")) {
                        continue;
                    }
                    var key = aliases.get(path.substring(6).replaceFirst("/$", ""));
                    if (key != null && key != id && graph.containsKey(key)) {
                        graph.get(id).add(key);
                    }
                } catch (IllegalArgumentException ignored) {
                    // 单条不完整的草稿链接不影响整篇文章阅读。
                }
            }
        }
        return graph;
    }

    /**
     * 公开专栏按管理员指定顺序过滤已撤稿章节。
     *
     * @param posts 用于解析专栏章节的公开文章
     * @param current 当前文章主键，传入零时返回所有非空专栏
     * @return 按专栏和章节配置顺序排列的公开内容
     */
    private List<Map<String, Object>> columns(List<Map<String, Object>> posts, long current) {
        var available = new HashMap<Long, Map<String, Object>>();
        for (var post : posts) {
            available.put(number(post.get("id")), summary(post));
        }
        var result = new ArrayList<Map<String, Object>>();
        for (var column : tools.read().profile().series()) {

            // 图谱展示全部专栏，正文页只需要包含当前文章的专栏。
            if (current != 0 && !column.posts().contains(current)) {
                continue;
            }
            var chapters =
                    column.posts().stream().map(available::get).filter(Objects::nonNull).toList();
            if (!chapters.isEmpty()) {
                int index = 0;
                while (current != 0
                        && index < chapters.size()
                        && number(chapters.get(index).get("id")) != current) {
                    index++;
                }
                result.add(
                        map(
                                "name",
                                column.name(),
                                "chapters",
                                chapters,
                                "slug",
                                column.slug(),
                                "url",
                                "/series/" + column.slug() + "/",
                                "intro",
                                column.intro(),
                                "previous",
                                index > 0 ? chapters.get(index - 1) : null,
                                "next",
                                current != 0 && index + 1 < chapters.size()
                                        ? chapters.get(index + 1)
                                        : null));
            }
        }
        return result;
    }

    /**
     * 文章末尾分别列出引用和反向引用，图谱另含同分类推荐。
     *
     * @param req 本次页面或接口请求
     * @param posts 本次访问可见的候选文章
     * @param id 正文页对应的文章主键
     * @return 包含本文引用、反向引用和所属专栏的模板数据
     */
    Map<String, Object> forArticle(
            HttpServletRequest req, List<Map<String, Object>> posts, long id) {
        var graph = edges(req, posts);
        var outbound = new ArrayList<Object>();
        var inbound = new ArrayList<Object>();
        for (var post : posts) {
            long target = number(post.get("id"));
            if (graph.getOrDefault(id, Set.of()).contains(target)) {
                outbound.add(summary(post));
            }
            if (graph.get(target).contains(id)) {
                inbound.add(summary(post));
            }
        }
        return map("outbound", outbound, "inbound", inbound, "columns", columns(posts, id));
    }

    /**
     * 展示已发布的专栏目录或单专栏页面。个人订阅与章节进度跟随当前账号。
     *
     * @param req 当前浏览请求
     * @param slug 专栏地址标识，访问目录时为空
     * @return 目录、专栏详情或标准 404 页面
     */
    @GetMapping({"/series/", "/series/{slug:[a-z0-9-]{1,64}}/"})
    ResponseEntity<String> series(
            HttpServletRequest req, @PathVariable(name = "slug", required = false) String slug) {
        var columns = columns(content.publicPosts(), 0);
        var current = slug == null ? null : findColumn(columns, slug);
        if (slug != null && current == null) {
            var redirect =
                    db.optional(
                            "ReadingMapMapper.seriesSelectSlugRedirect",
                            slug);
            if (redirect != null) {
                return ResponseEntity.status(301)
                        .location(URI.create(string(redirect.get("target"))))
                        .build();
            }
            return pages.missing(req);
        }
        var account = access.user(req);
        var readerState = new HashMap<String, Map<String, Object>>();
        if (account.id() > 0) {
            for (var row : progress.records(account.id())) {
                String item = string(row.get("item"));
                if (item.startsWith("read:") || item.startsWith("series:")) {
                    readerState.put(item, row);
                }
            }
        }
        for (var column : columns) {
            column.put("subscribed", subscribed(readerState.get("series:" + column.get("slug"))));
        }
        if (current != null) {
            chapterProgress(current, readerState);
        } else {
            columns.sort(Comparator.comparing(column -> !flag(column.get("subscribed"))));
        }
        return pages.page(
                req,
                "blog-series",
                map(
                        "title",
                        current == null ? "文章专栏" : current.get("name"),
                        "description",
                        current == null ? "" : current.get("intro"),
                        "series_catalog",
                        current == null ? columns : List.of(),
                        "series_current",
                        current,
                        "series_owner",
                        account.id()),
                200,
                account.id() > 0 ? Map.of("Cache-Control", "private, no-store") : Map.of());
    }

    /**
     * 按提交的选择修改当前账号对已发布专栏的订阅。
     *
     * @param req 经过账号会话和 CSRF 过滤的请求
     * @param slug 专栏地址标识
     * @param expectedOwner 表单生成时的账号主键
     * @param subscribe 是否订阅，取消后保留最近修改时间
     * @return 更新后重新打开专栏或返回访问错误
     */
    @PostMapping("/account/series/{slug:[a-z0-9-]{1,64}}/")
    ResponseEntity<?> subscribe(
            HttpServletRequest req,
            @PathVariable String slug,
            @RequestParam(name = "owner") long expectedOwner,
            @RequestParam boolean subscribe) {
        var user = access.user(req);
        if (user.id() <= 0 || expectedOwner != user.id()) {
            return ResponseEntity.status(403).build();
        }
        var column = findColumn(columns(content.publicPosts(), 0), slug);
        if (column == null) {
            return pages.missing(req);
        }
        progress.subscribe(user.id(), slug, subscribe);
        return ReaderPages.redirect(string(column.get("url")));
    }

    /**
     * 按地址标识定位已发布且至少包含一篇公开章节的专栏。
     *
     * @param columns 具有公开章节的专栏
     * @param slug 地址中的专栏标识
     * @return 对应的专栏，未找到时为 null
     */
    private Map<String, Object> findColumn(List<Map<String, Object>> columns, String slug) {
        return columns.stream()
                .filter(column -> slug.equals(column.get("slug")))
                .findFirst()
                .orElse(null);
    }

    /**
     * 判断账号的订阅记录当前是否为启用状态。
     *
     * @param row 该账号的同步记录
     * @return 已订阅时为真
     */
    private boolean subscribed(Map<String, Object> row) {
        return row != null && "true".equals(row.get("payload"));
    }

    /**
     * 按已同步的位置标记当前专栏章节及继续阅读地址。
     *
     * @param column 当前专栏模板模型
     * @param readerState 只属于当前账号的阅读和订阅记录
     */
    private void chapterProgress(
            Map<String, Object> column, Map<String, Map<String, Object>> readerState) {
        var annotated = new ArrayList<Map<String, Object>>();
        String resume = "";
        String startedResume = "";
        long startedChanged = Long.MIN_VALUE;
        int finished = 0;
        if (column.get("chapters") instanceof List<?> items) {
            for (var item : items) {
                if (!(item instanceof Map<?, ?> chapter)) {
                    continue;
                }
                var row = readerState.get("read:" + chapter.get("id"));
                var state = row == null ? Map.<String, Object>of() : db.jsonMap(row.get("payload"));
                long percent =
                        state.get("position") instanceof Map<?, ?> position
                                        && position.get("percent") instanceof Number value
                                ? Math.clamp(value.longValue(), 0, 100)
                                : 0;
                boolean complete = percent >= 90;
                if (complete) {
                    finished++;
                } else if (percent > 0) {
                    long changed = row == null ? 0 : number(row.get("changed"));
                    if (changed >= startedChanged) {
                        startedChanged = changed;
                        startedResume = string(chapter.get("url")) + "#continue-reading";
                    }
                } else if (resume.isEmpty()) {
                    resume = string(chapter.get("url"));
                }
                annotated.add(
                        map(
                                "title",
                                chapter.get("title"),
                                "url",
                                chapter.get("url"),
                                "id",
                                chapter.get("id"),
                                "percent",
                                percent,
                                "complete",
                                complete));
            }
        }
        column.put("chapters", annotated);
        column.put("finished", finished);
        column.put("resume", startedResume.isEmpty() ? resume : startedResume);
    }

    /**
     * 支持从任意公开文章跳到以该文章为中心的关系图。
     *
     * @param req 本次页面或接口请求
     * @return 含节点、引用关系与公开专栏的知识图谱页
     */
    @GetMapping("/map/")
    ResponseEntity<String> graph(HttpServletRequest req) {
        var posts = content.publicPosts();
        return pages.page(
                req,
                "blog-map",
                map(
                        "title",
                        "知识图谱与专栏",
                        "nodes",
                        posts.stream().map(ReadingMap::summary).toList(),
                        "edges",
                        edges(req, posts),
                        "columns",
                        columns(posts, 0)));
    }
}
