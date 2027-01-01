package cn.alexb.blog.dao;

import cn.alexb.blog.support.PostgresFixture;
import cn.alexb.blog.support.FrontendFixture;

import static org.junit.jupiter.api.Assertions.*;

import cn.alexb.blog.BlogApplication;
import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.manager.AssetArchive;
import cn.alexb.blog.security.LoginGuard;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.HomeTools;
import cn.alexb.blog.service.PostDeletion;
import cn.alexb.blog.service.PostDrafts;
import cn.alexb.blog.service.PostEditing;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.service.SiteBackup;
import cn.alexb.blog.service.StaticSiteExport;
import cn.alexb.blog.web.EditorialPages;
import cn.alexb.blog.web.ReaderSync;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;

import java.net.*;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;

/**
 * 使用旧结构的临时库验证 Java 站点的业务和接口。
 *
 * <p>以 {@code legacy-schema.sql} 构造历史站点数据，并通过真实 HTTP 请求验证兼容性。新增用例可复用隔离环境和登录辅助方法。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
class LegacyDatabaseTest {
    /** 隔离所有初始化、升级和写入的测试服务。 */
    private static PostgresFixture postgres;

    /** 创建单个测试用例，共用的历史库由类级初始化方法启动。 */
    LegacyDatabaseTest() {}

    /** 容纳临时旧版数据库与测试上传文件的隔离目录。 */
    @TempDir static Path data;

    /** 旧站内媒体的公开链接，升级后即使原文件仍在也不可访问。 */
    private static final String RETIRED_MEDIA_PATH = "/media/12345678-1234-1234-1234-123456789abc/";

    /** 遗留文章源码，用于核对迁移没有改写正文内容。 */
    private static final String LEGACY_ARTICLE_BODY = "# 历史正文\n\n![旧图](" + RETIRED_MEDIA_PATH + ")";

    /** 升级前已分享的网盘文件及其原始内容。 */
    private static final String LEGACY_DRIVE_BODY = "legacy drive data\n";

    /** 旧网盘分享必须保持原有公开地址。 */
    private static final String LEGACY_SHARE_PATH = "/share/01234567-89ab-cdef-0123-456789abcdef/";

    /** 承载测试请求的 Spring 容器。 */
    private static ServletWebServerApplicationContext application;

    /** 启动临时测试实例后按随机端口构造的站点根地址。 */
    private static URI base;

    /** 与本次应用实例配对的页面入口。 */
    private static FrontendFixture frontend;

    /** 解析订阅文档和接口响应的 JSON 映射器。 */
    private final ObjectMapper json = new ObjectMapper();

    /**
     * 热榜入口在访客首屏和普通栏目中可见，打开页面本身不等待上游网络。
     *
     * @throws Exception 测试站点请求或解析页面失败时
     */
    @Test
    void guestCanOpenTrendBoardsWithoutAnAccount() throws Exception {
        var visitor = new Browser();
        for (String path : List.of("/", "/articles/", "/moyu/")) {
            var response = visitor.get(path);
            assertEquals(200, response.statusCode());
            var html = org.jsoup.Jsoup.parse(response.body());
            assertEquals("摸鱼", html.select("#navigation a[href=/moyu/]").text());
            if ("/moyu/".equals(path)) {
                assertEquals("摸鱼热榜", html.select("main h1").text());
                assertEquals(16, html.select("section[data-board]").size());
                assertNotNull(html.selectFirst("section[data-board=zol]"));
                assertNotNull(html.selectFirst("section[data-board=zhihu]"));
                assertNotNull(html.selectFirst("section[data-board=weibo]"));
                assertNotNull(html.selectFirst("section[data-board=bilibili]"));
            }
        }
    }

    /**
     * 看剧页首屏与发布后的浏览器脚本使用同一版本，避免旧缓存接管页面时清空正文。
     *
     * @throws Exception 测试站点请求或读取浏览器脚本失败时
     */
    @Test
    void watchPageUsesVersionedBrowserBundle() throws Exception {
        var browser = new Browser();
        var response = browser.get("/kanju/");
        assertEquals(200, response.statusCode());
        assertEquals("no-cache", response.headers().firstValue("cache-control").orElseThrow());
        var html = org.jsoup.Jsoup.parse(response.body());
        assertEquals("看剧", html.select("main h1").text());
        var script = html.selectFirst("script[type=module][src^=/assets/]");
        assertNotNull(script);
        var path = script.attr("src");
        assertTrue(path.matches("/assets/index-[A-Za-z0-9_-]+[.]js"));
        var bundle = browser.get(path);
        assertEquals(200, bundle.statusCode());
        assertTrue(bundle.body().length() > 1000);
        var api = browser.get("/api/kanju/");
        assertEquals("blog-kanju", json.readTree(api.body()).path("view").asText());
    }

    /**
     * 首页始终允许访客访问，普通账号可注册、退出并在新浏览器中读取自己的导航。
     *
     * @throws Exception 测试请求或读取导航快照失败时
     */
    @Test
    void readersCanRegisterAndSyncWithoutStaffAccess() throws Exception {
        var first = new Browser();
        var other = new Browser();
        assertEquals(200, first.get("/").statusCode());
        assertEquals(401, first.get("/account/navigation/").statusCode());
        var form =
                Map.of(
                        "username",
                        "读者甲",
                        "password",
                        "testPass909",
                        "confirmation",
                        "testPass909",
                        "is_staff",
                        "true",
                        "is_superuser",
                        "true");
        assertEquals(204, first.post("/account/register/", form).statusCode());
        assertEquals(302, first.get("/admin/").statusCode());
        assertTrue(first.get("/").body().contains("读者甲"));
        var state = json.readTree(first.get("/account/navigation/").body());
        String owner = state.get("owner").asText();
        assertTrue(state.get("preferences").isNull());
        String snapshot =
                """
                {"extra":[{"label":"甲的书房","group":"阅读","url":"https://example.org/reading/"}],
                 "order":["https://example.org/reading/"],"hidden":["https://www.baidu.com/"]}
                """;
        var save = Map.of("owner", owner, "revision", "0", "preferences", snapshot);
        assertEquals(200, first.post("/account/navigation/", save).statusCode());
        assertEquals(409, first.post("/account/navigation/", save).statusCode());
        assertEquals(204, first.post("/account/logout/", Map.of()).statusCode());
        assertFalse(first.get("/").body().contains("甲的书房"));
        assertEquals(401, first.post("/account/navigation/", save).statusCode());
        other.get("/");
        assertEquals(409, other.post("/account/register/", form).statusCode());
        assertEquals(204, other.post("/account/login/", form).statusCode());
        assertTrue(other.get("/").body().contains("甲的书房"));
        var data = json.readTree(other.get("/account/navigation/").body());
        assertEquals("1", data.get("revision").asText());
        assertEquals(json.readTree(snapshot), data.get("preferences"));
        var invalid =
                Map.of(
                        "owner",
                        owner,
                        "revision",
                        "1",
                        "preferences",
                        snapshot.replace("https://example.org/", "file:///"));
        assertEquals(400, other.post("/account/navigation/", invalid).statusCode());
        var second =
                Map.of("username", "读者乙", "password", "testPass808", "confirmation", "testPass808");
        assertEquals(204, first.post("/account/register/", second).statusCode());
        assertFalse(first.get("/").body().contains("甲的书房"));
        assertEquals(409, first.post("/account/navigation/", save).statusCode());
        assertEquals(302, first.get("/admin/blog/site/").statusCode());
        assertTrue(other.get("/").body().contains("甲的书房"));
        var revisionOne =
                Map.of(
                        "owner",
                        owner,
                        "revision",
                        "1",
                        "preferences",
                        snapshot.replace("甲的书房", "我的新书房"));
        assertEquals(200, other.post("/account/navigation/", revisionOne).statusCode());
        assertEquals(409, other.post("/account/navigation/", revisionOne).statusCode());
        assertTrue(other.get("/").body().contains("我的新书房"));
        assertFalse(first.get("/").body().contains("我的新书房"));
    }

    /**
     * 注册错误、重复提交和无效口令不会建立登录身份。
     *
     * @throws Exception 测试站点请求失败时
     */
    @Test
    void accountValidationLeavesGuestNavigationAvailable() throws Exception {
        var browser = new Browser();
        browser.get("/");
        assertEquals(
                400,
                browser.post(
                                "/account/register/",
                                Map.of(
                                        "username",
                                        "测试账号",
                                        "password",
                                        "12345678",
                                        "confirmation",
                                        "12345678"))
                        .statusCode());
        assertEquals(
                400,
                browser.post(
                                "/account/register/",
                                Map.of(
                                        "username",
                                        "测试账号",
                                        "password",
                                        "GoodPass888",
                                        "confirmation",
                                        "OtherPass888"))
                        .statusCode());
        assertEquals(
                401,
                browser.post(
                                "/account/login/",
                                Map.of("username", "测试账号", "password", "GoodPass888"))
                        .statusCode());
        assertEquals(401, browser.get("/account/navigation/").statusCode());
        var home = org.jsoup.Jsoup.parse(browser.get("/").body());
        assertEquals(1, home.select(".site-header a[href=/kanju/]").size());
        assertEquals("看剧", home.select("#navigation a[href=/kanju/]").text());
        assertNull(home.selectFirst(".quick-app a"));
        assertNotNull(home.selectFirst(".add-quick"));
    }

    /**
     * 建测试数据库、放入历史格式的账号和文章再启动应用。
     *
     * @throws Exception 建立历史库、写入样例或启动测试站点失败时
     */
    @BeforeAll
    static void start() throws Exception {
        postgres = new PostgresFixture(data);
        var schema = LegacyDatabaseTest.class.getResourceAsStream("/database/postgresql.sql");
        assertNotNull(schema);
        try (schema;
                var db = postgres.connect();
                var session = Database.openSession(db)) {
            var runner = new org.apache.ibatis.jdbc.SqlRunner(db);
            for (String statement :
                    new String(schema.readAllBytes(), StandardCharsets.UTF_8).split(";")) {
                if (!statement.isBlank()) {
                    runner.run(statement);
                }
            }
            try (var legacy = LegacyDatabaseTest.class.getResourceAsStream("/legacy-schema.sql")) {
                assertNotNull(legacy);
                for (String statement : new String(legacy.readAllBytes(), StandardCharsets.UTF_8).split(";")) {
                    if (!statement.isBlank()) {
                        runner.run(statement);
                    }
                }
            }
            session.insert("LegacyDatabaseTestMapper.seedSite");
            session.insert("LegacyDatabaseTestMapper.seedPosts");
            session.insert("LegacyDatabaseTestMapper.seedAliases");
            for (String name : List.of("writer", "viewer")) {
                session.insert("LegacyDatabaseTestMapper.seedUser", Map.of(
                        "name", name,
                        "password",
                        "pbkdf2_sha256$100000$HistoricalFixture$LZM4Rspn8Ithg6OzanD/t5LnvKVJ5coMuqerajljvIA=",
                        "staff", name.equals("writer")));
            }
            session.insert("LegacyDatabaseTestMapper.seedPostType");
            session.insert("LegacyDatabaseTestMapper.seedPostPermission");
            session.insert("LegacyDatabaseTestMapper.seedReaderPermission");
            session.insert("LegacyDatabaseTestMapper.seedMedia");
            session.update("LegacyDatabaseTestMapper.seedAvatar");
            session.update("LegacyDatabaseTestMapper.seedBody", LEGACY_ARTICLE_BODY);
            session.insert("LegacyDatabaseTestMapper.seedVersion", new ObjectMapper().writeValueAsString(
                    Map.of("body", LEGACY_ARTICLE_BODY, "cover_id", 1)));
            session.insert("LegacyDatabaseTestMapper.seedMediaType");
            session.insert("LegacyDatabaseTestMapper.seedMediaPermission");
            session.insert("LegacyDatabaseTestMapper.seedMediaGrant");
            session.insert("LegacyDatabaseTestMapper.seedGroup");
            session.insert("LegacyDatabaseTestMapper.seedGroupGrant");
            session.insert("LegacyDatabaseTestMapper.seedProject");
            session.insert("LegacyDatabaseTestMapper.seedDrive");
            session.update("LegacyDatabaseTestMapper.advanceSequences");
            runner.run("alter table blog_content_type rename to django_content_type");
            runner.run("alter sequence blog_content_type_id_seq rename to django_content_type_id_seq");
            runner.run("alter table blog_admin_history rename to django_admin_log");
            runner.run("alter table django_admin_log rename constraint "
                    + "blog_admin_history_pkey to django_admin_log_pkey");
            runner.run("create table django_session (session_key text primary key)");
            runner.run("insert into django_session values ('legacy-session')");
            runner.run("create table django_migrations (id integer primary key)");
            runner.run("insert into django_migrations values (1)");
            runner.run("insert into django_admin_log(action_time,object_repr,action_flag,change_message,user_id,"
                    + "content_type_id) values(now(),'历史文章',2,'旧操作记录',1,1)");
        }
        Files.writeString(Files.createDirectories(data.resolve("drive")).resolve("old-drive-file"),
                LEGACY_DRIVE_BODY);
        Files.writeString(Files.createDirectories(data.resolve("media/images")).resolve("old.webp"), "old media");
        var upgrade = new BlogSettings(postgres.environment()
                .withProperty("blog.config", data.resolve("empty.env").toString())
                .withProperty("blog.data", data.toString())
                .withProperty("blog.command", "upgrade_db")
                );
        new Database(upgrade, new ObjectMapper()).close();
        new Database(upgrade, new ObjectMapper()).close(); // 重复执行显式升级，防止破坏已迁移的数据。
        try (var db = postgres.connect(); var statement = db.createStatement();
                var result = statement.executeQuery(
                        "select (select count(*) from blog_admin_history),"
                        + "(select count(*) from pg_class where relnamespace='public'::regnamespace"
                        + " and relname like '%django%')")) {
            assertTrue(result.next());
            assertEquals(1, result.getLong(1));
            assertEquals(0, result.getLong(2));
        }
        application =
                (ServletWebServerApplicationContext)
                        SpringApplication.run(BlogApplication.class, java.util.stream.Stream.concat(
                                java.util.Arrays.stream(postgres.options()),
                                java.util.stream.Stream.of(
                                "--server.port=0",
                                "--server.address=127.0.0.1",
                                "--blog.data=" + data,
                                "--MONGO_ENABLED=0",
                                "--blog.config=" + data.resolve("empty.env"),
                                "--spring.main.banner-mode=off")).toArray(String[]::new));
        frontend = new FrontendFixture(application.getWebServer().getPort());
        base = frontend.origin();
    }

    /** 关闭测试实例和它持有的资源。 */
    @AfterAll
    static void stop() {
        if (frontend != null) {
            frontend.close();
        }
        if (application != null) {
            application.close();
        }
        if (postgres != null) {
            postgres.close();
        }
    }

    /** 各用例都从回环地址登录，独立测试之间不应累加同一来源的登录次数。 */
    @BeforeEach
    void isolateTestRateLimits() {
        application.getBean(Database.class).execute("LegacyDatabaseTestMapper.isolateTestRateLimitsDeleteRatebucket");
    }

    /**
     * 普通读者可同步进度，新账号和访客不会收到前一位读者的状态。
     *
     * @throws Exception 测试请求失败时
     */
    @Test
    void syncsRegularReaderProgressAcrossDevices() throws Exception {
        var reader = new Browser();
        var second = new Browser();
        var visitor = new Browser();
        reader.get("/");
        var credentials = Map.of("username", "阅读同步测试", "password", "testReader456",
                "confirmation", "testReader456");
        assertEquals(204, reader.post("/account/register/", credentials).statusCode());
        var owner = json.readTree(reader.get("/account/navigation/").body()).path("owner").asText();
        var payload = Map.of("owner", owner, "item", "star:1", "changed", "520",
                "payload", "{\"title\":\"历史文章\",\"path\":\"/post/legacy-post/\",\"savedAt\":520}");
        assertEquals(204, reader.post("/account/reader-progress/", payload).statusCode());
        visitor.get("/");
        assertEquals(403, visitor.post("/account/reader-progress/", payload).statusCode());
        assertFalse(visitor.get("/").body().contains("star:1"));
        second.get("/");
        assertEquals(204, second.post("/account/login/", credentials).statusCode());
        assertTrue(second.get("/").body().contains("star:1"));
        assertTrue(second.get("/?mode=guest").body().contains("star:1"));
        var wrongOwner = new HashMap<>(payload);
        wrongOwner.put("owner", "2");
        assertEquals(409, second.post("/account/reader-progress/", wrongOwner).statusCode());
        assertTrue(application.getBean(ReaderSync.class).records(Long.parseLong(owner)).stream()
                .anyMatch(row -> row.get("item").equals("star:1")));
        var later = new HashMap<>(payload);
        later.put("item", "later:1");
        later.put("payload", "{\"title\":\"历史文章\",\"path\":\"/post/legacy-post/\",\"laterAt\":520}");
        assertEquals(204, reader.post("/account/reader-progress/", later).statusCode());
        assertTrue(second.get("/reading-list/").body().contains("later:1"));
    }

    /**
     * 账号失败次数锁定两个入口，安全记录和备份只向超管开放。
     *
     * @throws Exception Spring MVC 请求失败时
     */
    @Test
    void locksLoginAndRestrictsOperationsToTheSiteOwner() throws Exception {
        var browser = new Browser();
        browser.get("/");
        var form = Map.of("username", "锁定测试", "password", "secretOnlyForTest");
        for (int attempt = 0; attempt < 8; attempt++) {
            assertEquals(401, browser.post("/account/login/", form).statusCode());
        }
        assertEquals(429, browser.post("/account/login/", form).statusCode());
        assertTrue(browser.post("/admin/login/", form).body().contains("请 15 分钟后再试"));
        var viewer = new Browser();
        viewer.login("viewer");
        assertEquals(403, viewer.get("/admin/operations/audit/").statusCode());
        assertEquals(403, viewer.get("/admin/operations/backup/").statusCode());
        var writer = new Browser();
        writer.login("writer");
        var audit = writer.get("/admin/operations/audit/?subject=security");
        assertEquals(200, audit.statusCode());
        assertTrue(audit.body().contains("登录失败"));
        assertFalse(audit.body().contains("secretOnlyForTest"));
        var backup = writer.get("/admin/operations/backup/");
        assertEquals(200, backup.statusCode());
        assertTrue(backup.body().contains("恢复演练"));
        assertEquals(403, writer.send("/admin/operations/backup/export/", Map.of(), "incorrect").statusCode());
    }

    /**
     * 校验包含遗留文章的便携包，并拒绝缺少清单的任意文件。
     *
     * @throws Exception 备份归档或验签失败时
     */
    @Test
    void exportsAndVerifiesAnIsolatedContentBackup() throws Exception {
        var backup = application.getBean(SiteBackup.class);
        byte[] archive = backup.export();
        assertTrue(Database.number(backup.verify(archive).get("articles")) >= 4);
        assertThrows(java.io.IOException.class, () -> backup.verify(new byte[] {1, 2, 3}));
    }

    /**
     * 公开静态包只包含已发布的内容，打开目录后可沿相对路径进入正文。
     *
     * @throws Exception 生成或读取 ZIP 失败时
     */
    @Test
    void buildsStandalonePublicSiteWithoutDrafts() throws Exception {
        var exporter = application.getBean(StaticSiteExport.class);
        var bytes = exporter.archive();
        var entries = new HashMap<String, String>();
        try (var zip = new java.util.zip.ZipInputStream(new java.io.ByteArrayInputStream(bytes))) {
            java.util.zip.ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                entries.put(entry.getName(), new String(zip.readAllBytes(), StandardCharsets.UTF_8));
            }
        }
        assertTrue(entries.get("index.html").contains("href=\"articles/1.html\""));
        assertTrue(entries.get("index.html").contains("href=\"links.html\""));
        assertTrue(entries.get("links.html").contains("本站信息"));
        assertTrue(entries.containsKey("about.html"));
        assertTrue(entries.get("articles/1.html").contains("历史正文"));
        assertTrue(entries.get("articles/1.html").contains("../style.css"));
        assertTrue(entries.get("articles/3.html").contains("href=\"../articles/1.html\""));
        assertFalse(entries.get("articles/3.html").contains("href=\"../articles/2.html\""));
        assertTrue(entries.containsKey("landscape.webp"));
        assertFalse(entries.containsKey("articles/2.html"));
        assertFalse(entries.containsKey("articles/4.html"));
        assertFalse(entries.get("articles/1.html").contains("csrf"));
    }

    /**
     * 友链页提供本站名片，首页在项目下方展示排序靠前的有效友链。
     *
     * @throws Exception 测试站点请求失败时
     */
    @Test
    void linksPageProvidesOwnCardAndFiltersUnsafeLegacyUrls() throws Exception {
        var db = application.getBean(Database.class);
        long safe =
                db.insert(
                        "blog_link",
                        Database.map(
                                "name", "安全友链校验",
                                "url", "HTTPS://例子.测试/",
                                "description", "安全链接摘要",
                                "order", 900));
        long unsafe =
                db.insert(
                        "blog_link",
                        Database.map(
                                "name", "历史异常链接",
                                "url", "javascript:alert(1)",
                                "description", "不得变为可点击链接",
                                "order", 1));
        long earlier =
                db.insert(
                        "blog_link",
                        Database.map(
                                "name", "首页首条友链",
                                "url", "https://first.example.test/",
                                "description", "排在前面",
                                "order", 5));
        long later =
                db.insert(
                        "blog_link",
                        Database.map(
                                "name", "首页之外的友链",
                                "url", "https://later.example.test/",
                                "description", "",
                                "order", 902));
        try {
            var page = org.jsoup.Jsoup.parse(new Browser().get("/links/").body());
            assertNotNull(page.selectFirst("#friend-self-title"));
            assertNotNull(page.selectFirst("button[data-copy-text]"));
            assertEquals(
                    "https://xn--fsqu00a.xn--0zwm56d/",
                    page.select("a.friend[href]").stream()
                            .filter(link -> link.text().contains("安全友链校验"))
                            .findFirst()
                            .orElseThrow()
                            .attr("href"));
            assertTrue(page.select("a[href^=javascript]").isEmpty());
            assertFalse(page.select("a.friend[href=https://later.example.test/]").isEmpty());

            var home = org.jsoup.Jsoup.parse(new Browser().get("/").body());
            assertNotNull(home.selectFirst(".portal-projects-group > .module-projects + .module-friends"));
            assertNotNull(home.selectFirst(".module-friends .portal-heading a[href=/links/]"));
            var rows = home.select(".module-friends a.portal-row");
            assertEquals(
                    List.of("https://first.example.test/", "https://xn--fsqu00a.xn--0zwm56d/"),
                    rows.eachAttr("href"));
            assertEquals(List.of("_blank", "_blank"), rows.eachAttr("target"));
        } finally {
            db.execute("LegacyDatabaseTestMapper.friendLinksDeleteLink", safe, unsafe, earlier, later);
        }
    }

    /** 置顶日期顺序不会被关联字段组装阶段的发布时间排序覆盖。 */
    @Test
    void pinnedPostsKeepPinOrderAfterPostAssembly() {
        var db = application.getBean(Database.class);
        Instant now = Instant.now();
        Instant recentPin = now.minusSeconds(30);
        Instant oldPin = now.minusSeconds(90);
        Instant newerPublication = now.minusSeconds(10);
        Instant olderPublication = now.minusSeconds(300);
        long a = insertPinnedTestPost("pin-order-a", "置顶顺序甲", olderPublication, recentPin);
        long b = insertPinnedTestPost("pin-order-b", "置顶顺序乙", newerPublication, oldPin);
        try {
            var ids =
                    application.getBean(BlogContent.class).pinnedPosts(now).stream()
                            .filter(row -> List.of(a, b).contains(Database.number(row.get("id"))))
                            .map(row -> Database.number(row.get("id")))
                            .toList();
            assertEquals(List.of(a, b), ids);
        } finally {
            db.execute("LegacyDatabaseTestMapper.pinOrderDeletePost", a, b);
        }
    }

    /** 新文章的两个并行编辑窗口各自保存和清理独立工作副本。 */
    @Test
    void newArticleDraftKeysAreIsolatedAcrossWindows() {
        var drafts = application.getBean(PostDrafts.class);
        String first = drafts.save(1, -41, "", "", Map.of("title", "窗口甲"));
        String second = drafts.save(1, -42, "", "", Map.of("title", "窗口乙"));
        assertFalse(first.isEmpty());
        assertFalse(second.isEmpty());
        assertEquals("窗口甲", Database.string(drafts.find(1, -41).get("fields")
                instanceof Map<?, ?> fields ? fields.get("title") : ""));
        assertEquals("窗口乙", Database.string(drafts.find(1, -42).get("fields")
                instanceof Map<?, ?> fields ? fields.get("title") : ""));
        drafts.finish(1, -41, first);
        assertTrue(drafts.find(1, -41).isEmpty());
        assertFalse(drafts.find(1, -42).isEmpty());
        drafts.finish(1, -42, second);
    }

    /**
     * 插入一篇同时满足置顶排序测试条件的公开文章。
     *
     * @param slug 文章链接标识
     * @param title 文章标题
     * @param published 文章发布时间
     * @param pinned 最近一次置顶时间
     * @return 新文章主键
     */
    private long insertPinnedTestPost(String slug, String title, Instant published, Instant pinned) {
        var db = application.getBean(Database.class);
        return db.insert(
                "blog_post",
                Database.map(
                        "title", title,
                        "slug", slug,
                        "excerpt", "",
                        "body", "置顶排序测试正文",
                        "kind", "article",
                        "status", "published",
                        "pinned", true,
                        "pinned_at", pinned,
                        "allow_comments", true,
                        "publish_at", published,
                        "updated", published,
                        "category_id", null,
                        "library_book_id", null));
    }

    /**
     * 站点公告与 SEO 需要超管操作并以转义后的纯文本展示。
     *
     * @throws Exception 设置表单或前台页面请求失败时
     */
    @Test
    void visualSitePresentationUsesConfiguredMetadataAndEscapesNotice() throws Exception {
        var writer = new Browser();
        writer.login("writer");
        var viewer = new Browser();
        viewer.login("viewer");
        String path = "/admin/operations/presentation/";
        assertEquals(403, viewer.get(path).statusCode());
        var presentation = writer.get(path);
        assertEquals(200, presentation.statusCode());
        assertFalse(presentation.body().contains("默认分享图链接"));
        try {
            var values = Map.of("title_template", "{site} ｜ {title}", "description", "定制默认摘要",
                    "notice", "<script>secret-notice</script>");
            assertEquals(302, writer.post(path, values).statusCode());
            var result = new Browser().get("/privacy/").body();
            assertTrue(result.contains("｜ 隐私与浏览器存储</title>"));
            assertTrue(result.contains("定制默认摘要"));
            assertTrue(result.contains("&lt;script&gt;secret-notice"));
            assertFalse(result.contains("<script>secret-notice"));
            var maintenance = new HashMap<>(values);
            maintenance.put("maintenance", "on");
            assertEquals(302, writer.post(path, maintenance).statusCode());
            assertEquals(503, new Browser().get("/").statusCode());
            assertEquals(200, writer.get("/").statusCode());
            assertEquals(302, writer.post(path, values).statusCode());
            assertEquals(200, new Browser().get("/").statusCode());
        } finally {
            application.getBean(Database.class).execute("LegacyDatabaseTestMapper.presentationDeleteSitePresentation");
        }
    }

    /** 验证六位动态验证码与 RFC 6238 附录 B 的 SHA-1 向量截断结果一致。 */
    @Test
    void matchesStandardTotpVectors() {
        var key = "12345678901234567890".getBytes(StandardCharsets.US_ASCII);
        assertEquals("287082", LoginGuard.totp(key, 59 / 30));
        assertEquals("081804", LoginGuard.totp(key, 1111111109L / 30));
    }

    /**
     * 浏览器携带全局隐私控制信号时，正文可访问且本次浏览量不计入统计。
     *
     * @throws Exception 发送请求或读取临时站点失败时
     */
    @Test
    void honorsBrowserPrivacySignalWhenReadingArticles() throws Exception {
        var db = application.getBean(Database.class);
        var before = db.optional("LegacyDatabaseTestMapper.privacySelectVisit").get("total");
        var request = HttpRequest.newBuilder(base.resolve("/post/legacy-post/")).header("Sec-GPC", "1").build();
        assertEquals(200, HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString()).statusCode());
        assertEquals(before, db.optional("LegacyDatabaseTestMapper.privacySelectVisit").get("total"));
        assertTrue(new Browser().get("/privacy/").body().contains("全局隐私控制"));
    }

    /** 读取 Obsidian 属性并保持站点 Markdown 导出可重新导入。 */
    @Test
    void importsMarkdownPropertiesWithoutChangingOrdinaryBody() {
        var obsidian = EditorialPages.importMarkdown("""
                ---
                title: "学习记录"
                category: "笔记"
                tags:
                  - Java
                  - JDBC
                pinned: true
                ---

                # 正文
                """);
        assertEquals("笔记", obsidian.metadata().get("topic"));
        assertEquals(List.of("Java", "JDBC"), obsidian.metadata().get("tags"));
        assertEquals(true, obsidian.metadata().get("pinned"));
        assertEquals("# 正文\n", obsidian.source());
        assertEquals("---\n\n# 正文", EditorialPages.importMarkdown("---\n\n# 正文").source());
        assertThrows(IllegalArgumentException.class,
                () -> EditorialPages.importMarkdown("---\n{not: { valid }\n---\n"));
        var article = application.getBean(BlogContent.class).post(1);
        var exported = application.getBean(PostEditing.class).export(article);
        assertEquals(article.get("body"), EditorialPages.importMarkdown(exported).source());
    }

    /**
     * 在临时旧库创建独立测试文章、别名与版本快照，不复用其他用例的文章。
     *
     * @param slug 本用例专用的文章别名
     * @return 新增文章的主键
     */
    private long disposablePost(String slug) {
        return application
                .getBean(PostEditing.class)
                .save(
                        0,
                        Database.map(
                                "title",
                                "删除测试 " + slug,
                                "slug",
                                slug,
                                "body",
                                "正文",
                                "excerpt",
                                "",
                                "kind",
                                "article",
                                "status",
                                "published",
                                "pinned",
                                false,
                                "allow_comments",
                                true,
                                "publish_at",
                                Instant.now(),
                                "tag_ids",
                                List.of()));
    }

    /**
     * 验证离线副本只接受指定访客模式，正文和响应头均不带账号或评论表单。
     *
     * @throws Exception 写入隔离测试文章或请求离线路由失败时
     */
    @Test
    void offlinePwaExportsOnlyAnonymousPublicSnapshots() throws Exception {
        var db = application.getBean(Database.class);
        long id = disposablePost("offline-public-fixture");
        db.update("blog_post", id, Database.map("title", "可离线阅读", "body",
                "# 离线正文\n\n[私密文件](/share/12345678-1234-1234-1234-123456789abc/)"));
        try {
            var visitor = new Browser();
            var staff = new Browser();
            staff.login("writer");
            String snapshot = "/offline/entry/offline-public-fixture/";
            assertEquals(404, visitor.get(snapshot).statusCode());
            assertEquals(404, staff.get("/offline/entry/draft/?mode=guest").statusCode());
            var article = visitor.get(snapshot + "?mode=guest");
            assertEquals(200, article.statusCode());
            assertEquals("public-v1", article.headers().firstValue("X-AlexB-Offline").orElseThrow());
            assertTrue(article.headers().firstValue("Set-Cookie").isEmpty());
            assertEquals(article.body(), staff.get(snapshot + "?mode=guest").body());
            assertTrue(article.body().contains("离线正文"));
            assertFalse(article.body().contains("csrfmiddlewaretoken"));
            assertFalse(article.body().contains("view-data"));
            assertFalse(article.body().contains("123456789abc"));
            assertEquals(200, visitor.get("/offline/").statusCode());
            var worker = visitor.get("/offline-worker.js");
            assertEquals(200, worker.statusCode());
            assertTrue(worker.headers().firstValue("Content-Type").orElseThrow().contains("javascript"));
            var manifest = visitor.get("/static/blog/pwa/app.webmanifest");
            assertEquals(200, manifest.statusCode());
            assertEquals("standalone", json.readTree(manifest.body()).path("display").asText());
            var online = visitor.get("/post/offline-public-fixture/");
            assertTrue(online.body().contains("data-save-offline"));
        } finally {
            db.execute("LegacyDatabaseTestMapper.offlineDeleteVisit", id);
            db.execute("LegacyDatabaseTestMapper.offlineDeletePostslug", id);
            db.execute("LegacyDatabaseTestMapper.offlineDeleteVersion", id);
            db.execute("LegacyDatabaseTestMapper.offlineDeletePost", id);
        }
    }

    /**
     * 旧库升级移除媒体结构和授权，但原始正文、历史版本、项目和网盘分享仍可使用。
     *
     * @throws Exception 发起测试请求或解析历史记录失败时
     */
    @Test
    void upgradesLegacyMediaWithoutDeletingArticlesProjectsOrDriveFiles() throws Exception {
        var db = application.getBean(Database.class);
        assertNull(db.optional("LegacyDatabaseTestMapper.mediaUpgradeSelectRetiredTable"));
        assertNull(db.optional("LegacyDatabaseTestMapper.mediaUpgradeSelectRetiredColumn"));
        assertNull(db.optional("LegacyDatabaseTestMapper.mediaUpgradeSelectRetiredColumn2"));
        assertNull(db.optional("LegacyDatabaseTestMapper.mediaUpgradeSelectContentType"));
        assertNull(db.optional("LegacyDatabaseTestMapper.mediaUpgradeSelectAuthPermission"));
        assertNull(db.optional("LegacyDatabaseTestMapper.mediaUpgradeSelectAuthUserUserPermissions"));
        assertNull(db.optional("LegacyDatabaseTestMapper.mediaUpgradeSelectAuthGroupPermissions"));
        assertTrue(db.rows("LegacyDatabaseTestMapper.listForeignKeyViolations").isEmpty());
        assertEquals(LEGACY_ARTICLE_BODY, db.optional("LegacyDatabaseTestMapper.mediaUpgradeSelectPost").get("body"));
        var version = db.jsonMap(db.optional("LegacyDatabaseTestMapper.mediaUpgradeSelectVersion").get("snapshot"));
        assertEquals(Map.of("body", LEGACY_ARTICLE_BODY), version);
        var project = db.optional("LegacyDatabaseTestMapper.mediaUpgradeSelectProject");
        assertEquals("fixture/legacy-project", project.get("repository"));
        assertEquals(7, db.jsonMap(project.get("github")).get("stars"));

        var visitor = new Browser();
        assertEquals(404, visitor.get(RETIRED_MEDIA_PATH).statusCode());
        var article = visitor.get("/post/legacy-post/");
        assertEquals(200, article.statusCode());
        assertTrue(article.body().contains("历史正文"));
        var projects = org.jsoup.Jsoup.parse(visitor.get("/projects/").body());
        assertEquals("旧项目", projects.select("#project-1 h2").text());
        var drive = visitor.get(LEGACY_SHARE_PATH);
        assertEquals(200, drive.statusCode());
        assertEquals(LEGACY_DRIVE_BODY, drive.body());
        assertTrue(drive.headers().firstValue("Content-Disposition").orElseThrow().startsWith("attachment"));
    }

    /**
     * 新统计归档不再备份媒体，旧统计归档仍能读取但不会还原媒体条目。
     *
     * @throws Exception 写入或读取隔离的 ZIP 归档失败时
     */
    @Test
    void archivesVisitDataWithoutRestoringLegacyMedia() throws Exception {
        var archive = application.getBean(AssetArchive.class);
        Path backup = data.resolve("visit-backup.zip");
        archive.backup(backup);
        try (var zip = new java.util.zip.ZipFile(backup.toFile())) {
            assertEquals(List.of("visits.jsonl"), zip.stream().map(java.util.zip.ZipEntry::getName).toList());
        }

        Path old = data.resolve("legacy-visit-backup.zip");
        String retiredEntry = "media/images/99999999999999999999999999999999.webp";
        try (var zip = new java.util.zip.ZipOutputStream(Files.newOutputStream(old))) {
            zip.putNextEntry(new java.util.zip.ZipEntry("visits.jsonl"));
            zip.closeEntry();
            zip.putNextEntry(new java.util.zip.ZipEntry(retiredEntry));
            zip.write(new byte[] {1, 2, 3});
            zip.closeEntry();
        }
        archive.restore(old);
        assertFalse(Files.exists(data.resolve(retiredEntry)));
    }

    /**
     * 原媒体库及其上传接口已撤除，后台文章、站点设置和网盘仍然可访问。
     *
     * @throws Exception 请求测试站点失败时
     */
    @Test
    void removesLegacyMediaRoutesAndAdminFields() throws Exception {
        var writer = new Browser();
        writer.login("writer");
        var dashboard = org.jsoup.Jsoup.parse(writer.get("/admin/").body());
        assertTrue(dashboard.select("a[href^=/admin/blog/media/]").isEmpty());
        assertFalse(dashboard.select("a[href=/admin/blog/drivefile/]").isEmpty());
        assertEquals(404, writer.get("/admin/blog/media/").statusCode());
        assertEquals(404, writer.get("/admin/blog/media/add/").statusCode());
        assertEquals(404, writer.post("/admin/editor/upload/", Map.of()).statusCode());
        assertEquals(404, writer.post(HomeTools.SETTINGS_PATH + "image/", Map.of()).statusCode());
        var editor = writer.get("/admin/blog/post/1/change/");
        assertEquals(200, editor.statusCode());
        assertTrue(org.jsoup.Jsoup.parse(editor.body()).select("[name=cover],[name=cover_id]").isEmpty());
        var site = writer.get("/admin/blog/site/");
        assertEquals(200, site.statusCode());
        assertTrue(org.jsoup.Jsoup.parse(site.body()).select("[name=avatar],[name=avatar_id]").isEmpty());
    }

    /**
     * 后台按权限显示项目管理，项目的新增、编辑、公开状态与删除即时反映到前台。
     *
     * @throws Exception 启用测试会话或提交项目表单失败时
     */
    @Test
    void managesProjectsAndReflectsPublicationOnTheHomePage() throws Exception {
        String root = "/admin/blog/project/";
        String add = root + "add/";
        String name = "项目管理回归样例";
        var db = application.getBean(Database.class);
        var visitor = new Browser();
        assertEquals(302, visitor.get(root).statusCode());
        var viewer = new Browser();
        viewer.login("viewer");
        assertEquals(403, viewer.get(root).statusCode());
        assertEquals(403, viewer.post(add, Map.of()).statusCode());
        var dashboard = org.jsoup.Jsoup.parse(viewer.get("/admin/").body());
        assertTrue(dashboard.select("#navigation a[href=" + root + "]").isEmpty());

        var writer = new Browser();
        writer.login("writer");
        var studio = org.jsoup.Jsoup.parse(writer.get("/admin/").body());
        assertEquals("项目", studio.select("#navigation a[href=" + root + "]").text());
        var list = writer.get(root);
        assertEquals(200, list.statusCode());
        assertNotNull(org.jsoup.Jsoup.parse(list.body()).selectFirst("a[href=" + add + "]"));
        assertEquals(200, writer.get(add).statusCode());
        var form = new HashMap<>(Map.of(
                "name", name, "description", "新增项目简介", "repository", "fixture/project-crud",
                "demo_url", "https://demo.example.test/project/", "technology", "Java / Vue",
                "order", "0"));
        try {
            assertEquals(302, writer.post(add, form).statusCode());
            var saved = db.optional("LegacyDatabaseTestMapper.publicationSelectProject", name);
            assertNotNull(saved);
            String id = saved.get("id").toString();
            String card = "/projects/#project-" + id;
            String edit = root + id + "/change/";
            String deletion = root + id + "/delete/";
            var listing = org.jsoup.Jsoup.parse(writer.get(root).body());
            assertEquals(name, listing.select("a[href^=" + edit + "]").text());
            assertFalse(visitor.get("/").body().contains(name));
            assertFalse(visitor.get("/projects/").body().contains(name));

            var editor = org.jsoup.Jsoup.parse(writer.get(edit).body());
            assertEquals("fixture/project-crud", editor.select("input[name=repository]").val());
            assertEquals("新增项目简介", editor.select("textarea[name=description]").text());
            form.put("description", "更新后的项目简介");
            form.put("technology", "Java / Vue / PostgreSQL");
            form.put("public", "on");
            assertEquals(302, writer.post(edit, form).statusCode());
            var home = org.jsoup.Jsoup.parse(visitor.get("/").body());
            var highlighted = home.selectFirst(".module-projects a.portal-row");
            assertNotNull(highlighted);
            assertEquals(card, highlighted.attr("href"));
            assertTrue(highlighted.text().contains(name));
            assertEquals("Java / Vue / PostgreSQL", highlighted.select("small").text());
            var project = org.jsoup.Jsoup.parse(visitor.get("/projects/").body()).select("#project-" + id);
            assertEquals(name, project.select("h2").text());
            assertEquals("更新后的项目简介", project.select("p").text());
            assertEquals(List.of("https://github.com/fixture/project-crud", "https://demo.example.test/project/"),
                    project.select(".project-actions a").eachAttr("href"));

            assertEquals(403, viewer.get(deletion).statusCode());
            var confirmation = writer.get(deletion);
            assertEquals(200, confirmation.statusCode());
            assertTrue(confirmation.body().contains(name));
            assertEquals(302, writer.post(deletion, Map.of("post", "yes")).statusCode());
            assertNull(db.optional("LegacyDatabaseTestMapper.publicationSelectProject2", id));
            assertFalse(visitor.get("/").body().contains(name));
            assertFalse(visitor.get("/projects/").body().contains(name));
        } finally {
            db.execute("LegacyDatabaseTestMapper.publicationDeleteProject", name);
        }
    }

    /**
     * 验证粘贴仓库完整地址后可独立修改或清除两个链接，校验失败保留原值且不写库。
     *
     * @throws Exception 创建测试会话、提交后台表单或读取项目页失败时
     */
    @Test
    void acceptsProjectLinksIndependently() throws Exception {
        String root = "/admin/blog/project/";
        String name = "项目网址回归样例";
        String github = "https://github.com/Example/Ink-Page";
        String usage = "https://demo.example.test/app/?a=1&b=2#start";
        var db = application.getBean(Database.class);
        var writer = new Browser();
        writer.login("writer");
        var visitor = new Browser();
        var form = new HashMap<>(Map.of(
                "name", name, "public", "on", "order", "2",
                "repository", github + ".git", "demo_url", usage));
        try {
            assertEquals(302, writer.post(root + "add/", form).statusCode());
            var saved = db.optional("LegacyDatabaseTestMapper.projectLinksSelectProject", name);
            assertNotNull(saved);
            assertEquals("Example/Ink-Page", saved.get("repository"));
            assertEquals(usage, saved.get("demo_url"));
            String edit = root + saved.get("id") + "/change/";
            String actions = "#project-" + saved.get("id") + " .project-actions a";
            var listing = org.jsoup.Jsoup.parse(writer.get(root).body())
                    .select("tr:has(a[href^=" + edit + "])");
            assertEquals(github, listing.select(".field-repository a").attr("href"));
            assertEquals(usage, listing.select(".field-demo_url a").attr("href"));
            var editor = org.jsoup.Jsoup.parse(writer.get(edit).body());
            assertTrue(editor.select("#help_repository").text().contains("https://github.com/"));
            assertEquals(usage, editor.select("input[name=demo_url]").val());
            assertEquals(List.of(github, usage),
                    org.jsoup.Jsoup.parse(visitor.get("/projects/").body()).select(actions).eachAttr("href"));

            form.put("repository", "https://git.example.test/Example/Ink-Page");
            form.put("demo_url", "javascript:invalid");
            var rejected = org.jsoup.Jsoup.parse(writer.post(edit, form).body());
            assertFalse(rejected.select(".field-repository .errorlist").isEmpty());
            assertFalse(rejected.select(".field-demo_url .errorlist").isEmpty());
            assertEquals(form.get("repository"), rejected.select("[name=repository]").val());
            assertEquals(form.get("demo_url"), rejected.select("[name=demo_url]").val());
            assertEquals(List.of(github, usage),
                    org.jsoup.Jsoup.parse(visitor.get("/projects/").body()).select(actions).eachAttr("href"));

            // 同一仓库换用 SSH 克隆地址提交时，应保留已同步的仓库信息。
            db.execute("LegacyDatabaseTestMapper.projectLinksUpdateProject", "{\"stars\":9}", saved.get("id"));
            form.put("repository", "git@github.com:Example/Ink-Page.git");
            form.put("demo_url", usage);
            assertEquals(302, writer.post(edit, form).statusCode());
            var unchanged = db.optional("LegacyDatabaseTestMapper.projectLinksSelectProject2", saved.get("id"));
            assertEquals(9, db.jsonMap(unchanged.get("github")).get("stars"));

            form.put("demo_url", "https://demo.example.test/" + "x".repeat(200));
            var tooLong = org.jsoup.Jsoup.parse(writer.post(edit, form).body());
            assertTrue(tooLong.select(".field-demo_url .errorlist").text().contains("200"));
            assertEquals(form.get("demo_url"), tooLong.select("[name=demo_url]").val());
            form.put("repository", "");
            form.put("demo_url", "demo.example.test/start");
            assertEquals(302, writer.post(edit, form).statusCode());
            assertEquals(List.of("https://demo.example.test/start"),
                    org.jsoup.Jsoup.parse(visitor.get("/projects/").body()).select(actions).eachAttr("href"));
            form.put("demo_url", "/tools/start/");
            assertEquals(302, writer.post(edit, form).statusCode());
            assertEquals(List.of("/tools/start/"),
                    org.jsoup.Jsoup.parse(visitor.get("/projects/").body()).select(actions).eachAttr("href"));
            form.put("repository", github + "/?tab=readme#usage");
            form.put("demo_url", "");
            assertEquals(302, writer.post(edit, form).statusCode());
            assertEquals(List.of(github),
                    org.jsoup.Jsoup.parse(visitor.get("/projects/").body()).select(actions).eachAttr("href"));
            form.put("repository", "");
            assertEquals(302, writer.post(edit, form).statusCode());
            assertTrue(org.jsoup.Jsoup.parse(visitor.get("/projects/").body()).select(actions).isEmpty());
        } finally {
            db.execute("LegacyDatabaseTestMapper.projectLinksDeleteProject", name);
        }
    }

    /**
     * 验证统一检索、筛选、排序和热词仅来自公开内容。
     *
     * @throws Exception 无法读写临时测试库或请求测试站点时
     */
    @Test
    void searchesPublicPostsPagesAndProjectsWithFacets() throws Exception {
        var db = application.getBean(Database.class);
        long post = disposablePost("search-match-article");
        long category = db.insert(
                "blog_category", Database.map("name", "纸上地图", "slug", "paper-map"));
        long tag = db.insert("blog_tag", Database.map("name", "索引", "slug", "index-topic"));
        db.update("blog_post", post, Database.map("title", "Z 内容", "category_id", category));
        db.execute("LegacyDatabaseTestMapper.searchInsertPostTags", post, tag);
        long page = db.insert(
                "blog_page",
                Database.map("title", "A 内容", "slug", "search-match-page", "description", "独立说明",
                        "body", "页面正文", "updated", Instant.now(), "public", true));
        long hidden = db.insert(
                "blog_page",
                Database.map("title", "私页", "slug", "search-match-hidden", "description", "不可见",
                        "body", "私页正文", "updated", Instant.now(), "public", false));
        long project = db.insert(
                "blog_project",
                Database.map("name", "M 内容", "description", "工具项目",
                        "repository", "sample/search-match-project", "demo_url", "",
                        "technology", "Java Vue", "order", 0, "public", true, "github", "{}"));
        try {
            var browser = new Browser();
            var initial = org.jsoup.Jsoup.parse(browser.get("/search/?q=search-match&sort=title").body());
            var matches = initial.select(".search-result h2 a");
            assertEquals(List.of("A 内容", "M 内容", "Z 内容"), matches.eachText());
            assertEquals("/page/search-match-page/", matches.get(0).attr("href"));
            assertEquals("/projects/#project-" + project, matches.get(1).attr("href"));
            assertEquals("/post/search-match-article/", matches.get(2).attr("href"));

            var filtered = org.jsoup.Jsoup.parse(browser.get(
                    "/search/?q=index-topic&category=paper-map&tag=index-topic").body());
            assertEquals(List.of("Z 内容"), filtered.select(".search-result h2 a").eachText());
            assertEquals("paper-map", filtered.selectFirst("#search-category option[selected]").val());
            assertEquals("index-topic", filtered.selectFirst("#search-tag option[selected]").val());
            assertEquals(List.of("M 内容"), org.jsoup.Jsoup.parse(browser.get(
                    "/search/?q=search-match&type=project").body()).select(".search-result h2 a").eachText());
            var none = org.jsoup.Jsoup.parse(browser.get("/search/?q=inexistent-only").body());
            assertTrue(none.select(".search-empty").text().contains("没有匹配的内容"));
            assertFalse(none.select(".search-empty nav a").isEmpty());

            String publicTopic = URLEncoder.encode("纸上地图", StandardCharsets.UTF_8);
            assertFalse(browser.get("/search/?q=" + publicTopic).body().contains("aria-label=\"热门搜索\""));
            assertFalse(browser.get("/search/?q=" + publicTopic).body().contains("aria-label=\"热门搜索\""));
            var hot = org.jsoup.Jsoup.parse(browser.get("/search/?q=" + publicTopic).body());
            assertEquals(List.of("纸上地图"), hot.select(".search-topics a").eachText());
        } finally {
            db.execute("LegacyDatabaseTestMapper.searchDeletePostTags", post);
            db.execute("LegacyDatabaseTestMapper.searchDeletePostslug", post);
            db.execute("LegacyDatabaseTestMapper.searchDeleteVersion", post);
            db.execute("LegacyDatabaseTestMapper.searchDeletePost", post);
            db.execute("LegacyDatabaseTestMapper.searchDeleteCategory", category);
            db.execute("LegacyDatabaseTestMapper.searchDeleteTag", tag);
            db.execute("LegacyDatabaseTestMapper.searchDeletePage", page, hidden);
            db.execute("LegacyDatabaseTestMapper.searchDeleteProject", project);
        }
    }

    /**
     * 核对订阅过滤、兼容入口、全文绝对路径以及草稿隔离。
     *
     * @throws Exception 无法生成或解析测试订阅时
     */
    @Test
    void filtersFeedsAndAddsReadableFullContent() throws Exception {
        var db = application.getBean(Database.class);
        long post = disposablePost("feed-full-article");
        long draft = disposablePost("feed-full-draft");
        long category = db.insert(
                "blog_category", Database.map("name", "订阅分类", "slug", "feed-category"));
        long tag = db.insert("blog_tag", Database.map("name", "订阅标签", "slug", "feed-tag"));
        db.update("blog_post", post, Database.map("category_id", category, "excerpt", "订阅摘要",
                "body", "# 订阅正文\n\n[返回归档](/archive/)\n\n![图](/static/blog/favicon.svg)"));
        db.update("blog_post", draft, Database.map("category_id", category, "status", "draft"));
        db.execute("LegacyDatabaseTestMapper.feedInsertPostTags", post, tag, draft, tag);
        try {
            var browser = new Browser();
            String filters = "?category=feed-category&tag=feed-tag";
            var rss = browser.get("/feed.xml" + filters + "&full=true");
            assertEquals(200, rss.statusCode());
            assertTrue(rss.headers().firstValue("content-type").orElseThrow().contains("application/rss+xml"));
            var doc = org.jsoup.Jsoup.parse(rss.body(), "", org.jsoup.parser.Parser.xmlParser());
            var item = doc.select("item");
            assertEquals(1, item.size());
            assertEquals(base + "/post/feed-full-article/", item.select("guid").text());
            assertEquals(List.of("订阅分类", "订阅标签"), item.select("category").eachText());
            assertTrue(rss.body().contains("<content:encoded>"));
            assertTrue(rss.body().contains(base + "/archive/"));

            var response = browser.get("/feed.json" + filters + "&full=true");
            var feed = json.readTree(response.body());
            var row = feed.get("items").get(0);
            assertEquals(1, feed.get("items").size());
            assertTrue(row.get("content_html").asText().contains("订阅正文"));
            assertTrue(row.get("content_html").asText().contains("src=\"" + base + "/static/blog/favicon.svg\""));
            assertEquals("订阅标签", row.get("tags").get(1).asText());
            assertFalse(json.readTree(browser.get("/feed.json?topic=feed-category").body())
                    .get("items").get(0).has("content_html"));
            assertEquals(0, json.readTree(browser.get("/feed.json?tag=unused-feed-tag").body())
                    .get("items").size());
            var taxonomy = org.jsoup.Jsoup.parse(browser.get("/tags/feed-tag/").body());
            assertNotNull(taxonomy.selectFirst("a[href='/feed.xml?tag=feed-tag&full=true']"));
        } finally {
            db.execute("LegacyDatabaseTestMapper.feedDeletePostTags", tag);
            db.execute("LegacyDatabaseTestMapper.feedDeletePostslug", post, draft);
            db.execute("LegacyDatabaseTestMapper.feedDeleteVersion", post, draft);
            db.execute("LegacyDatabaseTestMapper.feedDeletePost", post, draft);
            db.execute("LegacyDatabaseTestMapper.feedDeleteCategory", category);
            db.execute("LegacyDatabaseTestMapper.feedDeleteTag", tag);
        }
    }

    /**
     * 验证工作台显示实际的浏览趋势、文章链接和已有运维记录。
     *
     * @throws Exception 请求测试后台或读取页面失败时
     */
    @Test
    void dashboardReportsCachedSourceAndBackupStatus() throws Exception {
        var db = application.getBean(Database.class);
        long post = disposablePost("dashboard-popular-post");
        String day = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")).toString();
        db.execute("LegacyDatabaseTestMapper.dashboardInsertVisit", day, post);
        LoginGuard.event(db, 1, "writer", "导出站点备份", "临时测试");
        try {
            var admin = new Browser();
            admin.login("writer");
            var response = admin.get("/admin/");
            assertEquals(200, response.statusCode());
            var doc = org.jsoup.Jsoup.parse(response.body());
            assertNotNull(doc.selectFirst(".studio-analytics ol a[href=/post/dashboard-popular-post/]"));
            assertEquals(14, doc.select(".studio-chart > div").size());
            assertTrue(doc.select(".studio-status").text().contains("PostgreSQL · 可读"));
            assertTrue(doc.select(".studio-status").text().contains("未检测"));
            assertFalse(doc.select(".studio-status").text().contains("暂无导出记录"));
            var editor = new Browser();
            editor.login("viewer");
            var restricted = org.jsoup.Jsoup.parse(editor.get("/admin/").body());
            assertTrue(restricted.select(".studio-status").isEmpty());
            assertNotNull(restricted.selectFirst(".studio-analytics"));
        } finally {
            db.execute("LegacyDatabaseTestMapper.dashboardDeleteAuditEvent", "导出站点备份", "临时测试");
            db.execute("LegacyDatabaseTestMapper.dashboardDeleteVisit", post);
            db.execute("LegacyDatabaseTestMapper.dashboardDeletePostslug", post);
            db.execute("LegacyDatabaseTestMapper.dashboardDeleteVersion", post);
            db.execute("LegacyDatabaseTestMapper.dashboardDeletePost", post);
        }
    }

    /**
     * 检查单篇永久删除的权限和确认页，并验证历史链接、版本、评论、阅读记录及关联表清理。
     *
     * @throws Exception 从测试站点读取页面或提交表单失败时
     */
    @Test
    void permanentlyDeletesOnlyConfirmedPostAndItsOwnData() throws Exception {
        var db = application.getBean(Database.class);
        long id = disposablePost("remove-article");
        long tag = db.insert("blog_tag", Database.map("slug", "preserved-tag", "name", "保留的标签"));
        db.execute("LegacyDatabaseTestMapper.purgeInsertPostTags", id, tag);
        db.execute(
                "LegacyDatabaseTestMapper.purgeInsertPostslug", id);
        db.execute(
                "LegacyDatabaseTestMapper.purgeInsertComment",
                Instant.now(),
                id);
        db.execute("LegacyDatabaseTestMapper.purgeInsertVisit", id);
        for (String key : List.of("star:" + id, "read:" + id, "later:" + id)) {
            db.execute(
                    "LegacyDatabaseTestMapper.purgeInsertReaderProgress",
                    key);
        }
        var writer = new Browser();
        writer.login("writer");
        var viewer = new Browser();
        viewer.login("viewer");
        String list = "/admin/blog/post/";
        String edit = list + id + "/change/";
        String deletion = list + id + "/delete/";
        assertFalse(writer.get(list).body().contains("href=\"" + deletion));
        assertTrue(writer.get(edit).body().contains("href=\"" + deletion + "\""));
        assertFalse(viewer.get(list).body().contains("href=\"" + deletion + "\""));
        assertFalse(viewer.get(edit).body().contains("href=\"" + deletion + "\""));
        assertEquals(403, viewer.get(deletion).statusCode());
        assertEquals(403, viewer.post(deletion, Map.of("post", "yes")).statusCode());
        var confirmation = org.jsoup.Jsoup.parse(writer.get(deletion).body());
        assertTrue(confirmation.text().contains("无法从回收站恢复"));
        assertTrue(confirmation.text().contains("删除测试 remove-article"));
        assertEquals(200, writer.get("/post/remove-article/").statusCode());
        String token = confirmation.selectFirst("input[name=post_token]").val();
        assertEquals(
                302,
                writer.post(deletion, Map.of("post", "yes", "post_token", token)).statusCode());
        assertEquals(404, writer.get("/post/remove-article/").statusCode());
        assertEquals(404, writer.get("/post/former-address/").statusCode());
        assertNull(db.optional("LegacyDatabaseTestMapper.purgeSelectPost", id));
        for (String table :
                List.of(
                        "blog_postslug",
                        "blog_version",
                        "blog_post_tags",
                        "blog_comment",
                        "blog_visit")) {
            assertNull(db.optional("LegacyDatabaseTestMapper.getPostReference", table, id), table);
        }
        assertNull(
                db.optional(
                        "LegacyDatabaseTestMapper.purgeSelectReaderProgress",
                        "star:" + id,
                        "read:" + id,
                        "later:" + id));
        assertNotNull(db.optional("LegacyDatabaseTestMapper.purgeSelectTag", tag));
        db.execute("LegacyDatabaseTestMapper.purgeDeleteTag", tag);
        assertEquals(200, writer.get("/post/legacy-post/").statusCode());
    }

    /**
     * 回收和恢复保持可用。批量删除必须确认当前清单，旧确认页和部分写入都不能造成误删。
     *
     * @throws Exception 访问后台、生成测试内容或提交批量操作失败时
     */
    @Test
    void confirmsBatchDeletionAndRollsBackWhenAnyPostChanges() throws Exception {
        var db = application.getBean(Database.class);
        long first = disposablePost("remove-batch-a");
        long second = disposablePost("remove-batch-b");
        var writer = new Browser();
        writer.login("writer");
        var viewer = new Browser();
        viewer.login("viewer");
        String url = "/admin/blog/post/";
        String selected = "&_selected_action=" + first + "&_selected_action=" + second;
        String action = "action=delete_selected" + selected;
        assertTrue(writer.get(url).body().contains("永久删除所选文章"));
        assertEquals(403, viewer.postForm(url, action).statusCode());
        assertEquals(302, writer.postForm(url, "action=trash" + selected).statusCode());
        assertEquals(404, writer.get("/post/remove-batch-a/").statusCode());
        assertEquals(302, writer.postForm(url, "action=recover" + selected).statusCode());
        assertEquals(
                "draft",
                db.optional("LegacyDatabaseTestMapper.batchRollbackSelectPost", first).get("status"));
        var review = org.jsoup.Jsoup.parse(writer.postForm(url, action).body());
        assertEquals(2, review.select("input[name=_selected_action]").size());
        assertFalse(review.text().contains("历史文章"));
        String token = review.selectFirst("input[name=post_token]").val();
        db.execute("LegacyDatabaseTestMapper.batchRollbackUpdatePost", second);
        assertEquals(
                302, writer.postForm(url, action + "&post=yes&post_token=" + token).statusCode());
        assertNotNull(db.optional("LegacyDatabaseTestMapper.batchRollbackSelectPost2", first));
        assertNotNull(db.optional("LegacyDatabaseTestMapper.batchRollbackSelectPost2", second));
        String retry =
                org.jsoup.Jsoup.parse(writer.postForm(url, action).body())
                        .selectFirst("input[name=post_token]")
                        .val();
        // 在第二篇落库时人为拒绝删除，核对整批修改和第一篇的别名是否一起回滚。
        db.executeDdl("LegacyDatabaseTestMapper.rejectDeletion", second);
        try {
            assertEquals(
                    302,
                    writer.postForm(url, action + "&post=yes&post_token=" + retry).statusCode());
            assertNotNull(db.optional("LegacyDatabaseTestMapper.batchRollbackSelectPost2", first));
            assertNotNull(db.optional("LegacyDatabaseTestMapper.batchRollbackSelectPostslug", first));
        } finally {
            db.executeDdl("LegacyDatabaseTestMapper.allowDeletion");
        }
        var profile = db.optional("LegacyDatabaseTestMapper.batchRollbackSelectHomeProfile");
        var column =
                Database.map(
                        "series",
                        List.of(Database.map("name", "测试专栏", "posts", List.of(first, 1L, second))));
        db.execute(
                "LegacyDatabaseTestMapper.batchRollbackInsertHomeProfile",
                db.json(column));
        try {
            String current =
                    org.jsoup.Jsoup.parse(writer.postForm(url, action).body())
                            .selectFirst("input[name=post_token]")
                            .val();
            assertEquals(
                    302,
                    writer.postForm(url, action + "&post=yes&post_token=" + current).statusCode());
            assertNull(db.optional("LegacyDatabaseTestMapper.batchRollbackSelectPost3", first, second));
            assertNotNull(db.optional("LegacyDatabaseTestMapper.batchRollbackSelectPost4"));
            var remaining =
                    json.readTree(
                            db.optional("LegacyDatabaseTestMapper.batchRollbackSelectHomeProfile")
                                    .get("profile")
                                    .toString());
            assertEquals("[1]", remaining.at("/series/0/posts").toString());
        } finally {
            if (profile == null) {
                db.execute("LegacyDatabaseTestMapper.batchRollbackDeleteHomeProfile");
            } else {
                db.execute(
                        "LegacyDatabaseTestMapper.batchRollbackUpdateHomeProfile",
                        profile.get("profile"));
            }
        }
    }

    /**
     * 直接检查服务器首屏，避免改版后依赖浏览器脚本补全导航、标题或正文。
     *
     * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
     */
    @Test
    void rendersInkHomeAndReaderWithLegacyContent() throws Exception {
        var browser = new Browser();
        var home = org.jsoup.Jsoup.parse(browser.get("/").body());
        assertNotNull(home.selectFirst(".ink-stage img[src=/static/blog/yunqi/lake.webp]"));
        assertTrue(home.select(".ink-poem").text().contains("坐看云起时"));
        assertNotNull(home.selectFirst(".portal-dock"));
        assertNotNull(home.selectFirst(".module-resume a.resume-card"));
        assertEquals("置顶文章", home.select(".module-news h2").text());
        assertTrue(home.select(".module-news a.portal-row").isEmpty());
        assertTrue(home.select(".module-news a[href=/post/draft/]").isEmpty());

        var post = org.jsoup.Jsoup.parse(browser.get("/post/legacy-post/").body());
        assertEquals("历史文章", post.select(".post-header h1").text());
        assertNotNull(post.selectFirst(".reading-body #section-1"));
        var actions = post.select(".reader-actions");
        assertEquals(
                "/post/legacy-post/",
                actions.select("[data-reading-controls]").attr("data-reading-path"));
        assertNotNull(actions.selectFirst("[data-reading-favorite]"));
        assertNotNull(actions.selectFirst("[data-copy-link]"));
        assertNotNull(actions.selectFirst("[data-reading-resume]"));
    }

    /**
     * 首页置顶模块按置顶时间展示所有公开内容类型，不受正文修改或最新发布日期影响。
     *
     * @throws Exception 插入隔离文章或读取首页首屏失败时
     */
    @Test
    void homePinboardShowsEveryPublicTypeInPinOrder() throws Exception {
        var db = application.getBean(Database.class);
        var content = application.getBean(BlogContent.class);
        String token = UUID.randomUUID().toString().substring(0, 8);
        Instant now = Instant.now();
        List<Long> ids = new ArrayList<>();
        try {
            int position = 0;
            for (String kind : List.of("article", "note", "library")) {
                var values =
                        Database.map(
                                "title", "置顶顺序 " + kind + " " + token,
                                "slug", "pin-order-" + kind + "-" + token,
                                "excerpt", "",
                                "body", "正文",
                                "kind", kind,
                                "status", "published",
                                "pinned", true,
                                "pinned_at", now.minusSeconds(60 - position * 5L),
                                "allow_comments", true,
                                "publish_at", now.minusSeconds(90 - position),
                                "updated", now.minusSeconds(90 - position));
                ids.add(db.insert("blog_post", values));
                position++;
            }
            long unpinned =
                    db.insert(
                            "blog_post",
                            Database.map(
                                    "title", "未置顶 " + token,
                                    "slug", "not-pinned-" + token,
                                    "excerpt", "",
                                    "body", "正文",
                                    "kind", "article",
                                    "status", "published",
                                    "pinned", false,
                                    "pinned_at", null,
                                    "allow_comments", true,
                                    "publish_at", now.plusSeconds(900),
                                    "updated", now.plusSeconds(900)));
            ids.add(unpinned);

            var ordered = content.pinnedPosts(now);
            assertEquals(
                    List.of("置顶顺序 library " + token,
                            "置顶顺序 note " + token, "置顶顺序 article " + token),
                    ordered.stream()
                            .filter(row -> Database.string(row.get("title")).contains(token))
                            .map(row -> Database.string(row.get("title")))
                            .toList());

            // 最新发布、排期未到和不同置顶状态均不改变首页归属。
            db.update("blog_post", ids.getFirst(), Database.map("updated", now.plusSeconds(3600)));
            db.update(
                    "blog_post",
                    ids.get(1),
                    Database.map(
                            "status", "scheduled",
                            "publish_at", now.plusSeconds(3600)));
            var page = org.jsoup.Jsoup.parse(new Browser().get("/").body());
            var rows =
                    page.select(".module-news a.portal-row")
                            .stream()
                            .filter(row -> row.text().contains(token))
                            .toList();
            assertEquals(2, rows.size());
            assertTrue(rows.getFirst().text().contains("置顶顺序 library " + token));
            assertTrue(rows.stream().noneMatch(row -> row.text().contains("未置顶 " + token)));
            assertTrue(rows.stream().noneMatch(row -> row.text().contains("置顶顺序 note " + token)));
            assertTrue(
                    page.select(".module-news h2").text().contains("置顶文章"));

            var writer = new Browser();
            writer.login("writer");
            assertEquals(
                    302,
                    writer.post(
                                    "/admin/blog/post/",
                                    Map.of(
                                            "action", "pin",
                                            "_selected_action", Long.toString(unpinned)))
                            .statusCode());
            var firstPin = Database.instant(db.optional(
                    "LegacyDatabaseTestMapper.pinboardSelectPost", unpinned).get("pinned_at"));
            assertNotNull(firstPin);
            assertEquals(
                    302,
                    writer.post(
                                    "/admin/blog/post/",
                                    Map.of(
                                            "action", "pin",
                                            "_selected_action", Long.toString(unpinned)))
                            .statusCode());
            assertEquals(
                    firstPin,
                    Database.instant(db.optional(
                                    "LegacyDatabaseTestMapper.pinboardSelectPost", unpinned)
                            .get("pinned_at")));
            assertEquals(
                    302,
                    writer.post(
                                    "/admin/blog/post/",
                                    Map.of(
                                            "action", "unpin",
                                            "_selected_action", Long.toString(unpinned)))
                            .statusCode());
            assertNull(
                    db.optional("LegacyDatabaseTestMapper.pinboardSelectPost", unpinned)
                            .get("pinned_at"));
        } finally {
            for (long id : ids) {
                db.execute("LegacyDatabaseTestMapper.pinboardDeletePostTags", id);
                db.execute("LegacyDatabaseTestMapper.pinboardDeletePostslug", id);
                db.execute("LegacyDatabaseTestMapper.pinboardDeleteVersion", id);
                db.execute("LegacyDatabaseTestMapper.pinboardDeleteVisit", id);
                db.execute("LegacyDatabaseTestMapper.pinboardDeleteComment", id);
                db.execute("LegacyDatabaseTestMapper.pinboardDeletePost", id);
            }
        }
    }

    /**
     * 直接点击状态只作用于该行，保留原筛选，重复提交旧状态不反向执行。
     *
     * @throws Exception 测试 HTTP 服务或解析列表失败
     */
    @Test
    void quickStatusIsBoundToOneRowAndItsVersion() throws Exception {
        var writer = new Browser();
        writer.login("writer");
        var viewer = new Browser();
        viewer.login("viewer");
        var db = application.getBean(Database.class);
        long id = disposablePost("toggle-one");
        long other = disposablePost("toggle-other");
        String url = "/admin/blog/post/?kind__exact=article";
        try {
            var listing = org.jsoup.Jsoup.parse(writer.get(url).body());
            String button = "tr:has(input[value=" + id + "]) td.field-state button[name=quick]";
            var state = listing.selectFirst(button);
            assertNotNull(state);
            assertEquals("已发布", state.text());
            assertEquals("quick-change", state.attr("form"));
            assertEquals(url, listing.selectFirst("#quick-change input[name=list_return]").val());
            assertNull(org.jsoup.Jsoup.parse(viewer.get(url).body()).selectFirst(button));
            var values = Map.of("quick", state.val(), "select_across", "1", "action", "trash");
            assertEquals(403, viewer.post(url, values).statusCode());
            var result = writer.post(url, values);
            assertEquals(302, result.statusCode());
            assertEquals(url, result.headers().firstValue("location").orElseThrow());
            assertEquals(302, writer.post(url, values).statusCode());
            var guest = new Browser();
            assertEquals(404, guest.get("/post/toggle-one/").statusCode());
            assertEquals(200, guest.get("/post/toggle-other/").statusCode());
            var draft = org.jsoup.Jsoup.parse(writer.get(url).body()).selectFirst(button);
            assertEquals("草稿", draft.text());
            assertEquals(302, writer.post(url, Map.of("quick", draft.val())).statusCode());
            assertEquals(200, guest.get("/post/toggle-one/").statusCode());
            db.update("blog_post", id, Database.map("status", "trash"));
            var restore = org.jsoup.Jsoup.parse(writer.get(url).body()).selectFirst(button);
            assertEquals("恢复为草稿", restore.attr("title"));
            assertEquals(302, writer.post(url, Map.of("quick", restore.val())).statusCode());
            assertEquals("draft", application.getBean(BlogContent.class).post(id).get("status"));
        } finally {
            for (long pk : List.of(id, other)) {
                db.execute("LegacyDatabaseTestMapper.pinboardDeletePostslug", pk);
                db.execute("LegacyDatabaseTestMapper.pinboardDeleteVersion", pk);
                db.execute("LegacyDatabaseTestMapper.pinboardDeleteVisit", pk);
                db.execute("LegacyDatabaseTestMapper.pinboardDeletePost", pk);
            }
        }
    }

    /**
     * 验证历史正文、旧别名跳转与定时可见性。
     *
     * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
     */
    @Test
    void readsLegacyRowsAndPreservesVisibilityAndRedirect() throws Exception {
        var web = new Browser();
        assertTrue(web.get("/post/legacy-post/").body().contains("<h1 id=\"section-1\">历史正文</h1>"));
        var old = web.get("/post/previous-link/");
        assertEquals(301, old.statusCode());
        assertEquals("/post/legacy-post/", old.headers().firstValue("location").orElseThrow());
        assertEquals(404, web.get("/post/draft/").statusCode());
        assertEquals(200, web.get("/post/due/").statusCode());
        assertEquals(404, web.get("/post/future/").statusCode());
        var feed = json.readTree(web.get("/feed.json").body());
        assertTrue(feed.toString().contains("历史文章"));
        assertFalse(feed.toString().contains("草稿文章"));
        assertFalse(feed.toString().contains("未到定时发布时间"));
    }

    /**
     * 验证旧密码可登录且作者只能访问已授权模型。
     *
     * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
     */
    @Test
    void acceptsHistoricalPasswordAndEnforcesModelPermission() throws Exception {
        var guest = new Browser();
        assertEquals(302, guest.get("/admin/blog/post/").statusCode());
        var viewer = new Browser();
        viewer.login("viewer");
        assertEquals(200, viewer.get("/admin/blog/post/").statusCode());
        assertEquals(403, viewer.get("/admin/blog/post/add/").statusCode());
        assertEquals(
                403, viewer.post("/admin/editor/markdown/", Map.of("body", "# 预览")).statusCode());
    }

    /**
     * 验证编辑器接口、公式输出及 CSRF 校验。
     *
     * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
     */
    @Test
    void protectsEditorAndPreservesItsPreviewAndCheckContracts() throws Exception {
        var writer = new Browser();
        writer.login("writer");
        var preview = writer.post("/admin/editor/markdown/", Map.of("body", "# 预览\n\n**正文**"));
        assertEquals(200, preview.statusCode());
        assertEquals(
                "<h1 id=\"section-1\">预览</h1>\n<p><strong>正文</strong></p>\n",
                json.readTree(preview.body()).path("html").asText());
        var math =
                writer.post(
                        "/admin/editor/markdown/",
                        Map.of("body", "行内 $x^2$\n\n$$\n\\frac{a}{b}\n$$"));
        assertEquals(200, math.statusCode());
        var html = json.readTree(math.body()).path("html").asText();
        assertTrue(html.contains("class=\"math inline\""));
        assertTrue(html.contains("class=\"math block\""));
        assertTrue(html.contains("<mfrac>"));
        var check =
                writer.post(
                        "/admin/editor/check/",
                        Map.of("body", "[文档](/post/unknown/)", "excerpt", ""));
        assertEquals(200, check.statusCode());
        assertEquals(
                "找不到这篇文章。请更新地址。",
                json.readTree(check.body()).path("issues").get(1).path("message").asText());
        assertEquals(403, writer.send("/admin/editor/markdown/", Map.of(), "invalid").statusCode());
    }

    /**
     * 验证访客评论经审核后公开。
     *
     * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
     */
    @Test
    void persistsCommentAsPendingUntilModeratorApproves() throws Exception {
        var visitor = new Browser();
        visitor.get("/post/legacy-post/");
        var comment = "历史数据库评论流程";
        var submitted = visitor.post("/post/legacy-post/", Map.of("name", "读者", "body", comment));
        assertEquals(302, submitted.statusCode());
        assertFalse(visitor.get("/post/legacy-post/").body().contains(comment));
        var db = application.getBean(Database.class);
        var row = db.optional("LegacyDatabaseTestMapper.moderationSelectComment", comment);
        assertEquals("pending", row.get("status"));
        var writer = new Browser();
        writer.login("writer");
        var approved =
                writer.post(
                        "/admin/blog/comment/",
                        Map.of(
                                "action",
                                "approve",
                                "_selected_action",
                                row.get("id").toString(),
                                "index",
                                "0"));
        assertEquals(302, approved.statusCode());
        assertTrue(visitor.get("/post/legacy-post/").body().contains(comment));
    }

    /**
     * 验证公开网址仅影响对外链接，覆盖分享、更换域名、撤销、过期和本地表单操作。
     *
     * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
     */
    @Test
    void publishesDriveAndArticleLinksWithoutMovingTheAdmin() throws Exception {
        // 使用独立的浏览器会话分别验证访客、普通工作人员和管理员权限。
        var guest = new Browser();
        var viewer = new Browser();
        var owner = new Browser();
        String page = PublicAddress.PATH;
        String files = "/admin/blog/drivefile/";
        viewer.login("viewer");
        owner.login("writer");
        assertEquals(302, guest.get(page).statusCode());
        assertEquals(403, viewer.get(page).statusCode());
        assertEquals(
                403, viewer.post(page, Map.of("public_url", "https://other.example")).statusCode());
        assertEquals(
                403,
                owner.send(page, Map.of("public_url", "https://other.example"), "invalid")
                        .statusCode());
        assertTrue(owner.get("/admin/blog/site/").body().contains("href=\"" + page + "\""));
        assertTrue(owner.get(files).body().contains("href=\"" + page + "\""));

        // 测试下载使用独立临时目录，避免读取任何真实网盘文件。
        var db = application.getBean(Database.class);
        String body = "文件内容验证";
        Path blob = Files.createDirectories(data.resolve("drive")).resolve("public-address-test");
        Files.writeString(blob, body);
        long id =
                db.insert(
                        "blog_drivefile",
                        Database.map(
                                "name",
                                "资料.txt",
                                "blob",
                                blob.getFileName().toString(),
                                "size",
                                Files.size(blob),
                                "created",
                                Instant.now()));
        var create = Map.of("action", "create_share", "_selected_action", Long.toString(id));
        assertEquals(302, owner.post(files, create).statusCode());
        // 改地址前后的路径必须完全一致，避免旧令牌提前失效。
        var html = org.jsoup.Jsoup.parse(owner.get(files).body());
        String link = html.selectFirst(".field-share_link a").attr("href");
        String path = URI.create(link).getPath();
        assertEquals(base + path, link);
        assertEquals(body, guest.get(path).body());
        assertEquals(302, guest.get(files + id + "/download/").statusCode());
        String domain = "https://share.example.org:9443";
        try {
            // 覆盖本机默认值后继续在原地址提交表单，验证来源检查不受影响。
            assertEquals(
                    page,
                    owner.post(page, Map.of("public_url", domain + "/"))
                            .headers()
                            .firstValue("location")
                            .orElseThrow());
            assertTrue(owner.get(page).body().contains("value=\"" + domain + "\""));
            assertTrue(owner.get(files).body().contains("href=\"" + domain + path + "\""));
            assertTrue(
                    owner.get(files + id + "/change/")
                            .body()
                            .contains("href=\"" + domain + path + "\""));
            assertTrue(
                    guest.get("/post/legacy-post/")
                            .body()
                            .contains(
                                    "rel=\"canonical\" href=\"" + domain + "/post/legacy-post/\""));
            assertTrue(guest.get("/feed.xml").body().contains(domain + "/post/legacy-post/"));
            assertTrue(guest.get("/feed.json").body().contains(domain + "/feed.json"));
            assertTrue(guest.get("/sitemap.xml").body().contains(domain + "/post/legacy-post/"));
            assertTrue(guest.get("/robots.txt").body().contains(domain + "/sitemap.xml"));
            assertEquals(
                    200,
                    owner.post(page, Map.of("public_url", "https://example.org/path"))
                            .statusCode());
            assertEquals(400, owner.post(page, Map.of()).statusCode());
            assertTrue(owner.get(files).body().contains("href=\"" + domain + path + "\""));
            assertEquals(body, guest.get(path).body());
            // 主动更新分享时才轮换令牌，撤销和过期后下载均必须失败。
            assertEquals(302, owner.post(files, create).statusCode());
            assertEquals(404, guest.get(path).statusCode());
            String renewed =
                    URI.create(
                                    org.jsoup.Jsoup.parse(owner.get(files).body())
                                            .selectFirst(".field-share_link a")
                                            .attr("href"))
                            .getPath();
            assertEquals(body, guest.get(renewed).body());
            assertEquals(
                    302,
                    owner.post(
                                    files,
                                    Map.of(
                                            "action",
                                            "revoke_share",
                                            "_selected_action",
                                            Long.toString(id)))
                            .statusCode());
            assertEquals(404, guest.get(renewed).statusCode());
            assertEquals(302, owner.post(files, create).statusCode());
            String expired =
                    URI.create(
                                    org.jsoup.Jsoup.parse(owner.get(files).body())
                                            .selectFirst(".field-share_link a")
                                            .attr("href"))
                            .getPath();
            db.execute("LegacyDatabaseTestMapper.publicUrlUpdateDrivefile", Instant.EPOCH, id);
            assertEquals(404, guest.get(expired).statusCode());
            assertTrue(owner.get(files).body().contains("已过期"));
        } finally {
            // 测试结束恢复默认根地址，其他历史站点测试不依赖执行顺序。
            assertEquals(302, owner.post(page, Map.of("public_url", "")).statusCode());
        }
        assertTrue(guest.get("/robots.txt").body().contains(base + "/sitemap.xml"));
    }

    /** 公网地址必须是站点根地址，可使用 IP 和自定义端口。 */
    @Test
    void validatesPublicWebsiteRoot() {
        assertEquals(
                "http://192.0.2.1:52860", PublicAddress.normalize(" http://192.0.2.1:52860/ "));
        assertEquals(
                "https://blog.example.org", PublicAddress.normalize("HTTPS://BLOG.EXAMPLE.ORG/"));
        for (String invalid :
                List.of(
                        "file:///C:/",
                        "ftp://host",
                        "https://name@host",
                        "//host",
                        "https://host:0",
                        "https://host:65536",
                        "https://host:",
                        "http://127.0.0.1:8198",
                        "http://localhost",
                        "https://host/a",
                        "https://host/?q=x",
                        "https://host/#a")) {
            assertThrows(
                    IllegalArgumentException.class,
                    () -> PublicAddress.normalize(invalid),
                    invalid);
        }
    }

    /**
     * 验证首页工具保存、排序、搜索和权限。
     *
     * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
     */
    @Test
    void managesHomeLinksAndControlsPublicWebSearch() throws Exception {
        var visitor = new Browser();
        assertEquals(302, visitor.get(HomeTools.SETTINGS_PATH).statusCode());
        var viewer = new Browser();
        viewer.login("viewer");
        assertEquals(403, viewer.get(HomeTools.SETTINGS_PATH).statusCode());
        assertEquals(
                403,
                viewer.post(HomeTools.SETTINGS_PATH, Map.of("search_mode", "off")).statusCode());

        var writer = new Browser();
        writer.login("writer");
        assertTrue(
                writer.get("/admin/blog/site/")
                        .body()
                        .contains("href=\"" + HomeTools.SETTINGS_PATH + "\""));
        assertEquals(200, writer.get(HomeTools.SETTINGS_PATH).statusCode());
        var first =
                "search_mode=both&default_engine=google"
                        + "&link_label=First&link_url=https%3A%2F%2Fexample.org%2Fone"
                        + "&link_label=Second&link_url=http%3A%2F%2F192.168.1.20%3A8080%2Ftwo";
        assertEquals(302, writer.postForm(HomeTools.SETTINGS_PATH, first).statusCode());
        var home = visitor.get("/").body();
        int projects = home.indexOf("id=\"home-projects-title\"");
        int systems = home.indexOf("id=\"home-systems-title\"");
        assertTrue(projects >= 0 && systems > projects);
        assertTrue(
                home.indexOf("href=\"https://example.org/one\"", systems)
                        < home.indexOf("href=\"http://192.168.1.20:8080/two\"", systems));
        assertEquals(
                "https://www.google.com/search?q=Java+%26+Vue",
                visitor.get("/web-search/?q=Java%20%26%20Vue")
                        .headers()
                        .firstValue("location")
                        .orElseThrow());
        assertEquals(
                "https://www.baidu.com/s?wd=%E4%B8%AD%E6%96%87",
                visitor.get("/web-search/?q=%E4%B8%AD%E6%96%87&engine=baidu")
                        .headers()
                        .firstValue("location")
                        .orElseThrow());
        assertEquals(
                200,
                writer.post(
                                HomeTools.SETTINGS_PATH,
                                Map.of(
                                        "search_mode",
                                        "off",
                                        "default_engine",
                                        "baidu",
                                        "link_label",
                                        "Bad",
                                        "link_url",
                                        "javascript:alert(1)"))
                        .statusCode());
        assertTrue(visitor.get("/").body().contains("href=\"https://example.org/one\""));

        assertEquals(
                302,
                writer.post(
                                HomeTools.SETTINGS_PATH,
                                Map.of(
                                        "search_mode",
                                        "baidu",
                                        "default_engine",
                                        "google",
                                        "link_label",
                                        "Second",
                                        "link_url",
                                        "http://192.168.1.20:8080/two"))
                        .statusCode());
        assertFalse(visitor.get("/").body().contains("href=\"https://example.org/one\""));
        assertEquals(
                "https://www.baidu.com/s?wd=Java",
                visitor.get("/web-search/?q=Java&engine=google")
                        .headers()
                        .firstValue("location")
                        .orElseThrow());
        assertEquals(
                302,
                writer.post(
                                HomeTools.SETTINGS_PATH,
                                Map.of("search_mode", "off", "default_engine", "baidu"))
                        .statusCode());
        assertFalse(visitor.get("/").body().contains("id=\"web-search-query\""));
        assertEquals(
                "/",
                visitor.get("/web-search/?q=Java").headers().firstValue("location").orElseThrow());

        // 登录专用 URL 不能出现在访客 HTML 或水合模型中。
        assertEquals(
                302,
                writer.post(
                                HomeTools.SETTINGS_PATH,
                                Map.of(
                                        "search_mode",
                                        "all",
                                        "default_engine",
                                        "bing",
                                        "link_label",
                                        "内部入口",
                                        "link_url",
                                        "https://example.org/private",
                                        "link_members",
                                        "1"))
                        .statusCode());
        assertFalse(visitor.get("/").body().contains("example.org/private"));
        assertFalse(writer.get("/?mode=guest").body().contains("example.org/private"));
        assertTrue(writer.get("/").body().contains("example.org/private"));
        assertEquals(
                "https://www.bing.com/search?q=Java",
                visitor.get("/web-search/?q=Java").headers().firstValue("location").orElseThrow());
        assertEquals(
                "https://github.com/search?q=Java",
                visitor.get("/web-search/?q=Java&engine=github")
                        .headers()
                        .firstValue("location")
                        .orElseThrow());
    }

    /**
     * 取消收藏后，旧设备重发的早期操作不能覆盖当前记录，知识图谱仍识别正文链接。
     *
     * @throws Exception 测试站点请求或解析阅读记录失败时
     */
    @Test
    void preservesReaderChangesAndBuildsPublicReferences() throws Exception {
        var writer = new Browser();
        writer.login("writer");
        var viewer = new Browser();
        viewer.login("viewer");
        String endpoint = "/admin/reader-progress/";
        String newer = "{\"path\":\"/post/legacy-post/\",\"savedAt\":0}";
        String earlier = "{\"path\":\"/post/legacy-post/\",\"savedAt\":100}";
        assertEquals(204, writer.post(endpoint,
                Map.of("item", "star:1", "changed", "200", "payload", newer)).statusCode());
        assertEquals(204, writer.post(endpoint,
                Map.of("item", "star:1", "changed", "100", "payload", earlier)).statusCode());
        var state = application.getBean(ReaderSync.class).records(1);
        assertTrue(state.stream().anyMatch(row -> earlier.equals(row.get("payload"))));
        assertTrue(writer.get("/reading-list/").body().contains("star:1"));
        assertFalse(viewer.get("/reading-list/").body().contains("star:1"));
        var graph = viewer.get("/map/").body();
        assertTrue(graph.contains("\"3\":[1]"));
        assertFalse(graph.contains("草稿文章"));
        assertTrue(viewer.get("/post/legacy-post/").body().contains("<strong>引用本文</strong>"));
    }

    /**
     * 验证手动别名可选、同名文章与历史地址不冲突，并检查旧书签跳转。
     *
     * @throws Exception 新建、修改或查询临时文章失败时
     */
    @Test
    void savesOptionalPostAddressesAndReferences() throws Exception {
        var writer = new Browser();
        writer.login("writer");
        var db = application.getBean(Database.class);
        var add = "/admin/blog/post/add/";
        var form = org.jsoup.Jsoup.parse(writer.get(add).body());
        assertNotNull(form.selectFirst("input[name=slug]:not([required])"));
        var suggestions = json.readTree(writer.get("/admin/editor/references/?q=legacy").body());
        assertTrue(suggestions.isArray());
        var published = json.readTree(writer.get("/admin/editor/references/").body());
        var urls = new HashSet<String>();
        published.forEach(item -> urls.add(item.path("url").asText()));
        assertTrue(urls.contains("/post/legacy-post/"));
        assertFalse(urls.contains("/post/draft/"));
        assertFalse(urls.contains("/post/future/"));
        assertFalse(writer.get("/admin/editor/references/?current=1").body().contains("/post/legacy-post/"));
        var fields = new HashMap<>(Map.of("title", "Previous Link", "body", "只写正文",
                "status", "published", "kind", "article"));
        var ids = new ArrayList<Long>();
        try {
            for (String title : List.of("Previous Link", "同名记录", "同名记录", "🌲！")) {
                fields.put("title", title);
                assertEquals(302, writer.post(add, fields).statusCode());
                var article = db.optional("LegacyDatabaseTestMapper.postAddressSelectPost", title);
                ids.add(Database.number(article.get("id")));
                assertFalse(article.get("slug").toString().isBlank());
                assertEquals(200, writer.get("/post/" + BlogContent.path(article.get("slug")) + "/").statusCode());
            }
            var first = db.optional("LegacyDatabaseTestMapper.postAddressSelectPost2", ids.getFirst()).get("slug");
            assertNotEquals("previous-link", first);
            var change = "/admin/blog/post/" + ids.getFirst() + "/change/";
            fields.put("title", "修改标题");
            fields.put("slug", "  ");
            fields.put("body", "[阅读另一篇](/post/legacy-post/)");
            assertEquals(302, writer.post(change, fields).statusCode());
            String oldPath = "/post/" + first + "/";
            assertTrue(writer.get(oldPath).body().contains("阅读另一篇"));
            var history = org.jsoup.Jsoup.parse(writer.get(change.replace("/change/", "/history/")).body());
            assertTrue(history.select("#change-history tbody").text().contains("修改"));
            int versionCount = db.rows("LegacyDatabaseTestMapper.postAddressSelectVersion", ids.getFirst()).size();
            assertEquals(302, writer.post(change, fields).statusCode());
            assertEquals(versionCount, db.rows("LegacyDatabaseTestMapper.postAddressSelectVersion",
                    ids.getFirst()).size());
            assertEquals(302, writer.post("/admin/blog/post/", Map.of("action","pin",
                    "_selected_action", ids.getFirst().toString())).statusCode());
            assertEquals(versionCount + 1, db.rows("LegacyDatabaseTestMapper.postAddressSelectVersion",
                    ids.getFirst()).size());
            fields.put("slug", "legacy-post");
            assertTrue(writer.post(change, fields).body().contains("此链接已被另一篇文章使用"));
            fields.put("slug", "renamed-optional-article");
            assertEquals(302, writer.post(change, fields).statusCode());
            assertEquals("/post/renamed-optional-article/",
                    writer.get(oldPath).headers().firstValue("location").orElseThrow());
        } finally {
            for (long id : ids) {
                db.execute("LegacyDatabaseTestMapper.postAddressDeleteVersion", id);
                db.execute("LegacyDatabaseTestMapper.postAddressDeletePostslug", id);
                db.execute("LegacyDatabaseTestMapper.postAddressDeletePost", id);
            }
        }
    }

    /**
     * 检查工作台入口、日期与统计筛选的组合行为，以及退出跨页依赖后的模板范围。
     *
     * @throws Exception 发送测试请求失败时
     */
    @Test
    void keepsStudioFiltersAndTemplatesScoped() throws Exception {
        var writer = new Browser();
        writer.login("writer");
        var home = org.jsoup.Jsoup.parse(writer.get("/").body());
        assertNull(home.getElementById("view-templates"));
        assertFalse(home.getElementById("view-data").data().contains("# 历史正文"));
        var list = org.jsoup.Jsoup.parse(
                writer.get("/admin/blog/post/?q=历史文章&_facets=True&kind__exact=article").body());
        assertEquals(1, list.select("#result_list tbody tr").size());
        assertTrue(list.select("[data-filter-title=发布状态] a[href*=live]").text().contains("1"));
        for (var link : list.select(".toplinks a")) {
            assertTrue(link.attr("href").contains("kind__exact=article"));
            assertTrue(link.attr("href").contains("q="));
        }
        assertNull(list.getElementById("view-templates"));
        assertEquals(200, writer.get("/admin/blog/post/?p=2147483647").statusCode());
        var pending = org.jsoup.Jsoup.parse(writer.get("/admin/blog/post/4/change/").body());
        assertNull(pending.selectFirst("a[href=/post/future/]"));
        var dashboard = org.jsoup.Jsoup.parse(writer.get("/admin/").body());
        assertNull(dashboard.selectFirst("a[href=/admin/blog/site/add/]"));
        var changed = org.jsoup.Jsoup.parse(writer.get("/admin/password_change/done/").body());
        assertEquals("/admin/", changed.selectFirst("#content a").attr("href"));
        var logout = org.jsoup.Jsoup.parse(writer.post("/admin/logout/", Map.of()).body());
        assertEquals("/admin/login/", logout.selectFirst("#content a").attr("href"));
    }

    /**
     * 通过同源网关上传电子书并验证阅读正文、权限、替换失败回滚、旧版失效和进度隔离。
     *
     * @throws Exception 上传文件或读取测试站点失败
     */
    @Test
    void uploadsBooksWithoutCreatingPosts() throws Exception {
        var db = application.getBean(Database.class);
        var writer = new Browser();
        var viewer = new Browser();
        var guest = new Browser();
        writer.login("writer");
        viewer.login("viewer");
        String upload = "/admin/library/upload/";
        String source = "第一章 山路\n山路弯弯。\n第二章 秋日\n溪流清浅。";
        assertEquals(403, viewer.upload(upload, "hill.txt", source, Map.of()).statusCode());
        assertEquals(302, writer.upload(upload, "hill.txt", source, Map.of()).statusCode());
        var row = db.optional("CatalogPagesMapper.librarySelectLibrarybook", "hill");
        assertNotNull(row);
        long id = Database.number(row.get("id"));
        var book = "/admin/blog/librarybook/" + id + "/";
        String revision = Database.string(row.get("revision"));
        String chapter = "/library/files/" + revision + "/chapter/2/";
        try {
            assertEquals("txt", row.get("format"));
            assertEquals(2L, row.get("pages"));
            assertTrue(guest.get("/library/").body().contains("/library/hill/read/"));
            assertTrue(guest.get("/library/hill/").body().contains("开始阅读"));
            assertTrue(guest.get("/search/?type=book&q=hill").body().contains("/library/hill/read/"));
            assertFalse(guest.get("/articles/").body().contains("hill.txt"));
            assertEquals(200, guest.get("/library/hill/read/").statusCode());
            assertTrue(json.readTree(guest.get(chapter).body()).get("body").asText().contains("溪流清浅"));
            assertEquals(404, guest.get("/library/files/" + revision + "/source/").statusCode());
            assertEquals(404, guest.get("/library/files/" + revision + "/chapter/3/").statusCode());
            assertEquals(302, guest.get(book + "original/").statusCode());
            assertEquals(403, viewer.get(book + "original/").statusCode());
            assertEquals(source, writer.get(book + "original/").body());
            String progress = "/account/ebook-progress/";
            var values = Map.of("owner", "1", "chapter", "2", "fraction", "1234", "revision", revision,
                    "changed", String.valueOf(System.currentTimeMillis()));
            assertEquals(403, viewer.post(progress, values).statusCode());
            assertEquals(204, writer.post(progress, values).statusCode());
            var state = json.readTree(writer.get("/api/library/hill/read/").body()).path("book_progress");
            assertEquals(2, state.path("chapter").asInt());
            assertTrue(json.readTree(guest.get("/api/library/hill/read/").body()).path("book_progress").isNull());
            var edit = book + "change/";
            Map<String, String> fields = Map.of("ebook_revision", revision, "title", "山中", "slug", "hill");
            assertEquals(200, writer.upload(edit, "bad.pdf", "invalid", fields).statusCode());
            assertEquals(source, writer.get(book + "original/").body());
            assertEquals(302, writer.upload(edit, "new.txt", "换书成功", fields).statusCode());
            assertEquals(404, guest.get(chapter).statusCode());
            assertNull(db.optional("EbookMapper.progress", 1, revision));
            assertEquals(200, writer.upload(edit, "old.txt", "过期表单", fields).statusCode());
            assertEquals("换书成功", writer.get(book + "original/").body());
        } finally {
            assertEquals(302, writer.post(book + "delete/", Map.of("post", "yes")).statusCode());
            assertNull(db.optional("EbookMapper.info", id));
        }
    }

    /**
     * 旧配置升级可重复执行，只清理已停用的导航、模块与进度。
     */
    @Test
    void retiresOldRouteWithoutChangingReadingOrCustomLinks() {
        var db = application.getBean(Database.class);
        var nav = db.optional("LegacyDatabaseTestMapper.retireRouteSelectSite").get("navigation");
        var old = db.optional("LegacyDatabaseTestMapper.retireRouteSelectHomeProfile");
        try {
            db.execute("LegacyDatabaseTestMapper.retireRouteUpdateSite",
                    "[{\"url\":\"/learning/\"},{\"url\":\"/knowledge/\"},{\"url\":\"https://example.com/learning/\"}]");
            db.execute("LegacyDatabaseTestMapper.retireRouteDeleteHomeProfile");
            db.execute("LegacyDatabaseTestMapper.retireRouteInsertHomeProfile",
                    "{\"modules\":[\"resume\",\"learning\",\"notes\"],\"series\":[]}");
            db.execute("LegacyDatabaseTestMapper.retireRouteInsertReaderProgress",
                    "lesson:legacy-record");
            db.execute("LegacyDatabaseTestMapper.retireRouteInsertReaderProgress",
                    "series:preserved");
            DatabaseSetup.retireLearningRoute(db);
            DatabaseSetup.retireLearningRoute(db);
            var links = application.getBean(BlogContent.class).site().get("navigation");
            assertEquals(List.of(Map.of("url","/knowledge/"), Map.of("url","https://example.com/learning/")), links);
            assertEquals(List.of("resume","notes"),
                    db.jsonMap(db.optional("LegacyDatabaseTestMapper.retireRouteSelectHomeProfile2")
                            .get("profile")).get("modules"));
            assertNull(db.optional("LegacyDatabaseTestMapper.retireRouteSelectReaderProgress"));
            assertNotNull(db.optional("LegacyDatabaseTestMapper.retireRouteSelectReaderProgress2"));
        } finally {
            db.execute("LegacyDatabaseTestMapper.retireRouteDeleteReaderProgress");
            db.execute("LegacyDatabaseTestMapper.retireRouteUpdateSite", nav);
            db.execute("LegacyDatabaseTestMapper.retireRouteDeleteHomeProfile");
            if (old != null) {
                db.insert("blog_home_profile", old);
            }
        }
    }

    /**
     * 旧类型的内置和自写文章均迁移为普通文章，不改主键、历史关联和发布状态。
     *
     * @throws Exception 请求从旧栏目移除后的地址时发生错误
     */
    @Test
    void convertsAllCatalogEntriesInPlace() throws Exception {
        var db = application.getBean(Database.class);
        var content = application.getBean(BlogContent.class);
        var editing = application.getBean(PostEditing.class);
        long category = db.insert("blog_category", Database.map("name", "学习路线与速查", "slug", "java-00-roadmap"));
        long old = disposablePost("java-ref-roadmap");
        long other = disposablePost("same-topic");
        try {
            for (long id : List.of(old, other)) {
                db.update("blog_post", id, Database.map("category_id", category, "kind", "reference",
                        "title", "Java 全栈实战路线：从零做出学习卡片",
                        "body", "[原文](/post/legacy-post/) 和 [文档](https://example.org)"));
                editing.snapshot(id);
            }
            db.update("blog_post", other, Database.map("status", "draft"));
            var updated = content.post(old).get("updated");
            DatabaseSetup.upgrade(db);
            for (var id : List.of(old, other)) {
                var post = content.post(id);
                assertEquals("article", post.get("kind"));
                assertEquals("原文 和 文档", post.get("body"));
                assertEquals(category, post.get("category_id"));
                assertNotNull(db.optional("LegacyDatabaseTestMapper.catalogUpgradeSelectPostslug", id));
                var snapshot = db.jsonMap(db.optional("PostEditingMapper.snapshotSelectVersion", id).get("snapshot"));
                assertEquals("article", snapshot.get("kind"));
                assertEquals("原文 和 文档", snapshot.get("body"));
            }
            assertEquals(updated, content.post(old).get("updated"));
            assertEquals("published", content.post(old).get("status"));
            assertEquals("draft", content.post(other).get("status"));
            String manual = "[以后自己添加](https://example.org)";
            db.update("blog_post", other, Database.map("body", manual));
            DatabaseSetup.upgrade(db);
            assertEquals(manual, content.post(other).get("body"));
            var visitor = new Browser();
            assertEquals(404, visitor.get("/knowledge/").statusCode());
            assertFalse(visitor.get("/sitemap.xml").body().contains("/knowledge/"));
            assertFalse(visitor.get("/search/").body().contains("知识库"));
            assertTrue(visitor.get("/articles/").body().contains("/post/java-ref-roadmap/"));
            assertEquals(200, visitor.get("/post/java-ref-roadmap/").statusCode());
            assertEquals(404, visitor.get("/post/same-topic/").statusCode());
        } finally {
            for (long id : List.of(old, other)) {
                db.execute("LegacyDatabaseTestMapper.catalogUpgradeDeleteVersion", id);
                db.execute("LegacyDatabaseTestMapper.catalogUpgradeDeletePostslug", id);
                db.execute("LegacyDatabaseTestMapper.pinboardDeleteVisit", id);
                db.execute("LegacyDatabaseTestMapper.catalogUpgradeDeletePost", id);
            }
            db.execute("LegacyDatabaseTestMapper.catalogUpgradeDeleteCategory", category);
        }
    }

    /**
     * 持有独立 Cookie 的测试浏览器，便于在同一场景中区分访客、作者和管理员。
     *
     * <p>创建日期 2026-12-09。
     *
     * @author Codex
     * @since 1.0.0
     */
    private static class Browser {
        /** 新建一套独立的 Cookie 容器与 HTTP 客户端，避免不同身份共享登录状态。 */
        private Browser() {}

        /** 为测试请求维护的站点 Cookie 容器。 */
        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);

        /** 各模拟浏览器独立持有的 HTTP 客户端，保留原始跳转响应。 */
        private final HttpClient client =
                HttpClient.newBuilder()
                        .cookieHandler(cookies)
                        .followRedirects(HttpClient.Redirect.NEVER)
                        .build();

        /**
         * 发起不自动跟随跳转的测试请求。
         *
         * @param path 相对临时站点根地址的请求路径
         * @return 测试服务器的初始响应，保留重定向状态和响应头
         * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
         */
        HttpResponse<String> get(String path) throws Exception {
            return client.send(
                    HttpRequest.newBuilder(base.resolve(path)).GET().build(),
                    HttpResponse.BodyHandlers.ofString());
        }

        /**
         * 使用浏览器表单的 multipart 格式提交文本样书。
         *
         * @param path 书目表单路径
         * @param name 电子书原名
         * @param text 测试内容
         * @param fields 需同时发送的表单字段
         * @return 表单的原始响应
         * @throws Exception 测试网络或文件读取失败
         */
        HttpResponse<String> upload(String path, String name, String text, Map<String, String> fields)
                throws Exception {
            String boundary = "book-" + UUID.randomUUID();
            var data = new StringBuilder();
            var params = new LinkedHashMap<>(fields);
            params.put("csrfmiddlewaretoken", cookies.getCookieStore().getCookies().stream()
                    .filter(c -> c.getName().equals("csrftoken")).findFirst().orElseThrow().getValue());
            params.forEach((key, value) -> data.append("--").append(boundary)
                    .append("\r\nContent-Disposition: form-data; name=\"").append(key)
                    .append("\"\r\n\r\n").append(value).append("\r\n"));
            data.append("--").append(boundary)
                    .append("\r\nContent-Disposition: form-data; name=\"file\"; filename=\"").append(name)
                    .append("\"\r\nContent-Type: application/octet-stream\r\n\r\n")
                    .append(text).append("\r\n--").append(boundary).append("--\r\n");
            return client.send(HttpRequest.newBuilder(base.resolve(path))
                    .header("Origin", base.toString())
                    .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                    .POST(HttpRequest.BodyPublishers.ofString(data.toString())).build(),
                    HttpResponse.BodyHandlers.ofString());
        }

        /**
         * 使用当前会话 CSRF 值提交键值表单。
         *
         * @param path 接收表单的站内路径
         * @param values 需要编码的表单键值
         * @return 当前测试浏览器提交表单后收到的原始响应
         * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
         */
        HttpResponse<String> post(String path, Map<String, String> values) throws Exception {
            String csrf =
                    cookies.getCookieStore().getCookies().stream()
                            .filter(c -> c.getName().equals("csrftoken"))
                            .findFirst()
                            .orElseThrow()
                            .getValue();
            return send(path, values, csrf);
        }

        /**
         * 用指定 CSRF 值发送测试表单。
         *
         * @param path 目标表单路径
         * @param values 需要进行 URL 编码的字段
         * @param csrf 本次模拟表单提交所用的 CSRF 校验值
         * @return 带指定校验值提交后收到的响应
         * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
         */
        HttpResponse<String> send(String path, Map<String, String> values, String csrf)
                throws Exception {
            var form = new StringJoiner("&");
            values.forEach(
                    (name, value) ->
                            form.add(
                                    URLEncoder.encode(name, StandardCharsets.UTF_8)
                                            + "="
                                            + URLEncoder.encode(value, StandardCharsets.UTF_8)));
            return sendForm(path, form.toString(), csrf);
        }

        /**
         * 提交含重复字段的表单以覆盖首页按钮设置。
         *
         * @param path 接收可重复表单字段的站内路径
         * @param form 保留相同字段名的 URL 编码表单
         * @return 后台处理重复字段后返回的原始响应
         * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
         */
        HttpResponse<String> postForm(String path, String form) throws Exception {
            String csrf =
                    cookies.getCookieStore().getCookies().stream()
                            .filter(c -> c.getName().equals("csrftoken"))
                            .findFirst()
                            .orElseThrow()
                            .getValue();
            return sendForm(path, form, csrf);
        }

        /**
         * 发送 URL 编码的表单并读取响应。
         *
         * @param path 接收提交的站内路径
         * @param form 已经编码的表单正文
         * @param csrf 本次模拟表单提交所用的 CSRF 校验值
         * @return 测试服务器返回的状态、响应头和正文
         * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
         */
        private HttpResponse<String> sendForm(String path, String form, String csrf)
                throws Exception {
            var request =
                    HttpRequest.newBuilder(base.resolve(path))
                            .header("Content-Type", "application/x-www-form-urlencoded")
                            .header("Origin", base.toString())
                            .header("X-CSRFToken", csrf)
                            .POST(HttpRequest.BodyPublishers.ofString(form))
                            .build();
            return client.send(request, HttpResponse.BodyHandlers.ofString());
        }

        /**
         * 以历史格式的账号凭据建立测试会话。
         *
         * @param name 测试数据中预置的账号名称
         * @throws Exception 测试站点请求、临时文件读写或响应解析失败时
         */
        void login(String name) throws Exception {
            get("/admin/login/");
            var response =
                    post(
                            "/admin/login/",
                            Map.of(
                                    "username",
                                    name,
                                    "password",
                                    "fixturePassword42",
                                    "next",
                                    "/admin/"));
            assertEquals(302, response.statusCode());
            assertEquals("/admin/", response.headers().firstValue("location").orElseThrow());
        }
    }
}
