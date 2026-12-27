package cn.alexb.blog;

import static cn.alexb.blog.BlogContent.*;
import static cn.alexb.blog.CatalogPages.*;
import static cn.alexb.blog.Database.*;
import static cn.alexb.blog.ReaderPages.*;
import static cn.alexb.blog.Studio.*;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.stereotype.Service;

import java.text.Normalizer;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * 维护文章编辑表单、版本快照和 Markdown 导出业务规则。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Service
class PostEditing {
    /** 逐行比较允许的最大矩阵规模，超出时改用整段对比。 */
    private static final long MAX_DIFF_CELLS = 1_000_000L;

    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 读取文章和站点设置并转换页面数据的业务对象。 */
    private final BlogContent content;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 能随正文版本历史一同恢复的文章字段。 */
    static final List<String> VERSION_FIELDS =
            List.of(
                    "title",
                    "slug",
                    "excerpt",
                    "body",
                    "kind",
                    "category_id",
                    "library_book_id",
                    "pinned",
                    "allow_comments");

    /** 写作表单支持的类型选项。 */
    static final List<List<String>> TYPES =
            List.of(
                    List.of("article", "文章"),
                    List.of("note", "笔记"),
                    List.of("reference", "知识库"),
                    List.of("library", "馆藏文章"));

    /** 文章编辑表单支持的发布状态。 */
    static final List<List<String>> STATUSES =
            List.of(
                    List.of("draft", "草稿"),
                    List.of("published", "已发布"),
                    List.of("scheduled", "定时发布"),
                    List.of("trash", "回收站"));

    /**
     * 组合持久化、关联内容与站点时区，用于文章表单和版本管理。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param content 统一装配文章、栏目和站点展示数据的服务
     * @param settings 提供站点运行参数和路径的配置对象
     */
    PostEditing(Database db, BlogContent content, BlogSettings settings) {
        this.db = db;
        this.content = content;
        this.settings = settings;
    }

    /**
     * 为新内容提供与类型匹配的表单初值。
     *
     * @param req 本次页面或接口请求
     * @return 以草稿状态开头的表单字段，未知内容类型按普通文章处理
     */
    Map<String, Object> defaults(HttpServletRequest req) {
        var kind = param(req, "kind");
        return map(
                "title",
                "",
                "slug",
                "",
                "body",
                "",
                "excerpt",
                "",
                "status",
                "draft",
                "kind",
                KINDS.containsKey(kind) ? kind : "article",
                "category_id",
                null,
                "library_book_id",
                null,
                "tag_ids",
                List.of(),
                "pinned",
                false,
                "allow_comments",
                true,
                "publish_at",
                null);
    }

    /**
     * 组装写作页面分组与可用字段。
     *
     * @param p 新建默认值、已保存记录或校验失败后回填的文章数据
     * @param account 用于确定可见操作的工作人员账号
     * @param req 本次页面或接口请求
     * @return 含正文、发布选项和分类控件的字段分组
     */
    List<Map<String, Object>> fields(
            Map<String, Object> p, SessionGate.Account account, HttpServletRequest req) {
        var body = field("body", "Markdown 正文", "textarea", p.get("body"), false, 200000);
        var alias = field("slug", "链接别名（选填）", "text", p.get("slug"), false, 100);
        alias.put("help", "新文章留空时自动生成地址。修改文章时留空会保留原地址。");
        body.put("rows", 19);
        var excerpt = field("excerpt", "摘要", "textarea", p.get("excerpt"), false, 300);
        excerpt.put("rows", 3);
        var status = options("status", "状态", p.get("status"), true, STATUSES, false, "");
        status.put("help", "草稿仅后台可见。立即公开选「已发布」，预约公开选「定时发布」。");
        var date = field("publish_at", "发布时间", "split-date", null, false, 0);
        var instant = instant(p.get("publish_at"));
        var local = instant == null ? null : instant.atZone(settings.zone());
        date.putAll(
                map(
                        "date",
                        req.getMethod().equals("POST")
                                ? param(req, "publish_at_0")
                                : local == null
                                        ? ""
                                        : local.toLocalDate()
                                                .format(DateTimeFormatter.ISO_LOCAL_DATE),
                        "time",
                        req.getMethod().equals("POST")
                                ? param(req, "publish_at_1")
                                : local == null
                                        ? ""
                                        : local.format(DateTimeFormatter.ofPattern("HH:mm:ss")),
                        "help",
                        "立即发布时可留空。定时发布须填写时间，按站点时区计算。"));
        return List.of(
                section(
                        "",
                        List.of(
                                field("title", "标题", "text", p.get("title"), true, 140),
                                body,
                                excerpt)),
                section(
                        "发布与分类",
                        List.of(
                                status,
                                alias,
                                date,
                                options("kind", "类型", p.get("kind"), true, TYPES, false, ""),
                                relation(
                                        p, "library_book", "关联书目", "librarybook", "title", account),
                                relation(p, "category", "分类", "category", "name", account),
                                options(
                                        "tags",
                                        "标签",
                                        p.getOrDefault("tag_ids", tagIds(p)),
                                        false,
                                        choices(
                                                db.rows(
                                                        "select id,name from blog_tag order by"
                                                                + " name,id"),
                                                "name",
                                                false),
                                        true,
                                        account.can("add_tag")
                                                ? "/admin/blog/tag/add/?_popup=1"
                                                : ""),
                                field("pinned", "置顶", "checkbox", flag(p.get("pinned")), false, 0),
                                field(
                                        "allow_comments",
                                        "开放评论",
                                        "checkbox",
                                        flag(p.get("allow_comments")),
                                        false,
                                        0))));
    }

    /**
     * 生成文章关联书目与分类的可选项。
     *
     * @param post 当前文章记录及已组装的关联数据
     * @param field 文章表中的关联字段前缀
     * @param title 编辑器中的字段名称
     * @param type 后台已登记的关联模型键
     * @param display 关联表中用于展示的列名
     * @param account 用于确定可见操作的工作人员账号
     * @return 包含当前选中值、选项及新增入口的关联字段
     */
    private Map<String, Object> relation(
            Map<String, Object> post,
            String field,
            String title,
            String type,
            String display,
            SessionGate.Account account) {
        return options(
                field,
                title,
                post.get(field + "_id"),
                false,
                choices(
                        db.rows(
                                "select id,"
                                        + display
                                        + " from blog_"
                                        + type
                                        + " order by "
                                        + display
                                        + ",id"),
                        display,
                        true),
                false,
                account.can("add_" + type) ? "/admin/blog/" + type + "/add/?_popup=1" : "");
    }

    /**
     * 取得文章当前已选的标签编号。
     *
     * @param post 当前文章记录及已组装的关联数据
     * @return 已选标签的字符串主键列表，无已选项时为空列表
     */
    private List<String> tagIds(Map<String, Object> post) {
        return post.get("tags") instanceof Map<?, ?>
                ? tags(post).stream().map(tag -> string(tag.get("id"))).toList()
                : List.of();
    }

    /**
     * 把编辑表单值归一化为可写入数据库的内容。
     *
     * @param req 本次页面或接口请求
     * @param errors 按字段名收集错误信息的可变映射
     * @param id 编辑中的文章主键，新建时为零
     * @return 可用于验证或回填表单的文章字段，保存前需检查错误集合
     */
    Map<String, Object> fromForm(HttpServletRequest req, Map<String, Object> errors, long id) {
        var data =
                map(
                        "title",
                        param(req, "title"),
                        "slug",
                        param(req, "slug"),
                        "excerpt",
                        param(req, "excerpt"),
                        "body",
                        param(req, "body"),
                        "kind",
                        param(req, "kind"),
                        "status",
                        param(req, "status"),
                        "pinned",
                        req.getParameter("pinned") != null,
                        "allow_comments",
                        req.getParameter("allow_comments") != null);
        data.put(
                "library_book_id", relationId("librarybook", "library_book", param(req, "library_book"), errors));
        data.put("category_id", relationId("category", "category", param(req, "category"), errors));
        var values = req.getParameterValues("tags");
        var tags = new ArrayList<String>();
        if (values != null) {
            for (var value : values) {
                if (relationId("tag", "tags", value, errors) != null && !tags.contains(value)) {
                    tags.add(value);
                }
            }
        }
        data.put("tag_ids", tags);
        Instant published = null;
        try {
            published = due(req);
        } catch (DateTimeException e) {
            errors.put("publish_at", "输入一个有效的日期和时间。");
        }
        if ("published".equals(data.get("status"))) {
            if (published == null) {
                published = Instant.now();
            } else if (published.isAfter(Instant.now())) {
                errors.put("publish_at", "未来日期请使用“定时发布”。立即发布时可清空日期。");
            }
        }
        data.put("publish_at", published);
        validate(data, errors, id);
        return data;
    }

    /**
     * 解析并校验可为空的外键表单值。
     *
     * @param lookup 目标关联模型键
     * @param field 记录校验错误的表单字段
     * @param value 请求中的关联编号文本
     * @param errors 按字段名收集错误信息的可变映射
     * @return 有效的关联记录主键，留空或校验失败时为 {@code null}
     */
    Long relationId(String lookup, String field, String value, Map<String, Object> errors) {
        if (value.isBlank()) {
            return null;
        }
        try {
            long id = Long.parseLong(value);
            if (db.optional("select id from blog_" + lookup + " where id=?", id) != null) {
                return id;
            }
        } catch (NumberFormatException ignored) {
            // 无法解析的编号与已失效的选项统一交给下方的字段错误处理。
        }
        errors.put(field, "请选择一个有效的选项。");
        return null;
    }

    /**
     * 检查别名、馆藏关联、发布时间和字段约束。
     *
     * @param data 已经完成字段转换的文章表单
     * @param errors 按字段名收集错误信息的可变映射
     * @param id 当前文章主键，用于排除自身的别名占用
     */
    void validate(Map<String, Object> data, Map<String, Object> errors, long id) {
        for (var entry :
                Map.of("title", 140, "slug", 100, "excerpt", 300, "body", 200000).entrySet()) {
            var value = string(data.get(entry.getKey()));
            if (value.codePointCount(0, value.length()) > entry.getValue()) {
                errors.put(entry.getKey(), "请确认该值最多包含 " + entry.getValue() + " 个字符。");
            }
        }
        if (string(data.get("title")).isEmpty()) {
            errors.put("title", "这个字段是必填项。");
        }
        var slug = string(data.get("slug"));
        if (!slug.isBlank() && !slug.matches("(?U)[\\w-]+")) {
            errors.put("slug", "只能包含字母、数字、下划线或连字符。");
        } else if (!slug.isBlank() && occupied(slug, id)) {
            errors.put("slug", "此链接已被另一篇文章使用。");
        }
        if (!KINDS.containsKey(data.get("kind"))) {
            errors.put("kind", "请选择一个有效的选项。");
        }
        if (!STATUS.containsKey(data.get("status"))) {
            errors.put("status", "请选择一个有效的选项。");
        }
        if (id > 0) {
            var previous = db.optional("select status from blog_post where id=?", id);
            if (previous != null
                    && "trash".equals(previous.get("status"))
                    && Set.of("published", "scheduled").contains(data.get("status"))) {
                errors.put("status", "请先将文章恢复为草稿，再进行发布或定时发布。");
            }
        }
        if ("scheduled".equals(data.get("status"))
                && data.get("publish_at") instanceof Instant due
                && !due.isAfter(Instant.now())) {
            data.put("status", "published");
        }
        if ("scheduled".equals(data.get("status")) && data.get("publish_at") == null) {
            errors.putIfAbsent("publish_at", "请填写定时发布时间。");
        }
        if (data.get("library_book_id") != null && !"library".equals(data.get("kind"))) {
            errors.put("library_book", "只有馆藏文章可以关联书目。");
        }
    }

    /**
     * 以站点时区解析表单提交的分离日期和时间。
     *
     * @param req 本次页面或接口请求
     * @return 站点本地日期与时间对应的时间点，未填写时返回 {@code null}
     */
    Instant due(HttpServletRequest req) {
        String date = param(req, "publish_at_0"), time = param(req, "publish_at_1");
        if (date.isBlank() && time.isBlank()) {
            return null;
        }
        return LocalDateTime.of(LocalDate.parse(date), LocalTime.parse(time))
                .atZone(settings.zone())
                .toInstant();
    }

    /**
     * 新文章同时避让当前地址和历史别名，确保旧书签指向原来的文章。
     *
     * @param slug 候选地址片段
     * @param id 编辑中的文章主键，新增时为零
     * @return 是否有其他文章占用该地址
     */
    private boolean occupied(String slug, long id) {
        return db.optional(
                        "select post_id from blog_postslug where slug=? and post_id<>? union all"
                            + " select id from blog_post where slug=? and id<>? limit 1",
                        slug,
                        id,
                        slug,
                        id)
                != null;
    }

    /**
     * 作者留空时沿用已保存的地址。新文章由标题生成可读地址，同名或纯符号标题使用随机后缀。
     *
     * @param id 文章主键，新增为零
     * @param post 已校验的表单或版本快照
     * @return 最终写入文章和历史记录的地址片段
     */
    private String resolveSlug(long id, Map<String, Object> post) {
        String custom = string(post.get("slug")).strip();
        if (!custom.isEmpty()) {
            return custom;
        }
        if (id != 0) {
            var current = db.optional("select slug from blog_post where id=?", id);
            if (current == null) {
                throw new IllegalArgumentException("文章已被移除。");
            }
            return string(current.get("slug"));
        }
        String root = limit(slugify(string(post.get("title"))), 80);
        if (!root.isBlank() && !occupied(root, 0)) {
            return root;
        }
        String candidate;
        do {
            candidate =
                    (root.isBlank() ? "post" : root)
                            + "-"
                            + UUID.randomUUID().toString().substring(0, 8);
        } while (occupied(candidate, 0));
        return candidate;
    }

    /**
     * 在一个事务中提交文章、别名及标签变更并记录版本。
     *
     * @param id 待更新文章的主键，零表示新增
     * @param post 已完成表单校验的文章数据
     * @return 新建或更新后的文章主键
     */
    long save(long id, Map<String, Object> post) {
        return db.transaction(
                () -> {
                    // 在文章表中串行分配地址。SQLite 须在查询可用地址前取得写锁。
                    if (id == 0) {
                        if (db.postgres()) {
                            db.executeDdl("lock table blog_post in share row exclusive mode");
                        } else {
                            db.execute("update blog_post set slug=slug where 1=0");
                        }
                        if (!string(post.get("slug")).isBlank()
                                && occupied(string(post.get("slug")), 0)) {
                            throw new IllegalArgumentException("此链接已被另一篇文章使用。");
                        }
                    }
                    String slug = resolveSlug(id, post);
                    if (id != 0) {
                        snapshot(id);
                    }
                    var columns = map();
                    for (var key : VERSION_FIELDS) {
                        columns.put(key, post.get(key));
                    }
                    columns.put("slug", slug);
                    columns.putAll(
                            map(
                                    "status",
                                    post.get("status"),
                                    "publish_at",
                                    post.get("publish_at"),
                                    "updated",
                                    Instant.now()));
                    Map<String, Object> oldPin =
                            id == 0
                                    ? null
                                    : db.optional(
                                            "select pinned,pinned_at from blog_post where id=?", id);
                    boolean pinned = flag(post.get("pinned"));
                    Instant pinnedAt =
                            !pinned
                                    ? null
                                    : oldPin != null && flag(oldPin.get("pinned"))
                                            ? Optional.ofNullable(instant(oldPin.get("pinned_at")))
                                                    .orElseGet(Instant::now)
                                            : Instant.now();
                    columns.put("pinned_at", pinnedAt);
                    long pk = id == 0 ? db.insert("blog_post", columns) : id;
                    if (id != 0) {
                        db.update("blog_post", id, columns);
                    }
                    db.execute(
                            "insert into blog_postslug(slug,post_id) values(?,?) on conflict(slug)"
                                    + " do nothing",
                            slug,
                            pk);
                    var owner = db.optional("select post_id from blog_postslug where slug=?", slug);
                    if (!sameId(owner.get("post_id"), pk)) {
                        throw new IllegalArgumentException("此链接已被另一篇文章使用。");
                    }
                    setTags(pk, post.get("tag_ids"));
                    snapshot(pk);
                    return pk;
                });
    }

    /**
     * 用已校验的编号更新文章标签关联。
     *
     * @param id 要重新设置标签的文章主键
     * @param raw 表单或快照中的标签编号集合
     */
    private void setTags(long id, Object raw) {
        db.execute("delete from blog_post_tags where post_id=?", id);
        if (raw instanceof List<?> list) {
            for (var tag : list) {
                long pk = number(tag);
                if (db.optional("select id from blog_tag where id=?", pk) != null) {
                    db.execute("insert into blog_post_tags(post_id,tag_id) values(?,?)", id, pk);
                }
            }
        }
    }

    /**
     * 写入去重后的文章版本快照。
     *
     * @param id 要为其保留当前版本的文章主键
     */
    void snapshot(long id) {
        var values = snapshotData(content.post(id));
        var previous =
                db.optional(
                        "select snapshot from blog_version where post_id=? order by created desc,id"
                                + " desc limit 1",
                        id);
        var original =
                previous == null
                        ? new HashMap<String, Object>()
                        : new HashMap<>(db.jsonMap(previous.get("snapshot")));
        // 已废弃的快照字段不参与比较。
        original.keySet().retainAll(values.keySet());
        if (!original.containsKey("library_book_id")) {
            original.put("library_book_id", null);
        }
        // 按反序列化后的字段值比较，避免对象键顺序或 JDBC 数字类型造成重复快照。
        if (!db.jsonMap(db.json(values)).equals(original)) {
            db.insert(
                    "blog_version",
                    map("post_id", id, "snapshot", db.json(values), "created", Instant.now()));
        }
    }

    /**
     * 提取允许通过历史版本恢复的字段。
     *
     * @param post 当前文章记录及已组装的关联数据
     * @return 仅包含可恢复字段和标签关系的快照
     */
    Map<String, Object> snapshotData(Map<String, Object> post) {
        var snapshot = map();
        for (var key : VERSION_FIELDS) {
            snapshot.put(key, post.get(key));
        }
        snapshot.put("tags", tags(post).stream().map(t -> number(t.get("id"))).sorted().toList());
        return snapshot;
    }

    /**
     * 应用历史快照并保留现有发布状态和时间。
     *
     * @param id 待恢复的文章主键
     * @param selected 要应用的历史版本记录
     */
    void restore(long id, Map<String, Object> selected) {
        var post = content.post(id);
        var snap = db.jsonMap(selected.get("snapshot"));
        var values =
                map(
                        "status",
                        post.get("status"),
                        "publish_at",
                        instant(post.get("publish_at")),
                        "tag_ids",
                        snap.get("tags"));
        for (var key : VERSION_FIELDS) {
            values.put(key, snap.get(key));
        }
        for (var pair :
                Map.of(
                                "category_id",
                                "category",
                                "library_book_id",
                                "librarybook")
                        .entrySet()) {
            var value = values.get(pair.getKey());
            if (value != null
                    && db.optional("select id from blog_" + pair.getValue() + " where id=?", value)
                            == null) {
                values.put(pair.getKey(), null);
            }
        }
        var errors = map();
        validate(values, errors, id);
        if (!errors.isEmpty()) {
            throw new IllegalArgumentException(errors.values().iterator().next().toString());
        }
        save(id, values);
    }

    /**
     * 比较当前文章与快照的可恢复字段，按正文规模选择逐行对比或整段展示。
     *
     * @param post 当前文章记录及已组装的关联数据
     * @param target 需要与当前文章比较的历史版本
     * @return 可供版本对比页使用的字段差异和正文差异
     */
    Map<String, Object> compare(Map<String, Object> post, Map<String, Object> target) {
        var current = snapshotData(post);
        var snapshot = db.jsonMap(target.get("snapshot"));
        List<Map<String, Object>> fields = new ArrayList<>();
        var labels =
                Map.of(
                        "title",
                        "标题",
                        "slug",
                        "自定义链接",
                        "excerpt",
                        "摘要",
                        "kind",
                        "类型",
                        "category_id",
                        "分类",
                        "library_book_id",
                        "关联书目",
                        "pinned",
                        "置顶",
                        "allow_comments",
                        "开放评论",
                        "tags",
                        "标签");
        var names = new ArrayList<>(VERSION_FIELDS);
        names.add("tags");
        for (var key : names) {
            if (key.equals("body")) {
                continue;
            }
            String a = display(key, current.get(key)), b = display(key, snapshot.get(key));
            if (!a.equals(b)) {
                fields.add(map("label", labels.get(key), "current", a, "snapshot", b));
            }
        }
        var lines = new ArrayList<List<String>>();
        String[] from = string(current.get("body")).split("\\R", -1),
                to = string(snapshot.get("body")).split("\\R", -1);
        if (!Arrays.equals(from, to)) {

            // 限制逐行比较使用的二维数组大小。长文改用整段差异，避免内存随两版行数的乘积增长。
            if ((long) from.length * to.length <= MAX_DIFF_CELLS) {
                int[][] shared = new int[from.length + 1][to.length + 1];
                for (int i = from.length - 1; i >= 0; i--) {
                    for (int j = to.length - 1; j >= 0; j--) {
                        shared[i][j] =
                                from[i].equals(to[j])
                                        ? 1 + shared[i + 1][j + 1]
                                        : Math.max(shared[i + 1][j], shared[i][j + 1]);
                    }
                }
                for (int i = 0, j = 0; i < from.length || j < to.length; ) {
                    if (i < from.length && j < to.length && from[i].equals(to[j])) {
                        lines.add(List.of(" ", "  " + from[i]));
                        i++;
                        j++;
                    } else if (j == to.length
                            || i < from.length && shared[i + 1][j] >= shared[i][j + 1]) {
                        lines.add(List.of("-", "- " + from[i++]));
                    } else {
                        lines.add(List.of("+", "+ " + to[j++]));
                    }
                }
            } else {
                for (var line : from) {
                    lines.add(List.of("-", "- " + line));
                }
                for (var line : to) {
                    lines.add(List.of("+", "+ " + line));
                }
            }
        }
        return map(
                "fields",
                fields,
                "lines",
                lines.subList(0, Math.min(500, lines.size())),
                "truncated",
                lines.size() > 500);
    }

    /**
     * 按字段类型提供版本对比可读文本。
     *
     * @param key 当前对比字段名
     * @param value 快照中的原始值
     * @return 将枚举、外键或标签编号转换为名称后的显示文本
     */
    private String display(String key, Object value) {
        if (value == null) {
            return "—";
        }
        if (key.equals("kind")) {
            return KINDS.getOrDefault(value, string(value));
        }
        if (value instanceof Boolean b) {
            return b ? "是" : "否";
        }
        if (List.of("category_id", "library_book_id").contains(key)) {
            var entry = key.equals("category_id")
                    ? List.of("category", "name") : List.of("librarybook", "title");
            var row =
                    db.optional(
                            "select " + entry.get(1) + " from blog_" + entry.get(0) + " where id=?",
                            value);
            return row == null ? "—" : string(row.get(entry.get(1)));
        }
        if (key.equals("tags") && value instanceof List<?> tags) {
            var labels = new ArrayList<String>();
            for (var id : tags) {
                var row = db.optional("select name from blog_tag where id=?", id);
                if (row != null) {
                    labels.add(string(row.get("name")));
                }
            }
            return labels.isEmpty() ? "—" : String.join("、", labels);
        }
        return string(value);
    }

    /**
     * 生成兼容历史文章地址的规范化链接标识。
     *
     * @param raw 可能带空白和标点的标题或别名
     * @return 经过 Unicode 归一化和小写转换的链接片段
     */
    static String slugify(String raw) {
        return Normalizer.normalize(raw, Normalizer.Form.NFKC)
                .toLowerCase(Locale.ROOT)
                .replaceAll("(?U)[^\\w\\s-]", "")
                .replaceAll("(?U)[\\s-]+", "-")
                .replaceAll("^[-_]+|[-_]+$", "");
    }

    /**
     * 生成可再次导入的 Markdown 元数据和正文。
     *
     * @param post 当前文章记录及已组装的关联数据
     * @return 由 JSON 元数据头和原始 Markdown 正文组成的文件内容
     */
    String export(Map<String, Object> post) {
        return "---\n" + db.json(exportMetadata(post)) + "\n---\n\n" + post.get("body");
    }

    /**
     * 组装文章可迁移的属性，供不同下载格式使用同一套字段。
     *
     * @param post 当前文章及关联数据
     * @return 标题、分类、标签及文章选项
     */
    Map<String, Object> exportMetadata(Map<String, Object> post) {
        Object book = post.get("library_book");
        String bookSlug =
                book instanceof Map<?, ?> row ? string(row.get("slug")) : "";
        Instant publishAt = instant(post.get("publish_at"));
        return map(
                "title", post.get("title"),
                "slug", post.get("slug"),
                "excerpt", post.get("excerpt"),
                "kind", post.get("kind"),
                "status", post.get("status"),
                "publish_at", publishAt == null ? "" : publishAt.toString(),
                "topic", category(post, "name"),
                "category_slug", category(post, "slug"),
                "tags", tags(post).stream().map(tag -> string(tag.get("name"))).toList(),
                "tag_slugs", tags(post).stream().map(tag -> string(tag.get("slug"))).toList(),
                "library_book_slug", bookSlug,
                "pinned", flag(post.get("pinned")),
                "allowComments", post.get("allow_comments"));
    }
}
