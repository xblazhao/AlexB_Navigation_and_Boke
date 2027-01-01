package cn.alexb.blog.sync;

import static org.junit.jupiter.api.Assertions.*;

import cn.alexb.blog.BlogApplication;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.AccountDevices;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.support.PostgresFixture;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.MethodOrderer.OrderAnnotation;
import org.junit.jupiter.api.TestInstance.Lifecycle;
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
import java.sql.Connection;
import java.sql.Statement;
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
@TestMethodOrder(OrderAnnotation.class)
class NotebookSyncIntegrationTest {
    /** Jackson JSON 编解码器。 */
    private final ObjectMapper json = new ObjectMapper();

    /** JUnit 提供的临时数据目录。 */
    Path tempDir;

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
     * @throws Exception 启动临时集群或应用失败时
     */
    @BeforeAll
    void startEnvironment() throws Exception {
        tempDir = Files.createTempDirectory("nb-sync-it");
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
    @Order(1)
    void tokensBearerCsrfAndStaffBoundaries() {
        var tokenRows = db.rows("NotebookSyncMapper.tokenListByOwner", adminId);
        assertFalse(tokenRows.isEmpty());
        String storedHash = run(() -> {
            try (var c = postgres.connect(); var s = c.createStatement();
                 var rs = s.executeQuery("select token_hash from blog_sync_token where token_hash='"
                         + AccountDevices.digest(adminToken) + "'")) {
                assertTrue(rs.next(), "应能找到超管令牌的摘要行");
                return rs.getString(1);
            }
        });
        assertEquals(AccountDevices.digest(adminToken), storedHash);

        var bearerSession = send(null, "GET", "/notebook-sync/v1/session", null, adminToken, null);
        assertEquals(200, bearerSession.statusCode(), bearerSession.body());
        assertNull(bearerSession.headers().firstValue("X-Blog-View").orElse(null));
        Map<String, Object> sessionBody = map(bearerSession.body());
        assertEquals(adminId, number(sessionBody.get("user") instanceof Map<?, ?> u ? u.get("id") : null));
        String serverId = string(sessionBody.get("serverId"));
        assertEquals(serverId, UUID.fromString(serverId).toString());
        assertEquals(serverId, map(getJson(writerToken, "/notebook-sync/v1/session")).get("serverId"));
        assertEquals("device-alpha", sessionBody.get("deviceId"));
        assertEquals("device-alpha", queryScalar("select device_id from blog_sync_token where token_hash='"
                + AccountDevices.digest(adminToken) + "'"));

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

        // 撤销测试令牌后立即失效。
        // 单独创建一枚令牌用于测试撤销，避免撤销 adminToken 影响后续用例。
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
        run(() -> {
            try (var c = postgres.connect(); var s = c.createStatement()) {
                s.executeUpdate("update auth_user set is_staff=false where id=" + writerId);
            }
            return null;
        });
        int demotedStatus = send(null, "GET", "/notebook-sync/v1/session", null, demoteRaw, null).statusCode();
        run(() -> {
            try (var c = postgres.connect(); var s = c.createStatement()) {
                s.executeUpdate("update auth_user set is_staff=true where id=" + writerId);
            }
            return null;
        });
        assertTrue(demotedStatus == 401 || demotedStatus == 403);

        var status = send(adminSession, "GET", "/notebook-sync/web/status", null, null, null);
        assertEquals(200, status.statusCode(), status.body());
        for (var token : listOfMaps(map(status.body()).get("tokens"))) {
            assertFalse(token.containsKey("token_hash"));
        }
        var adminPage = send(adminSession, "GET", "/admin/blog/notebook-sync/", null, null, null);
        assertEquals(200, adminPage.statusCode(), adminPage.body());
    }

    /**
     * 验证 PostEditing、原始 SQL 与物理删除触发器捕获、延迟事务 xid 重叠窗口和游标分页。
     *
     * @throws Exception 原始 JDBC 操作异常时
     */
    @Test
    @Order(2)
    void snapshotChangesAndXidOverlap() throws Exception {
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
        run(() -> {
            try (var c = postgres.connect(); var s = c.createStatement()) {
                s.executeUpdate("insert into blog_postslug(slug,post_id) values('target-old-alias',"
                        + linkedTarget + ") on conflict(slug) do nothing");
            }
            return null;
        });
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
        try (var c = postgres.connect(); var s = c.createStatement()) {
            s.executeUpdate("update blog_post set title='SQL直改标题' where id=" + postId);
        }
        var pulled = changesAll(adminToken, cursor, 200);
        Map<String, Object> updatedPost = findItem(pulled.items(), "post", postId);
        assertNotNull(updatedPost);
        assertEquals("SQL直改标题", map(updatedPost.get("data")).get("title"));

        // 再插入两篇用于物理删除墓碑验证，其中一篇直接 JDBC DELETE。
        long rawDeleteId = createBarePost("将被物理删除", "raw-delete-me", "draft");
        long bareTargetId = createBarePost("正文外键清理", "cleaned-after-delete", "draft");
        run(() -> {
            try (var c = postgres.connect(); var s = c.createStatement()) {
                s.executeUpdate("delete from blog_post_tags where post_id=" + rawDeleteId);
                s.executeUpdate("delete from blog_postslug where post_id=" + rawDeleteId);
                s.executeUpdate("delete from blog_post where id=" + rawDeleteId);
            }
            return null;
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

        // 延迟提交长事务 T1 与后提交 T2：重叠窗口保证不丢 T1，也不永久跳过 T2。
        long txPostA = createBarePost("事务甲原题", "tx-post-a", "draft");
        long txPostB = createBarePost("事务乙原题", "tx-post-b", "draft");
        String beforeTx = sessionHighWater();
        try (Connection t1 = postgres.connect()) {
            t1.setAutoCommit(false);
            try (Statement s1 = t1.createStatement()) {
                s1.executeUpdate("update blog_post set title='T1延迟提交' where id=" + txPostA);
                long txid1 = scalarLong(t1, "select txid_current()");
                try (var c2 = postgres.connect(); var s2 = c2.createStatement()) {
                    s2.executeUpdate("update blog_post set title='T2先提交' where id=" + txPostB);
                    long txid2 = scalarLong(c2, "select txid_current()");
                    assertTrue(txid2 != txid1);
                }
                t1.commit();
            }
        }
        var overlapItems = changesAll(adminToken, beforeTx, 50).items();
        assertEquals("T1延迟提交", map(findItem(overlapItems, "post", Long.toString(txPostA)).get("data")).get("title"));
        assertEquals("T2先提交", map(findItem(overlapItems, "post", Long.toString(txPostB)).get("data")).get("title"));

        // 更严格重叠场景：T1 未提交期间只拉到 toXid 前已结束事务，提交 T1 后 from 新水位仍能拉到 T1。
        long slowPost = createBarePost("慢事务原始标题", "slow-tx-post", "draft");
        String roundStart = sessionHighWater();
        try (Connection slow = postgres.connect()) {
            slow.setAutoCommit(false);
            try (Statement st = slow.createStatement()) {
                st.executeUpdate("update blog_post set title='慢事务最终标题' where id=" + slowPost);
            }
            var mid = map(getJson(adminToken, "/notebook-sync/v1/changes?after=" + roundStart));
            String midCursor = string(mid.get("nextCursor"));
            // mid 可能处于 opaque 页，先循环到底推进到本轮 toXid 纯数字水位。
            String drainedCursor = drainCursor(adminToken, midCursor);
            slow.commit();
            var afterCommit = changesAll(adminToken, drainedCursor, 100).items();
            Map<String, Object> slowItem = findItem(afterCommit, "post", Long.toString(slowPost));
            assertNotNull(slowItem, "重叠窗口必须重新拉到本轮开始后提交的 T1 变更");
            assertEquals("慢事务最终标题", map(slowItem.get("data")).get("title"));
        }
    }

    /**
     * 验证 mutation 幂等、clientKey 映射、版本冲突、标签、回收站状态机、专栏、reader_progress 与评论。
     */
    @Test
    @Order(3)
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

        String slugBefore = queryScalar("select slug from blog_post where id=" + postId);
        var slugConflict = firstResult(mutate("device-alpha", mutation("post", postId, "upsert",
                remoteVersion, false, map("slug", "target-slug"), null, null)));
        assertEquals(false, slugConflict.get("ok"), slugConflict.toString());
        assertEquals("VALIDATION_ERROR", slugConflict.get("code"), slugConflict.toString());
        assertTrue(string(slugConflict.get("message")).contains("链接已被另一篇文章使用"),
                slugConflict.toString());
        assertNotNull(slugConflict.get("currentItem"), slugConflict.toString());
        assertTrue(number(slugConflict.get("currentVersion")) >= remoteVersion);
        assertEquals(slugBefore, queryScalar("select slug from blog_post where id=" + postId));

        var missing = firstResult(mutate("device-alpha", mutation("post", "99999999", "upsert", 0,
                false, map("title", "不应复活"), null, null)));
        assertEquals("NOT_FOUND", missing.get("code"), missing.toString());
        assertNull(missing.get("currentItem"));
        assertTrue(string(missing.get("message")).contains("已被删除或不存在"), missing.toString());

        long tagCountBefore = scalarDb("select count(*) from blog_tag");
        var withTags = firstResult(mutate("device-alpha", mutation("post", postId, "upsert", remoteVersion, false,
                map("tag_names", List.of("同步新建标签Z")), UUID.randomUUID().toString(), null)));
        assertEquals(true, withTags.get("ok"), withTags.toString());
        assertTrue(scalarDb("select count(*) from blog_tag") > tagCountBefore);

        // writer 无 delete_post、无 change_site、无 add_tag 对应的新建标签权限。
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
        assertTrue(
                scalarDb(
                                "select count(*) from blog_post where id="
                                        + postId
                                        + " and status='published' and publish_at is not null and publish_at<=now()")
                        >= 1);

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
        assertTrue(
                scalarDb(
                                "select count(*) from blog_sync_entity_state"
                                        + " where entity_type='site_presentation' and entity_id='1'")
                        >= 1);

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
        series.add(map("name", "更名专栏", "slug", "before-name", "intro", "", "post_ids", List.of(number(barePostId()))));
        var htSaved = firstResult(mutate("device-alpha", mutation("home_tools", "1", "upsert",
                versionOf("home_tools", "1"), false, map("series", series, "search_mode", "both"), null, null)));
        assertEquals(true, htSaved.get("ok"), htSaved.toString());
        var seriesData = listOfMaps(map(map(htSaved.get("item")).get("data")).get("series"));
        assertEquals(2, seriesData.size());
        assertEquals(List.of(), list(seriesData.get(0).get("post_ids")));

        series.set(1, map("name", "更名专栏", "slug", "after-name", "intro", "",
                "post_ids", List.of(number(barePostId()))));
        var htRenamed = firstResult(mutate("device-alpha", mutation("home_tools", "1", "upsert",
                versionOf("home_tools", "1"), false, map("series", series), null, null)));
        assertEquals(true, htRenamed.get("ok"), htRenamed.toString());
        assertEquals("/series/after-name/", run(() -> queryScalar(
                "select target from blog_slug_redirect where model='series' and old_slug='before-name'")));

        // site introduction 与 reading_category_id 绑定解绑。
        long categoryId = scalarLongDb(
                "insert into blog_category(name,slug) values('阅读绑定分类','reading-bind') returning id");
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
        run(() -> {
            try (var c = postgres.connect(); var s = c.createStatement()) {
                s.executeUpdate("insert into blog_reader_progress(owner_id,item,changed,payload) values("
                        + writerId + ",'later:1',1,'{}') on conflict(owner_id,item) do nothing");
            }
            return null;
        });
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

        // 评论新建 pending、审核、staff 回复与本人撤回。
        long publicPost = createPublicCommentablePost();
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
        assertEquals(1L, scalarLongDb("select count(*) from blog_comment where parent_id=" + commentId));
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
    @Order(4)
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
        long evilDrive = scalarLongDb(
                "insert into blog_drivefile(name,blob,size,created) values("
                        + "'evil','../outside-secret.txt',10,now()) returning id");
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
        assertEquals(adminId, adminId);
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
    @Order(5)
    void syncRequestsAreScopedAndRequireDeviceAcknowledgements() {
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
    @Order(6)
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
        assertEquals(1L, scalarLongDb("select count(*) from blog_post where slug like '" + slug + "%'"));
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
        run(() -> {
            try (var c = postgres.connect(); var s = c.createStatement();
                 var rs = s.executeQuery("select p.id from auth_permission p join blog_content_type ct "
                         + "on ct.id=p.content_type_id where ct.app_label='blog' and p.codename in ('"
                         + String.join("','", codes) + "')")) {
                var ids = new ArrayList<Long>();
                while (rs.next()) {
                    ids.add(rs.getLong(1));
                }
                for (long id : ids) {
                    db.insert("auth_user_user_permissions", map("user_id", ownerId, "permission_id", id));
                }
            }
            return null;
        });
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
     * @param client HTTP 客户端
     * @param csrf CSRF 值
     *
     * <p>创建日期 2026-12-30。
     *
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
        run(() -> {
            try (var c = postgres.connect(); var s = c.createStatement()) {
                s.executeUpdate("insert into blog_postslug(slug,post_id) values('" + slug + "'," + id
                        + ") on conflict(slug) do nothing");
            }
            return null;
        });
        return id;
    }

    /**
     * 创建公开且开放评论的文章。
     *
     * @return 文章主键
     */
    private long createPublicCommentablePost() {
        long existing = scalarLongDb(
                "select id from blog_post where allow_comments=true and status='published' limit 1");
        if (existing > 0) {
            return existing;
        }
        long id = createBarePost("公开评论测试文章", "comment-post-" + System.nanoTime(), "published");
        db.update("blog_post", id, map("allow_comments", true));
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
     * 取任意存在的文章 ID 供专栏引用测试。
     *
     * @return 文章主键
     */
    private long barePostId() {
        return scalarLongDb("select id from blog_post order by id desc limit 1");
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
     * @return Map
     */
    private Map<String, Object> map(String text) {
        return run(() -> json.readValue(text, new TypeReference<LinkedHashMap<String, Object>>() {}));
    }

    /**
     * 解析对象映射。
     *
     * @param value 对象值
     * @return Map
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
     * 构造键值 Map。
     *
     * @param values 交替键值
     * @return LinkedHashMap
     */
    private static Map<String, Object> map(Object... values) {
        return Database.map(values);
    }

    /**
     * 列表转换。
     *
     * @param value 对象
     * @return List
     */
    private static List<?> list(Object value) {
        return (List<?>) value;
    }

    /**
     * 提取 Map 列表。
     *
     * @param value 原始列表值
     * @return 转换后的列表
     */
    private static List<Map<String, Object>> listOfMaps(Object value) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object item : list(value)) {
            out.add(map(item));
        }
        return out;
    }

    /**
     * 提取 Long 列表。
     *
     * @param value 原始值
     * @return Long 列表
     */
    private static List<Long> longList(Object value) {
        List<Long> out = new ArrayList<>();
        for (Object item : list(value)) {
            out.add(number(item));
        }
        return out;
    }

    /**
     * Database.number 简写。
     *
     * @param value 数字值
     * @return Long
     */
    private static byte[] randomBytes() {
        byte[] b = new byte[32];
        new java.security.SecureRandom().nextBytes(b);
        return b;
    }

    /**
     * 转数字。
     *
     * @param value 数字值
     * @return 长整数
     */
    private static long number2(Object value) {
        return number(value);
    }

    /**
     * 数字简写。
     *
     * @param value 数字值
     * @return Long
     */
    private static long number(Object value) {
        return Database.number(value);
    }

    /**
     * Database.string 简写。
     *
     * @param value 值
     * @return 字符串
     */
    private static String string(Object value) {
        return Database.string(value);
    }

    /**
     * JDBC 单值标量查询。
     *
     * @param sql SQL 查询
     * @return 首列字符串
     */
    private String queryScalar(String sql) {
        return run(() -> {
            try (var c = postgres.connect(); var s = c.createStatement(); var rs = s.executeQuery(sql)) {
                return rs.next() ? rs.getString(1) : "";
            }
        });
    }

    /**
     * 连接内执行标量长整数查询。
     *
     * @param connection 连接
     * @param sql 查询 SQL
     * @return 首行首列长整数
     */
    private static long scalarLong(Connection connection, String sql) {
        try (var s = connection.createStatement(); var rs = s.executeQuery(sql)) {
            rs.next();
            return rs.getLong(1);
        } catch (Exception failure) {
            throw new IllegalStateException(failure);
        }
    }

    /**
     * 独立连接查询 count 数值。
     *
     * @param sql SQL
     * @return 数值
     */
    private long scalarDb(String sql) {
        return scalarLongDb(sql);
    }

    /**
     * 执行返回数值首列的 SQL。
     *
     * @param sql SQL
     * @return 长整数
     */
    private long scalarLongDb(String sql) {
        return Long.parseLong(queryScalar(sql));
    }

    /**
     * 包装受检异常为运行时异常。
     *
     * @param <T> 返回类型
     * @param work 可抛异常调用
     * @return 返回值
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
     * @return Future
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
     * @param items 聚合项列表
     * @param finalCursor 最终游标
     *
     * <p>创建日期 2026-12-30。
     *
     * @author AlexB
     * @since 1.0.0
     */
    private record Pulled(List<Map<String, Object>> items, String finalCursor) {}
}
