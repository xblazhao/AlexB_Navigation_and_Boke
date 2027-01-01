package cn.alexb.blog.web;

import cn.alexb.blog.support.PostgresFixture;
import cn.alexb.blog.support.FrontendFixture;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import cn.alexb.blog.BlogApplication;
import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.manager.AccountMail;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.NewsletterDelivery;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;

import org.jsoup.Jsoup;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;

import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.net.CookieManager;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.StringJoiner;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;

import javax.imageio.ImageIO;

/**
 * 使用临时站点、独立浏览器会话和回环邮件中转执行自助账户流程。
 *
 * <p>邮件请求由本地中转接收，账号和会话写入测试临时库。新增流程时，可沿用现有 HTTP 辅助方法核对页面和实际状态变化。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
class AccountCenterTest {
    /** 隔离所有初始化、升级和写入的测试服务。 */
    private static PostgresFixture postgres;

    /** 新建于隔离环境的 PostgreSQL 数据目录。 */
    @TempDir static Path data;

    /** 测试使用的最初密码。 */
    private static final String INITIAL_PASSWORD = "ReaderStart294";

    /** 邮件只保存在测试进程的本地队列。 */
    private static final ArrayBlockingQueue<JsonNode> MAIL = new ArrayBlockingQueue<>(10);

    /** 解析邮件中转体。 */
    private static final ObjectMapper JSON = new ObjectMapper();

    /** 模拟邮件中转，避免实际外发邮件。 */
    private static HttpServer relay;

    /** 接收测试 HTTP 请求的 Spring 容器。 */
    private static ServletWebServerApplicationContext application;

    /** 实际绑定的测试站点地址。 */
    private static URI base;

    /** 与本次应用实例配对的页面入口。 */
    private static FrontendFixture frontend;

    /** 创建账号流程用例。 */
    AccountCenterTest() {}

    /**
     * 在回环地址启动仅本用例使用的站点和模拟邮件中转。
     *
     * @throws Exception 创建回环服务或隔离数据库失败时
     */
    @BeforeAll
    static void start() throws Exception {
        postgres = new PostgresFixture(data);
        relay = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        relay.createContext(
                "/mail",
                exchange -> {
                    try (exchange) {
                        int status = 403;
                        if ("POST".equals(exchange.getRequestMethod())
                                && "Bearer local-test-token"
                                        .equals(
                                                exchange.getRequestHeaders()
                                                        .getFirst("Authorization"))) {
                            var message =
                                    (com.fasterxml.jackson.databind.node.ObjectNode)
                                            JSON.readTree(exchange.getRequestBody());
                            message.put(
                                    "idempotencyKey",
                                    exchange.getRequestHeaders().getFirst("Idempotency-Key"));
                            status = MAIL.offer(message) ? 202 : 503;
                        }
                        exchange.sendResponseHeaders(status, -1);
                    }
                });
        relay.start();
        application =
                (ServletWebServerApplicationContext)
                        SpringApplication.run(BlogApplication.class, java.util.stream.Stream.concat(
                                java.util.Arrays.stream(postgres.options()),
                                java.util.stream.Stream.of(
                                "--blog.command=init_db",
                                "--server.port=0",
                                "--server.address=127.0.0.1",
                                "--blog.data=" + data,
                                "--blog.config=" + data.resolve("empty.env"),
                                "--MONGO_ENABLED=0",
                                "--BLOG_REGISTRATION=open",
                                "--BLOG_ACCOUNT_PUBLIC_URL=https://blog.example.test",
                                "--SITE_URL=https://public.example.test",
                                "--BLOG_ACCOUNT_MAIL_RELAY_URL=http://127.0.0.1:"
                                        + relay.getAddress().getPort()
                                        + "/mail",
                                "--BLOG_ACCOUNT_MAIL_RELAY_TOKEN=local-test-token",
                                "--spring.main.banner-mode=off")).toArray(String[]::new));
        frontend = new FrontendFixture(application.getWebServer().getPort());
        base = frontend.origin();
    }

    /** 关闭临时站点和邮件中转。 */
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
        if (relay != null) {
            relay.stop(0);
        }
    }

    /**
     * 验证同账号设备撤销和密码轮换，检查邮箱令牌、头像以及最终注销。
     *
     * @throws Exception 回环 HTTP 请求、响应解析或测试图片编码失败时
     */
    @Test
    void readersCanVerifyRecoverAndCloseTheirAccount() throws Exception {
        var primary = new Browser("Primary device");
        var secondary = new Browser("Secondary device");
        var other = new Browser("Another account");
        var guest = new Browser("Visitor");
        primary.register("reader_demo");
        other.register("reader_other");
        secondary.login("reader_demo", INITIAL_PASSWORD);
        // 模拟设备在第 29 天重新访问，验证设备有效期和浏览器续期时间。
        application.getBean(Database.class).execute(
                "AccountCenterTestMapper.recoveryUpdateLoginDevice",
                Instant.now().minus(29, java.time.temporal.ChronoUnit.DAYS), "Secondary device");
        var renewed = secondary.get("/account/center/");
        assertEquals(200, renewed.statusCode());
        assertTrue(renewed.headers().allValues("Set-Cookie").stream()
                .anyMatch(value -> value.startsWith("sessionid=")
                        && value.contains("Max-Age=2592000") && value.contains("HttpOnly")));
        assertEquals(200, guest.get("/account/recovery/").statusCode());
        assertEquals(
                401,
                guest.form(
                                "/account/center/profile/",
                                Map.of("email", "", "bio", "", "displayName", "访客"))
                        .statusCode());

        var devices = Jsoup.parse(primary.get("/account/center/").body());
        var targetForm =
                devices.select(".account-devices li").stream()
                        .filter(row -> row.text().contains("Secondary device"))
                        .findFirst()
                        .orElseThrow();
        String device = targetForm.select("input[name=device]").val();
        assertEquals(
                404,
                other.form("/account/center/devices/revoke/", Map.of("device", device))
                        .statusCode());
        assertTrue(secondary.get("/account/center/").body().contains("Secondary device"));
        assertEquals(
                302,
                primary.form("/account/center/devices/revoke/", Map.of("device", device))
                        .statusCode());
        assertTrue(secondary.get("/account/center/").body().contains("登录后即可"));

        String email = "reader@example.test";
        var profile =
                Map.of(
                        "email",
                        email,
                        "displayName",
                        "测试读者",
                        "bio",
                        "隔离环境",
                        "password",
                        INITIAL_PASSWORD);
        assertEquals(302, primary.form("/account/center/profile/", profile).statusCode());
        assertTrue(primary.get("/account/center/").body().contains("测试读者"));
        assertEquals(302, primary.avatar().statusCode());
        byte[] avatar = primary.image("/account/center/avatar/");
        try (var stream = new ByteArrayInputStream(avatar)) {
            var decoded = ImageIO.read(stream);
            assertEquals(256, decoded.getWidth());
            assertEquals(256, decoded.getHeight());
        }
        assertEquals(404, other.get("/account/center/avatar/").statusCode());

        assertEquals(302, primary.form("/account/center/email/", Map.of()).statusCode());
        URI verification = sentLink(email, "verify");
        String verifyPath = verification.getRawPath() + "?" + verification.getRawQuery();
        String verifyToken = verification.getRawQuery().substring("token=".length());
        assertEquals(401, other.get(verifyPath).statusCode());
        assertEquals(
                400,
                other.form(verification.getRawPath(), Map.of("token", verifyToken)).statusCode());
        assertEquals(200, primary.get(verifyPath).statusCode());
        assertEquals(
                200,
                primary.form(verification.getRawPath(), Map.of("token", verifyToken)).statusCode());
        assertTrue(primary.get("/account/center/").body().contains("当前邮箱已验证"));
        assertEquals(400, primary.get(verifyPath).statusCode());

        secondary.login("reader_demo", INITIAL_PASSWORD);
        String changedPassword = "ReaderChange561";
        assertEquals(
                302,
                primary.form(
                                "/account/center/password/",
                                Map.of(
                                        "previous",
                                        INITIAL_PASSWORD,
                                        "password",
                                        changedPassword,
                                        "confirmation",
                                        changedPassword))
                        .statusCode());
        assertTrue(primary.get("/account/center/").body().contains("密码已更新"));
        assertTrue(secondary.get("/account/center/").body().contains("登录后即可"));
        secondary.login("reader_demo", changedPassword);
        assertEquals(200, guest.form("/account/recovery/", Map.of("email", email)).statusCode());
        URI reset = sentLink(email, "reset");
        String resetPath = reset.getRawPath() + "?" + reset.getRawQuery();
        assertEquals(200, guest.get(resetPath).statusCode());
        String resetPassword = "ReaderReset672";
        assertEquals(
                200,
                guest.form(
                                reset.getRawPath(),
                                Map.of(
                                        "token",
                                        reset.getRawQuery().substring("token=".length()),
                                        "password",
                                        resetPassword,
                                        "confirmation",
                                        resetPassword))
                        .statusCode());
        assertEquals(400, guest.get(resetPath).statusCode());
        assertTrue(secondary.get("/account/center/").body().contains("登录后即可"));
        assertTrue(primary.get("/account/center/").body().contains("登录后即可"));
        primary.login("reader_demo", resetPassword);
        var database = application.getBean(Database.class);
        long taskOwner = JSON.readTree(primary.get("/account/tasks/").body()).path("owner").asLong();
        assertTrue(taskOwner > 0);
        assertEquals(1, database.execute("HomeAccountsMapper.insertPersonalTasks", taskOwner, "[]"));

        assertEquals(
                400,
                primary.form(
                                "/account/center/close/",
                                Map.of("confirmation", "reader_demo", "password", changedPassword))
                        .statusCode());
        assertNotNull(database.optional("HomeAccountsMapper.personalTasks", taskOwner));
        assertEquals(
                302,
                primary.form(
                                "/account/center/close/",
                                Map.of("confirmation", "reader_demo", "password", resetPassword))
                        .statusCode());
        assertNull(database.optional("HomeAccountsMapper.personalTasks", taskOwner));
        assertTrue(primary.get("/account/center/").body().contains("登录后即可"));
        assertEquals(404, primary.get("/account/center/avatar/").statusCode());
    }

    /**
     * 读取模拟发送的邮件，校对收件账号与链接用途。
     *
     * @param recipient 预期的测试邮箱
     * @param action 链接用途
     * @return 收到的邮件地址
     * @throws InterruptedException 等待测试邮件时中断
     */
    private static URI sentLink(String recipient, String action) throws InterruptedException {
        var mail = MAIL.poll(10, TimeUnit.SECONDS);
        assertNotNull(mail);
        assertEquals(recipient, mail.path("to").asText());
        var body = mail.path("text").asText();
        var link = body.substring(body.lastIndexOf('\n') + 1);
        assertTrue(
                link.startsWith(
                        "https://blog.example.test/account/recovery/" + action + "/?token="));
        return URI.create(link);
    }

    /**
     * 验证评论旧审核流程、工作人员回复权限，以及只删除本人未来的评论。
     *
     * @throws Exception 创建测试文章、提交回环请求或读取页面时失败
     */
    @Test
    void commentOwnersCanWithdrawWithoutRemovingOtherReplies() throws Exception {
        var db = application.getBean(Database.class);
        String slug = "comment-ownership-test";
        String post = "/post/" + slug + "/";
        long article =
                db.insert(
                        "blog_post",
                        Database.map(
                                "title",
                                "测试文章",
                                "slug",
                                slug,
                                "excerpt",
                                "概要",
                                "body",
                                "正文",
                                "kind",
                                "article",
                                "status",
                                "published",
                                "pinned",
                                false,
                                "allow_comments",
                                true,
                                "publish_at",
                                Instant.now().minusSeconds(60),
                                "updated",
                                Instant.now()));
        db.execute("AccountCenterTestMapper.withdrawalInsertPostslug", slug, article);
        var reader = new Browser("Comment owner");
        var moderator = new Browser("Comment moderator");
        var observer = new Browser("Comment observer");
        var guest = new Browser("Anonymous reader");
        reader.register("comment_owner");
        moderator.register("comment_moderator");
        observer.register("comment_observer");
        grantCommentPermissions("comment_moderator", true);
        grantCommentPermissions("comment_observer", false);
        guest.get(post);
        String pending = "登录读者的待审评论";
        assertEquals(
                302, reader.form(post, Map.of("body", pending, "name", "外部指定的名字")).statusCode());
        var queued = db.optional("AccountCenterTestMapper.withdrawalSelectComment", pending);
        assertEquals("comment_owner", queued.get("name"));
        assertTrue(
                Jsoup.parse(reader.get(post).body())
                        .select(".comment-private")
                        .text()
                        .contains(pending));
        assertFalse(guest.get(post).body().contains(pending));
        String top = queued.get("id").toString();
        assertEquals(404, observer.form(post, Map.of("withdraw", top)).statusCode());
        assertEquals(401, guest.form(post, Map.of("withdraw", top)).statusCode());
        assertEquals(
                302,
                moderator
                        .form(
                                "/admin/blog/comment/",
                                Map.of("action", "approve", "_selected_action", top, "index", "0"))
                        .statusCode());
        assertTrue(guest.get(post).body().contains(pending));
        String admin = "/admin/blog/comment/" + top;
        assertEquals(403, observer.get(admin + "/reply/").statusCode());
        assertTrue(moderator.get(admin + "/change/").body().contains(admin + "/reply/"));
        assertEquals(200, moderator.get(admin + "/reply/").statusCode());
        String reply = "工作人员在后台直接发布的回复";
        assertEquals(302, moderator.form(admin + "/reply/", Map.of("body", reply)).statusCode());
        assertTrue(
                Jsoup.parse(guest.get(post).body())
                        .select("#comment-" + top + " .reply")
                        .text()
                        .contains(reply));
        String inbox = ReaderSubscriptions.PATH;
        assertEquals(
                1,
                Jsoup.parse(reader.get(inbox).body())
                        .select("a[href^=" + post + "#comment-]")
                        .size());
        assertTrue(
                Jsoup.parse(observer.get(inbox).body())
                        .select("a[href^=" + post + "#comment-]")
                        .isEmpty());

        assertEquals(302, reader.form(post, Map.of("withdraw", top)).statusCode());
        assertTrue(
                Jsoup.parse(reader.get(inbox).body())
                        .select("a[href^=" + post + "#comment-]")
                        .isEmpty());
        var after = Jsoup.parse(guest.get(post).body()).select("#comment-" + top).text();
        assertFalse(after.contains(pending));
        assertTrue(after.contains("这条评论已删除。"));
        assertTrue(after.contains(reply));
        assertEquals(404, moderator.get(admin + "/reply/").statusCode());

        assertEquals(
                302, guest.form(post, Map.of("name", "匿名旧读者", "body", "访客发布的评论")).statusCode());
        var anonymous = db.optional("AccountCenterTestMapper.withdrawalSelectComment2");
        assertEquals(
                404,
                reader.form(post, Map.of("withdraw", anonymous.get("id").toString())).statusCode());
        assertEquals(302, reader.form(post, Map.of("body", "撤回未审核的草稿")).statusCode());
        var draft = db.optional("AccountCenterTestMapper.withdrawalSelectComment3");
        assertEquals(
                302,
                reader.form(post, Map.of("withdraw", draft.get("id").toString())).statusCode());
        assertFalse(reader.get(post).body().contains("撤回未审核的草稿"));
    }

    /**
     * 将测试账号设为工作人员，并使用现有模型权限授权。
     *
     * @param username 要授权的测试账号
     * @param canReply 是否额外授予新增评论权限
     */
    private static void grantCommentPermissions(String username, boolean canReply) {
        var db = application.getBean(Database.class);
        db.execute("AccountCenterTestMapper.grantCommentPermissionsUpdateAuthUser", username);
        db.execute(
                "AccountCenterTestMapper.grantCommentPermissionsInsertAuthUserUserPermissions",
                username,
                canReply);
    }

    /**
     * 用回环邮件中转验证确认订阅、公开文章筛选、重复投递和访客退订。
     *
     * @throws Exception 发起测试请求或读取隔离配置失败时
     */
    @Test
    void newsletterRequiresVerifiedOptInAndExplicitDelivery() throws Exception {
        var db = application.getBean(Database.class);
        String username = "newsletter_reader";
        String email = "subscriber@example.test";
        long owner =
                db.insert(
                        "auth_user",
                        Database.map(
                                "username",
                                username,
                                "password",
                                SessionGate.encodePassword(INITIAL_PASSWORD),
                                "is_staff",
                                false,
                                "is_active",
                                true,
                                "is_superuser",
                                false,
                                "email",
                                email,
                                "first_name",
                                "",
                                "last_name",
                                "",
                                "date_joined",
                                Instant.now()));
        var subscriber = new Browser("Newsletter subscriber");
        var guest = new Browser("Unsubscribe visitor");
        subscriber.login(username, INITIAL_PASSWORD);
        String path = ReaderSubscriptions.PATH;
        assertEquals(400, subscriber.form(path, Map.of("newsletter", "on")).statusCode());
        db.execute("AccountCenterTestMapper.optInInsertVerifiedContact", owner, email);
        assertEquals(
                302,
                subscriber.form(path, Map.of("newsletter", "on", "articles", "on")).statusCode());
        assertTrue(
                Jsoup.parse(subscriber.get(path).body())
                        .select("input[name=newsletter]")
                        .hasAttr("checked"));

        var now = Instant.now().plusSeconds(2);
        db.execute(
                "AccountCenterTestMapper.optInUpdateNewsletterSubscription",
                now.minusSeconds(90),
                owner);
        db.execute(
                "AccountCenterTestMapper.optInUpdateInboxPreferences",
                now.minusSeconds(90),
                owner);
        newsletterPost(db, "digest-public", "published", now.minusSeconds(20));
        newsletterPost(db, "digest-draft", "draft", now.minusSeconds(20));
        newsletterPost(db, "digest-future", "scheduled", now.plusSeconds(7200));
        newsletterPost(db, "digest-old", "published", now.minusSeconds(180));
        var inbox = Jsoup.parse(subscriber.get(path).body());
        assertEquals(1, inbox.select("a[href=/post/digest-public/]").size());
        assertTrue(
                inbox.select(
                                "a[href=/post/digest-draft/],a[href=/post/digest-old/],a[href=/post/digest-future/]")
                        .isEmpty());
        assertEquals(0, application.getBean(NewsletterDelivery.class).dispatch(now));
        assertTrue(MAIL.isEmpty());

        var enabled =
                new BlogSettings(
                        postgres.environment()
                                .withProperty("blog.config", data.resolve("empty.env").toString())
                                .withProperty("BLOG_NEWSLETTER_DELIVERY", "1"));
        var delivery = new NewsletterDelivery(db, enabled, application.getBean(AccountMail.class));
        assertEquals(1, delivery.dispatch(now));
        var message = MAIL.poll(5, TimeUnit.SECONDS);
        assertNotNull(message);
        assertEquals(email, message.path("to").asText());
        assertTrue(message.path("idempotencyKey").asText().startsWith("alexb-newsletter-"));
        var body = message.path("text").asText();
        assertTrue(body.contains("https://blog.example.test/post/digest-public/"));
        assertFalse(body.contains("digest-draft"));
        assertEquals(0, delivery.dispatch(now.plusSeconds(1)));

        URI optOut = URI.create(body.substring(body.lastIndexOf("https://")));
        String stop = optOut.getRawPath() + "?" + optOut.getRawQuery();
        assertEquals(200, guest.get(stop).statusCode());
        assertNotNull(
                db.optional(
                        "AccountCenterTestMapper.optInSelectNewsletterSubscription",
                        owner));
        assertEquals(
                200,
                guest.form(optOut.getPath(), Map.of("key", optOut.getRawQuery().substring(4)))
                        .statusCode());
        newsletterPost(db, "digest-after-opt-out", "published", now.minusSeconds(3));
        assertEquals(0, delivery.dispatch(now.plusSeconds(2)));
        assertTrue(MAIL.isEmpty());
    }

    /**
     * 在隔离库中注入发布时间及可见性明确的测试文章。
     *
     * @param db 站点测试数据库
     * @param slug 测试别名
     * @param status 测试状态
     * @param publication 拟公开时间
     */
    private static void newsletterPost(
            Database db, String slug, String status, Instant publication) {
        long id =
                db.insert(
                        "blog_post",
                        Database.map(
                                "title",
                                slug,
                                "slug",
                                slug,
                                "body",
                                "",
                                "excerpt",
                                "",
                                "kind",
                                "article",
                                "status",
                                status,
                                "pinned",
                                false,
                                "allow_comments",
                                false,
                                "publish_at",
                                publication,
                                "updated",
                                Instant.now()));
        db.execute("AccountCenterTestMapper.newsletterPostInsertPostslug", slug, id);
    }

    /**
     * 验证分享图、站点规范域名和稿件隐私边界。
     *
     * @throws Exception 模拟浏览器请求或 PNG 解码失败时
     */
    @Test
    void shareCardUsesPublicOriginAndStopsServingWithdrawnPosts() throws Exception {
        var db = application.getBean(Database.class);
        long article =
                db.insert(
                        "blog_post",
                        Database.map(
                                "title",
                                "水墨文章分享",
                                "slug",
                                "ink-sharing",
                                "excerpt",
                                "公开文章",
                                "body",
                                "测试正文",
                                "kind",
                                "article",
                                "status",
                                "published",
                                "pinned",
                                false,
                                "allow_comments",
                                false,
                                "publish_at",
                                Instant.now().minusSeconds(60),
                                "updated",
                                Instant.now()));
        db.execute("AccountCenterTestMapper.shareCardInsertPostslug", article);
        var browser = new Browser("Image share reader");
        String path = "/post/ink-sharing/";
        String card = path + "share-card.png";
        var html = Jsoup.parse(browser.get(path + "?comment=received").body());
        assertEquals(
                "https://public.example.test" + path,
                html.select("link[rel=canonical]").attr("href"));
        assertEquals(
                "https://public.example.test" + card,
                html.select("meta[property=og:image]").attr("content"));
        assertEquals(card, html.select("a[download]").attr("href"));
        assertNotNull(html.selectFirst("[data-share-article]"));
        try (var stream = new ByteArrayInputStream(browser.image(card))) {
            var image = ImageIO.read(stream);
            assertEquals(1200, image.getWidth());
            assertEquals(630, image.getHeight());
        }

        db.execute("AccountCenterTestMapper.shareCardUpdatePost", article);
        assertEquals(404, browser.get(path).statusCode());
        assertEquals(404, browser.get(card).statusCode());

        db.insert(
                "auth_user",
                Database.map(
                        "username",
                        "preview_writer",
                        "password",
                        SessionGate.encodePassword(INITIAL_PASSWORD),
                        "is_staff",
                        true,
                        "is_superuser",
                        true,
                        "is_active",
                        true,
                        "email",
                        "",
                        "first_name",
                        "",
                        "last_name",
                        "",
                        "date_joined",
                        Instant.now()));
        browser.login("preview_writer", INITIAL_PASSWORD);
        var preview = Jsoup.parse(browser.get("/admin/blog/post/" + article + "/preview/").body());
        assertTrue(preview.select("meta[name=robots]").attr("content").contains("noindex"));
        assertTrue(
                preview.select(
                                "meta[property^=og:], [data-share-article], a[download], link[rel=canonical]")
                        .isEmpty());
    }

    /**
     * 提供独立 Cookie 和来源头的测试 HTTP 客户端。
     *
     * <p>创建日期 2026-12-17。
     *
     * @author AlexB
     * @since 1.0.0
     */
    private static final class Browser {
        /** 用于识别不同的测试会话。 */
        private final String userAgent;

        /** 当前浏览器的 Cookie。 */
        private final CookieManager cookies = new CookieManager();

        /** 回环请求由独立 HTTP 会话发送。 */
        private final HttpClient client =
                HttpClient.newBuilder()
                        .cookieHandler(cookies)
                        .connectTimeout(Duration.ofSeconds(5))
                        .build();

        /**
         * 为一个设备或访客创建浏览器客户端。
         *
         * @param userAgent 查看设备列表时可识别的标识
         */
        private Browser(String userAgent) {
            this.userAgent = userAgent;
        }

        /**
         * 加入站点并创建最初的登录会话。
         *
         * @param username 测试用登录名
         * @throws Exception 请求或表单编码失败时
         */
        private void register(String username) throws Exception {
            get("/");
            assertEquals(
                    204,
                    form(
                                    "/account/register/",
                                    Map.of(
                                            "username",
                                            username,
                                            "password",
                                            INITIAL_PASSWORD,
                                            "confirmation",
                                            INITIAL_PASSWORD))
                            .statusCode());
        }

        /**
         * 以账号凭据在当前设备建立会话。
         *
         * @param username 当前登录名
         * @param password 对应会话口令
         * @throws Exception 请求或表单编码失败时
         */
        private void login(String username, String password) throws Exception {
            get("/");
            var login = form("/account/login/", Map.of("username", username, "password", password));
            assertEquals(204, login.statusCode());
            assertTrue(login.headers().allValues("Set-Cookie").stream()
                    .anyMatch(value -> value.startsWith("sessionid=") && value.contains("Max-Age=2592000")));
        }

        /**
         * 读取站内页面及状态。
         *
         * @param path 请求路径
         * @return 回环测试响应
         * @throws Exception HTTP 请求失败时
         */
        private HttpResponse<String> get(String path) throws Exception {
            return client.send(request(path).GET().build(), HttpResponse.BodyHandlers.ofString());
        }

        /**
         * 使用和浏览器表单相同的 URL 编码发出 POST 请求。
         *
         * @param path 提交路径
         * @param fields 提交的表单字段
         * @return 保留原始状态的测试响应
         * @throws Exception HTTP 请求失败时
         */
        private HttpResponse<String> form(String path, Map<String, String> fields)
                throws Exception {
            var encoded = new StringJoiner("&");
            fields.forEach(
                    (key, value) ->
                            encoded.add(
                                    key + "=" + URLEncoder.encode(value, StandardCharsets.UTF_8)));
            encoded.add("csrfmiddlewaretoken=" + csrf());
            return client.send(
                    request(path)
                            .header("Origin", base.toString())
                            .header("Content-Type", "application/x-www-form-urlencoded")
                            .POST(HttpRequest.BodyPublishers.ofString(encoded.toString()))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
        }

        /**
         * 模拟浏览器上传新生成的头像，同时把 CSRF 值放在 multipart 表单内。
         *
         * @return 上传请求的原始响应
         * @throws Exception 生成测试图片或提交失败时
         */
        private HttpResponse<String> avatar() throws Exception {
            String boundary = "account-test-fixture";
            var upload = new ByteArrayOutputStream();
            String parts =
                    "--"
                            + boundary
                            + "\r\nContent-Disposition: form-data; name=\"csrfmiddlewaretoken\"\r\n\r\n"
                            + csrf()
                            + "\r\n--"
                            + boundary
                            + "\r\nContent-Disposition: form-data; name=\"avatar\"; filename=\"avatar.png\""
                            + "\r\nContent-Type: image/png\r\n\r\n";
            upload.write(parts.getBytes(StandardCharsets.UTF_8));
            ImageIO.write(new BufferedImage(32, 64, BufferedImage.TYPE_INT_RGB), "png", upload);
            upload.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
            var query =
                    request("/account/center/avatar/")
                            .header("Origin", base.toString())
                            .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                            .POST(HttpRequest.BodyPublishers.ofByteArray(upload.toByteArray()));
            return client.send(query.build(), HttpResponse.BodyHandlers.ofString());
        }

        /**
         * 读取当前账号的图片并检查状态。
         *
         * @param path 图片请求地址
         * @return PNG 图片数据
         * @throws Exception HTTP 请求失败时
         */
        private byte[] image(String path) throws Exception {
            var response =
                    client.send(
                            request(path).GET().build(), HttpResponse.BodyHandlers.ofByteArray());
            assertEquals(200, response.statusCode());
            assertEquals("image/png", response.headers().firstValue("content-type").orElseThrow());
            return response.body();
        }

        /**
         * 取得浏览器表单的校验值。
         *
         * @return 由站点提供的 CSRF Cookie 值
         */
        private String csrf() {
            return cookies.getCookieStore().getCookies().stream()
                    .filter(cookie -> "csrftoken".equals(cookie.getName()))
                    .findFirst()
                    .orElseThrow()
                    .getValue();
        }

        /**
         * 为同一客户端的请求附加相同的浏览器标识。
         *
         * @param path 相对测试网站的路径
         * @return 请求构造器
         */
        private HttpRequest.Builder request(String path) {
            return HttpRequest.newBuilder(base.resolve(path))
                    .timeout(Duration.ofSeconds(15))
                    .header("User-Agent", userAgent);
        }
    }
}
