package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * 将首页和写作后台的登录限速、失败锁定和可选一次性验证码放在同一认证入口。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Service
class LoginGuard {
    /** 同一账号连续失败上限。 */
    private static final int FAILURE_LIMIT = 8;

    /** 从第一条失败开始计数，过期后可重新尝试。 */
    private static final long LOCK_WINDOW_SECONDS = Duration.ofMinutes(15).toSeconds();

    /** RFC 6238 验证码步长。 */
    private static final int STEP_SECONDS = 30;

    /** 一次性验证码采用 Base32 密钥。 */
    private static final String BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

    /** 每次登录记录保留的最长账号显示名。 */
    private static final int MAX_NAME = 150;

    /** 限制密码参数长度，避免超大输入参与散列。 */
    private static final int MAX_PASSWORD = 512;

    /** 账号认证和失败记录均在当前站点数据库中。 */
    private final Database db;

    /** 对验证成功的用户建立新会话。 */
    private final SessionGate access;

    /** 工作人员用户名对应的独立 TOTP 密钥。 */
    private final Map<String, byte[]> secrets;

    /** 注册允许公开开放、持邀请码开放或关闭。 */
    private final String registration;

    /** 邀请码由部署配置注入，不发到页面。 */
    private final String invite;

    /**
     * 读取部署策略，建立失败计数和 TOTP 消费记录。
     *
     * @param db 站点数据库
     * @param access 建立会话和限制请求频率的入口
     * @param settings 站点部署配置
     */
    LoginGuard(Database db, SessionGate access, BlogSettings settings) {
        this.db = db;
        this.access = access;
        registration = settings.get("BLOG_REGISTRATION", "open").toLowerCase(Locale.ROOT);
        invite = settings.get("BLOG_REGISTRATION_INVITE", "");
        if (!Set.of("open", "invite", "closed").contains(registration)
                || ("invite".equals(registration) && invite.length() < 12)) {
            throw new IllegalArgumentException("请检查 BLOG_REGISTRATION 及至少 12 位的注册邀请码配置。");
        }
        secrets = new HashMap<>();
        var raw = settings.get("BLOG_STAFF_TOTP_SECRETS", "");
        var entries = db.jsonMap(raw);
        if (!raw.isBlank() && entries.isEmpty() && !raw.strip().equals("{}")) {
            throw new IllegalArgumentException(
                    "BLOG_STAFF_TOTP_SECRETS 必须是用户名对应 Base32 密钥的 JSON 对象。");
        }
        entries.forEach((user, secret) -> secrets.put(user, decodeBase32(string(secret))));
        db.execute(
                """
                create table if not exists blog_login_failure(
                    account_key varchar(64) primary key, count integer not null, expires bigint not null)
                """);
        db.execute(
                "create index if not exists blog_login_failure_expires on"
                    + " blog_login_failure(expires)");
        db.execute(
                """
                create table if not exists blog_totp_step(
                    owner_id bigint primary key references auth_user(id) on delete cascade,
                    used_step bigint not null)
                """);
    }

    /**
     * 供首页决定注册表单是否展示邀请码。
     *
     * @return 当前注册模式
     */
    String registration() {
        return registration;
    }

    /**
     * 检查用户提供的邀请码是否符合当前策略。
     *
     * @param supplied 本次表单提交的邀请码
     * @return 可以继续注册时为真
     */
    boolean allowsRegistration(String supplied) {
        return "open".equals(registration)
                || ("invite".equals(registration) && supplied != null && same(invite, supplied));
    }

    /**
     * 判断登录表单是否应该提供验证码输入框。
     *
     * @return 至少有一个工作人员已配置验证码
     */
    boolean usesTotp() {
        return !secrets.isEmpty();
    }

    /**
     * 校验账号、口令和部署方配置的验证码。退出旧会话在身份校验全部通过之后发生。
     *
     * @param request 当前登录请求
     * @param username 表单用户名
     * @param password 表单口令
     * @param code 表单验证码
     * @param staffOnly 后台入口是否只允许工作人员
     * @return 成功为 204，失败为 401，超过尝试上限为 429
     */
    int authenticate(
            HttpServletRequest request,
            String username,
            String password,
            String code,
            boolean staffOnly) {
        var name = username.strip();
        if (name.length() > MAX_NAME || password.length() > MAX_PASSWORD || name.isEmpty()) {
            return 401;
        }
        // 保留按来源的限速，再按统一账号键阻止在两个入口间来回重试。
        if (!access.rate(request, "login", 16, 900)) {
            return 429;
        }
        var key = accountKey(name);
        long now = Instant.now().getEpochSecond();
        var failure =
                db.optional(
                        "select count from blog_login_failure where account_key=? and expires>?",
                        key,
                        now);
        if (failure != null && number(failure.get("count")) >= FAILURE_LIMIT) {
            return 429;
        }
        var matches =
                db.rows(
                        "select id,password,is_staff,is_active from auth_user where lower(username)=lower(?) limit 2",
                        name);
        var user = matches.size() == 1 ? matches.getFirst() : null;
        if (user != null
                && flag(user.get("is_active"))
                && (!staffOnly || flag(user.get("is_staff")))
                && SessionGate.checkPassword(password, string(user.get("password")))
                && (!flag(user.get("is_staff"))
                        || acceptsTotp(number(user.get("id")), name, code, now))) {
            long id = number(user.get("id"));
            db.execute("delete from blog_login_failure where account_key=?", key);
            access.signIn(request, id, string(user.get("password")));
            event(id, name, "登录成功", staffOnly ? "写作后台" : "首页");
            return 204;
        }
        db.execute("delete from blog_login_failure where expires<=?", now);
        db.execute(
                """
                insert into blog_login_failure(account_key,count,expires) values(?,1,?)
                on conflict(account_key) do update set count=blog_login_failure.count+1
                """,
                key,
                now + LOCK_WINDOW_SECONDS);
        event(0, name, "登录失败", staffOnly ? "写作后台" : "首页");
        return 401;
    }

    /**
     * 记下安全事件，不写入口令、验证码、设备令牌或邮箱。
     *
     * @param id 对应账号编号，验证失败时为零
     * @param name 用于追溯的登录名
     * @param action 安全事件类型
     * @param detail 操作入口
     */
    void event(long id, String name, String action, String detail) {
        event(db, id, name, action, detail);
    }

    /**
     * 在调用方事务中记录密码、邮箱及设备安全事件。
     *
     * @param db 数据库访问服务
     * @param id 执行操作的账号编号
     * @param name 执行操作的用户名
     * @param action 安全事件名称
     * @param detail 不含用户输入及凭据的详情
     */
    static void event(Database db, long id, String name, String action, String detail) {
        db.execute(
                "insert into blog_audit_event(id,occurred_at,actor_id,actor,action,subject,detail)"
                        + " values(?,?,?,?,?,?,?)",
                UUID.randomUUID().toString(),
                Instant.now().toString(),
                id,
                name,
                action,
                "security",
                detail);
    }

    /**
     * 密码恢复完成后清除该账号的登录失败计数。
     *
     * @param db 数据库访问服务
     * @param username 完成身份验证的账号名称
     */
    static void clearFailures(Database db, String username) {
        db.execute("delete from blog_login_failure where account_key=?", accountKey(username));
    }

    /**
     * 允许相邻时间步用于时钟偏差，已消费的验证码不能再次建立会话。
     *
     * @param owner 工作人员账号编号
     * @param name 工作人员用户名
     * @param code 用户输入的一次性验证码
     * @param now 当前秒级时间
     * @return 验证通过并成功消费时间步时为真
     */
    private boolean acceptsTotp(long owner, String name, String code, long now) {
        byte[] secret = secrets.get(name);
        if (secret == null) {
            return true;
        }
        if (code == null || !code.matches("[0-9]{6}")) {
            return false;
        }
        long current = now / STEP_SECONDS;
        for (long step = current + 1; step >= current - 1; step--) {
            if (same(code, totp(secret, step))) {
                return db.execute(
                                """
                                insert into blog_totp_step(owner_id,used_step) values(?,?)
                                on conflict(owner_id) do update set used_step=excluded.used_step
                                where blog_totp_step.used_step<excluded.used_step
                                """,
                                owner,
                                step)
                        == 1;
            }
        }
        return false;
    }

    /**
     * 生成配置在验证器中的六位 RFC 6238 验证码。
     *
     * @param secret 当前用户的密钥字节
     * @param step 当前时间步
     * @return 带前导零的六位字符串
     */
    static String totp(byte[] secret, long step) {
        try {
            var mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(secret, "HmacSHA1"));
            var hash = mac.doFinal(ByteBuffer.allocate(Long.BYTES).putLong(step).array());
            int offset = hash[hash.length - 1] & 15;
            int value =
                    ByteBuffer.wrap(Arrays.copyOfRange(hash, offset, offset + 4)).getInt()
                            & 0x7fffffff;
            return String.format(Locale.ROOT, "%06d", value % 1_000_000);
        } catch (GeneralSecurityException ex) {
            throw new IllegalStateException("当前 Java 环境无法验证工作人员验证码。", ex);
        }
    }

    /**
     * 读取验证器使用的 Base32 密钥。
     *
     * @param value 部署配置中的密钥字符串
     * @return 解码后的密钥
     */
    static byte[] decodeBase32(String value) {
        var normalized = value.toUpperCase(Locale.ROOT).replace(" ", "").replaceFirst("=+$", "");
        if (!normalized.matches("[A-Z2-7]{16,104}")) {
            throw new IllegalArgumentException("工作人员验证码密钥必须是有效的 Base32 字符串。");
        }
        var output = new ByteArrayOutputStream();
        int pending = 0;
        int bits = 0;
        for (char character : normalized.toCharArray()) {
            pending = (pending << 5) | BASE32.indexOf(character);
            bits += 5;
            if (bits >= 8) {
                output.write(pending >> (bits - 8));
                bits -= 8;
            }
        }
        return output.toByteArray();
    }

    /**
     * 生成账号锁定记录的索引值，避免在限流表中保存登录名。
     *
     * @param name 用户输入的登录名
     * @return 统一大小写后的 SHA-256 摘要
     */
    static String accountKey(String name) {
        try {
            return HexFormat.of()
                    .formatHex(
                            MessageDigest.getInstance("SHA-256")
                                    .digest(
                                            name.toLowerCase(Locale.ROOT)
                                                    .getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException ex) {
            throw new IllegalStateException("当前 Java 环境缺少 SHA-256。", ex);
        }
    }

    /**
     * 比较邀请码或一次性验证码。
     *
     * @param first 预期值
     * @param second 用户提供的值
     * @return 两者相同时为真
     */
    private static boolean same(String first, String second) {
        return MessageDigest.isEqual(
                first.getBytes(StandardCharsets.UTF_8), second.getBytes(StandardCharsets.UTF_8));
    }
}
