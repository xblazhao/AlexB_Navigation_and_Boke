package cn.alexb.blog;

import static cn.alexb.blog.Database.instant;
import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.Database.string;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSessionBindingEvent;
import jakarta.servlet.http.HttpSessionBindingListener;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 账号登录设备及会话版本管理。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
final class AccountDevices {
    /** 会话中的设备记录对象，内部主键并不是会话 Cookie。 */
    static final String SESSION_DEVICE = "alexb.login.device";

    /** 按最近活动时间保留 30 天的设备记录，与站点会话设置一致。 */
    private static final long TTL_SECONDS = Duration.ofDays(30).toSeconds();

    /** 活跃会话至多每 5 分钟更新一次设备时间。 */
    private static final long REFRESH_SECONDS = 300;

    /** 控制设备列表中的最多条数。 */
    private static final int SHOWN_DEVICES = 100;

    /** 存储每次浏览器登录对应的设备记录。 */
    private final Database db;

    /**
     * 为已有数据库补充会话设备表。
     *
     * @param db 当前站点数据库
     */
    AccountDevices(Database db) {
        this.db = db;
        db.execute(
                """
                create table if not exists blog_login_device(
                    device_id varchar(36) primary key, owner_id bigint not null
                    references auth_user(id) on delete cascade,
                    client_label varchar(200) not null, password_mark varchar(64) not null,
                    created_at varchar(32) not null, seen_at varchar(32) not null)
                """);
        db.execute(
                "create index if not exists blog_login_device_owner on blog_login_device(owner_id,seen_at)");
    }

    /**
     * 建立设备记录，保存浏览器标识并绑定已验证的账号及密码版本。
     *
     * @param request 当前登录请求
     * @param owner 当前账号主键
     * @param passwordMark 已验证的密码摘要
     */
    void bind(HttpServletRequest request, long owner, String passwordMark) {
        var now = Instant.now();
        removeExpired(db, now);
        String id = UUID.randomUUID().toString();
        String label =
                string(request.getHeader("User-Agent")).replaceAll("[\\p{Cntrl}]", "").strip();
        if (label.length() > 200) {
            label =
                    label.substring(
                            0,
                            label.offsetByCodePoints(
                                    0, Math.min(100, label.codePointCount(0, label.length()))));
        }
        if (label.isEmpty()) {
            label = "未知浏览器";
        }
        db.execute(
                "insert into blog_login_device(device_id,owner_id,client_label,password_mark,created_at,seen_at)"
                        + " values (?,?,?,?,?,?)",
                id,
                owner,
                label,
                digest(passwordMark),
                now,
                now);
        request.getSession().setAttribute(SESSION_DEVICE, new BoundDevice(this, id, owner));
    }

    /**
     * 移除已经超过会话有效期的设备记录。
     *
     * @param db 保存设备的数据库
     * @param now 本轮清理统一使用的时间
     * @return 已清理设备数
     */
    static int removeExpired(Database db, Instant now) {
        return db.execute(
                "delete from blog_login_device where seen_at<?", now.minusSeconds(TTL_SECONDS));
    }

    /**
     * 只接受当前匹配密码版本且仍存在的设备。
     *
     * @param request 当前访问
     * @param owner 会话关联的账号主键
     * @param passwordMark 当前数据库中的密码摘要
     * @return 设备有效时为 true
     */
    boolean active(HttpServletRequest request, long owner, String passwordMark) {
        var id = current(request);
        if (id.isEmpty()) {
            // 升级前的会话无可核验的设备记录，需要重新登录。
            return false;
        }
        var row =
                db.optional(
                        """
                select seen_at from blog_login_device where owner_id=? and device_id=? and password_mark=?
                """,
                        owner,
                        id,
                        digest(passwordMark));
        if (row == null) {
            return false;
        }
        var now = Instant.now();
        Instant seen = instant(row.get("seen_at"));
        if (seen.isBefore(now.minusSeconds(TTL_SECONDS))) {
            return false;
        }
        if (seen.isBefore(now.minusSeconds(REFRESH_SECONDS))) {
            db.execute(
                    "update blog_login_device set seen_at=? where owner_id=? and device_id=?",
                    now,
                    owner,
                    id);
            SessionGate.renewSessionCookie(request);
        }
        return true;
    }

    /**
     * 获取当前浏览器关联的设备记录主键。
     *
     * @param request 当前访问
     * @return 当前设备主键，访客返回空字符串
     */
    String current(HttpServletRequest request) {
        var session = request.getSession(false);
        if (session == null) {
            return "";
        }
        return session.getAttribute(SESSION_DEVICE) instanceof BoundDevice bound ? bound.id : "";
    }

    /**
     * 列出指定账号的活跃设备，不返回密码或会话摘要。
     *
     * @param request 当前访问
     * @param owner 当前账号主键
     * @param passwordMark 账号当前密码摘要
     * @return 有限的设备记录，按最近活动时间降序排列
     */
    List<Map<String, Object>> list(HttpServletRequest request, long owner, String passwordMark) {
        String current = current(request);
        return db
                .rows(
                        """
                select device_id,client_label,created_at,seen_at from blog_login_device
                where owner_id=? and password_mark=? and seen_at>=? order by seen_at desc, device_id limit ?
                """,
                        owner,
                        digest(passwordMark),
                        Instant.now().minusSeconds(TTL_SECONDS),
                        SHOWN_DEVICES)
                .stream()
                .map(
                        row ->
                                map(
                                        "id",
                                        row.get("device_id"),
                                        "label",
                                        row.get("client_label"),
                                        "created",
                                        row.get("created_at"),
                                        "seen",
                                        row.get("seen_at"),
                                        "current",
                                        current.equals(row.get("device_id"))))
                .toList();
    }

    /**
     * 移除属于本账号的指定设备，下一次请求立即退出。
     *
     * @param owner 记录必须归属的账号主键
     * @param id 指定的设备标识
     * @return 存在且已经撤销时为 true
     */
    boolean revoke(long owner, String id) {
        return db.execute(
                        "delete from blog_login_device where owner_id=? and device_id=?", owner, id)
                == 1;
    }

    /**
     * 撤销该账号的所有登录设备。
     *
     * @param owner 指定账号主键
     */
    void revokeAll(long owner) {
        db.execute("delete from blog_login_device where owner_id=?", owner);
    }

    /**
     * 转换不应原样记录的 token 和密码版本标识。
     *
     * @param value 每次操作产生的高熵随机值或已加盐的密码摘要
     * @return 十六进制 SHA-256 摘要
     */
    static String digest(String value) {
        try {
            return HexFormat.of()
                    .formatHex(
                            MessageDigest.getInstance("SHA-256")
                                    .digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    /**
     * 会话失效或到期时，清理对应设备记录。
     *
     * <p>创建日期 2026-12-17。
     *
     * @author AlexB
     * @since 1.0.0
     */
    private static final class BoundDevice implements HttpSessionBindingListener {
        /** 设备解绑时访问的存储。 */
        private final AccountDevices devices;

        /** 当前会话的设备主键。 */
        private final String id;

        /** 当前会话关联账号。 */
        private final long owner;

        /**
         * 将已生成的设备记录绑定到 Web 会话。
         *
         * @param devices 设备记录存储
         * @param id 当前设备记录主键
         * @param owner 当前账号主键
         */
        private BoundDevice(AccountDevices devices, String id, long owner) {
            this.devices = devices;
            this.id = id;
            this.owner = owner;
        }

        /**
         * 注销或过期时移除记录。数据库不可用时由存活时间和密码版本继续限制会话。
         *
         * @param event 容器提供的解绑事件
         */
        @Override
        public void valueUnbound(HttpSessionBindingEvent event) {
            try {
                devices.revoke(owner, id);
            } catch (Database.DatabaseException ignored) {
                // 注销仍应完成，已失效的 Web 会话无法再次访问。
            }
        }
    }
}
