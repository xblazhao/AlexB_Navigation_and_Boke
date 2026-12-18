package cn.alexb.blog;

import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.Database.number;
import static cn.alexb.blog.Database.string;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.SpringApplication;
import org.springframework.mock.env.MockEnvironment;

import java.nio.file.Path;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ConcurrentModificationException;

/**
 * 在隔离站点核对临时记录过期、保留期及文章删除时的并发保护。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
class LifecycleCleanupTest {
    /** 每次验证独占的临时 SQLite 目录。 */
    @TempDir Path data;

    /** 创建隔离的数据生命周期测试。 */
    LifecycleCleanupTest() {}

    /**
     * 验证默认只清理过期身份记录，开启保留期限后才删除旧回收站及审计数据。
     *
     * @throws Exception 无法装载隔离应用或临时配置时
     */
    @Test
    void prunesTemporaryRecordsAndRespectsExplicitRetention() throws Exception {
        Instant now = Instant.parse("2026-12-17T04:00:00Z");
        Instant old = now.minus(35, ChronoUnit.DAYS);
        Instant recent = now.minus(1, ChronoUnit.DAYS);

        try (var app =
                SpringApplication.run(
                        BlogApplication.class,
                        "--spring.main.web-application-type=none",
                        "--blog.command=init_db",
                        "--blog.data=" + data,
                        "--blog.config=" + data.resolve("empty.env"),
                        "--MONGO_ENABLED=0",
                        "--POSTGRES_HOST=",
                        "--spring.main.banner-mode=off")) {
            var db = app.getBean(Database.class);
            long owner =
                    db.insert(
                            "auth_user",
                            map(
                                    "username",
                                    "cleanup-test",
                                    "email",
                                    "",
                                    "first_name",
                                    "",
                                    "last_name",
                                    "",
                                    "password",
                                    "!",
                                    "date_joined",
                                    now,
                                    "is_active",
                                    true,
                                    "is_superuser",
                                    false,
                                    "is_staff",
                                    true));
            long oldTrash = article(db, "old-trash", "trash", old);
            long freshTrash = article(db, "fresh-trash", "trash", recent);
            long restored = article(db, "restored", "draft", old);
            db.execute("insert into blog_postslug(slug,post_id) values('old-trash',?)", oldTrash);
            db.execute(
                    "insert into blog_reader_progress(owner_id,item,changed,payload) values(?,?,?,?)",
                    owner,
                    "later:" + oldTrash,
                    1,
                    "{}");
            db.execute(
                    "insert into blog_editor_draft(owner_id,post_key,revision,base_updated,saved_at,fields)"
                            + " values(?,?,?,?,?,?)",
                    owner,
                    oldTrash,
                    "draft-version",
                    "",
                    old.toString(),
                    "{}");
            db.execute(
                    "insert into blog_audit_event(id,occurred_at,actor_id,actor,action,subject,detail)"
                            + " values('old-audit',?,0,'系统','测试','testing','')",
                    old.toString());
            db.execute(
                    "insert into blog_audit_event(id,occurred_at,actor_id,actor,action,subject,detail)"
                            + " values('new-audit',?,0,'系统','测试','testing','')",
                    recent.toString());
            seedExpiringRows(db, owner, freshTrash, old, now.plusSeconds(60));

            var defaultRun = app.getBean(LifecycleCleanup.class).prune(now);
            assertEquals(2, defaultRun.rateRecords());
            assertEquals(3, defaultRun.expiredTokens());
            assertEquals(0, defaultRun.trashCount());
            assertEquals(0, defaultRun.auditCount());
            assertEquals(1, count(db, "blog_ratebucket"));
            assertEquals(1, count(db, "blog_login_failure"));
            assertEquals(1, count(db, "blog_account_token"));
            assertEquals(1, count(db, "blog_login_device"));
            assertEquals(1, count(db, "blog_post_preview"));

            var deletion = app.getBean(PostDeletion.class);
            var draft = db.optional("select updated from blog_post where id=?", restored);
            assertThrows(
                    ConcurrentModificationException.class,
                    () ->
                            deletion.deletePermanently(
                                    java.util.Map.of(restored, string(draft.get("updated"))),
                                    true));
            assertNotNull(db.optional("select id from blog_post where id=?", restored));

            var settings =
                    new BlogSettings(
                            new MockEnvironment()
                                    .withProperty(
                                            "blog.config", data.resolve("empty.env").toString())
                                    .withProperty("BLOG_TRASH_RETENTION_DAYS", "30")
                                    .withProperty("BLOG_AUDIT_RETENTION_DAYS", "30"));
            var pruning = new LifecycleCleanup(db, settings, deletion);
            var result = pruning.prune(now);
            assertEquals(1, result.trashCount());
            assertEquals(1, result.auditCount());
            assertNull(db.optional("select id from blog_post where id=?", oldTrash));
            assertNull(db.optional("select slug from blog_postslug where post_id=?", oldTrash));
            assertNull(
                    db.optional(
                            "select post_key from blog_editor_draft where post_key=?", oldTrash));
            assertNull(
                    db.optional(
                            "select item from blog_reader_progress where item=?",
                            "later:" + oldTrash));
            assertNotNull(db.optional("select id from blog_post where id=?", freshTrash));
            assertNotNull(db.optional("select id from blog_post where id=?", restored));
            assertNotNull(db.optional("select id from blog_audit_event where subject='lifecycle'"));
            assertNotNull(db.optional("select id from blog_audit_event where id='new-audit'"));
            assertEquals(0, pruning.prune(now).trashCount());
        }
    }

    /**
     * 分别写入同类的有效记录和过期记录以验证判定边界。
     *
     * @param db 隔离站点数据库
     * @param owner 测试账号
     * @param article 预览分享所关联的文章
     * @param old 已过期的时间
     * @param active 仍然有效的时间
     */
    private static void seedExpiringRows(
            Database db, long owner, long article, Instant old, Instant active) {
        for (var expiry : new Instant[] {old, active}) {
            String key = expiry.equals(old) ? "old" : "live";
            db.execute(
                    "insert into blog_ratebucket(\"key\",expires,count) values(?,?,1)",
                    key,
                    expiry);
            db.execute(
                    "insert into blog_login_failure(account_key,count,expires) values(?,1,?)",
                    key,
                    expiry.getEpochSecond());
            db.execute(
                    "insert into blog_account_token(owner_id,purpose,digest,address,pwd_mark,created_at,expires_at)"
                            + " values(?,?,?,'tester@example.test','hash',?,?)",
                    owner,
                    key,
                    key,
                    old,
                    expiry);
            db.execute(
                    "insert into blog_login_device(device_id,owner_id,client_label,password_mark,created_at,seen_at)"
                            + " values(?,?,'测试设备','hash',?,?)",
                    key,
                    owner,
                    old,
                    expiry.minusSeconds(60));
            db.execute(
                    "insert into blog_post_preview(id,digest,post_id,owner_id,expires,snapshot) values(?,?,?,?,?,'{}')",
                    key,
                    key,
                    article,
                    owner,
                    expiry.getEpochSecond());
        }
    }

    /**
     * 在隔离库建立各保留条件的测试文章。
     *
     * @param db 测试数据库
     * @param slug 文章别名
     * @param status 使用中的文章状态
     * @param updated 最后修改时间
     * @return 已插入记录的主键
     */
    private static long article(Database db, String slug, String status, Instant updated) {
        return db.insert(
                "blog_post",
                map(
                        "title",
                        slug,
                        "slug",
                        slug,
                        "excerpt",
                        "",
                        "body",
                        "",
                        "kind",
                        "article",
                        "status",
                        status,
                        "pinned",
                        false,
                        "allow_comments",
                        false,
                        "updated",
                        updated));
    }

    /**
     * 检查每类记录是否保留有效条目。
     *
     * @param db 测试数据库
     * @param table 由测试代码硬编码的表名
     * @return 相应表的现存记录数
     */
    private static long count(Database db, String table) {
        return number(db.optional("select count(*) as amount from " + table).get("amount"));
    }
}
