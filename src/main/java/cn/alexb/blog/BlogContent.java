package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import org.springframework.stereotype.Service;

import java.time.*;
import java.util.*;
import java.util.stream.Collectors;

/**
 * 将数据库内容组织为浏览器模板使用的文章和站点数据。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Service
class BlogContent {
    /** 文章类型键及用于页面的中文名称。 */
    static final Map<String, String> KINDS =
            Map.of("article", "文章", "note", "笔记", "reference", "知识库", "library", "馆藏文章");

    /** 发布状态键及用于页面的中文名称。 */
    static final Map<String, String> STATUS =
            Map.of("draft", "草稿", "published", "已发布", "scheduled", "定时发布", "trash", "回收站");

    /** 馆藏阅读状态键及页面文案。 */
    static final Map<String, String> BOOK_STATES =
            Map.of("planned", "待读", "reading", "在读", "finished", "已读");

    /** 普通内容目录与后台继续沿用发布时间的倒序规则。 */
    static final Comparator<Map<String, Object>> NEWEST =
            Comparator.<Map<String, Object>, Instant>comparing(
                            row -> instant(row.get("publish_at")),
                            Comparator.nullsFirst(Comparator.naturalOrder()))
                    .thenComparingLong(row -> number(row.get("id")))
                    .reversed();

    /** 公开查询共用的发布状态与定时可见条件，由调用方传入查询时刻。 */
    static final String PUBLIC = "status in ('published','scheduled') and publish_at <= ?";

    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /**
     * 使用同一数据源组装站点信息、文章与项目的展示字段。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     */
    BlogContent(Database db) {
        this.db = db;
    }

    /**
     * 读取站点设置、导航和社交链接。
     *
     * @return 供模板使用的站点记录，导航和社交链接已从 JSON 还原
     */
    Map<String, Object> site() {
        var site = db.optional("select * from blog_site where id = 1");
        var navigation = db.jsonList(site.get("navigation"));
        var oldDefaults =
                List.of(
                        map("label", "首页", "url", "/"),
                        map("label", "文章", "url", "/articles/"),
                        map("label", "笔记", "url", "/notes/"),
                        map("label", "知识库", "url", "/knowledge/"),
                        map("label", "图书馆", "url", "/library/"),
                        map("label", "项目", "url", "/projects/"),
                        map("label", "关于", "url", "/about/"));
        if (navigation.isEmpty() || navigation.equals(oldDefaults)) {
            var updated = new ArrayList<>(navigation.isEmpty() ? oldDefaults : navigation);
            updated.add(map("label", "友链", "url", "/links/"));
            updated.add(map("label", "摸鱼", "url", "/moyu/"));
            updated.add(map("label", "看剧", "url", "/kanju/"));
            updated.add(map("label", "我的阅读", "url", "/reading-list/"));
            navigation = updated;
        }
        site.put("navigation", navigation);
        site.put("social", db.jsonList(site.get("social")));
        var author = string(site.get("author")).strip();
        site.put(
                "author_initial",
                author.isBlank()
                        ? "A"
                        : author.substring(0, author.offsetByCodePoints(0, 1))
                                .toUpperCase(Locale.ROOT));
        return site;
    }

    /**
     * 查询当前时刻可公开访问的全部内容。
     *
     * @return 已发布或已到定时发布时间的内容，按发布时间和主键倒序排列
     */
    List<Map<String, Object>> publicPosts() {
        return posts(PUBLIC, Instant.now());
    }

    /**
     * 按最近一次置顶时间返回所有已公开的置顶内容，正文编辑不会影响排序。
     *
     * @param now 当前发布时间校验时刻
     * @return 包含文章、笔记、知识条目及馆藏内容的置顶摘要
     */
    List<Map<String, Object>> pinnedPosts(Instant now) {
        var entries =
                db.rows(
                        "select * from blog_post where "
                                + PUBLIC
                                + " and pinned=true order by pinned_at desc,updated desc,id desc",
                        now);
        // 与普通公开目录一样组装别名、分类、馆藏和标签，再移除无需发送到首页的正文。
        return summaries(postsByRows(entries));
    }

    /**
     * 从独立查询结果移除 Markdown，避免首页与目录把全文重复发送给浏览器。
     * 调用方需要先完成依赖正文的搜索和关联计算。
     *
     * @param posts 本次请求内专用于列表展示的记录
     * @return 去除原始正文后的同一列表
     */
    static List<Map<String, Object>> summaries(List<Map<String, Object>> posts) {
        posts.forEach(post -> post.remove("body"));
        return posts;
    }

    /**
     * 在已有记录上应用与公开查询相同的发布条件，供后台统计与跳转使用。
     *
     * @param post 含状态和发布时间的文章
     * @param now 当前检查时刻
     * @return 已发布或已到定时发布时间时为真
     */
    static boolean isLive(Map<String, Object> post, Instant now) {
        var published = instant(post.get("publish_at"));
        return published != null && !published.isAfter(now)
                && Set.of("published", "scheduled").contains(post.get("status"));
    }

    /**
     * 以固定的文章关系组织规则补齐分类、书目和标签。
     *
     * @param where 调用方提供的固定 SQL 条件片段，不含 WHERE 关键字
     * @param arguments 与条件占位符按顺序对应的查询参数
     * @return 带模板关联字段的文章列表，无匹配项时返回空列表
     */
    List<Map<String, Object>> posts(String where, Object... arguments) {
        var entries =
                db.rows(
                        "select * from blog_post where "
                                + where
                                + " order by publish_at desc, id desc",
                        arguments);
        return postsByRows(entries);
    }

    /**
     * 为已排序的文章主键结果补齐前台共用的分类、书目和标签展示字段。
     *
     * @param entries 查询后保持原始次序的文章记录
     * @return 按输入次序排列的完整展示模型
     */
    private List<Map<String, Object>> postsByRows(List<Map<String, Object>> entries) {
        if (entries.isEmpty()) {
            return entries;
        }

        // 一次读取关联记录并按主键索引，避免在每篇文章的循环中单独查库。
        var categories = index(db.rows("select * from blog_category"), "id");
        var books = index(db.rows("select * from blog_librarybook"), "id");
        var tags =
                db
                        .rows(
                                "select m.post_id,t.* from blog_post_tags m join blog_tag t on"
                                        + " m.tag_id = t.id order by t.name,t.id")
                        .stream()
                        .collect(Collectors.groupingBy(row -> number(row.get("post_id"))));
        for (var post : entries) {
            post.put("pk", post.get("id"));
            post.put("get_absolute_url", "/post/" + path(post.get("slug")) + "/");
            post.put("get_kind_display", KINDS.get(post.get("kind")));
            post.put("get_status_display", STATUS.get(post.get("status")));
            post.put("category", categories.get(post.get("category_id")));
            post.put("library_book", book(books.get(post.get("library_book_id"))));
            post.put("tags", map("all", tags.getOrDefault(number(post.get("id")), List.of())));
            post.put("pinned", flag(post.get("pinned")));
            post.put("allow_comments", flag(post.get("allow_comments")));
        }
        // 关联字段补全不能改变调用方的次序。普通列表由 SQL 按发布时间排序，
        // 置顶列表则必须保留 pinned_at 的顺序。
        return entries;
    }

    /**
     * 按数据库编号取回一篇文章，包括草稿和回收站。
     *
     * @param id 文章主键，不受发布状态限制
     * @return 包含关联字段的文章，主键不存在时返回 {@code null}
     */
    Map<String, Object> post(long id) {
        return posts("id=?", id).stream().findFirst().orElse(null);
    }

    /**
     * 读取公开项目并优先采用站长手工填写的描述与技术栈。
     *
     * @return 按站点设置顺序排列的公开项目，含手填与同步数据合并后的显示字段
     */
    List<Map<String, Object>> projects() {
        var entries =
                db.rows("select * from blog_project where public = true order by \"order\", id");
        for (var item : entries) {
            keyed(item);
            // HTML 解析会将 CRLF 转为 LF，两端渲染使用相同的项目文字。
            for (String key : List.of("name", "description", "technology")) {
                if (item.get(key) instanceof String text) {
                    item.put(key, text.replace("\r\n", "\n").replace('\r', '\n'));
                }
            }
            // 旧版自带的项目卡片沿用新的导航品牌，保留作者填写的其他项目。
            if ("AlexB 手记".equals(item.get("name"))) {
                item.put("name", "AlexB导航");
                if ("这个博客本身。包含公开的阅读空间、学习笔记和独立的中文写作后台。".equals(item.get("description"))) {
                    item.put("description", "把常用站点、日常工具、技术笔记和阅读进度放在同一个起始页。");
                }
                if ("Django / PostgreSQL / MongoDB".equals(item.get("technology"))) {
                    item.put("technology", "Spring Boot / Vue 3");
                }
            }
            var github = db.jsonMap(item.get("github"));
            item.put("github", github);
            fallback(item, "display_technology", "technology", github.get("language"));
            fallback(item, "display_description", "description", github.get("description"));
            var repository = string(item.get("repository"));
            item.put(
                    "repository_url",
                    repository.isBlank() ? "" : "https://github.com/" + repository);
        }
        return entries;
    }

    /**
     * 在手工值为空时使用同步来源的默认值。
     *
     * @param item 需要补充显示字段的项目记录
     * @param target 保存最终展示值的字段名
     * @param stored 站长手工维护的字段名
     * @param alternate 手工字段为空时采用的同步值
     */
    private void fallback(
            Map<String, Object> item, String target, String stored, Object alternate) {
        var value = string(item.get(stored));
        item.put(target, value.isBlank() ? string(alternate) : value);
    }

    /**
     * 补上兼容旧页面所用的主键别名。
     *
     * @param row 带有 {@code id} 的可变记录
     * @return 新增 {@code pk} 字段后的原记录
     */
    static Map<String, Object> keyed(Map<String, Object> row) {
        if (row != null) {
            row.put("pk", row.get("id"));
        }
        return row;
    }

    /**
     * 补齐书目详情链接和阅读状态文案。
     *
     * @param row 文章关联的书目记录
     * @return 补齐模板字段后的原书目，输入为空时返回 {@code null}
     */
    static Map<String, Object> book(Map<String, Object> row) {
        if (row == null) {
            return null;
        }
        row.put("get_absolute_url", "/library/" + path(row.get("slug")) + "/");
        row.put("get_reading_status_display", BOOK_STATES.get(row.get("reading_status")));
        return row;
    }

    /**
     * 按指定列为多行结果建立关联查询索引。
     *
     * @param entries 待索引的记录行
     * @param key 用作索引键的列名
     * @return 由列值指向对应原始记录的索引
     */
    static Map<Object, Map<String, Object>> index(List<Map<String, Object>> entries, String key) {
        var lookup = new LinkedHashMap<Object, Map<String, Object>>();
        entries.forEach(row -> lookup.put(row.get(key), row));
        return lookup;
    }

    /**
     * 读取已组装到文章对象中的标签。
     *
     * @param row 已由 {@code posts} 组装过标签关系的文章
     * @return 文章关联的标签列表，无标签时为空列表
     */
    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> tags(Map<String, Object> row) {
        return (List<Map<String, Object>>)((Map<?, ?>)row.get("tags")).get("all");
    }

    /**
     * 将链接片段编码为安全的 URL 路径值。
     *
     * @param value 未经编码的路径片段
     * @return 以 UTF-8 编码且空格写作 {@code %20} 的单个路径段
     */
    static String path(Object value) {
        return java.net.URLEncoder.encode(string(value), java.nio.charset.StandardCharsets.UTF_8)
                .replace("+", "%20");
    }

    /**
     * 截取栏目需展示的前几条记录。
     *
     * @param values 按展示顺序排列的记录
     * @param count 非负的最大展示条数
     * @return 原列表的前缀视图，所需条数超过总数时包含全部记录
     */
    static List<Map<String, Object>> take(List<Map<String, Object>> values, int count) {
        return values.subList(0, Math.min(values.size(), count));
    }
}
