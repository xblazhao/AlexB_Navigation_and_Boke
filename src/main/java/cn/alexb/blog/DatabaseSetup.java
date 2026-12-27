package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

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
 * <p>创建日期 2026-12-12。
 *
 * @author Codex
 * @since 1.0.0
 */
final class DatabaseSetup {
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
                    var existing =
                            db.postgres()
                                    ? db.rows(
                                            "select table_name from information_schema.tables where"
                                                    + " table_schema='public' and table_type='BASE"
                                                    + " TABLE'")
                                    : db.rows(
                                            "select name from sqlite_schema where type='table' and"
                                                    + " name not like 'sqlite_%'");
                    if (!existing.isEmpty()) {
                        throw new IllegalStateException("初始化要求空数据库。已有站点请使用升级命令。");
                    }
                    // 两个脚本创建相同的业务结构，保留对应数据库实际使用的自增、JSON 和时间类型。
                    var resource =
                            new ClassPathResource(
                                    "database/"
                                            + (db.postgres() ? "postgresql.sql" : "sqlite.sql"));
                    try (var input = resource.getInputStream()) {
                        for (String statement :
                                new String(input.readAllBytes(), StandardCharsets.UTF_8)
                                        .split(";")) {
                            if (!statement.isBlank()) {
                                db.executeDdl(statement);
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
                    // 显式文章置顶时刻与正文更新时间分开保存，兼容已有 SQLite 和 PostgreSQL 站点。
                    if (!hasColumn(db, "blog_post", "pinned_at")) {
                        db.executeDdl(
                                "alter table blog_post add column pinned_at "
                                        + (db.postgres() ? "timestamp with time zone" : "datetime"));
                    }
                    db.execute(
                            "update blog_post set pinned_at=updated where pinned=true"
                                    + " and pinned_at is null");
                    return null;
                });
    }

    /**
     * 将仅用于退役媒体库的列、权限和表移除，保留所有其他关系及正文。
     *
     * @param db 正在执行显式升级事务的站点数据库
     */
    private static void removeMedia(Database db) {
        if (!db.postgres()) {
            // SQLite 要求先删除引用目标列的旧索引；删除列本身会保留其他外键和索引。
            db.executeDdl("drop index if exists blog_post_cover_id_1006bf93");
            db.executeDdl("drop index if exists blog_site_avatar_id_eeed8775");
        }
        dropColumn(db, "blog_post", "cover_id");
        dropColumn(db, "blog_site", "avatar_id");
        dropColumn(db, "blog_site_presentation", "image_path");
        // SQLite 对无数据的外键依赖可能允许直接删除父表。先检测以免留下无法使用的表。
        if (!db.postgres()
                && db.optional(
                                """
                                select schema.name from sqlite_schema schema
                                join pragma_foreign_key_list(schema.name) fk
                                where schema.type='table' and schema.name<>'blog_media'
                                  and lower(fk."table")='blog_media' limit 1
                                """)
                        != null) {
            throw new IllegalStateException("旧媒体表存在其他外键依赖，未执行升级。");
        }
        // 不使用 CASCADE。未知依赖导致整个升级回滚，不移除额外结构。
        db.executeDdl("drop table if exists blog_media");

        var type =
                db.optional("select id from django_content_type where app_label='blog' and model='media'");
        if (type != null) {
            Object id = type.get("id");
            for (String table : List.of("auth_group_permissions", "auth_user_user_permissions")) {
                db.execute(
                        "delete from " + table + " where permission_id in"
                                + " (select id from auth_permission where content_type_id=?)",
                        id);
            }
            db.execute("delete from auth_permission where content_type_id=?", id);
            // Django 的历史日志允许无关联的内容类型，事件正文和记录编号仍予保留。
            db.execute("update django_admin_log set content_type_id=null where content_type_id=?", id);
            db.execute("delete from django_content_type where id=?", id);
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
            var home = db.optional("select links from blog_home_tools where id=1");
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
            db.executeDdl("alter table " + table + " drop column " + column);
        }
    }

    /**
     * 新版启用前，旧站可能尚未建立由各服务按需初始化的表。
     *
     * @param db 待查询结构的站点数据库
     * @param table 由迁移定义的表名
     * @return 表已建立时为真
     */
    private static boolean hasTable(Database db, String table) {
        return (db.postgres()
                        ? db.optional(
                                "select table_name from information_schema.tables"
                                        + " where table_schema=current_schema() and table_name=?",
                                table)
                        : db.optional("select name from sqlite_schema where type='table' and name=?", table))
                != null;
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
        return (db.postgres()
                        ? db.optional(
                                "select column_name from information_schema.columns"
                                        + " where table_schema=current_schema() and table_name=? and column_name=?",
                                table, column)
                        : db.optional("select name from pragma_table_info(?) where name=?", table, column))
                != null;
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
        for (var row : db.rows("select " + String.join(",", keys) + "," + column + " from " + table)) {
            var snapshot = db.jsonMap(row.get(column));
            if (snapshot != null && clean.test(snapshot)) {
                var values = new ArrayList<>();
                values.add(db.json(snapshot));
                keys.forEach(key -> values.add(row.get(key)));
                db.execute(
                        "update " + table + " set " + column + "=? where "
                                + String.join("=? and ", keys) + "=?",
                        values.toArray());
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
                    db.optional("select id from blog_drivefile where 1=0");
                    var site = db.optional("select navigation from blog_site where id=1");
                    if (site == null) {
                        throw new IllegalStateException("没有站点设置。空库请使用初始化命令。");
                    }
                    // PostgreSQL 与 SQLite 的元数据查询不同，按字段存在性判断是否已升级。
                    var column =
                            db.postgres()
                                    ? db.optional(
                                            """
                                            select column_name from information_schema.columns
                                            where table_schema=current_schema() and\
                                             table_name='blog_post' and column_name='library_book_id'
                                            """)
                                    : db.optional(
                                            "select name from pragma_table_info('blog_post') where"
                                                    + " name='library_book_id'");
                    if (column != null) {
                        return null;
                    }
                    // 新关联允许为空，旧内容的类型与正文均保持原值。
                    String key =
                            db.postgres()
                                    ? "bigint generated by default as identity primary key"
                                    : "integer primary key autoincrement";
                    db.executeDdl(
                            "create table blog_librarybook (id "
                                    + key
                                    + ", title varchar(140) not null, slug varchar(100) not null"
                                    + " unique, author varchar(100) not null, reading_status"
                                    + " varchar(12) not null, recommendation text not null)");
                    db.executeDdl(
                            """
                            alter table blog_post add column library_book_id bigint references blog_librarybook(id)
                            check (library_book_id is null or kind='library')
                            """);
                    db.executeDdl(
                            "create index blog_post_library_book_id_idx on"
                                    + " blog_post(library_book_id)");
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
                        "select id from django_content_type where app_label='blog' and model=?",
                        model);
        long id =
                type == null
                        ? db.insert("django_content_type", map("app_label", "blog", "model", model))
                        : number(type.get("id"));
        for (String action : List.of("add", "change", "delete", "view")) {
            // 助记码与已部署的授权规则共用相同键名。
            var code = action + "_" + model;
            if (db.optional(
                            "select id from auth_permission where content_type_id=? and codename=?",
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
    static void removeRetiredContent(Database db, PostDeletion posts) {
        db.transaction(
                () -> {
                    retireLearningRoute(db);
                    var original =
                            db.optional(
                                    """
                                    select p.id,p.updated from blog_post p join blog_category c on p.category_id=c.id
                                    where p.kind='reference' and p.slug='java-ref-roadmap' and c.slug='java-00-roadmap'
                                      and p.title in ('Java 全栈学习路线','Java 全栈实战路线：从零做出学习卡片')
                                    """
                                            + (db.postgres() ? " for update of p" : ""));
                    if (original != null) {
                        long id = number(original.get("id"));
                        posts.deletePermanently(Map.of(id, string(original.get("updated"))), false);
                        db.execute(
                                """
                                insert into blog_audit_event(id,occurred_at,actor_id,actor,action,subject,detail)
                                values (?,?,0,'系统','删除','blog_post',?)
                                """,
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
    static void retireLearningRoute(Database db) {
        db.transaction(
                () -> {
                    // 使用行锁避免其他实例同时修改同一份导航或首页配置。
                    String lock = db.postgres() ? " for update" : "";
                    var site = db.optional("select navigation from blog_site where id=1" + lock);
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
                            db.optional("select profile from blog_home_profile where id=1" + lock);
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
                    db.execute("delete from blog_reader_progress where item like 'lesson:%'");
                    // 只调整旧版内置分类，保留同一分类下的实践文章、速查和自定义内容。
                    db.execute(
                            "update blog_category set name=? where slug=? and name=?"
                                    + " and not exists (select 1 from blog_category where name=?)",
                            "综合实践与速查",
                            "java-00-roadmap",
                            "学习路线与速查",
                            "综合实践与速查");
                    return null;
                });
    }
}
