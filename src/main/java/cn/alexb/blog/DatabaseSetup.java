package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import org.springframework.core.io.ClassPathResource;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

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
                                    map("label", "关于", "url", "/about/"));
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
                                    "media",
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
