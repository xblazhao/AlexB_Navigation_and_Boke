package cn.alexb.blog.sync;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.view.Markdown;
import java.net.URI;
import cn.alexb.blog.security.SessionGate.Account;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.HomeTools;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.*;

/**
 * 负责同步基础设施建表、事务触发器安装、初始状态回填及权威业务数据装载。
 *
 * <p>所有业务读取均直接查询当前 PostgreSQL 行，使级联触发器覆盖墓碑状态时仍以权威行是否存在为准。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author AlexB
 */
@Component
public class NotebookSyncStore {
    /** Mapper 命名空间前缀。 */
    private static final String M = "NotebookSyncMapper.";

    /** 同步组件日志记录器。 */
    private static final Logger LOG = LoggerFactory.getLogger(NotebookSyncStore.class);

    /** 契约支持的全部实体类型。 */
    public static final Set<String> TYPES =
            Set.of(
                    "post",
                    "category",
                    "tag",
                    "library_book",
                    "page",
                    "project",
                    "link",
                    "site",
                    "site_presentation",
                    "home_tools",
                    "navigation",
                    "comment",
                    "reader_progress",
                    "editor_draft",
                    "version",
                    "drive_file",
                    "redirect");

    /** 使用数字主键 id 列的实体类型对应业务表名。 */
    private static final Map<String, String> TABLES =
            Map.ofEntries(
                    Map.entry("post", "blog_post"),
                    Map.entry("category", "blog_category"),
                    Map.entry("tag", "blog_tag"),
                    Map.entry("library_book", "blog_librarybook"),
                    Map.entry("page", "blog_page"),
                    Map.entry("project", "blog_project"),
                    Map.entry("link", "blog_link"),
                    Map.entry("site", "blog_site"),
                    Map.entry("site_presentation", "blog_site_presentation"),
                    Map.entry("comment", "blog_comment"),
                    Map.entry("version", "blog_version"),
                    Map.entry("drive_file", "blog_drivefile"));

    /** 构造函数中逐条执行的同步自建表语句。 */
    private static final List<String> DDL =
            List.of(
                    "createToken",
                    "createEntityState",
                    "createChange",
                    "createChangeIndex",
                    "createMeta",
                    "createMutation",
                    "createClientMap",
                    "createReplyReceipt",
                    "createSignal",
                    "createRequest",
                    "createRequestIndex",
                    "createDevice",
                    "addDeviceToken");

    /** 触发器安装参数，依次为表名、实体类型、主键列、固定键及父对象模式。 */
    private static final List<List<String>> TRIGGERS =
            List.of(
                    List.of("blog_post", "post", "id", "", "false"),
                    List.of("blog_postslug", "post", "post_id", "", "true"),
                    List.of("blog_post_tags", "post", "post_id", "", "true"),
                    List.of("blog_category", "category", "id", "", "false"),
                    List.of("blog_tag", "tag", "id", "", "false"),
                    List.of("blog_librarybook", "library_book", "id", "", "false"),
                    List.of("blog_page", "page", "id", "", "false"),
                    List.of("blog_project", "project", "id", "", "false"),
                    List.of("blog_link", "link", "id", "", "false"),
                    List.of("blog_site", "site", "id", "", "false"),
                    List.of("blog_site_presentation", "site_presentation", "id", "", "false"),
                    List.of("blog_home_tools", "home_tools", "id", "1", "true"),
                    List.of("blog_home_profile", "home_tools", "id", "1", "true"),
                    List.of("blog_site_category_binding", "site", "binding", "1", "true"),
                    List.of("blog_user_navigation", "navigation", "owner_id", "", "false"),
                    List.of("blog_comment", "comment", "id", "", "false"),
                    List.of("blog_comment_owner", "comment", "comment_id", "", "true"),
                    List.of("blog_reader_progress", "reader_progress", "owner_id,item", "", "false"),
                    List.of("blog_editor_draft", "editor_draft", "owner_id,post_key", "", "false"),
                    List.of("blog_version", "version", "id", "", "false"),
                    List.of("blog_drivefile", "drive_file", "id", "", "false"),
                    List.of("blog_slug_redirect", "redirect", "model,old_slug", "", "false"));

    /** 启动就绪后执行的幂等状态回填语句标识。 */
    private static final List<String> BACKFILLS =
            List.of(
                    "backfillPost",
                    "backfillCategory",
                    "backfillTag",
                    "backfillLibraryBook",
                    "backfillPage",
                    "backfillProject",
                    "backfillLink",
                    "backfillSite",
                    "backfillSitePresentation",
                    "backfillHomeTools",
                    "backfillNavigation",
                    "backfillComment",
                    "backfillReaderProgress",
                    "backfillEditorDraft",
                    "backfillVersion",
                    "backfillDriveFile",
                    "backfillRedirect");

    /** PostgreSQL 数据访问对象。 */
    private final Database db;

    /** 解析布尔或对象形式的 JSON 载荷。 */
    private final ObjectMapper json;

    /** 读取首页快捷链接、搜索引擎及专栏配置的服务。 */
    private final HomeTools homeTools;

    /** Markdown 链接解析器。 */
    private final Markdown markdown;

    /** 公开访问根地址服务。 */
    private final PublicAddress publicAddress;

    /** 站点配置来源。 */
    private final BlogSettings settings;

    /**
     * 建立同步基础设施表并初始化单行同步信号。
     *
     * @param db PostgreSQL 数据访问对象
     * @param json Jackson 对象映射器
     * @param homeTools 首页工具与专栏配置服务
     * @param markdown Markdown 正文链接解析器
     * @param publicAddress 公开根地址服务
     * @param settings 站点配置来源
     */
    public NotebookSyncStore(
            Database db,
            ObjectMapper json,
            HomeTools homeTools,
            Markdown markdown,
            PublicAddress publicAddress,
            BlogSettings settings) {
        this.db = db;
        this.json = json;
        this.homeTools = homeTools;
        this.markdown = markdown;
        this.publicAddress = publicAddress;
        this.settings = settings;
        for (String id : DDL) {
            db.execute(M + id);
        }
        db.execute(M + "initSignalRow");
        db.execute(M + "initServerId", UUID.randomUUID().toString());
    }

    /**
     * 在所有业务 Bean 完成模块表初始化后安装公共函数、触发器并回填初始实体版本。
     */
    @EventListener(ApplicationReadyEvent.class)
    public void installTriggersAndBackfill() {
        db.execute(M + "createRecordFunction");
        db.execute(M + "createTriggerFunction");
        db.execute(M + "createInstallFunction");
        for (List<String> spec : TRIGGERS) {
            db.rows(
                    M + "installTrigger",
                    spec.get(0),
                    spec.get(1),
                    spec.get(2),
                    spec.get(3),
                    Boolean.valueOf(spec.get(4)));
        }
        for (String id : BACKFILLS) {
            try {
                db.execute(M + id);
            } catch (Database.DatabaseException failure) {
                LOG.warn("笔记本同步状态回填跳过 {}：{}", id, failure.getMessage());
            }
        }
    }

    /**
     * 读取当前数据库快照的高水位 xmin，用于新一轮游标边界。
     *
     * @return 可安全作为纯数字水位传递的字符串
     */
    public String highWater() {
        return string(optionalRow("snapshotHighWater").get("xid"));
    }

    /**
     * 读取保存在当前博客数据库中的笔记本同步身份。
     *
     * @return 独立于博客访问地址的 UUID
     */
    public String serverId() {
        return string(db.optional(M + "metaGet", "server_id").get("value"));
    }

    /**
     * 判断指定类型在当前账号权限下是否允许读取。
     *
     * @param type 同步实体类型
     * @param account 当前工作人员账号
     * @return 具备类型读取权限时为 true
     */
    public static boolean canReadType(String type, Account account) {
        return switch (type) {
            case "post" -> account.view("post");
            case "category" -> account.view("category");
            case "tag" -> account.view("tag");
            case "library_book" -> account.view("librarybook");
            case "page" -> account.view("page");
            case "project" -> account.view("project");
            case "link" -> account.view("link");
            case "comment" -> account.view("comment");
            case "drive_file" -> account.view("drivefile");
            case "site" -> account.view("site");
            case "home_tools" -> account.can("view_site") || account.view("post");
            case "site_presentation" -> account.superuser();
            case "version" -> account.can("change_post");
            case "redirect" -> account.view("post") || account.view("site");
            case "navigation", "reader_progress" -> true;
            case "editor_draft" -> account.can("add_post") || account.can("change_post");
            default -> false;
        };
    }

    /**
     * 校验账号私有类型实体键是否属于当前用户，避免 tombstone 泄露他人记录。
     *
     * @param type 同步实体类型
     * @param id 实体字符串键
     * @param account 当前账号
     * @return 非账号私有类型或归属当前账号时为 true
     */
    public boolean ownedByAccount(String type, String id, Account account) {
        if (id == null) {
            return false;
        }
        if ("navigation".equals(type)) {
            return id.equals(Long.toString(account.id()));
        }
        if ("reader_progress".equals(type) || "editor_draft".equals(type)) {
            int colon = id.indexOf(':');
            return colon > 0 && id.substring(0, colon).equals(Long.toString(account.id()));
        }
        return true;
    }

    /**
     * 按权威业务表当前行判断实体是否存在，不依赖可能被级联覆盖的 state.deleted。
     *
     * @param type 同步实体类型
     * @param id 实体字符串键
     * @return 当前业务行仍存在（或固定默认配置可读取）时为 true
     */
    public boolean existsRow(String type, String id) {
        if (id == null) {
            return false;
        }
        try {
            if ("home_tools".equals(type)) {
                return true;
            }
            if ("site_presentation".equals(type)) {
                return rowById("blog_site_presentation", number(id)) != null || "1".equals(id);
            }
            if ("navigation".equals(type)) {
                return db.optional(M + "rowNavigation", Long.parseLong(id)) != null;
            }
            if ("reader_progress".equals(type)) {
                int colon = id.indexOf(':');
                return colon > 0
                        && db.optional(
                                        M + "rowProgress",
                                        Long.parseLong(id.substring(0, colon)),
                                        id.substring(colon + 1))
                                != null;
            }
            if ("editor_draft".equals(type)) {
                int colon = id.indexOf(':');
                return colon > 0
                        && db.optional(
                                        M + "rowDraft",
                                        Long.parseLong(id.substring(0, colon)),
                                        Long.parseLong(id.substring(colon + 1)))
                                != null;
            }
            if ("redirect".equals(type)) {
                int colon = id.indexOf(':');
                return colon > 0
                        && db.optional(
                                        M + "redirectRow",
                                        id.substring(0, colon),
                                        id.substring(colon + 1))
                                != null;
            }
            String table = TABLES.get(type);
            return table != null && rowById(table, Long.parseLong(id)) != null;
        } catch (NumberFormatException failure) {
            return false;
        }
    }

    /**
     * 读取实体状态行版本号，缺失时回退到给定默认版本。
     *
     * @param type 同步实体类型
     * @param id 实体字符串键
     * @param fallback 无状态行时的回退版本
     * @return 当前版本号
     */
    public long stateVersion(String type, String id, long fallback) {
        var state = db.optional(M + "stateOne", type, id);
        return state == null ? fallback : number(state.get("version"));
    }

    /**
     * 组装带代表变更信息的 SyncItem，无权查看或他人私有行返回 null。
     *
     * @param type 同步实体类型
     * @param id 实体字符串键
     * @param account 当前工作人员账号
     * @param rep 代表变更行，可为 null 表示快照或写后直接读取
     * @return SyncItem 映射或 null
     */
    public Map<String, Object> loadItem(
            String type, String id, Account account, Map<String, Object> rep) {
        if (account == null || !canReadType(type, account) || !ownedByAccount(type, id, account)) {
            return null;
        }
        long version = stateVersion(type, id, rep != null ? number(rep.get("entity_version")) : 1L);
        Map<String, Object> data = readData(type, id, account);
        boolean deleted = data == null;
        long seq = rep != null ? number(rep.get("seq")) : 0L;
        String origin = rep != null ? string(rep.get("origin")) : "snapshot";
        return map(
                "type", type,
                "id", id,
                "version", version,
                "deleted", deleted,
                "seq", seq,
                "origin", origin,
                "data", data);
    }

    /**
     * 在当前事务或最新已提交状态下读取规范 SyncItem，优先附带本实体最新变更的序号和来源。
     *
     * @param type 同步实体类型
     * @param id 实体字符串键
     * @param account 当前工作人员账号
     * @return 当前 SyncItem；类型不可见时返回通用墓碑或空数据项
     */
    public Map<String, Object> loadCurrent(String type, String id, Account account) {
        var rep = db.optional(M + "latestChange", type, id);
        var item = loadItem(type, id, account, rep);
        if (item != null) {
            return item;
        }
        long version = stateVersion(type, id, 1L);
        return map(
                "type", type,
                "id", id,
                "version", version,
                "deleted", true,
                "seq", 0L,
                "origin", "tombstone",
                "data", null);
    }

    /**
     * 读取指定实体的完整业务数据，业务行不存在时返回 null。
     *
     * @param type 同步实体类型
     * @param id 实体字符串键
     * @param account 当前工作人员账号，用于评论邮箱可见性控制
     * @return 契约约定的 data 对象或 null
     */
    public Map<String, Object> readData(String type, String id, Account account) {
        return switch (type) {
            case "post" -> postData(parseLongId(id));
            case "category" -> simpleNamed("blog_category", id);
            case "tag" -> simpleNamed("blog_tag", id);
            case "library_book" -> bookData(parseLongId(id));
            case "page" -> pageData(parseLongId(id));
            case "project" -> projectData(parseLongId(id));
            case "link" -> linkData(parseLongId(id));
            case "site" -> siteData(parseLongId(id));
            case "site_presentation" -> sitePresentationData(id);
            case "home_tools" -> homeToolsData();
            case "navigation" -> navigationData(id);
            case "comment" -> commentData(parseLongId(id), account);
            case "reader_progress" -> progressData(id);
            case "editor_draft" -> draftData(id);
            case "version" -> versionData(parseLongId(id));
            case "drive_file" -> driveData(parseLongId(id));
            case "redirect" -> redirectData(id);
            default -> null;
        };
    }

    /**
     * 查询按数字主键组织的行。
     *
     * @param table 已登记的内部业务表名
     * @param id 数字主键
     * @return 数据行或 null
     */
    private Map<String, Object> rowById(String table, long id) {
        return db.optional(M + "rowById", table, id);
    }

    /**
     * 解析十进制正整数主键字符串。
     *
     * @param id 字符串主键
     * @return 长整型主键
     */
    private static long parseLongId(String id) {
        return Long.parseLong(id);
    }

    /**
     * 把数据库时间值转换为 UTC ISO-8601 字符串，空值保持 null。
     *
     * @param value 数据库时间列或时间字符串
     * @return ISO-8601 字符串或 null
     */
    public static String iso(Object value) {
        if (value == null || string(value).isBlank()) {
            return null;
        }
        if (value instanceof Instant time) {
            return time.toString();
        }
        if (value instanceof OffsetDateTime time) {
            return time.toInstant().toString();
        }
        return instant(value).toString();
    }

    /**
     * 提取分类或标签基础字段。
     *
     * @param table 分类或标签表名
     * @param id 字符串主键
     * @return id、name、slug 字段或 null
     */
    private Map<String, Object> simpleNamed(String table, String id) {
        var row = rowById(table, parseLongId(id));
        return row == null
                ? null
                : map("id", number(row.get("id")), "name", row.get("name"), "slug", row.get("slug"));
    }

    /**
     * 组装文章完整同步字段、标签、分类、书目与历史别名。
     *
     * @param id 文章主键
     * @return 文章同步数据或 null
     */
    private Map<String, Object> postData(long id) {
        var row = rowById("blog_post", id);
        if (row == null) {
            return null;
        }
        var tags =
                db.rows(M + "postTags", id).stream()
                        .map(
                                tag ->
                                        map(
                                                "id", number(tag.get("id")),
                                                "name", tag.get("name"),
                                                "slug", tag.get("slug")))
                        .toList();
        var tagIds =
                tags.stream().map(tag -> number(tag.get("id"))).distinct().sorted().toList();
        var categoryId = row.get("category_id");
        var bookId = row.get("library_book_id");
        Map<String, Object> category = null;
        if (categoryId != null) {
            var cat = rowById("blog_category", number(categoryId));
            if (cat != null) {
                category =
                        map(
                                "id", number(cat.get("id")),
                                "name", cat.get("name"),
                                "slug", cat.get("slug"));
            }
        }
        Map<String, Object> book = null;
        if (bookId != null) {
            var bk = rowById("blog_librarybook", number(bookId));
            if (bk != null) {
                book =
                        map(
                                "id", number(bk.get("id")),
                                "title", bk.get("title"),
                                "slug", bk.get("slug"));
            }
        }
        Set<String> aliases = new LinkedHashSet<>();
        aliases.add(string(row.get("slug")));
        for (var alias : db.rows(M + "postAliases", id)) {
            aliases.add(string(alias.get("slug")));
        }
        Set<String> references = outboundSlugs(string(row.get("slug")), string(row.get("body")));
        return map(
                "id", number(row.get("id")),
                "title", row.get("title"),
                "slug", row.get("slug"),
                "excerpt", row.get("excerpt"),
                "body", row.get("body"),
                "kind", row.get("kind"),
                "status", row.get("status"),
                "pinned", flag(row.get("pinned")),
                "pinned_at", iso(row.get("pinned_at")),
                "allow_comments", flag(row.get("allow_comments")),
                "publish_at", iso(row.get("publish_at")),
                "updated", iso(row.get("updated")),
                "category_id", categoryId == null ? null : number(categoryId),
                "library_book_id", bookId == null ? null : number(bookId),
                "tag_ids", tagIds,
                "tags", tags,
                "category", category,
                "library_book", book,
                "aliases", List.copyOf(aliases),
                "outbound_slugs", List.copyOf(references),
                "outbound_ids", outboundIds(id, references));
    }

    /**
     * 组装书目字段。
     *
     * @param id 书目主键
     * @return 书目同步数据或 null
     */
    private Map<String, Object> bookData(long id) {
        var row = rowById("blog_librarybook", id);
        return row == null
                ? null
                : map(
                        "id", number(row.get("id")),
                        "title", row.get("title"),
                        "slug", row.get("slug"),
                        "author", row.get("author"),
                        "reading_status", row.get("reading_status"),
                        "recommendation", row.get("recommendation"));
    }

    /**
     * 组装独立页面字段。
     *
     * @param id 页面主键
     * @return 页面同步数据或 null
     */
    private Map<String, Object> pageData(long id) {
        var row = rowById("blog_page", id);
        return row == null
                ? null
                : map(
                        "id", number(row.get("id")),
                        "title", row.get("title"),
                        "slug", row.get("slug"),
                        "description", row.get("description"),
                        "body", row.get("body"),
                        "public", flag(row.get("public")),
                        "updated", iso(row.get("updated")));
    }

    /**
     * 组装项目展示与 GitHub 同步字段。
     *
     * @param id 项目主键
     * @return 项目同步数据或 null
     */
    private Map<String, Object> projectData(long id) {
        var row = rowById("blog_project", id);
        return row == null
                ? null
                : map(
                        "id", number(row.get("id")),
                        "name", row.get("name"),
                        "description", row.get("description"),
                        "repository", row.get("repository"),
                        "demo_url", row.get("demo_url"),
                        "technology", row.get("technology"),
                        "order", number(row.get("order")),
                        "public", flag(row.get("public")),
                        "github", db.jsonMap(row.get("github")),
                        "synced", iso(row.get("synced")));
    }

    /**
     * 组装友情链接字段。
     *
     * @param id 友链主键
     * @return 友链同步数据或 null
     */
    private Map<String, Object> linkData(long id) {
        var row = rowById("blog_link", id);
        return row == null
                ? null
                : map(
                        "id", number(row.get("id")),
                        "name", row.get("name"),
                        "url", row.get("url"),
                        "description", row.get("description"),
                        "order", number(row.get("order")));
    }

    /**
     * 组装站点名称、介绍、导航、社交及页脚字段。
     *
     * @param id 站点主键，正常为 1
     * @return 站点同步数据或 null
     */
    private Map<String, Object> siteData(long id) {
        var row = rowById("blog_site", id);
        return row == null
                ? null
                : map(
                        "id", number(row.get("id")),
                        "name", row.get("name"),
                        "author", row.get("author"),
                        "description", row.get("description"),
                        "introduction", row.get("introduction"),
                        "navigation", db.jsonList(row.get("navigation")),
                        "social", db.jsonList(row.get("social")),
                        "footer", row.get("footer"),
                        "reading_category_id", readingCategoryId());
    }

    /**
     * 组装超管可见的站点展示原始列字段。
     *
     * @param id 字符串主键
     * @return 站点展示数据
     */
    private Map<String, Object> sitePresentationData(String id) {
        var row = rowById("blog_site_presentation", parseLongId(id));
        if (row == null) {
            return map(
                    "id", 1L,
                    "title_template", "",
                    "description", "",
                    "notice", "",
                    "maintenance", false);
        }
        return map(
                "id", number(row.get("id")),
                "title_template", row.get("title_template"),
                "description", row.get("description"),
                "notice", row.get("notice"),
                "maintenance", flag(row.get("maintenance")));
    }

    /**
     * 按契约组装首页工具、专栏数组及兼容嵌套 profile 结构，保留空专栏。
     *
     * @return 首页工具同步数据
     */
    private Map<String, Object> homeToolsData() {
        var settings = homeTools.read();
        var profile = settings.profile();
        var links =
                settings.links().stream()
                        .map(
                                link ->
                                        map(
                                                "label", link.label(),
                                                "url", link.url(),
                                                "group", link.group(),
                                                "members", link.members(),
                                                "health", link.health()))
                        .toList();
        var series = seriesMaps(profile.series());
        return map(
                "links", links,
                "search_mode", settings.mode() == null ? "all" : settings.mode().key(),
                "default_engine", settings.preferred() == null ? "baidu" : settings.preferred().key(),
                "layout", profile.layout(),
                "modules", profile.modules(),
                "rotation", profile.rotation(),
                "series", series,
                "profile",
                        map(
                                "layout", profile.layout(),
                                "modules", profile.modules(),
                                "rotation", profile.rotation(),
                                "series", series));
    }

    /**
     * 把首页专栏记录转换为同步接口使用的字段名。
     *
     * @param columns 首页专栏对象列表
     * @return 专栏同步列表
     */
    public static List<Map<String, Object>> seriesMaps(List<HomeTools.Series> columns) {
        return columns.stream()
                .map(
                        column ->
                                map(
                                        "name", column.name(),
                                        "slug", column.slug(),
                                        "intro", column.intro(),
                                        "post_ids", column.posts() == null ? List.of() : column.posts()))
                .toList();
    }

    /**
     * 组装当前账号个人导航字段。
     *
     * @param id 归属账号字符串键
     * @return 导航同步数据或 null
     */
    private Map<String, Object> navigationData(String id) {
        var row = db.optional(M + "rowNavigation", Long.parseLong(id));
        return row == null
                ? null
                : map(
                        "owner_id", number(row.get("owner_id")),
                        "revision", number(row.get("revision")),
                        "preferences", db.jsonMap(row.get("preferences")));
    }

    /**
     * 组装评论字段并按 view_comment 权限隐藏邮箱与所有者。
     *
     * @param id 评论主键
     * @param account 当前工作人员账号
     * @return 评论同步数据或 null
     */
    private Map<String, Object> commentData(long id, Account account) {
        var row = db.optional(M + "commentRow", id);
        if (row == null) {
            return null;
        }
        boolean detail = account.can("view_comment");
        return map(
                "id", number(row.get("id")),
                "post_id", number(row.get("post_id")),
                "parent_id", row.get("parent_id") == null ? null : number(row.get("parent_id")),
                "name", row.get("name"),
                "email", detail ? row.get("email") : "",
                "body", row.get("body"),
                "status", row.get("status"),
                "created", iso(row.get("created")),
                "withdrawn", flag(row.get("withdrawn")),
                "owner_id", detail && row.get("owner_id") != null ? number(row.get("owner_id")) : null);
    }

    /**
     * 组装读者进度字段并解析 JSON 载荷。
     *
     * @param id ownerId:item 形式的实体键
     * @return 阅读进度同步数据或 null
     */
    private Map<String, Object> progressData(String id) {
        int colon = id.indexOf(':');
        long owner = Long.parseLong(id.substring(0, colon));
        String item = id.substring(colon + 1);
        var row = db.optional(M + "rowProgress", owner, item);
        if (row == null) {
            return null;
        }
        Object payload;
        try {
            payload = json.readValue(string(row.get("payload")), Object.class);
        } catch (Exception failure) {
            payload = db.jsonMap(row.get("payload"));
        }
        return map(
                "owner_id", number(row.get("owner_id")),
                "item", row.get("item"),
                "changed", number(row.get("changed")),
                "payload", payload);
    }

    /**
     * 组装编辑器工作副本字段。
     *
     * @param id ownerId:postKey 形式的实体键
     * @return 工作副本同步数据或 null
     */
    private Map<String, Object> draftData(String id) {
        int colon = id.indexOf(':');
        long owner = Long.parseLong(id.substring(0, colon));
        long postKey = Long.parseLong(id.substring(colon + 1));
        var row = db.optional(M + "rowDraft", owner, postKey);
        return row == null
                ? null
                : map(
                        "owner_id", number(row.get("owner_id")),
                        "post_key", number(row.get("post_key")),
                        "revision", string(row.get("revision")),
                        "base_updated", string(row.get("base_updated")),
                        "saved_at", string(row.get("saved_at")),
                        "fields", db.jsonMap(row.get("fields")));
    }

    /**
     * 组装只读历史版本字段。
     *
     * @param id 版本主键
     * @return 历史版本同步数据或 null
     */
    private Map<String, Object> versionData(long id) {
        var row = rowById("blog_version", id);
        return row == null
                ? null
                : map(
                        "id", number(row.get("id")),
                        "post_id", number(row.get("post_id")),
                        "created", iso(row.get("created")),
                        "snapshot", db.jsonMap(row.get("snapshot")));
    }

    /**
     * 组装网盘元数据与同步下载地址。
     *
     * @param id 网盘主键
     * @return 网盘同步数据或 null
     */
    private Map<String, Object> driveData(long id) {
        var row = rowById("blog_drivefile", id);
        return row == null
                ? null
                : map(
                        "id", number(row.get("id")),
                        "name", row.get("name"),
                        "blob", row.get("blob"),
                        "size", number(row.get("size")),
                        "created", iso(row.get("created")),
                        "share_token", row.get("share_token") == null ? null : string(row.get("share_token")),
                        "share_until", iso(row.get("share_until")),
                        "download_url", "/api/notebook-sync/v1/drive/" + id + "/content");
    }

    /**
     * 组装 slug 重定向字段。
     *
     * @param id model:oldSlug 形式的实体键
     * @return 重定向同步数据或 null
     */
    private Map<String, Object> redirectData(String id) {
        int colon = id.indexOf(':');
        if (colon <= 0) {
            return null;
        }
        var row = db.optional(M + "redirectRow", id.substring(0, colon), id.substring(colon + 1));
        return row == null
                ? null
                : map(
                        "model", row.get("model"),
                        "old_slug", row.get("old_slug"),
                        "target", row.get("target"));
    }

    /**
     * 读取 reading 栏目当前绑定的分类编号。
     *
     * @return 分类主键或 null
     */
    private Object readingCategoryId() {
        var row = db.optional(M + "readingBinding");
        return row == null || row.get("category_id") == null ? null : number(row.get("category_id"));
    }

    /**
     * 按知识图谱的规则提取 Markdown 正文里指向本站文章的路径。
     *
     * @param slug 当前文章链接标识
     * @param body 当前 Markdown 正文
     * @return 去重后的目标链接标识，包含尚无对应文章的地址
     */
    private Set<String> outboundSlugs(String slug, String body) {
        String configured = settings.get("SITE_URL", "").strip();
        if (configured.isEmpty()) {
            configured = settings.property("blog.site-url").strip();
        }
        if (configured.isEmpty()) {
            configured = publicAddress.configured();
        }
        if (configured.isEmpty()) {
            configured = "http://localhost";
        }
        configured = configured.replaceAll("/+$", "");
        Set<String> authorities = new HashSet<>();
        addAuthority(authorities, configured);
        addAuthority(authorities, publicAddress.configured());
        addAuthority(authorities, settings.tunnelUrl());
        String encodedSlug = BlogContent.path(slug);
        URI base = URI.create(configured + "/post/" + encodedSlug + "/");
        Set<String> targets = new LinkedHashSet<>();
        for (String link : markdown.references(body)) {
            try {
                URI target = base.resolve(link);
                String authority = target.getAuthority();
                if (authority == null || !authorities.contains(authority.toLowerCase(Locale.ROOT))) {
                    continue;
                }
                String path = target.getPath();
                if (path == null || !path.matches("/post/[^/]+/?")) {
                    continue;
                }
                targets.add(path.substring(6).replaceFirst("/$", ""));
            } catch (IllegalArgumentException ignored) {
                // 单条草稿链接格式错误不影响其余关系提取。
            }
        }
        return targets;
    }

    /**
     * 从正文实际引用的地址解析现有博文的数字主键。
     *
     * @param sourceId 当前文章主键
     * @param references 去重后的目标链接标识
     * @return 去重且排序的远端主键，排除指向当前文章的链接
     */
    private List<Long> outboundIds(long sourceId, Set<String> references) {
        if (references.isEmpty()) {
            return List.of();
        }
        var aliases = new HashMap<String, Long>();
        for (var row : db.rows(M + "resolvePostSlugs", references)) {
            aliases.put(string(row.get("slug")), number(row.get("post_id")));
        }
        return aliases.values().stream().filter(id -> id != sourceId).distinct().sorted().toList();
    }

    /**
     * 把非空 URI 来源的 authority 以小写形式加入允许集合。
     *
     * @param target 目标集合
     * @param origin 来源地址
     */
    private static void addAuthority(Set<String> target, String origin) {
        if (origin == null || origin.isBlank()) {
            return;
        }
        try {
            String authority = URI.create(origin).getAuthority();
            if (authority != null) {
                target.add(authority.toLowerCase(Locale.ROOT));
            }
        } catch (IllegalArgumentException ignored) {
            // 未配置或非法配置不扩展信任域。
        }
    }

    /**
     * 执行固定查询并返回首行。
     *
     * @param id Mapper 语句完整标识
     * @return 首行映射或 null
     */
    private Map<String, Object> optionalRow(String id) {
        return db.optional(M + id);
    }
}
