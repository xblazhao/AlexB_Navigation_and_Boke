package cn.alexb.blog.service;

import cn.alexb.blog.support.PostgresFixture;

import static cn.alexb.blog.dao.Database.map;
import static cn.alexb.blog.dao.Database.number;
import static cn.alexb.blog.dao.Database.string;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import cn.alexb.blog.BlogApplication;
import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.SpringApplication;

import java.nio.file.Path;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ConcurrentModificationException;

/**
 * 在隔离站点核对临时记录过期、保留期及文章删除时的并发保护。
 *
 * <p>清理测试使用可控的过期数据，永久删除场景同时检查仍受保护的记录。调整保留时间时同步改变测试数据与期望结果。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
class LifecycleCleanupTest {
    /** 隔离所有初始化、升级和写入的测试服务。 */
    private PostgresFixture postgres;

    /** 每次验证独占的临时 PostgreSQL 目录。 */
    @TempDir Path data;

    /**
     * 初始化每个用例的数据库服务。
     *
     * @throws Exception 初始化或启动失败时
     */
    @org.junit.jupiter.api.BeforeEach
    void startDatabase() throws Exception {
        postgres = new PostgresFixture(data);
    }

    /** 释放用例独享的数据库服务。 */
    @org.junit.jupiter.api.AfterEach
    void stopDatabase() {
        if (postgres != null) {
            postgres.close();
        }
    }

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
                SpringApplication.run(BlogApplication.class, java.util.stream.Stream.concat(
                                java.util.Arrays.stream(postgres.options()),
                                java.util.stream.Stream.of(
                        "--spring.main.web-application-type=none",
                        "--blog.command=init_db",
                        "--blog.data=" + data,
                        "--blog.config=" + data.resolve("empty.env"),
                        "--MONGO_ENABLED=0",
                        "--spring.main.banner-mode=off")).toArray(String[]::new))) {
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
            db.execute("LifecycleCleanupTestMapper.retentionInsertPostslug", oldTrash);
            db.execute(
                    "LifecycleCleanupTestMapper.retentionInsertReaderProgress",
                    owner,
                    "later:" + oldTrash,
                    1,
                    "{}");
            db.execute(
                    "LifecycleCleanupTestMapper.retentionInsertEditorDraft",
                    owner,
                    oldTrash,
                    "draft-version",
                    "",
                    old.toString(),
                    "{}");
            db.execute(
                    "LifecycleCleanupTestMapper.retentionInsertAuditEvent",
                    old.toString());
            db.execute(
                    "LifecycleCleanupTestMapper.retentionInsertAuditEvent2",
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
            var draft = db.optional("LifecycleCleanupTestMapper.retentionSelectPost", restored);
            assertThrows(
                    ConcurrentModificationException.class,
                    () ->
                            deletion.deletePermanently(
                                    java.util.Map.of(restored, string(draft.get("updated"))),
                                    true));
            assertNotNull(db.optional("LifecycleCleanupTestMapper.retentionSelectPost2", restored));

            var settings =
                    new BlogSettings(
                            postgres.environment()
                                    .withProperty(
                                            "blog.config", data.resolve("empty.env").toString())
                                    .withProperty("BLOG_TRASH_RETENTION_DAYS", "30")
                                    .withProperty("BLOG_AUDIT_RETENTION_DAYS", "30"));
            var pruning = new LifecycleCleanup(db, settings, deletion);
            var result = pruning.prune(now);
            assertEquals(1, result.trashCount());
            assertEquals(1, result.auditCount());
            assertNull(db.optional("LifecycleCleanupTestMapper.retentionSelectPost2", oldTrash));
            assertNull(db.optional("LifecycleCleanupTestMapper.retentionSelectPostslug", oldTrash));
            assertNull(
                    db.optional(
                            "LifecycleCleanupTestMapper.retentionSelectEditorDraft", oldTrash));
            assertNull(
                    db.optional(
                            "LifecycleCleanupTestMapper.retentionSelectReaderProgress",
                            "later:" + oldTrash));
            assertNotNull(db.optional("LifecycleCleanupTestMapper.retentionSelectPost2", freshTrash));
            assertNotNull(db.optional("LifecycleCleanupTestMapper.retentionSelectPost2", restored));
            assertNotNull(db.optional("LifecycleCleanupTestMapper.retentionSelectAuditEvent"));
            assertNotNull(db.optional("LifecycleCleanupTestMapper.retentionSelectAuditEvent2"));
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
                    "LifecycleCleanupTestMapper.seedExpiringRowsInsertRatebucket",
                    key,
                    expiry);
            db.execute(
                    "LifecycleCleanupTestMapper.seedExpiringRowsInsertLoginFailure",
                    key,
                    expiry.getEpochSecond());
            db.execute(
                    "LifecycleCleanupTestMapper.seedExpiringRowsInsertAccountToken",
                    owner,
                    key,
                    key,
                    old,
                    expiry);
            db.execute(
                    "LifecycleCleanupTestMapper.seedExpiringRowsInsertLoginDevice",
                    key,
                    owner,
                    old,
                    expiry.equals(old) ? active.minus(51, ChronoUnit.DAYS) : active.minusSeconds(60));
            db.execute(
                    "LifecycleCleanupTestMapper.seedExpiringRowsInsertPostPreview",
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
        return number(db.optional("LifecycleCleanupTestMapper.countRows", table).get("amount"));
    }
}
