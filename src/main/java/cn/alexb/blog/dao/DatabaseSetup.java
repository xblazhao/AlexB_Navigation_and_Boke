package cn.alexb.blog.dao;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.service.PostDeletion;

import org.springframework.core.io.ClassPathResource;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;

/**
 * 提供数据库初始化、历史表结构升级和旧版站点配置迁移。
 *
 * <p>新站建表读取 {@code resources/database} 下对应方言的脚本。新增持久化字段时，同时核对新库脚本和已有站点的升级路径。
 *
 * <p>创建日期 2026-12-12。
 *
 * @author Codex
 * @since 1.0.0
 */
public final class DatabaseSetup {
    /** 由站点初始化和升级流程调用。 */
    private DatabaseSetup() {}

    /** 新库和旧库升级共用的内容类型标识。 */
    private static final String LIBRARY_MODEL = "librarybook";

    /**
     * 在空库创建 Java 实现所需的表和后台权限。
     *
     * @param db 待初始化的空库
     * @throws IllegalStateException 目标库已有业务表或无法读取建表资源时
     */
    static void initialize(Database db) {
        db.transaction(
                () -> {
                    // 初始化拒绝任何现存用户表，避免覆盖文章、账号或其他应用数据。
                    var existing = db.rows("DatabaseSetupMapper.initializeSelectInformationSchemaTables");
                    if (!existing.isEmpty()) {
                        throw new IllegalStateException("初始化要求空数据库。已有站点请使用升级命令。");
                    }
                    var resource = new ClassPathResource("database/postgresql.sql");
                    try (var input = resource.getInputStream()) {
                        for (String statement :
                                new String(input.readAllBytes(), StandardCharsets.UTF_8)
                                        .split(";")) {
                            if (!statement.isBlank()) {
                                db.initializeSchema(statement);
                            }
                        }
                    } catch (IOException cause) {
                        throw new IllegalStateException("无法读取数据库初始化脚本。", cause);
                    }
                    // 让新库立即显示管理后台可维护的默认栏目，账号与知识条目经独立命令创建。
                    var navigation =
                            List.of(
                                    map("label", "首页", "url", "/"),
                                    map("label", "文章", "url", "/articles/"),
                                    map("label", "笔记", "url", "/notes/"),
                                    map("label", "知识库", "url", "/knowledge/"),
                                    map("label", "图书馆", "url", "/library/"),
                                    map("label", "项目", "url", "/projects/"),
                                    map("label", "关于", "url", "/about/"),
                                    map("label", "友链", "url", "/links/"),
                                    map("label", "摸鱼", "url", "/moyu/"),
                                    map("label", "看剧", "url", "/kanju/"),
                                    map("label", "我的阅读", "url", "/reading-list/"));
                    db.insert(
                            "blog_site",
                            map(
                                    "name",
                                    "AlexB导航",
                                    "author",
                                    "AlexB",
                                    "description",
                                    "搜索网页，打开常用站点，继续阅读与学习。",
                                    "introduction",
                                    "这里是 AlexB 的个人导航与写作空间。",
                                    "navigation",
                                    db.json(navigation),
                                    "social",
                                    "[]",
                                    "footer",
                                    "常用站点、技术笔记与阅读收藏。"));
                    for (String model :
                            List.of(
                                    "category",
                                    "comment",
                                    "drivefile",
                                    LIBRARY_MODEL,
                                    "link",
                                    "page",
                                    "post",
                                    "project",
                                    "site",
                                    "tag",
                                    "version",
                                    "visit",
                                    "postslug",
                                    "ratebucket")) {
                        permissions(db, model);
                    }
                    return null;
                });
    }

    /**
     * 在同一事务内升级馆藏及移除退役媒体结构，不删除任何文章。
     *
     * @param db 已备份的站点数据库
     */
    static void upgrade(Database db) {
        db.transaction(
                () -> {
                    upgradeLibrary(db);
                    removeMedia(db);
                    // 显式文章置顶时刻与正文更新时间分开保存，兼容已有 PostgreSQL 站点。
                    if (!hasColumn(db, "blog_post", "pinned_at")) {
                        db.executeDdl("DatabaseSetupMapper.upgradeAlterPost");
                    }
                    db.execute("DatabaseSetupMapper.upgradeUpdatePost");
                    return null;
                });
    }

    /**
     * 将仅用于退役媒体库的列、权限和表移除，保留所有其他关系及正文。
     *
     * @param db 正在执行显式升级事务的站点数据库
     */
    private static void removeMedia(Database db) {
        dropColumn(db, "blog_post", "cover_id");
        dropColumn(db, "blog_site", "avatar_id");
        dropColumn(db, "blog_site_presentation", "image_path");
        // 不使用 CASCADE。未知依赖导致整个升级回滚，不移除额外结构。
        db.executeDdl("DatabaseSetupMapper.removeMediaDropMedia");

        var type =
                db.optional("DatabaseSetupMapper.removeMediaSelectDjangoContentType");
        if (type != null) {
            Object id = type.get("id");
            for (String table : List.of("auth_group_permissions", "auth_user_user_permissions")) {
                db.execute(
                        "DatabaseSetupMapper.removeMediaDeleteAuthPermission", table,
                        id);
            }
            db.execute("DatabaseSetupMapper.removeMediaDeleteAuthPermission2", id);
            // Django 的历史日志允许无关联的内容类型，事件正文和记录编号仍予保留。
            db.execute("DatabaseSetupMapper.removeMediaUpdateDjangoAdminLog", id);
            db.execute("DatabaseSetupMapper.removeMediaDeleteDjangoContentType", id);
        }

        cleanMediaJson(db, "blog_version", "snapshot", List.of("id"),
                row -> removeKeys(row, "cover_id"));
        cleanMediaJson(db, "blog_post_preview", "snapshot", List.of("id"),
                row -> removeKeys(row, "cover_id", "cover"));
        cleanMediaJson(db, "blog_editor_draft", "fields", List.of("owner_id", "post_key"),
                row -> removeKeys(row, "cover_id"));
        cleanMediaJson(db, "blog_home_profile", "profile", List.of("id"),
                row -> removeKeys(row, "wallpaper") | removeItemKeys(row.get("series"), "cover"));
        if (hasTable(db, "blog_home_tools")) {
            var home = db.optional("DatabaseSetupMapper.removeMediaSelectHomeTools");
            if (home != null) {
                var links = db.jsonList(home.get("links"));
                if (removeItemKeys(links, "icon")) {
                    db.update("blog_home_tools", 1, map("links", db.json(links)));
                }
            }
        }
    }

    /**
     * 检测尚未升级的旧媒体表、外键或分享图字段。
     *
     * @param db 启动时连接的站点数据库
     * @return 仍有须经显式命令移除的旧媒体结构时为真
     */
    static boolean hasRetiredMedia(Database db) {
        return hasTable(db, "blog_media")
                || hasColumn(db, "blog_post", "cover_id")
                || hasColumn(db, "blog_site", "avatar_id")
                || hasColumn(db, "blog_site_presentation", "image_path");
    }

    /**
     * 只对存在的字段执行原生删除列操作。
     *
     * @param db 正在执行升级的站点数据库
     * @param table 由迁移定义的表名
     * @param column 由迁移定义的旧媒体字段名
     */
    private static void dropColumn(Database db, String table, String column) {
        if (hasColumn(db, table, column)) {
            db.executeDdl("DatabaseSetupMapper.dropRetiredColumn", table, column);
        }
    }

    /**
     * 新版启用前，旧站可能尚未建立由各服务按需初始化的表。
     *
     * @param db 待查询结构的站点数据库
     * @param table 由迁移定义的表名
     * @return 表已建立时为真
     */
    public static boolean hasTable(Database db, String table) {
        return db.optional("DatabaseSetupMapper.hasTableSelectInformationSchemaTables", table) != null;
    }

    /**
     * 使用固定方言查询字段是否存在，不依赖触发 SQL 错误做判断。
     *
     * @param db 待查询结构的站点数据库
     * @param table 由迁移定义的表名
     * @param column 由迁移定义的字段名
     * @return 字段已建立时为真
     */
    private static boolean hasColumn(Database db, String table, String column) {
        return db.optional("DatabaseSetupMapper.hasColumnSelectInformationSchemaColumns", table, column) != null;
    }

    /**
     * 仅重写含有已知媒体字段的对象；快照中的正文及其余属性保持原值。
     *
     * @param db 正在执行升级的站点数据库
     * @param table 保存历史配置或快照的表
     * @param column 保存 JSON 文本的字段名
     * @param keys 唯一标识一行的固定字段名
     * @param clean 删除过时字段并报告是否实际修改的回调
     */
    private static void cleanMediaJson(
            Database db,
            String table,
            String column,
            List<String> keys,
            Predicate<Map<String, Object>> clean) {
        if (!hasTable(db, table)) {
            return;
        }
        for (var row : db.rows("DatabaseSetupMapper.listMediaSnapshots", keys, column, table)) {
            var snapshot = db.jsonMap(row.get(column));
            if (snapshot != null && clean.test(snapshot)) {
                var identity = new java.util.LinkedHashMap<String, Object>();
                keys.forEach(key -> identity.put(key, row.get(key)));
                db.execute("DatabaseSetupMapper.updateMediaSnapshot",
                        table, column, db.json(snapshot), identity);
            }
        }
    }

    /**
     * 删除已知的退役字段，包含值为 null 的历史字段。
     *
     * @param row 从 JSON 读取的可修改对象
     * @param keys 需要删除的旧字段名
     * @return 任一字段被删除时为真
     */
    private static boolean removeKeys(Map<?, ?> row, String... keys) {
        boolean changed = false;
        for (String key : keys) {
            if (row.containsKey(key)) {
                row.remove(key);
                changed = true;
            }
        }
        return changed;
    }

    /**
     * 删除列表条目中专用于已退役媒体路径的字段。
     *
     * @param value 可能是对象列表的 JSON 值
     * @param key 每个对象中需清理的已知媒体字段
     * @return 列表中的任一对象已更新时为真
     */
    private static boolean removeItemKeys(Object value, String key) {
        boolean changed = false;
        if (value instanceof List<?> items) {
            for (var item : items) {
                if (item instanceof Map<?, ?> entry) {
                    changed |= removeKeys(entry, key);
                }
            }
        }
        return changed;
    }

    /**
     * 为原数据库增加书目关联和缺失的栏目入口，已升级的数据库可重复执行。
     *
     * @param db 已有站点所使用的数据库
     */
    static void upgradeLibrary(Database db) {
        db.transaction(
                () -> {
                    // 在修改前确认旧版基础表齐全，使错误配置的数据库保持原状。
                    db.optional("DatabaseSetupMapper.upgradeLibrarySelectDrivefile");
                    var site = db.optional("DatabaseSetupMapper.upgradeLibrarySelectSite");
                    if (site == null) {
                        throw new IllegalStateException("没有站点设置。空库请使用初始化命令。");
                    }
                    var column = db.optional("DatabaseSetupMapper.upgradeLibrarySelectInformationSchemaColumns");
                    if (column != null) {
                        return null;
                    }
                    // 新关联允许为空，旧内容的类型与正文均保持原值。

                    db.executeDdl("DatabaseSetupMapper.upgradeLibraryCreateLibrarybook");
                    db.executeDdl("DatabaseSetupMapper.upgradeLibraryAlterPost");
                    db.executeDdl("DatabaseSetupMapper.upgradeLibraryCreatePostLibraryBookIdIdx");
                    permissions(db, LIBRARY_MODEL);
                    // 保留已有导航位置和自定义链接，只在知识库后补上缺失栏目。
                    var navigation =
                            new ArrayList<Map<String, Object>>(db.jsonList(site.get("navigation")));
                    if (navigation.stream()
                            .noneMatch(item -> "/library/".equals(item.get("url")))) {
                        int position = navigation.size();
                        for (int index = 0; index < navigation.size(); index++) {
                            if ("/knowledge/".equals(navigation.get(index).get("url"))) {
                                position = index + 1;
                                break;
                            }
                        }
                        navigation.add(position, map("label", "图书馆", "url", "/library/"));
                        db.update("blog_site", 1, map("navigation", db.json(navigation)));
                    }
                    return null;
                });
    }

    /**
     * 建立内容类型及其标准权限供现有权限查询使用，不给用户自动授权。
     *
     * @param db 保存内容类型和权限记录的数据库
     * @param model 需要补齐权限的模型标识
     */
    private static void permissions(Database db, String model) {
        // 既有记录优先，避免替换权限编号以及账号、群组已有的关联。
        var type =
                db.optional(
                        "DatabaseSetupMapper.permissionsSelectDjangoContentType",
                        model);
        long id =
                type == null
                        ? db.insert("django_content_type", map("app_label", "blog", "model", model))
                        : number(type.get("id"));
        for (String action : List.of("add", "change", "delete", "view")) {
            // 助记码与已部署的授权规则共用相同键名。
            var code = action + "_" + model;
            if (db.optional(
                            "DatabaseSetupMapper.permissionsSelectAuthPermission",
                            id,
                            code)
                    == null) {
                db.insert(
                        "auth_permission",
                        map(
                                "content_type_id",
                                id,
                                "codename",
                                code,
                                "name",
                                "Can " + action + " " + model));
            }
        }
    }

    /**
     * 显式升级时移除旧版内置路线文章。核对类型、分类、固定地址和两版内置标题， 避免影响同名文章、其他知识库文章或仅使用历史别名的内容。
     *
     * @param db 已补齐全部业务表的站点数据库
     * @param posts 同时清理版本、评论、旧链接、阅读记录和专栏章节的文章服务
     */
    public static void removeRetiredContent(Database db, PostDeletion posts) {
        db.transaction(
                () -> {
                    retireLearningRoute(db);
                    var original =
                            db.optional("DatabaseSetupMapper.removeRetiredContentSelectPost");
                    if (original != null) {
                        long id = number(original.get("id"));
                        posts.deletePermanently(Map.of(id, string(original.get("updated"))), false);
                        db.execute(
                                "DatabaseSetupMapper.removeRetiredContentInsertAuditEvent",
                                java.util.UUID.randomUUID().toString(),
                                java.time.Instant.now().toString(),
                                "移除旧版内置路线文章 · #" + id);
                    }
                    return null;
                });
    }

    /**
     * 升级旧站时清理停用的系统入口和对应的独立进度键。重复执行保留自定义栏目与其他阅读数据。
     *
     * @param db 所有业务表已初始化的站点数据库
     */
    public static void retireLearningRoute(Database db) {
        db.transaction(
                () -> {
                    // 使用行锁避免其他实例同时修改同一份导航或首页配置。
                    var site = db.optional("DatabaseSetupMapper.retireLearningRouteSelectSite");
                    var links = new ArrayList<>(db.jsonList(site.get("navigation")));
                    if (links.removeIf(
                            item ->
                                    item != null
                                            && string(item.get("url"))
                                                    .strip()
                                                    .matches("/learning/?(?:[?#].*)?"))) {
                        db.update("blog_site", 1, map("navigation", db.json(links)));
                    }
                    var row =
                            db.optional("DatabaseSetupMapper.retireLearningRouteSelectHomeProfile");
                    if (row != null) {
                        var profile = db.jsonMap(row.get("profile"));
                        if (profile.get("modules") instanceof List<?> modules
                                && modules.contains("learning")) {
                            profile.put(
                                    "modules",
                                    modules.stream()
                                            .filter(key -> !"learning".equals(key))
                                            .toList());
                            db.update("blog_home_profile", 1, map("profile", db.json(profile)));
                        }
                    }
                    db.execute("DatabaseSetupMapper.retireLearningRouteDeleteReaderProgress");
                    // 只调整旧版内置分类，保留同一分类下的实践文章、速查和自定义内容。
                    db.execute(
                            "DatabaseSetupMapper.retireLearningRouteUpdateCategory",
                            "综合实践与速查",
                            "java-00-roadmap",
                            "学习路线与速查",
                            "综合实践与速查");
                    return null;
                });
    }
}
