package cn.alexb.blog;

import static cn.alexb.blog.Database.flag;
import static cn.alexb.blog.Database.instant;
import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.Database.number;
import static cn.alexb.blog.Database.string;

import org.springframework.stereotype.Service;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Locale;
import java.util.Map;

/**
 * 发送邮箱验证和找回密码链接，使用部署者配置的邮件网关。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Service
class AccountMail {
    /** 用于产生不可猜测的单次令牌。 */
    private static final SecureRandom RANDOM = new SecureRandom();

    /** 邮件链接最多可使用 30 分钟。 */
    private static final Duration TOKEN_AGE = Duration.ofMinutes(30);

    /** 已签发的同用途邮件在 60 秒内不会重复发送。 */
    private static final Duration RESEND_DELAY = Duration.ofMinutes(1);

    /** 配置的请求最多等待 5 秒。 */
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(5);

    /** 当前站点数据库。 */
    private final Database db;

    /** 服务端部署配置。 */
    private final BlogSettings settings;

    /** 获取明确配置的站点根地址。 */
    private final PublicAddress publicAddress;

    /** 邮件请求不跟随重定向，以保护信任的中转服务凭证。 */
    private final HttpClient client =
            HttpClient.newBuilder()
                    .connectTimeout(REQUEST_TIMEOUT)
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();

    /**
     * 安装验证邮箱和一次性令牌表。
     *
     * @param db 持久化账号数据的数据库
     * @param settings 配置站点与邮件中转
     * @param publicAddress 管理端独立设置的公开网址
     */
    AccountMail(Database db, BlogSettings settings, PublicAddress publicAddress) {
        this.db = db;
        this.settings = settings;
        this.publicAddress = publicAddress;
        db.execute(
                """
                create table if not exists blog_verified_contact (
                    owner_id bigint primary key references auth_user(id) on delete cascade,
                    address varchar(254) not null unique)
                """);
        db.execute(
                """
                create table if not exists blog_account_token (
                    owner_id bigint not null references auth_user(id) on delete cascade,
                    purpose varchar(12) not null, digest varchar(64) not null unique,
                    address varchar(254) not null, pwd_mark varchar(64) not null,
                    created_at varchar(32) not null, expires_at varchar(32) not null,
                    primary key (owner_id,purpose))
                """);
    }

    /**
     * 校验邮件网关和站点根地址已配置。
     *
     * @return 可以向可信网关交付邮件时为 true
     */
    boolean enabled() {
        return relay() != null
                && !origin().isEmpty()
                && !settings.get("BLOG_ACCOUNT_MAIL_RELAY_TOKEN", "").isBlank();
    }

    /**
     * 规范化邮箱，用于唯一绑定和比较。
     *
     * @param raw 输入的邮件地址
     * @return 可用的规范邮箱，格式无效时为空
     */
    static String normalize(String raw) {
        String value = raw.strip().toLowerCase(Locale.ROOT);
        return value.length() <= 254
                        && value.matches("[^\\s@<>]{1,64}@[a-z0-9][a-z0-9.-]*\\.[a-z]{2,63}")
                ? value
                : "";
    }

    /**
     * 核对用户当前使用的地址已经验证。
     *
     * @param owner 账号主键
     * @param email 账号当前邮箱
     * @return 邮箱仍是与此账号绑定的已验证地址时为 true
     */
    boolean verified(long owner, String email) {
        return db.optional(
                        "select owner_id from blog_verified_contact where owner_id=? and address=?",
                        owner,
                        normalize(email))
                != null;
    }

    /**
     * 修改邮箱或关闭账号时移除验证绑定和旧令牌。
     *
     * @param owner 账号主键
     */
    void clear(long owner) {
        db.execute("delete from blog_verified_contact where owner_id=?", owner);
        db.execute("delete from blog_account_token where owner_id=?", owner);
        db.execute("delete from blog_newsletter_subscription where owner_id=?", owner);
    }

    /**
     * 寻找仍然启用且当前邮箱保持验证状态的账号。
     *
     * @param email 用户输入的恢复地址
     * @return 唯一匹配的账号记录，未找到时返回空
     */
    Map<String, Object> recoveryAccount(String email) {
        return db.optional(
                """
                select u.id, u.username, u.email, u.password from auth_user u join blog_verified_contact v
                on v.owner_id=u.id where u.is_active=true and v.address=? and lower(u.email)=v.address
                """,
                normalize(email));
    }

    /**
     * 为验证或重置建立一次性短期链接，并交给已配置的邮件网关。
     *
     * @param account 当前已核验的账号行
     * @param purpose verify 或 reset
     * @return 本次成功交付时为 true，节流或交付失败时为 false
     */
    boolean issue(Map<String, Object> account, String purpose) {
        String email = normalize(string(account.get("email")));
        if (!enabled() || email.isEmpty()) {
            return false;
        }
        var bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        String digest = AccountDevices.digest(token);
        long owner = number(account.get("id"));
        var now = Instant.now();
        db.execute("delete from blog_account_token where expires_at<=?", now);
        int written =
                db.execute(
                        """
                insert into blog_account_token (owner_id,purpose,digest,address,pwd_mark,created_at,expires_at)
                values (?,?,?,?,?,?,?) on conflict (owner_id,purpose) do update set
                digest=excluded.digest, address=excluded.address, pwd_mark=excluded.pwd_mark,
                created_at=excluded.created_at, expires_at=excluded.expires_at
                where blog_account_token.address<>? or blog_account_token.created_at<=?
                """,
                        owner,
                        purpose,
                        digest,
                        email,
                        AccountDevices.digest(string(account.get("password"))),
                        now,
                        now.plus(TOKEN_AGE),
                        email,
                        now.minus(RESEND_DELAY));
        if (written == 0) {
            return false;
        }
        String url = origin() + "/account/recovery/" + purpose + "/?token=" + token;
        String action = purpose.equals("verify") ? "验证邮箱" : "重置密码";
        if (send(email, action, "请打开此链接并确认" + action + "，链接 30 分钟内有效。\n\n" + url, "")) {
            return true;
        }
        db.execute("delete from blog_account_token where digest=?", digest);
        return false;
    }

    /**
     * 读取绑定原邮箱、密码版本和账号状态的一次性令牌。
     *
     * @param token 来自邮件的令牌
     * @param purpose verify 或 reset
     * @return 匹配且仍可使用的令牌行
     */
    Map<String, Object> lookup(String token, String purpose) {
        if (!token.matches("[A-Za-z0-9_-]{43}")) {
            return null;
        }
        var row =
                db.optional(
                        """
                select t.owner_id,t.address,t.pwd_mark,t.expires_at,u.username,u.password,u.email,u.is_active
                from blog_account_token t join auth_user u on t.owner_id=u.id where t.digest=? and t.purpose=?
                """,
                        AccountDevices.digest(token),
                        purpose);
        if (row == null
                || !flag(row.get("is_active"))
                || !Instant.now().isBefore(instant(row.get("expires_at")))
                || !row.get("address").equals(normalize(string(row.get("email"))))
                || !row.get("pwd_mark")
                        .equals(AccountDevices.digest(string(row.get("password"))))) {
            return null;
        }
        return row;
    }

    /**
     * 确认当前登录账号拥有此邮箱。
     *
     * @param token 来自邮件的令牌
     * @param owner 当前已登录账号主键
     * @return 实际完成绑定时为 true
     */
    boolean confirm(String token, long owner) {
        try {
            return db.transaction(
                    () -> {
                        var row = lookup(token, "verify");
                        if (row == null || number(row.get("owner_id")) != owner) {
                            return false;
                        }
                        // 先核对并锁定账号行，更新邮箱、密码和令牌沿用相同顺序。
                        int unchanged =
                                db.execute(
                                        "update auth_user set email=email where id=? and email=?"
                                                + " and password=? and is_active=true",
                                        owner,
                                        row.get("email"),
                                        row.get("password"));
                        if (unchanged != 1 || !consume(token)) {
                            throw new BindingRejected();
                        }
                        db.execute("delete from blog_verified_contact where owner_id=?", owner);
                        int accepted =
                                db.execute(
                                        """
                        insert into blog_verified_contact (owner_id,address) values (?,?) on conflict do nothing
                        """,
                                        owner,
                                        row.get("address"));
                        if (accepted != 1) {
                            throw new BindingRejected();
                        }
                        LoginGuard.event(
                                db, owner, string(row.get("username")), "email_verified", "验证邮箱");
                        return true;
                    });
        } catch (BindingRejected ignored) {
            return false;
        }
    }

    /**
     * 原子更新仍然关联同一邮箱和密码版本的账号。
     *
     * @param token 来自邮件的令牌
     * @param password 新密码
     * @return 实际更新的账号主键，链接无效或过期时为 0
     */
    long reset(String token, String password) {
        var initial = lookup(token, "reset");
        if (initial == null) {
            return 0;
        }
        String encoded = SessionGate.encodePassword(password);
        try {
            return db.transaction(
                    () -> {
                        var row = lookup(token, "reset");
                        if (row == null) {
                            return 0L;
                        }
                        long owner = number(row.get("owner_id"));
                        int changed =
                                db.execute(
                                        """
                        update auth_user set password=?
                        where id=? and email=? and password=? and is_active=true
                            and exists (select owner_id from blog_verified_contact where owner_id=? and address=?)
                        """,
                                        encoded,
                                        owner,
                                        row.get("email"),
                                        row.get("password"),
                                        owner,
                                        row.get("address"));
                        if (changed != 1 || !consume(token)) {
                            throw new BindingRejected();
                        }
                        db.execute("delete from blog_account_token where owner_id=?", owner);
                        db.execute("delete from blog_login_device where owner_id=?", owner);
                        String username = string(row.get("username"));
                        LoginGuard.clearFailures(db, username);
                        LoginGuard.event(db, owner, username, "password_reset", "通过已验证邮箱重置密码");
                        return owner;
                    });
        } catch (BindingRejected ignored) {
            return 0;
        }
    }

    /**
     * 原子消耗一次性令牌。令牌到期后即使表中仍存有记录，也不会被接受。
     *
     * @param token 原始令牌
     * @return 令牌仍可消耗时为 true
     */
    private boolean consume(String token) {
        return db.execute(
                        "delete from blog_account_token where digest=? and expires_at>?",
                        AccountDevices.digest(token),
                        Instant.now())
                == 1;
    }

    /**
     * 解析受信网关地址。远程网关须使用 HTTPS，本机网关可用 HTTP。
     *
     * @return 合法网关地址，停用时为空
     */
    private URI relay() {
        try {
            var url = URI.create(settings.get("BLOG_ACCOUNT_MAIL_RELAY_URL", ""));
            if (url.getHost() == null || url.getUserInfo() != null || url.getFragment() != null) {
                return null;
            }
            boolean https = "https".equalsIgnoreCase(url.getScheme());
            boolean loopback =
                    "http".equalsIgnoreCase(url.getScheme())
                            && java.util.Set.of("localhost", "127.0.0.1", "[::1]")
                                    .contains(url.getHost());
            return https || loopback ? url : null;
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    /**
     * 使用明确配置的站点根地址构造邮件链接。
     *
     * @return 规范化且使用 HTTPS 的公开根地址
     */
    String origin() {
        try {
            String origin =
                    PublicAddress.normalize(
                            settings.get("BLOG_ACCOUNT_PUBLIC_URL", publicAddress.configured()));
            var url = URI.create(origin);
            if ("https".equals(url.getScheme())) {
                return origin;
            }
        } catch (IllegalArgumentException ignored) {
            // 地址错误时关闭邮件操作。
        }
        return "";
    }

    /**
     * 将已订阅并验证的公开文章摘要交给账户邮件网关。
     *
     * @param email 已再次核实的订阅邮箱
     * @param title 已公开文章的标题
     * @param articleUrl 规范公开文章地址
     * @param unsubscribeUrl 对应本次订阅的退订地址
     * @param key 在中转服务中按投递去重的标识
     * @return 网关接受时为 true
     */
    boolean sendNewsletter(
            String email, String title, String articleUrl, String unsubscribeUrl, String key) {
        return enabled()
                && send(
                        email,
                        "新文章 · " + title.replaceAll("[\\r\\n]", " "),
                        title + "\n\n" + articleUrl + "\n\n退订新文章邮件：" + unsubscribeUrl,
                        key);
    }

    /**
     * 通过服务端配置的凭证交付邮件。凭证与令牌不会写入应用日志。
     *
     * @param email 收件地址
     * @param subject 邮件标题
     * @param body 纯文本邮件正文
     * @param key 去重标识，账户即时邮件传入空字符串
     * @return 网关已接受时为 true
     */
    private boolean send(String email, String subject, String body, String key) {
        try {
            var request =
                    HttpRequest.newBuilder(relay())
                            .timeout(REQUEST_TIMEOUT)
                            .header(
                                    "Authorization",
                                    "Bearer " + settings.get("BLOG_ACCOUNT_MAIL_RELAY_TOKEN", ""))
                            .header("Content-Type", "application/json")
                            .POST(
                                    HttpRequest.BodyPublishers.ofString(
                                            db.json(
                                                    map(
                                                            "to", email, "subject", subject, "text",
                                                            body))));
            if (!key.isEmpty()) {
                request.header("Idempotency-Key", key);
            }
            int code =
                    client.send(request.build(), HttpResponse.BodyHandlers.discarding())
                            .statusCode();
            return code >= 200 && code < 300;
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            return false;
        } catch (IOException | IllegalArgumentException ex) {
            return false;
        }
    }

    /**
     * 邮箱确认或密码重置条件失效时撤销本次事务。
     *
     * <p>创建日期 2026-12-17。
     *
     * @author AlexB
     * @since 1.0.0
     */
    private static final class BindingRejected extends RuntimeException {
        /** 序列化版本。 */
        private static final long serialVersionUID = 1L;

        /** 构造事务回滚信号。 */
        private BindingRejected() {}
    }
}
