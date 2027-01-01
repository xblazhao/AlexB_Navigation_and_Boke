package cn.alexb.blog.sync;

import static cn.alexb.blog.dao.Database.number;
import static cn.alexb.blog.dao.Database.string;
import static org.junit.jupiter.api.Assertions.*;

import cn.alexb.blog.BlogApplication;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.AccountDevices;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.support.PostgresFixture;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.TestInstance.Lifecycle;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;

import java.io.InputStream;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.Callable;
import java.util.concurrent.TimeUnit;

/**
 * 在真实 PostgreSQL 与嵌入式 Tomcat 上验证笔记本同步认证、防漏游标、CAS、业务写入、文件与 SSE。
 *
 * <p>测试只创建本机临时数据库和数据目录，不访问任何远程服务器。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author AlexB
 */
@TestInstance(Lifecycle.PER_CLASS)
class NotebookSyncIntegrationTest {
    /** Jackson JSON 编解码器。 */
    private final ObjectMapper json = new ObjectMapper();

    /** JUnit 提供的临时数据目录。 */
    private Path tempDir;

    /** 临时 PostgreSQL 实例。 */
    private PostgresFixture postgres;

    /** 完整 Spring Web 应用上下文。 */
    private ConfigurableApplicationContext app;

    /** 服务内数据库访问对象。 */
    private Database db;

    /** 当前站点回环访问根地址。 */
    private String base;

    /** 不带 Cookie 的共享 HTTP 客户端。 */
    private HttpClient plain;

    /** 超管账号编号。 */
    private long adminId;

    /** 普通编辑权限员工编号。 */
    private long writerId;

    /** 非员工读者账号编号。 */
    private long readerId;

    /** 超管浏览器会话客户端。 */
    private HttpClient adminSession;

    /** 超管会话 CSRF cookie 值。 */
    private String adminCsrf;

    /** 超管 Bearer 原文令牌。 */
    private String adminToken;

    /** 写权限员工 Bearer 原文令牌。 */
    private String writerToken;

    /**
     * 初始化临时数据库、完整应用、账号与令牌，全程只访问 127.0.0.1。
     *
     * @param directory 由 JUnit 分配且在整组用例结束后清理的目录
     * @throws Exception 启动临时集群或应用失败时
     */
    @BeforeAll
    void startEnvironment(@TempDir Path directory) throws Exception {
        tempDir = directory;
        Path pgDir = tempDir.resolve("pg");
        Files.createDirectories(pgDir);
        postgres = new PostgresFixture(pgDir);
        String[] pgArgs = postgres.options();
        String[] extra = {
            "--server.port=0",
            "--blog.data=" + tempDir.resolve("data"),
            "--blog.config=" + tempDir.resolve("missing.env"),
            "--MONGO_ENABLED=0",
            "--spring.main.banner-mode=off"
        };
        String[] args = Arrays.copyOf(pgArgs, pgArgs.length + extra.length);
        System.arraycopy(extra, 0, args, pgArgs.length, extra.length);
        String[] initArgs = Arrays.copyOf(pgArgs, pgArgs.length + 6);
        String[] initExtra = {
            "--spring.main.web-application-type=none", "--blog.command=init_db",
            "--blog.data=" + tempDir.resolve("data"), "--blog.config=" + tempDir.resolve("missing.env"),
            "--MONGO_ENABLED=0", "--spring.main.banner-mode=off"
        };
        System.arraycopy(initExtra, 0, initArgs, pgArgs.length, initExtra.length);
        SpringApplication.run(BlogApplication.class, initArgs).close();
        app = SpringApplication.run(BlogApplication.class, args);
        int port = ((ServletWebServerApplicationContext) app).getWebServer().getPort();
        base = "http://127.0.0.1:" + port;
        db = app.getBean(Database.class);
        plain = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
        String passwordHash = SessionGate.encodePassword("NotebookPass!2026");
        Instant now = Instant.now();
        adminId = user("sync-admin", passwordHash, true, true, now);
        writerId = user("sync-writer", passwordHash, true, false, now);
        readerId = user("sync-reader", passwordHash, false, false, now);
        grantPermissions(writerId,
                "view_post", "add_post", "change_post",
                "view_category", "view_tag", "add_tag", "view_comment");

        var login = login("/admin/login/", "sync-admin", "NotebookPass!2026", 200);
        adminSession = login.client();
        adminCsrf = login.csrf();

        var created = send(adminSession, "POST", "/notebook-sync/web/tokens",
                map("name", "测试桌面", "deviceId", "device-alpha", "expiresDays", 30), null, adminCsrf);
        assertEquals(200, created.statusCode(), created.body());
        adminToken = map(created.body()).get("token").toString();
        assertTrue(adminToken.matches("abn_[A-Za-z0-9_-]{43}"), adminToken);

        writerToken = "abn_" + Base64.getUrlEncoder().withoutPadding().encodeToString(randomBytes());
        db.execute("NotebookSyncMapper.tokenInsert", UUID.randomUUID().toString(), writerId, "编辑本",
                "device-writer", AccountDevices.digest(writerToken), "writer", Instant.now(), null);
    }

    /**
     * 关闭 Spring 应用并停止临时 PostgreSQL 集群。
     */
    @AfterAll
    void stopEnvironment() {
        if (app != null) {
            app.close();
        }
        if (postgres != null) {
            postgres.close();
        }
    }

    /**
     * 验证令牌摘要存储、Bearer 认证、撤销/过期/降权失效、非 staff 拒绝与 CSRF 规则。
     */
    @Test
    void tokensBearerCsrfAndStaffBoundaries() {
        var tokenRows = db.rows("NotebookSyncMapper.tokenListByOwner", adminId);
        assertFalse(tokenRows.isEmpty());
        String digest = AccountDevices.digest(adminToken);
        var stored = db.optional("NotebookSyncIntegrationTestMapper.storedToken", digest);
        assertNotNull(stored);
        assertEquals(digest, stored.get("token_hash"));

        var bearerSession = send(null, "GET", "/notebook-sync/v1/session", null, adminToken, null);
        assertEquals(200, bearerSession.statusCode(), bearerSession.body());
        assertNull(bearerSession.headers().firstValue("X-Blog-View").orElse(null));
        Map<String, Object> sessionBody = map(bearerSession.body());
        assertEquals(adminId, number(sessionBody.get("user") instanceof Map<?, ?> u ? u.get("id") : null));
        String serverId = string(sessionBody.get("serverId"));
        assertEquals(serverId, UUID.fromString(serverId).toString());
        assertEquals(serverId, map(getJson(writerToken, "/notebook-sync/v1/session")).get("serverId"));
        assertEquals("device-alpha", sessionBody.get("deviceId"));
        assertEquals("device-alpha", stored.get("device_id"));

        Map<String, Object> mutationBody = map("deviceId", "dev-csrf", "mutations", List.of(
                mutation("tag", "", "upsert", 0, false, map("name", "CSRF标签"), null, null)));
        var noCsrfSession = send(adminSession, "POST", "/notebook-sync/v1/mutations", mutationBody, null, null);
        assertEquals(403, noCsrfSession.statusCode());
        var bearerPost = send(null, "POST", "/notebook-sync/v1/mutations", mutationBody, adminToken, null);
        assertEquals(200, bearerPost.statusCode(), bearerPost.body());
        var webNoCsrf = send(adminSession, "POST", "/notebook-sync/web/request", Map.of(), null, null);
        assertEquals(403, webNoCsrf.statusCode());
        assertEquals(403, send(null, "POST", "/notebook-sync/web/tokens", Map.of(), adminToken, null).statusCode());
        assertEquals(403, send(null, "POST", "/notebook-sync/web/request", Map.of(), adminToken, null).statusCode());

        var anon = send(null, "GET", "/notebook-sync/v1/session", null, null, null);
        assertEquals(401, anon.statusCode());
        assertEquals("application/json", anon.headers().firstValue("Content-Type").orElse("").split(";")[0]);
        assertNull(anon.headers().firstValue("X-Blog-View").orElse(null));

        var readerLogin = login("/account/login/", "sync-reader", "NotebookPass!2026", 204);
        assertEquals(403,
                send(readerLogin.client(), "GET", "/notebook-sync/v1/session", null, null, null).statusCode());

        String rawReaderToken = "abn_" + Base64.getUrlEncoder().withoutPadding()
                .encodeToString(randomBytes());
        db.execute("NotebookSyncMapper.tokenInsert", UUID.randomUUID().toString(), readerId, "读者令牌",
                "reader-dev", AccountDevices.digest(rawReaderToken), "reader", Instant.now(), null);
        var readerBearer = send(null, "GET", "/notebook-sync/v1/session", null, rawReaderToken, null);
        assertEquals(401, readerBearer.statusCode(), readerBearer.body());

        String expiredRaw = "abn_" + Base64.getUrlEncoder().withoutPadding().encodeToString(randomBytes());
        db.execute("NotebookSyncMapper.tokenInsert", UUID.randomUUID().toString(), adminId, "过期令牌",
                "exp-dev", AccountDevices.digest(expiredRaw), "expired", Instant.now(),
                Instant.now().minusSeconds(60));
        assertEquals(401, send(null, "GET", "/notebook-sync/v1/session", null, expiredRaw, null).statusCode());

        // 使用独立令牌验证撤销，避免使共享的管理员登录状态失效。
        var extra = send(adminSession, "POST", "/notebook-sync/web/tokens",
                map("name", "待撤销", "deviceId", "revoke-dev"), null, adminCsrf);
        String extraRaw = string(map(extra.body()).get("token"));
        String extraId = string(map(extra.body()).get("id"));
        assertEquals(200, send(null, "GET", "/notebook-sync/v1/session", null, extraRaw, null).statusCode());
        assertEquals(200, send(null, "POST", "/notebook-sync/v1/heartbeat", map("deviceId", "revoke-dev"),
                extraRaw, null).statusCode());
        send(adminSession, "POST", "/notebook-sync/web/tokens/revoke", map("id", extraId), null, adminCsrf);
        assertEquals(401, send(null, "GET", "/notebook-sync/v1/session", null, extraRaw, null).statusCode());
        var deviceStatus = send(adminSession, "GET", "/notebook-sync/web/status", null, null, null);
        var revokedDevice = listOfMaps(map(deviceStatus.body()).get("devices")).stream()
                .filter(device -> "revoke-dev".equals(device.get("deviceId"))).findFirst().orElseThrow();
        assertEquals(false, revokedDevice.get("online"));
        assertEquals("revoked", revokedDevice.get("credential"));

        // 用户被取消 staff 后旧令牌立即拒绝。
        String demoteRaw = "abn_" + Base64.getUrlEncoder().withoutPadding().encodeToString(randomBytes());
        db.execute("NotebookSyncMapper.tokenInsert", UUID.randomUUID().toString(), writerId, "降权令牌",
                "demote-dev", AccountDevices.digest(demoteRaw), "demote", Instant.now(), null);
        assertEquals(200, send(null, "GET", "/notebook-sync/v1/session", null, demoteRaw, null).statusCode());
        db.update("auth_user", writerId, map("is_staff", false));
        try {
            int status = send(null, "GET", "/notebook-sync/v1/session", null, demoteRaw, null).statusCode();
            assertTrue(status == 401 || status == 403);
        } finally {
            db.update("auth_user", writerId, map("is_staff", true));
        }

        var status = send(adminSession, "GET", "/notebook-sync/web/status", null, null, null);
        assertEquals(200, status.statusCode(), status.body());
        for (var token : listOfMaps(map(status.body()).get("tokens"))) {
            assertFalse(token.containsKey("token_hash"));
        }
        var adminPage = send(adminSession, "GET", "/admin/blog/notebook-sync/", null, null, null);
        assertEquals(200, adminPage.statusCode(), adminPage.body());
    }

    /**
     * 验证文章编辑、独立事务与物理删除触发器产生的变更，覆盖延迟提交和游标分页。
     */
    @Test
    void snapshotChangesAndXidOverlap() {
        long linkedTarget = createBarePost("链接目标文章", "target-slug", "published");
        var createdResult = firstResult(mutate("device-alpha", mutation("post", "", "upsert", 0, false,
                map("title", "同步文章", "body", "首版正文\n\n[参考](/post/target-slug/)", "status", "draft",
                        "tag_names", List.of("AlphaTag", "BetaTag")), UUID.randomUUID().toString(), "new-post-key")));
        assertEquals(true, createdResult.get("ok"), createdResult.toString());
        Map<String, Object> item = map(createdResult.get("item"));
        String postId = string(item.get("id"));
        Map<String, Object> data = map(item.get("data"));
        assertEquals(2, list(data.get("tag_ids")).size());
        assertEquals(List.of(number(linkedTarget)), longList(data.get("outbound_ids")));
        assertFalse(string(item.get("origin")).isBlank());
        assertTrue(item.get("origin").toString().startsWith("device:"), item.toString());

        // outbound_ids 只收普通正文链接、解析 blog_postslug 历史别名，排除图片/代码/外站/自引用并去重排序。
        db.execute("PostEditingMapper.saveInsertPostslug", "target-old-alias", linkedTarget);
        createBarePost("不应计入外链引用", "excluded-target", "draft");
        String selfSlug = string(data.get("slug"));
        String richBody = "[别名引用](/post/target-old-alias/)\n\n"
                + "![图片不计入](/post/excluded-target/)\n\n"
                + "`[行内代码](/post/excluded-target/)`\n\n"
                + "```markdown\n[代码块](/post/excluded-target/)\n```\n\n"
                + "[外站链接](https://external.invalid/post/excluded-target/)\n\n"
                + "[尚未创建](/post/future-notebook-post/)\n\n"
                + "[自引用](/post/" + selfSlug + "/)\n";
        var richResult = firstResult(mutate("device-alpha", mutation("post", postId, "upsert",
                number(item.get("version")), false, map("body", richBody), null, null)));
        assertEquals(true, richResult.get("ok"), richResult.toString());
        var richData = map(map(richResult.get("item")).get("data"));
        assertEquals(List.of(number(linkedTarget)), longList(richData.get("outbound_ids")));
        assertEquals(List.of("target-old-alias", "future-notebook-post", selfSlug), richData.get("outbound_slugs"));

        String cursor = sessionHighWater();
        db.update("blog_post", number(postId), map("title", "SQL直改标题"));
        var pulled = changesAll(adminToken, cursor, 200);
        Map<String, Object> updatedPost = findItem(pulled.items(), "post", postId);
        assertNotNull(updatedPost);
        assertEquals("SQL直改标题", map(updatedPost.get("data")).get("title"));

        // 跳过永久删除服务，确认数据库触发器本身也会记录删除。
        long rawDeleteId = createBarePost("将被物理删除", "raw-delete-me", "draft");
        db.transaction(() -> {
            db.execute("PostDeletionMapper.removeDeletePostTags", rawDeleteId);
            db.execute("PostDeletionMapper.removeDeletePostslug", rawDeleteId);
            return db.execute("NotebookSyncIntegrationTestMapper.deletePost", rawDeleteId);
        });
        var afterDelete = changesAll(adminToken, string(pulled.finalCursor()), 200);
        Map<String, Object> tomb = findItem(afterDelete.items(), "post", Long.toString(rawDeleteId));
        assertNotNull(tomb, afterDelete.items().toString());
        assertEquals(true, tomb.get("deleted"));
        assertNull(tomb.get("data"));

        // 游标续页分页：limit=1 遍历所有实体组并最终回到纯数字水位。
        Map<String, Object> firstPage = map(getJson(adminToken, "/notebook-sync/v1/changes?after=0&limit=1"));
        String pageCursor = string(firstPage.get("nextCursor"));
        Set<String> seenKeys = new HashSet<>();
        int guard = 0;
        while (true) {
            var page = map(getJson(adminToken, "/notebook-sync/v1/changes?after="
                    + URLEncoder.encode(pageCursor, StandardCharsets.UTF_8) + "&limit=1"));
            for (var entry : listOfMaps(page.get("items"))) {
                seenKeys.add(entry.get("type") + ":" + entry.get("id"));
            }
            pageCursor = string(page.get("nextCursor"));
            if (!Boolean.TRUE.equals(page.get("hasMore"))) {
                assertTrue(pageCursor.matches("[0-9]+"));
                break;
            }
            assertTrue(++guard < 2000, "游标分页未收敛");
        }
        assertTrue(seenKeys.contains("post:" + postId));

        // 甲先写入、乙先提交，两条变更都应出现在本轮拉取结果中。
        long txPostA = createBarePost("事务甲原题", "tx-post-a", "draft");
        long txPostB = createBarePost("事务乙原题", "tx-post-b", "draft");
        String beforeTx = sessionHighWater();
        db.transaction(() -> {
            db.update("blog_post", txPostA, map("title", "T1延迟提交"));
            var firstId = db.optional("NotebookSyncIntegrationTestMapper.currentTransaction").get("xid");
            // Database 按线程复用事务。让乙在独立线程中写入并等它提交，再提交甲。
            var second = runAsync(() -> db.transaction(() -> {
                db.update("blog_post", txPostB, map("title", "T2先提交"));
                return db.optional("NotebookSyncIntegrationTestMapper.currentTransaction").get("xid");
            }));
            assertNotEquals(firstId, run(() -> second.get(10, TimeUnit.SECONDS)));
            return null;
        });
        var overlapItems = changesAll(adminToken, beforeTx, 50).items();
        assertEquals("T1延迟提交", map(findItem(overlapItems, "post", Long.toString(txPostA)).get("data")).get("title"));
        assertEquals("T2先提交", map(findItem(overlapItems, "post", Long.toString(txPostB)).get("data")).get("title"));

        // 读完一轮分页后才提交慢事务，下一轮必须补回这条变更。
        long slowPost = createBarePost("慢事务原始标题", "slow-tx-post", "draft");
        String roundStart = sessionHighWater();
        String drainedCursor = db.transaction(() -> {
            db.update("blog_post", slowPost, map("title", "慢事务最终标题"));
            var mid = map(getJson(adminToken, "/notebook-sync/v1/changes?after=" + roundStart));
            return drainCursor(adminToken, string(mid.get("nextCursor")));
        });
        var afterCommit = changesAll(adminToken, drainedCursor, 100).items();
        var slowItem = findItem(afterCommit, "post", Long.toString(slowPost));
        assertNotNull(slowItem, "提交较晚的变更应由下一轮同步拉取");
        assertEquals("慢事务最终标题", map(slowItem.get("data")).get("title"));
    }

    /**
     * 验证 mutation 幂等、clientKey 映射、版本冲突、标签、回收站状态机、专栏、reader_progress 与评论。
     */
    @Test
    void mutationSemanticsAndDomainRules() {
        String mid = UUID.randomUUID().toString();
        var first = firstResult(mutate("device-alpha",
                mutation("post", "", "upsert", 0, false, map("title", "幂等文章", "body", "初稿"), mid, "ck-dup-1")));
        assertEquals(true, first.get("ok"), first.toString());
        String postId = string(map(first.get("item")).get("id"));
        var replay = firstResult(mutate("device-alpha",
                mutation("post", "", "upsert", 0, false, map("title", "不应重复建"), mid, "ck-dup-1")));
        assertEquals(postId, map(replay.get("item")).get("id").toString());

        long currentVersion = number(map(first.get("item")).get("version"));
        var edited = firstResult(mutate("device-alpha", mutation("post", postId, "upsert", currentVersion, false,
                map("body", "远端后来修改的正文"), UUID.randomUUID().toString(), null)));
        assertEquals(true, edited.get("ok"), edited.toString());
        String currentBody = string(map(map(edited.get("item")).get("data")).get("body"));

        var duplicateNew = firstResult(mutate("device-alpha",
                mutation("post", "", "upsert", 0, false, map("title", "幂等文章", "body", "旧客户端正文"),
                        UUID.randomUUID().toString(), "ck-dup-1")));
        assertEquals(true, duplicateNew.get("ok"), duplicateNew.toString());
        assertEquals(true, duplicateNew.get("duplicate"));
        assertEquals(currentBody, string(map(map(duplicateNew.get("item")).get("data")).get("body")));

        long remoteVersion = number(map(edited.get("item")).get("version"));
        var stale = firstResult(mutate("device-alpha", mutation("post", postId, "upsert", currentVersion, false,
                map("title", "陈旧覆盖"), UUID.randomUUID().toString(), null)));
        assertEquals(false, stale.get("ok"));
        assertEquals("VERSION_CONFLICT", stale.get("code"));
        assertTrue(number(stale.get("currentVersion")) >= remoteVersion);
        assertNotNull(stale.get("currentItem"));
        assertEquals("幂等文章", map(map(stale.get("currentItem")).get("data")).get("title"));

        long publicPost = createBarePost("链接目标与评论", "occupied-for-mutation", "published");
        String slugBefore = string(db.optional("PostEditingMapper.resolveSlugSelectPost", number(postId)).get("slug"));
        var slugConflict = firstResult(mutate("device-alpha", mutation("post", postId, "upsert",
                remoteVersion, false, map("slug", "occupied-for-mutation"), null, null)));
        assertEquals(false, slugConflict.get("ok"), slugConflict.toString());
        assertEquals("VALIDATION_ERROR", slugConflict.get("code"), slugConflict.toString());
        assertTrue(string(slugConflict.get("message")).contains("链接已被另一篇文章使用"),
                slugConflict.toString());
        assertNotNull(slugConflict.get("currentItem"), slugConflict.toString());
        assertTrue(number(slugConflict.get("currentVersion")) >= remoteVersion);
        assertEquals(slugBefore, db.optional("PostEditingMapper.resolveSlugSelectPost", number(postId)).get("slug"));

        var missing = firstResult(mutate("device-alpha", mutation("post", "99999999", "upsert", 0,
                false, map("title", "不应复活"), null, null)));
        assertEquals("NOT_FOUND", missing.get("code"), missing.toString());
        assertNull(missing.get("currentItem"));
        assertTrue(string(missing.get("message")).contains("已被删除或不存在"), missing.toString());

        long tagCountBefore = number(db.optional("NotebookSyncIntegrationTestMapper.tagCount").get("total"));
        var withTags = firstResult(mutate("device-alpha", mutation("post", postId, "upsert", remoteVersion, false,
                map("tag_names", List.of("同步新建标签Z")), UUID.randomUUID().toString(), null)));
        assertEquals(true, withTags.get("ok"), withTags.toString());
        assertTrue(number(db.optional("NotebookSyncIntegrationTestMapper.tagCount").get("total")) > tagCountBefore);

        // 编辑账号有添加标签的权限，但不能永久删除文章或修改站点设置。
        long writerVersion = versionOf("post", postId);
        var writerDelete = firstResult(mutate("device-writer", writerToken,
                mutation("post", postId, "delete", writerVersion, true, Map.of(), null, null)));
        assertEquals("FORBIDDEN", writerDelete.get("code"), writerDelete.toString());
        var writerSite = firstResult(mutate("device-writer", writerToken,
                mutation("site", "1", "upsert", versionOf("site", "1"), false, map("name", "越权站名"), null, null)));
        assertEquals("FORBIDDEN", writerSite.get("code"));

        long v1 = number(map(withTags.get("item")).get("version"));
        var trash = firstResult(mutate("device-alpha", mutation("post", postId, "upsert", v1, false,
                map("status", "trash"), null, null)));
        assertEquals(true, trash.get("ok"), trash.toString());
        assertEquals(false, map(trash.get("item")).get("deleted"));
        long trashV = number(map(trash.get("item")).get("version"));
        var invalidPub = firstResult(mutate("device-alpha", mutation("post", postId, "upsert", trashV, false,
                map("status", "published"), null, null)));
        assertEquals("VALIDATION_ERROR", invalidPub.get("code"), invalidPub.toString());
        var restoreDraft = firstResult(mutate("device-alpha", mutation("post", postId, "upsert", trashV, false,
                map("status", "draft"), null, null)));
        assertEquals(true, restoreDraft.get("ok"), restoreDraft.toString());
        long draftV = number(map(restoreDraft.get("item")).get("version"));
        var republish = firstResult(mutate("device-alpha", mutation("post", postId, "upsert", draftV, false,
                map("status", "published"), null, null)));
        assertEquals(true, republish.get("ok"), republish.toString());
        assertNotNull(
                map(republish.get("item")).get("data") == null
                        ? null
                        : map(map(republish.get("item")).get("data")).get("publish_at"),
                "立即发布必须补齐 publish_at，否则博客公开查询会漏掉 NULL 日期");
        assertNotNull(db.optional("NotebookSyncIntegrationTestMapper.publishedPost", number(postId)));

        var pageAuto = firstResult(mutate("device-alpha", mutation("page", "", "upsert", 0, false,
                map("title", "自动地址独立页", "slug", "", "body", "正文", "public", false), null, null)));
        assertEquals(true, pageAuto.get("ok"), pageAuto.toString());
        String pageSlug = string(map(map(pageAuto.get("item")).get("data")).get("slug"));
        assertFalse(pageSlug.isBlank());
        assertTrue(pageSlug.matches("(?U)[\\w-]+"));
        var badSlug = firstResult(mutate("device-alpha", mutation("page", "", "upsert", 0, false,
                map("title", "非法地址独立页", "slug", "bad slug", "body", "正文"), null, null)));
        assertEquals("VALIDATION_ERROR", badSlug.get("code"));
        var projAuto = firstResult(mutate("device-alpha", mutation("project", "", "upsert", 0, false,
                map("name", "自动项目", "description", "简介", "repository", "octocat/Hello-World",
                        "demo_url", "/demo/", "technology", "Java", "order", 3, "public", false), null, null)));
        assertEquals(true, projAuto.get("ok"), projAuto.toString());
        assertNotNull(map(map(projAuto.get("item")).get("data")).get("github"));
        assertNotNull(db.optional("NotebookSyncMapper.stateOne", "site_presentation", "1"));

        long noConfirmV = number(map(republish.get("item")).get("version"));
        var noConfirm = firstResult(mutate("device-alpha", mutation("post", postId, "delete", noConfirmV, false,
                Map.of(), null, null)));
        assertEquals("VALIDATION_ERROR", noConfirm.get("code"));
        var confirmed = firstResult(mutate("device-alpha", mutation("post", postId, "delete", noConfirmV, true,
                Map.of(), null, null)));
        assertEquals(true, confirmed.get("ok"), confirmed.toString());
        assertEquals(true, map(confirmed.get("item")).get("deleted"));

        // home_tools 空专栏与改名重定向完整路径。
        var series = new ArrayList<Map<String, Object>>();
        series.add(map("name", "空专栏", "slug", "empty-column", "intro", "还没有章节", "post_ids", List.of()));
        series.add(map("name", "更名专栏", "slug", "before-name", "intro", "", "post_ids", List.of(publicPost)));
        var htSaved = firstResult(mutate("device-alpha", mutation("home_tools", "1", "upsert",
                versionOf("home_tools", "1"), false, map("series", series, "search_mode", "both"), null, null)));
        assertEquals(true, htSaved.get("ok"), htSaved.toString());
        var seriesData = listOfMaps(map(map(htSaved.get("item")).get("data")).get("series"));
        assertEquals(2, seriesData.size());
        assertEquals(List.of(), list(seriesData.get(0).get("post_ids")));

        series.set(1, map("name", "更名专栏", "slug", "after-name", "intro", "",
                "post_ids", List.of(publicPost)));
        var htRenamed = firstResult(mutate("device-alpha", mutation("home_tools", "1", "upsert",
                versionOf("home_tools", "1"), false, map("series", series), null, null)));
        assertEquals(true, htRenamed.get("ok"), htRenamed.toString());
        var redirect = db.optional("NotebookSyncMapper.redirectRow", "series", "before-name");
        assertEquals("/series/after-name/", redirect.get("target"));

        // 验证关于页和阅读栏目的分类绑定随站点配置一起保存。
        long categoryId = db.insert("blog_category", map("name", "阅读绑定分类", "slug", "reading-bind"));
        var siteSaved = firstResult(mutate("device-alpha", mutation("site", "1", "upsert", versionOf("site", "1"),
                false, map("introduction", "# 新版关于我\n\n介绍内容", "reading_category_id", categoryId), null, null)));
        assertEquals(true, siteSaved.get("ok"), siteSaved.toString());
        assertEquals(categoryId, number(map(map(siteSaved.get("item")).get("data")).get("reading_category_id")));

        // reader_progress 只同步本人记录。
        var prog = firstResult(mutate("device-alpha", mutation("reader_progress", "", "upsert", 0, false,
                map("item", "series:empty-column", "payload", false), null, null)));
        assertEquals(true, prog.get("ok"), prog.toString());
        Map<String, Object> progData = map(map(prog.get("item")).get("data"));
        assertEquals(adminId, number(progData.get("owner_id")));
        assertEquals(false, progData.get("payload"));
        db.execute("ReaderSyncMapper.saveInsertReaderProgress", writerId, "later:" + publicPost, 1L, "{}");
        var adminSnapshot = snapshotAll(adminToken);
        for (var item : adminSnapshot) {
            if ("reader_progress".equals(item.get("type"))) {
                assertEquals(adminId, number(map(item.get("data")).get("owner_id")), "不得返回他人进度");
            }
        }
        var writerSnap = snapshotAll(writerToken);
        for (var item : writerSnap) {
            assertNotEquals("site_presentation", item.get("type"), "非超管不能收到 site_presentation");
        }

        // 待审评论只有通过审核后才允许回复，撤回操作要核对作者。
        var pendingComment = firstResult(mutate("device-alpha", mutation("comment", "", "upsert", 0, false,
                map("post_id", publicPost, "body", "一条待审评论"), null, null)));
        assertEquals(true, pendingComment.get("ok"), pendingComment.toString());
        String commentId = string(map(pendingComment.get("item")).get("id"));
        assertEquals("pending", map(map(pendingComment.get("item")).get("data")).get("status"));
        long commentVersion = number(map(pendingComment.get("item")).get("version"));
        var approved = firstResult(mutate("device-alpha", mutation("comment", commentId, "upsert", commentVersion,
                false, map("status", "approved"), null, null)));
        assertEquals(true, approved.get("ok"), approved.toString());
        assertEquals("approved", map(map(approved.get("item")).get("data")).get("status"));

        String replyKey = UUID.randomUUID().toString();
        var replyRequest = map("action", "commentReply", "commentId", number(commentId),
                "body", "工作人员回复", "requestId", replyKey);
        var reply = postAction(adminToken, replyRequest);
        assertEquals(200, reply.statusCode(), reply.body());
        var replyItem = map(map(reply.body()).get("item"));
        Map<String, Object> replyData = map(replyItem.get("data"));
        assertEquals("approved", replyData.get("status"));
        assertEquals(number(commentId), number(replyData.get("parent_id")));
        var replyRetry = postAction(adminToken, replyRequest);
        assertEquals(200, replyRetry.statusCode(), replyRetry.body());
        assertEquals(replyItem.get("id"), map(map(replyRetry.body()).get("item")).get("id"));
        var replies = db.optional("NotebookSyncIntegrationTestMapper.replyCount", number(commentId));
        assertEquals(1L, replies.get("total"));
        var editedRetry = new LinkedHashMap<>(replyRequest);
        editedRetry.put("body", "同一个请求不能改成另一条评论");
        assertEquals(409, postAction(adminToken, editedRetry).statusCode());
        assertEquals(403, postAction(writerToken, replyRequest).statusCode());

        var ownPending = firstResult(mutate("device-alpha", mutation("comment", "", "upsert", 0, false,
                map("post_id", publicPost, "body", "马上撤回的评论"), null, null)));
        String ownId = string(map(ownPending.get("item")).get("id"));
        var withdrawn = firstResult(mutate("device-alpha",
                mutation("comment", ownId, "withdraw", versionOf("comment", ownId), false, Map.of(), null, null)));
        assertEquals(true, withdrawn.get("ok"), withdrawn.toString());

        // 预检与 Markdown、限时预览、引用搜索动作。
        var md = postAction(adminToken, map("action", "markdown", "body", "# 标题\n\n正文"));
        assertEquals(200, md.statusCode(), md.body());
        assertTrue(map(md.body()).get("html").toString().contains("<h1"));
        var precheck = postAction(adminToken, map("action", "precheck", "body", "![](/media/x.png)",
                "excerpt", "", "slug", "pc", "status", "draft", "post_id", null));
        assertEquals(200, precheck.statusCode(), precheck.body());
        assertFalse(list(map(precheck.body()).get("issues")).isEmpty());
        var refs = postAction(adminToken, map("action", "references", "q", "链接目标", "current", 0));
        assertEquals(200, refs.statusCode(), refs.body());
        var preview = postAction(adminToken,
                map("action", "sharePreviewCreate", "postId", publicPost, "duration", 900));
        assertEquals(200, preview.statusCode(), preview.body());
        assertTrue(map(preview.body()).get("url").toString().contains("/preview/post/#"));
        String previewId = string(map(preview.body()).get("id"));
        var listPreview = postAction(adminToken, map("action", "sharePreviewList", "postId", publicPost));
        assertEquals(200, listPreview.statusCode());
        assertFalse(string(listPreview.body()).contains("digest"));
        assertEquals(200, postAction(adminToken, map("action", "sharePreviewRevoke", "postId", publicPost,
                "id", previewId)).statusCode());
    }

    /**
     * 验证网盘上传/下载/分享/删除、导出、心跳状态隔离、按钮信号和 SSE hello。
     *
     * @throws Exception 文件或 SSE 流操作失败时
     */
    @Test
    void driveExportHeartbeatSignalAndSse() throws Exception {
        byte[] fileBytes = "网盘测试内容-UTF8".getBytes(StandardCharsets.UTF_8);
        String boundary = "----NotebookSyncBoundary" + System.nanoTime();
        byte[] body = multipart(boundary, "file", "测试文档.txt", fileBytes);
        var upload = run(() -> plain.send(HttpRequest.newBuilder(URI.create(base + "/notebook-sync/v1/drive"))
                .header("Authorization", "Bearer " + adminToken)
                .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                .POST(HttpRequest.BodyPublishers.ofByteArray(body)).build(), HttpResponse.BodyHandlers.ofString()));
        assertEquals(200, upload.statusCode(), upload.body());
        Map<String, Object> driveItem = map(map(upload.body()).get("item"));
        assertNotNull(driveItem.get("id"), "上传响应 item 缺少 id：" + upload.body());
        long driveId = number(driveItem.get("id"));
        assertEquals(fileBytes.length, number(map(driveItem.get("data")).get("size")));

        var download = run(() -> plain.send(HttpRequest.newBuilder(
                        URI.create(base + "/notebook-sync/v1/drive/" + driveId + "/content"))
                .header("Authorization", "Bearer " + adminToken).GET().build(),
                HttpResponse.BodyHandlers.ofByteArray()));
        assertEquals(200, download.statusCode());
        assertArrayEquals(fileBytes, download.body());
        assertTrue(download.headers().firstValue("Content-Disposition").orElse("")
                .startsWith("attachment; filename*=UTF-8''"));

        // 伪造越界 blob 名不能读到 drive 目录之外的文件。
        Path outside = tempDir.resolve("data/outside-secret.txt");
        Files.createDirectories(outside.getParent());
        Files.writeString(outside, "绝密内容");
        long evilDrive = db.insert("blog_drivefile", map("name", "evil", "blob", "../outside-secret.txt",
                "size", 10, "created", Instant.now()));
        int evilStatus = run(() -> plain.send(HttpRequest.newBuilder(
                URI.create(base + "/notebook-sync/v1/drive/" + evilDrive + "/content"))
                .header("Authorization", "Bearer " + adminToken).GET().build(),
                HttpResponse.BodyHandlers.ofString())).statusCode();
        assertTrue(evilStatus == 400 || evilStatus == 404, "越界下载必须拒绝");

        var share = postAction(adminToken, map("action", "driveShare", "id", driveId, "revoke", false));
        assertEquals(200, share.statusCode(), share.body());
        assertTrue(map(share.body()).get("shareUrl").toString().contains("/share/"));
        assertNotNull(map(map(map(share.body()).get("item")).get("data")).get("share_token"));
        var unshare = postAction(adminToken, map("action", "driveShare", "id", driveId, "revoke", true));
        assertNull(map(map(map(unshare.body()).get("item")).get("data")).get("share_token"));

        for (String format : List.of("markdown", "html", "docx", "notion")) {
            long exportPost = createBarePost("导出文章" + format, "export-" + format + "-" + System.nanoTime(), "draft");
            var exported = run(() -> plain.send(HttpRequest.newBuilder(
                            URI.create(base + "/notebook-sync/v1/export/post/" + exportPost + "/" + format))
                    .header("Authorization", "Bearer " + adminToken).GET().build(),
                    HttpResponse.BodyHandlers.ofByteArray()));
            assertEquals(200, exported.statusCode(), format);
            assertTrue(exported.body().length > 10, format);
            assertNull(exported.headers().firstValue("X-Blog-View").orElse(null));
        }

        var heartbeat = send(null, "POST", "/notebook-sync/v1/heartbeat",
                map("deviceId", "device-alpha", "label", "桌面客户端", "state", "idle", "cursor", "123",
                        "pendingCount", 0, "conflictCount", 0, "signalSeq", 0), adminToken, null);
        assertEquals(200, heartbeat.statusCode(), heartbeat.body());
        assertEquals(true, map(heartbeat.body()).get("ok"));

        // writer 使用相同 deviceId 心跳必须 409，不得接管设备。
        var clash = send(null, "POST", "/notebook-sync/v1/heartbeat",
                map("deviceId", "device-alpha", "state", "idle"), writerToken, null);
        assertEquals(409, clash.statusCode(), clash.body());

        Map<String, Object> beforeStatus = map(
                send(adminSession, "GET", "/notebook-sync/web/status", null, null, null).body());
        long beforeSignal = number(map(beforeStatus.get("signal")).get("seq"));
        var requested = send(adminSession, "POST", "/notebook-sync/web/request",
                map("postId", drivePostId()), null, adminCsrf);
        assertEquals(200, requested.statusCode(), requested.body());
        assertTrue(number(map(requested.body()).get("signalSeq")) > beforeSignal);

        var status = map(send(adminSession, "GET", "/notebook-sync/web/status", null, null, null).body());
        assertEquals(number(map(requested.body()).get("signalSeq")), number(map(status.get("signal")).get("seq")));
        assertEquals(true, listOfMaps(status.get("devices")).stream()
                .filter(d -> "device-alpha".equals(d.get("deviceId"))).findFirst().orElseThrow().get("online"));

        // SSE 首次 hello 事件验证（Bearer fetch 流方式）。
        readSseHello(base + "/notebook-sync/v1/events?deviceId=sse-test&label=SSE", adminToken, null);
        // 网页 session EventSource 入口验证 hello。
        readSseHello(base + "/notebook-sync/web/events", null, adminSession);

        var deleteDrive = firstResult(mutate("device-alpha",
                mutation("drive_file", Long.toString(driveId), "delete",
                        versionOf("drive_file", Long.toString(driveId)),
                        true, Map.of(), null, null)));
        assertEquals(true, deleteDrive.get("ok"), deleteDrive.toString());
        assertEquals(true, map(deleteDrive.get("item")).get("deleted"));
    }

    /**
     * 验证请求按账号和设备送达，未来序号及连接登记不能伪造已确认的状态。
     */
    @Test
    void syncRequestsAreScopedAndRequireDeviceAcknowledgements() {
        var alphaHeartbeat = send(null, "POST", "/notebook-sync/v1/heartbeat",
                map("deviceId", "device-alpha", "state", "synced"), adminToken, null);
        assertEquals(200, alphaHeartbeat.statusCode());
        var beta = send(adminSession, "POST", "/notebook-sync/web/tokens",
                map("name", "第二台设备", "deviceId", "device-beta"), null, adminCsrf);
        assertEquals(200, beta.statusCode(), beta.body());
        String betaToken = string(map(beta.body()).get("token"));
        var betaHeartbeat = send(null, "POST", "/notebook-sync/v1/heartbeat",
                map("deviceId", "device-beta", "state", "synced"), betaToken, null);
        assertEquals(200, betaHeartbeat.statusCode(), betaHeartbeat.body());
        long previousBeta = number(map(betaHeartbeat.body()).get("signalSeq"));
        var requested = send(adminSession, "POST", "/notebook-sync/web/request",
                map("targetDeviceId", "device-alpha"), null, adminCsrf);
        assertEquals(200, requested.statusCode(), requested.body());
        long seq = number(map(requested.body()).get("signalSeq"));
        assertEquals(List.of("device-alpha"), map(requested.body()).get("targetDeviceIds"));

        var other = send(null, "POST", "/notebook-sync/v1/heartbeat",
                map("deviceId", "device-beta"), betaToken, null);
        assertEquals(previousBeta, number(map(other.body()).get("signalSeq")));
        var writer = send(null, "POST", "/notebook-sync/v1/heartbeat",
                map("deviceId", "device-writer", "signalSeq", seq), writerToken, null);
        assertEquals(0L, number(map(writer.body()).get("signalSeq")));
        var outside = send(adminSession, "POST", "/notebook-sync/web/request",
                map("targetDeviceId", "device-writer"), null, adminCsrf);
        assertEquals(404, outside.statusCode(), outside.body());
        var alpha = send(null, "POST", "/notebook-sync/v1/heartbeat",
                map("deviceId", "device-alpha", "signalSeq", seq + 5), adminToken, null);
        assertEquals(seq, number(map(alpha.body()).get("signalSeq")));
        assertTrue(number(adminDevice("device-alpha").get("signalSeq")) < seq);
        assertEquals(seq, number(adminDevice("device-alpha").get("requestedSignalSeq")));
        assertEquals(previousBeta, number(adminDevice("device-beta").get("requestedSignalSeq")));

        send(null, "POST", "/notebook-sync/v1/heartbeat",
                map("deviceId", "device-alpha", "signalSeq", seq, "state", "conflict", "conflictCount", 2),
                adminToken, null);
        send(null, "POST", "/notebook-sync/v1/heartbeat",
                map("deviceId", "device-alpha", "signalSeq", seq - 1), adminToken, null);
        Map<String, Object> confirmed = adminDevice("device-alpha");
        assertEquals(seq, number(confirmed.get("signalSeq")));
        assertEquals(2L, number(confirmed.get("conflictCount")));
        assertEquals("conflict", confirmed.get("state"));
    }

    /**
     * 依次确认过高游标提示重新同步，且同时重试创建只保留一篇文章。
     *
     * @throws Exception 获取并行请求结果失败时
     */
    @Test
    void futureCursorAndConcurrentCreates() throws Exception {
        var futurePage = map(getJson(adminToken, "/notebook-sync/v1/changes?after=" + Long.MAX_VALUE));
        assertEquals(true, futurePage.get("resetRequired"));
        String slug = "parallel-notebook-" + System.nanoTime();
        String clientKey = UUID.randomUUID().toString();
        var start = new java.util.concurrent.CountDownLatch(1);
        var first = runAsync(() -> {
            start.await();
            return firstResult(mutate("device-alpha", mutation("post", "", "upsert", 0, false,
                    map("title", "并行重试", "slug", slug, "body", "稿件", "status", "draft"), null, clientKey)));
        });
        var second = runAsync(() -> {
            start.await();
            return firstResult(mutate("device-alpha", mutation("post", "", "upsert", 0, false,
                    map("title", "并行重试", "slug", slug + "-other", "body", "稿件", "status", "draft"),
                    null, clientKey)));
        });
        start.countDown();
        var firstResult = first.get(15, TimeUnit.SECONDS);
        var secondResult = second.get(15, TimeUnit.SECONDS);
        assertEquals(true, firstResult.get("ok"), firstResult.toString());
        assertEquals(true, secondResult.get("ok"), secondResult.toString());
        assertEquals(map(firstResult.get("item")).get("id"), map(secondResult.get("item")).get("id"));
        assertEquals(1L, db.optional("NotebookSyncIntegrationTestMapper.createdCount", slug).get("total"));
    }

    /**
     * 读取博客后台展示的一台设备。
     *
     * @param deviceId 要查询的设备标识
     * @return 设备状态
     */
    private Map<String, Object> adminDevice(String deviceId) {
        var status = send(adminSession, "GET", "/notebook-sync/web/status?includeTokens=false", null, null, null);
        assertEquals(200, status.statusCode(), status.body());
        var data = map(status.body());
        assertEquals(List.of(), data.get("tokens"));
        return listOfMaps(data.get("devices")).stream()
                .filter(d -> deviceId.equals(d.get("deviceId"))).findFirst().orElseThrow();
    }

    /**
     * 创建指定属性的测试账号。
     *
     * @param username 登录名
     * @param hash 密码摘要
     * @param staff 是否工作人员
     * @param superuser 是否超管
     * @param now 注册时间
     * @return 新账号主键
     */
    private long user(String username, String hash, boolean staff, boolean superuser, Instant now) {
        return db.insert("auth_user", map("username", username, "email", username + "@example.test",
                "first_name", "", "last_name", "", "password", hash, "date_joined", now,
                "is_active", true, "is_superuser", superuser, "is_staff", staff));
    }

    /**
     * 给员工授予指定 blog 权限码。
     *
     * @param ownerId 账号编号
     * @param codes 权限 codename
     */
    private void grantPermissions(long ownerId, String... codes) {
        int granted = db.execute("NotebookSyncIntegrationTestMapper.grantPermissions", ownerId, List.of(codes));
        assertEquals(codes.length, granted, "测试账号需要所有指定的权限");
    }

    /**
     * 登录指定表单会话入口并返回客户端与 CSRF 值。
     *
     * @param path 登录表单路径
     * @param username 用户名
     * @param password 密码
     * @param expectedPostStatus 登录 POST 预期状态码
     * @return 会话记录
     */
    private LoginContext login(String path, String username, String password, int expectedPostStatus) {
        CookieManager manager = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        HttpClient client = HttpClient.newBuilder().cookieHandler(manager)
                .followRedirects(HttpClient.Redirect.NORMAL).build();
        String getPath = path.startsWith("/account/") ? "/" : path;
        var get = run(() -> client.send(HttpRequest.newBuilder(URI.create(base + getPath)).GET().build(),
                HttpResponse.BodyHandlers.ofString()));
        assertEquals(200, get.statusCode(), get.body());
        String csrf = "";
        for (var cookie : manager.getCookieStore().getCookies()) {
            if ("csrftoken".equals(cookie.getName())) {
                csrf = cookie.getValue();
            }
        }
        assertFalse(csrf.isBlank(), "登录页应签发 csrftoken");
        String form = "username=" + URLEncoder.encode(username, StandardCharsets.UTF_8)
                + "&password=" + URLEncoder.encode(password, StandardCharsets.UTF_8)
                + "&csrfmiddlewaretoken=" + URLEncoder.encode(csrf, StandardCharsets.UTF_8);
        String csrfFinal = csrf;
        var post = run(() -> client.send(HttpRequest.newBuilder(URI.create(base + path))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .header("X-CSRFToken", csrfFinal).header("Origin", base)
                .POST(HttpRequest.BodyPublishers.ofString(form)).build(), HttpResponse.BodyHandlers.ofString()));
        assertEquals(expectedPostStatus, post.statusCode(), post.body());
        return new LoginContext(client, csrf);
    }

    /**
     * 登录返回上下文记录。
     *
     * <p>创建日期 2026-12-30。
     *
     * @param client HTTP 客户端
     * @param csrf CSRF 值
     * @author AlexB
     * @since 1.0.0
     */
    private record LoginContext(HttpClient client, String csrf) {}

    /**
     * 发送 JSON 请求。
     *
     * @param client HTTP 客户端，null 用 plain
     * @param method HTTP 方法
     * @param path 请求路径
     * @param body 请求体对象，可为 null
     * @param bearer Bearer 原文令牌，可为 null
     * @param csrf CSRF 头值，可为 null
     * @return HTTP 响应
     */
    private HttpResponse<String> send(HttpClient client, String method, String path, Object body,
                                      String bearer, String csrf) {
        HttpClient used = client != null ? client : plain;
        var builder = HttpRequest.newBuilder(URI.create(base + path)).timeout(Duration.ofSeconds(20));
        if (bearer != null) {
            builder.header("Authorization", "Bearer " + bearer);
        }
        if (csrf != null) {
            builder.header("X-CSRFToken", csrf).header("Origin", base);
        }
        if (body != null) {
            builder.header("Content-Type", "application/json; charset=utf-8");
            builder.method(method, HttpRequest.BodyPublishers.ofString(jsonText(body)));
        } else {
            builder.method(method, HttpRequest.BodyPublishers.noBody());
        }
        HttpRequest request = builder.build();
        return run(() -> used.send(request, HttpResponse.BodyHandlers.ofString()));
    }

    /**
     * 发送 Bearer 动作请求。
     *
     * @param token 令牌
     * @param body 动作参数
     * @return HTTP 响应
     */
    private HttpResponse<String> postAction(String token, Map<String, Object> body) {
        return send(null, "POST", "/notebook-sync/v1/actions", body, token, null);
    }

    /**
     * 构造单条 mutation 请求对象。
     *
     * @param type 类型
     * @param id 远端键
     * @param op 操作
     * @param baseVersion 基线版本
     * @param confirm 确认标志
     * @param data 数据
     * @param mutationId 指定编号或 null
     * @param clientKey 新建幂等键或 null
     * @return 单条变更映射
     */
    private Map<String, Object> mutation(String type, String id, String op, long baseVersion, boolean confirm,
                                         Map<String, Object> data, String mutationId, String clientKey) {
        var m = new LinkedHashMap<String, Object>();
        m.put("mutationId", mutationId == null ? UUID.randomUUID().toString() : mutationId);
        if (clientKey != null) {
            m.put("clientKey", clientKey);
        }
        m.put("type", type);
        m.put("id", id);
        m.put("op", op);
        m.put("baseVersion", baseVersion);
        m.put("confirm", confirm);
        m.put("data", data);
        return m;
    }

    /**
     * 以超管身份提交单条变更并返回第一条结果。
     *
     * @param deviceId 来源设备
     * @param mutation 单条变更
     * @return 结果映射
     */
    private Map<String, Object> mutate(String deviceId, Map<String, Object> mutation) {
        return mutate(deviceId, adminToken, mutation);
    }

    /**
     * 指定令牌提交单条变更批次。
     *
     * @param deviceId 设备标识
     * @param token Bearer 令牌
     * @param mutation 单条变更
     * @return results 首项映射
     */
    private Map<String, Object> mutate(String deviceId, String token, Map<String, Object> mutation) {
        var response = send(null, "POST", "/notebook-sync/v1/mutations",
                map("deviceId", deviceId, "mutations", List.of(mutation)), token, null);
        assertEquals(200, response.statusCode(), response.body());
        Map<String, Object> parsed = map(response.body());
        assertTrue(parsed.get("results") instanceof List<?>,
                "mutations 响应缺少 results 数组：" + response.body());
        return parsed;
    }

    /**
     * 从 results 响应取首项结果映射。
     *
     * @param body 解析后的响应
     * @return 首项结果
     */
    @SuppressWarnings("unchecked")
    private static Map<String, Object> firstResult(Map<String, Object> body) {
        assertTrue(body.get("results") instanceof List<?> rows && !rows.isEmpty(),
                "mutations results 为空：" + body);
        return (Map<String, Object>) list(body.get("results")).get(0);
    }

    /**
     * 拉取多页增量直到 hasMore=false。
     *
     * @param token Bearer 令牌
     * @param after 起始水位
     * @param limit 页大小
     * @return 聚合结果
     */
    private Pulled changesAll(String token, String after, int limit) {
        List<Map<String, Object>> all = new ArrayList<>();
        String cursor = after;
        int guard = 0;
        while (true) {
            var page = map(getJson(token, "/notebook-sync/v1/changes?limit=" + limit + "&after="
                    + URLEncoder.encode(cursor, StandardCharsets.UTF_8)));
            assertFalse(Boolean.TRUE.equals(page.get("resetRequired")), page.toString());
            all.addAll(listOfMaps(page.get("items")));
            cursor = string(page.get("nextCursor"));
            if (!Boolean.TRUE.equals(page.get("hasMore"))) {
                break;
            }
            assertTrue(++guard < 500, "changes 分页未收敛");
        }
        return new Pulled(all, cursor);
    }

    /**
     * 消费 opaque 游标直至本轮最后一页纯数字水位。
     *
     * @param token 令牌
     * @param cursor 起始游标
     * @return 最终纯数字水位
     */
    private String drainCursor(String token, String cursor) {
        String current = cursor;
        int guard = 0;
        while (!current.matches("[0-9]+")) {
            var page = map(getJson(token, "/notebook-sync/v1/changes?limit=50&after="
                    + URLEncoder.encode(current, StandardCharsets.UTF_8)));
            current = string(page.get("nextCursor"));
            assertFalse(Boolean.TRUE.equals(page.get("hasMore")) && current.equals("0"));
            if (Boolean.TRUE.equals(page.get("hasMore")) == false && current.matches("[0-9]+")) {
                break;
            }
            assertTrue(++guard < 500);
        }
        return current;
    }

    /**
     * 拉取全部分页快照。
     *
     * @param token 令牌
     * @return 所有快照项
     */
    private List<Map<String, Object>> snapshotAll(String token) {
        List<Map<String, Object>> all = new ArrayList<>();
        String afterType = "";
        String afterId = "";
        String highWater = null;
        int guard = 0;
        while (true) {
            String path = "/notebook-sync/v1/snapshot?limit=50&afterType="
                    + URLEncoder.encode(afterType, StandardCharsets.UTF_8) + "&afterId="
                    + URLEncoder.encode(afterId, StandardCharsets.UTF_8)
                    + (highWater == null ? "" : "&highWater=" + URLEncoder.encode(highWater, StandardCharsets.UTF_8));
            var page = map(getJson(token, path));
            highWater = string(page.get("highWater"));
            all.addAll(listOfMaps(page.get("items")));
            afterType = string(page.get("nextType"));
            afterId = string(page.get("nextId"));
            if (Boolean.TRUE.equals(page.get("done"))) {
                break;
            }
            assertTrue(++guard < 500);
        }
        return all;
    }

    /**
     * GET JSON 并返回字符串。
     *
     * @param token 令牌
     * @param path 路径
     * @return 响应正文
     */
    private String getJson(String token, String path) {
        var response = send(null, "GET", path, null, token, null);
        assertEquals(200, response.statusCode(), response.body());
        return response.body();
    }

    /**
     * 获取当前 snapshot xmin 字符串。
     *
     * @return 高水位字符串
     */
    private String sessionHighWater() {
        return string(map(getJson(adminToken, "/notebook-sync/v1/session")).get("cursorHighWater"));
    }

    /**
     * 在列表中查找指定类型与 id 的 SyncItem。
     *
     * @param items 列表
     * @param type 类型
     * @param id 实体键
     * @return 匹配项或 null
     */
    private static Map<String, Object> findItem(List<Map<String, Object>> items, String type, String id) {
        for (var item : items) {
            if (type.equals(item.get("type")) && id.equals(string(item.get("id")))) {
                return item;
            }
        }
        return null;
    }

    /**
     * 创建测试用基础文章（不走完整表单）。
     *
     * @param title 标题
     * @param slug 地址
     * @param status 状态
     * @return 新文章主键
     */
    private long createBarePost(String title, String slug, String status) {
        long id = db.insert("blog_post", map("title", title, "slug", slug, "excerpt", "摘要", "body", "正文",
                "kind", "article", "status", status, "pinned", false, "allow_comments", true,
                "updated", Instant.now(), "publish_at", "draft".equals(status) ? null : Instant.now()));
        db.execute("PostEditingMapper.saveInsertPostslug", slug, id);
        return id;
    }

    /**
     * 读取实体当前 state 版本号。
     *
     * @param type 实体类型
     * @param id 实体键
     * @return 当前版本
     */
    private long versionOf(String type, String id) {
        var row = db.optional("NotebookSyncMapper.stateOne", type, id);
        return row == null ? 0L : number(row.get("version"));
    }

    /**
     * 取导出测试文章 ID。
     *
     * @return 文章主键
     */
    private long drivePostId() {
        return createBarePost("导出文章" + System.nanoTime(), "export-" + System.nanoTime(), "draft");
    }

    /**
     * 读取 SSE 流直到捕获 event: hello 数据后关闭连接。
     *
     * @param url 完整地址
     * @param bearerToken Bearer 令牌，可为 null
     * @param sessionClient 会话客户端，可为 null
     * @throws Exception 读取超时或流错误
     */
    private void readSseHello(String url, String bearerToken, HttpClient sessionClient) throws Exception {
        HttpClient used = sessionClient != null ? sessionClient : plain;
        var builder = HttpRequest.newBuilder(URI.create(url)).header("Accept", "text/event-stream")
                .timeout(Duration.ofSeconds(15)).GET();
        if (bearerToken != null) {
            builder.header("Authorization", "Bearer " + bearerToken);
        }
        HttpResponse<InputStream> response = used.send(builder.build(), HttpResponse.BodyHandlers.ofInputStream());
        assertEquals(200, response.statusCode());
        assertTrue(response.headers().firstValue("Content-Type").orElse("").contains("text/event-stream"));
        try (InputStream in = response.body()) {
            var future = runAsync(() -> {
                var reader = new java.io.BufferedReader(new java.io.InputStreamReader(in, StandardCharsets.UTF_8));
                String line;
                boolean eventHello = false;
                long deadline = System.currentTimeMillis() + 6000;
                while (System.currentTimeMillis() < deadline && (line = reader.readLine()) != null) {
                    if (line.startsWith("event:") && line.contains("hello")) {
                        eventHello = true;
                    }
                    if (eventHello && line.startsWith("data:")) {
                        return true;
                    }
                }
                return false;
            });
            assertEquals(true, future.get(8, TimeUnit.SECONDS), "SSE 应发送 hello 事件");
        }
    }

    /**
     * 构造单文件 multipart 请求体。
     *
     * @param boundary 分隔串
     * @param field 字段名
     * @param filename 文件名
     * @param bytes 文件字节
     * @return 完整 multipart 字节
     * @throws Exception 写入异常
     */
    private byte[] multipart(String boundary, String field, String filename, byte[] bytes) throws Exception {
        var out = new java.io.ByteArrayOutputStream();
        String head = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + field
                + "\"; filename=\"" + filename + "\"\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
        out.write(bytes);
        out.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
        return out.toByteArray();
    }

    /**
     * 序列化 JSON 为字符串。
     *
     * @param value 任意可序列化对象
     * @return JSON 文本
     */
    private String jsonText(Object value) {
        return run(() -> json.writeValueAsString(value));
    }

    /**
     * 解析 JSON 对象为 Map。
     *
     * @param text JSON 文本
     * @return 按 JSON 字段顺序排列的响应数据
     */
    private Map<String, Object> map(String text) {
        return run(() -> json.readValue(text, new TypeReference<LinkedHashMap<String, Object>>() {}));
    }

    /**
     * 复制响应中的 JSON 对象，遇到数组或标量时直接报告不符合预期的值。
     *
     * @param value 待断言的响应字段
     * @return 使用字符串键的映射副本
     */
    private static Map<String, Object> map(Object value) {
        if (value instanceof Map<?, ?> m) {
            Map<String, Object> copy = new LinkedHashMap<>();
            m.forEach((k, v) -> copy.put(String.valueOf(k), v));
            return copy;
        }
        throw new IllegalArgumentException("期望 JSON 对象：" + value);
    }

    /**
     * 按请求体字段顺序生成测试数据，允许显式提交空值。
     *
     * @param values 交替键值
     * @return 保留传入顺序和空值的测试请求字段
     */
    private static Map<String, Object> map(Object... values) {
        return Database.map(values);
    }

    /**
     * 将响应字段按 JSON 数组读取，保留原始元素类型。
     *
     * @param value 预期为数组的响应字段
     * @return 用于后续逐项断言的原始列表
     */
    private static List<?> list(Object value) {
        return (List<?>) value;
    }

    /**
     * 按响应顺序逐项读取对象，保留每项的字段顺序。
     *
     * @param value 原始列表值
     * @return 以字符串为键的对象副本列表
     */
    private static List<Map<String, Object>> listOfMaps(Object value) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object item : list(value)) {
            out.add(map(item));
        }
        return out;
    }

    /**
     * 统一数字和十进制文本两种标识格式，便于按顺序断言。
     *
     * @param value 响应中的标识数组
     * @return 保留原有顺序和重复项的长整数列表
     */
    private static List<Long> longList(Object value) {
        List<Long> out = new ArrayList<>();
        for (Object item : list(value)) {
            out.add(number(item));
        }
        return out;
    }

    /**
     * 为测试设备生成独立的令牌随机部分。
     *
     * @return 供 Base64 URL 编码的 32 个随机字节
     */
    private static byte[] randomBytes() {
        byte[] b = new byte[32];
        new java.security.SecureRandom().nextBytes(b);
        return b;
    }

    /**
     * 包装受检异常为运行时异常。
     *
     * @param <T> 返回类型
     * @param work 可抛异常调用
     * @return 任务正常完成时的结果，受检异常包装为 IllegalStateException
     */
    private static <T> T run(Callable<T> work) {
        try {
            return work.call();
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * 在单线程中运行阻塞调用供超时控制。
     *
     * @param <T> 返回类型
     * @param work 阻塞任务
     * @return 用于限时等待任务完成的句柄
     */
    private static <T> java.util.concurrent.Future<T> runAsync(Callable<T> work) {
        var pool = java.util.concurrent.Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "test-async-reader");
            t.setDaemon(true);
            return t;
        });
        var future = pool.submit(work);
        pool.shutdown();
        return future;
    }

    /**
     * 聚合一次增量拉取的列表与最终游标记录。
     *
     * <p>创建日期 2026-12-30。
     *
     * @param items 聚合项列表
     * @param finalCursor 最终游标
     * @author AlexB
     * @since 1.0.0
     */
    private record Pulled(List<Map<String, Object>> items, String finalCursor) {}
}
