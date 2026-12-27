package cn.alexb.blog;

import static cn.alexb.blog.Database.flag;
import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.Database.number;
import static cn.alexb.blog.Database.string;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 提供当前账号的资料、头像、密码、登录设备以及注销。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
class AccountCenter {
    /** 个人中心在公开站点的访问地址。 */
    static final String PATH = "/account/center/";

    /** 登录后一次性显示的操作提示。 */
    private static final String NOTICE = "alexb.account.notice";

    /** 资料显示姓名的最大长度。 */
    private static final int MAX_DISPLAY_NAME = 50;

    /** 简介的最大字符数。 */
    private static final int MAX_BIO = 500;

    /** 新密码与首页注册使用一致的最大长度。 */
    private static final int MAX_PASSWORD = 128;

    /** 校验旧密码时兼容历史账号可能使用的长密码。 */
    private static final int MAX_OLD_PASSWORD = 4096;

    /** 认证操作的时间窗口和次数。 */
    private static final int TRY_WINDOW = 900;

    /** 认证操作的时间窗口内允许重复校验的最大次数。 */
    private static final int TRY_LIMIT = 8;

    /** 账号、头像和资料的数据库。 */
    private final Database db;

    /** 检查当前账号和会话的服务。 */
    private final SessionGate access;

    /** 前台视图渲染。 */
    private final Pages pages;

    /** 邮箱验证状态和邮件交付。 */
    private final AccountMail mail;

    /** 注销时清理或匿名化该账号发表的评论。 */
    private final CommentThreads comments;

    /**
     * 为已有站点补充账号资料表，头像随关系库一起备份。
     *
     * @param db 当前站点数据库
     * @param access 当前账号和设备认证服务
     * @param pages 生成站点公开界面
     * @param mail 邮箱验证服务
     * @param comments 注销账号时清理其评论
     */
    AccountCenter(Database db, SessionGate access, Pages pages, AccountMail mail, CommentThreads comments) {
        this.db = db;
        this.access = access;
        this.pages = pages;
        this.mail = mail;
        this.comments = comments;
        db.execute(
                """
                create table if not exists blog_account_profile (
                    owner_id bigint primary key references auth_user(id) on delete cascade,
                    display_name varchar(50) not null default '',
                    bio varchar(500) not null default '',
                    avatar_png text not null default '')
                """);
    }

    /**
     * 显示当前账号的资料和设备，访客可以返回首页登录。
     *
     * @param request 页面请求
     * @return 完整页面
     */
    @GetMapping(PATH)
    ResponseEntity<String> get(HttpServletRequest request) {
        var session = request.getSession(false);
        String notice = session == null ? "" : string(session.getAttribute(NOTICE));
        if (session != null) {
            session.removeAttribute(NOTICE);
        }
        return view(request, 200, notice, "");
    }

    /**
     * 编辑资料。修改邮箱时要求再次核对密码，并撤销原邮箱的验证绑定。
     *
     * @param request 当前请求
     * @param displayName 用于资料页的显示名称
     * @param bio 纯文本资料简介
     * @param email 完成验证前不能用于恢复的邮箱
     * @param password 当前密码，仅在邮箱有变化时需要
     * @return 保存后跳转，错误时显示资料页
     */
    @PostMapping(PATH + "profile/")
    ResponseEntity<String> profile(
            HttpServletRequest request,
            @RequestParam String displayName,
            @RequestParam String bio,
            @RequestParam String email,
            @RequestParam(defaultValue = "") String password) {
        var account = account(request);
        if (account == null) {
            return denied(request);
        }
        String name = displayName.strip();
        String summary = bio.strip();
        String address = AccountMail.normalize(email);
        if (name.length() > MAX_DISPLAY_NAME
                || summary.length() > MAX_BIO
                || (!email.isBlank() && address.isEmpty())) {
            return view(request, 400, "", "请检查显示名称、简介和邮箱格式。");
        }
        long id = number(account.get("id"));
        boolean emailChanged = !address.equals(string(account.get("email")));
        if (emailChanged && !allowSensitive(request, id)) {
            return view(request, 429, "", "操作过于频繁，请稍后重试。");
        }
        if (emailChanged && !matches(password, account)) {
            return view(request, 400, "", "修改邮箱需要正确的当前密码。");
        }
        boolean accepted =
                db.transaction(
                        () -> {
                            int active =
                                    db.execute(
                                            """
                    update auth_user set email=? where id=? and email=? and password=? and is_active=true
                    """,
                                            address,
                                            id,
                                            account.get("email"),
                                            account.get("password"));
                            if (active != 1) {
                                return false;
                            }
                            db.execute(
                                    """
                    insert into blog_account_profile(owner_id,display_name,bio) values(?,?,?)
                    on conflict(owner_id) do update set display_name=excluded.display_name,bio=excluded.bio
                    """,
                                    id,
                                    name,
                                    summary);
                            if (emailChanged) {
                                mail.clear(id);
                            }
                            return true;
                        });
        if (!accepted) {
            return view(request, 409, "", "账号信息有更新，请重新检查后保存。");
        }
        return saved(request, emailChanged && !address.isEmpty() ? "资料已保存，请验证新邮箱。" : "资料已保存。");
    }

    /**
     * 接收图片后重新编码头像。
     *
     * @param request 当前请求
     * @param avatar 上传的原始位图
     * @return 保存后跳转，错误时显示资料页
     */
    @PostMapping(path = PATH + "avatar/", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    ResponseEntity<String> avatar(HttpServletRequest request, @RequestParam MultipartFile avatar) {
        var account = account(request);
        if (account == null) {
            return denied(request);
        }
        long id = number(account.get("id"));
        if (!access.rate(request, "account-avatar-" + id, TRY_LIMIT, TRY_WINDOW)) {
            return view(request, 429, "", "上传过于频繁，请稍后重试。");
        }
        String image;
        try {
            image = AccountAvatar.encode(avatar);
        } catch (IOException ex) {
            return view(request, 400, "", ex.getMessage());
        }
        boolean accepted =
                db.transaction(
                        () -> {
                            if (db.execute(
                                            """
                    update auth_user set last_login=last_login where id=? and password=? and is_active=true
                    """,
                                            id,
                                            account.get("password"))
                                    != 1) {
                                return false;
                            }
                            db.execute(
                                    """
                    insert into blog_account_profile(owner_id,avatar_png) values(?,?)
                    on conflict(owner_id) do update set avatar_png=excluded.avatar_png
                    """,
                                    id,
                                    image);
                            return true;
                        });
        return accepted ? saved(request, "头像已更新。") : denied(request);
    }

    /**
     * 当前账号专用的头像读取地址。
     *
     * @param request 当前请求
     * @return 头像图片，或无头像与未授权时的 404
     */
    @GetMapping(PATH + "avatar/")
    ResponseEntity<byte[]> avatar(HttpServletRequest request) {
        long id = access.user(request).id();
        if (id == 0) {
            return ResponseEntity.notFound().build();
        }
        var row = db.optional("select avatar_png from blog_account_profile where owner_id=?", id);
        String image = row == null ? "" : string(row.get("avatar_png"));
        if (image.isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        return ResponseEntity.ok()
                .header("X-Content-Type-Options", "nosniff")
                .contentType(MediaType.IMAGE_PNG)
                .body(Base64.getDecoder().decode(image));
    }

    /**
     * 移除当前账号的私人头像。
     *
     * @param request 当前请求
     * @return 跳转到资料页或登录提示
     */
    @PostMapping(PATH + "avatar/remove/")
    ResponseEntity<String> removeAvatar(HttpServletRequest request) {
        long id = access.user(request).id();
        if (id == 0) {
            return denied(request);
        }
        db.execute("update blog_account_profile set avatar_png='' where owner_id=?", id);
        return saved(request, "头像已移除。");
    }

    /**
     * 验证旧密码后替换密码版本。本次浏览器轮换会话，其余设备退出。
     *
     * @param request 当前请求
     * @param previous 当前密码
     * @param password 新密码
     * @param confirmation 新密码确认
     * @return 成功后跳转，错误时显示账户页
     */
    @PostMapping(PATH + "password/")
    ResponseEntity<String> password(
            HttpServletRequest request,
            @RequestParam String previous,
            @RequestParam String password,
            @RequestParam String confirmation) {
        var account = account(request);
        if (account == null) {
            return denied(request);
        }
        long id = number(account.get("id"));
        if (!allowSensitive(request, id)) {
            return view(request, 429, "", "操作过于频繁，请稍后重试。");
        }
        String error = checkNewPassword(password, confirmation, string(account.get("username")));
        if (!matches(previous, account) || error != null) {
            return view(request, 400, "", error == null ? "当前密码不正确。" : error);
        }
        String encoded = SessionGate.encodePassword(password);
        boolean changed =
                db.transaction(
                        () -> {
                            if (db.execute(
                                            "update auth_user set password=? where id=?"
                                                    + " and password=? and is_active=true",
                                            encoded,
                                            id,
                                            account.get("password"))
                                    != 1) {
                                return false;
                            }
                            access.revokeAll(id);
                            db.execute("delete from blog_account_token where owner_id=?", id);
                            LoginGuard.clearFailures(db, string(account.get("username")));
                            LoginGuard.event(
                                    db,
                                    id,
                                    string(account.get("username")),
                                    "password_change",
                                    "更新密码并撤销旧会话");
                            return true;
                        });
        if (!changed) {
            return view(request, 409, "", "账号密码已经更新，请重新登录。");
        }
        access.signIn(request, id, encoded);
        return saved(request, "密码已更新，其他设备已退出。");
    }

    /**
     * 撤销当前账号的指定设备，保持其他设备的独立会话。
     *
     * @param request 当前请求
     * @param device 当前账号设备列表中的标识
     * @return 撤销后的状态页
     */
    @PostMapping(PATH + "devices/revoke/")
    ResponseEntity<String> revoke(HttpServletRequest request, @RequestParam String device) {
        var account = access.user(request);
        long id = account.id();
        if (id == 0) {
            return denied(request);
        }
        if (!device.matches("[a-f0-9-]{36}")) {
            return view(request, 400, "", "设备标识无效。");
        }
        boolean revoked =
                db.transaction(
                        () -> {
                            if (!access.devices().revoke(id, device)) {
                                return false;
                            }
                            LoginGuard.event(db, id, account.name(), "device_revoke", "撤销登录设备");
                            return true;
                        });
        if (!revoked) {
            return view(request, 404, "", "该设备已退出或不可用。");
        }
        if (device.equals(access.devices().current(request))) {
            request.getSession().invalidate();
            return ReaderPages.redirect("/");
        }
        return saved(request, "指定设备已退出。");
    }

    /**
     * 将邮箱验证链接发送至当前账号的地址。
     *
     * @param request 当前请求
     * @return 邮件交付状态
     */
    @PostMapping(PATH + "email/")
    ResponseEntity<String> email(HttpServletRequest request) {
        var account = account(request);
        if (account == null) {
            return denied(request);
        }
        long id = number(account.get("id"));
        String email = string(account.get("email"));
        if (!mail.enabled()) {
            return view(request, 503, "", "站点尚未配置邮件发送。");
        }
        if (AccountMail.normalize(email).isEmpty()) {
            return view(request, 400, "", "请先保存有效的邮箱地址。");
        }
        if (mail.verified(id, email)) {
            return saved(request, "当前邮箱已经验证。");
        }
        if (!access.rate(request, "account-email", TRY_LIMIT, TRY_WINDOW)) {
            return view(request, 429, "", "发送过于频繁，请稍后重试。");
        }
        if (!mail.issue(account, "verify")) {
            return view(request, 503, "", "60 秒内已发送过验证邮件，或邮件服务暂不可用。请稍后重试。");
        }
        return saved(request, "请查收邮箱验证邮件。");
    }

    /**
     * 验证密码和账号名后注销账号。移除个人数据，匿名化必要的历史关联。
     *
     * @param request 当前请求
     * @param confirmation 手工输入的当前登录账号名
     * @param password 当前密码
     * @return 注销后返回首页，失败时显示具体原因
     */
    @PostMapping(PATH + "close/")
    ResponseEntity<String> close(
            HttpServletRequest request,
            @RequestParam String confirmation,
            @RequestParam String password) {
        var account = account(request);
        if (account == null) {
            return denied(request);
        }
        long id = number(account.get("id"));
        if (flag(account.get("is_superuser"))) {
            return view(request, 403, "", "超级管理员须先由其他管理员接管权限再注销。");
        }
        if (!allowSensitive(request, id)) {
            return view(request, 429, "", "操作过于频繁，请稍后重试。");
        }
        if (!account.get("username").equals(confirmation) || !matches(password, account)) {
            return view(request, 400, "", "请填写正确的用户名和当前密码。");
        }
        boolean closed =
                db.transaction(
                        () -> {
                            int changed =
                                    db.execute(
                                            """
                    update auth_user set username=?,password='!',email='',first_name='',last_name='',
                    is_active=false,is_staff=false,is_superuser=false,last_login=null
                    where id=? and username=? and password=? and is_active=true and is_superuser=false
                    """,
                                            "closed_" + UUID.randomUUID(),
                                            id,
                                            account.get("username"),
                                            account.get("password"));
                            if (changed != 1) {
                                return false;
                            }
                            for (String table :
                                    List.of("auth_user_groups", "auth_user_user_permissions")) {
                                db.execute("delete from " + table + " where user_id=?", id);
                            }
                            for (String table :
                                    List.of(
                                            "blog_account_profile",
                                            "blog_reader_progress",
                                            "blog_user_navigation")) {
                                db.execute("delete from " + table + " where owner_id=?", id);
                            }
                            comments.withdrawOwner(id);
                            db.execute("delete from blog_editor_draft where owner_id=?", id);
                            db.execute("delete from blog_post_preview where owner_id=?", id);
                            db.execute("delete from blog_inbox_preferences where owner_id=?", id);
                            mail.clear(id);
                            access.revokeAll(id);
                            db.execute("delete from blog_totp_step where owner_id=?", id);
                            LoginGuard.event(
                                    db,
                                    id,
                                    string(account.get("username")),
                                    "account_closed",
                                    "注销账号并清除个人资料");
                            return true;
                        });
        if (!closed) {
            return view(request, 409, "", "账号状态已经变化，请重新检查。");
        }
        request.getSession().invalidate();
        return ReaderPages.redirect("/");
    }

    /**
     * 验证新密码及其确认值。
     *
     * @param password 新密码
     * @param confirmation 重复输入
     * @param username 当前登录账号名
     * @return 不合格时的提示，合格时返回空
     */
    static String checkNewPassword(String password, String confirmation, String username) {
        if (!password.equals(confirmation)) {
            return "两次输入的密码不一致。";
        }
        if (password.length() > MAX_PASSWORD
                || password.isBlank()
                || !Studio.strongPassword(password, username)) {
            return "密码须为 8～128 个字符，不能只包含数字或使用常见密码。";
        }
        return null;
    }

    /**
     * 为当前登录用户读取账号信息，禁止按外部参数定位他人账号。
     *
     * @param request 当前请求
     * @return 当前启用账号行或空
     */
    private Map<String, Object> account(HttpServletRequest request) {
        long id = access.user(request).id();
        return id == 0
                ? null
                : db.optional(
                        "select id,username,password,email,is_superuser from auth_user where id=? and is_active=true",
                        id);
    }

    /**
     * 限制账户敏感操作的重复尝试。
     *
     * @param request 当前请求
     * @param id 账号主键
     * @return 可继续校验时为 true
     */
    private boolean allowSensitive(HttpServletRequest request, long id) {
        return access.rate(request, "account-sensitive-" + id, TRY_LIMIT, TRY_WINDOW);
    }

    /**
     * 核对当前密码，限制长输入的散列开销。
     *
     * @param password 用户填写的密码
     * @param account 当前账号行
     * @return 密码匹配时为 true
     */
    private boolean matches(String password, Map<String, Object> account) {
        return !password.isEmpty()
                && password.length() <= MAX_OLD_PASSWORD
                && SessionGate.checkPassword(password, string(account.get("password")));
    }

    /**
     * 渲染独立资料页面，敏感字段不放入 SSR 数据岛。
     *
     * @param request 当前请求
     * @param status HTTP 状态
     * @param notice 成功提示
     * @param error 错误提示
     * @return 账户页面
     */
    private ResponseEntity<String> view(
            HttpServletRequest request, int status, String notice, String error) {
        var account = account(request);
        var context =
                map(
                        "title",
                        "用户中心",
                        "noindex",
                        true,
                        "accountReady",
                        account != null,
                        "notice",
                        notice,
                        "error",
                        error,
                        "mailEnabled",
                        mail.enabled());
        if (account != null) {
            long id = number(account.get("id"));
            var profile =
                    db.optional(
                            """
                    select display_name,bio,length(avatar_png)>0 as has_avatar
                    from blog_account_profile where owner_id=?
                    """,
                            id);
            String email = string(account.get("email"));
            context.put(
                    "profile",
                    map(
                            "username",
                            account.get("username"),
                            "email",
                            email,
                            "displayName",
                            profile == null ? "" : string(profile.get("display_name")),
                            "bio",
                            profile == null ? "" : string(profile.get("bio")),
                            "avatar",
                            profile != null && flag(profile.get("has_avatar"))));
            context.put(
                    "devices", access.devices().list(request, id, string(account.get("password"))));
            context.put("verified", mail.verified(id, email));
            context.put("closeAllowed", !flag(account.get("is_superuser")));
        }
        return pages.page(
                request,
                "blog-account-center",
                context,
                status,
                Map.of("Referrer-Policy", "same-origin"));
    }

    /**
     * 显示登录提示。
     *
     * @param request 当前请求
     * @return HTTP 401 的个人中心界面
     */
    private ResponseEntity<String> denied(HttpServletRequest request) {
        return view(request, 401, "", "请先登录。");
    }

    /**
     * 完成成功的表单提交并跳转到查询页面。
     *
     * @param request 当前请求
     * @param message 操作提示
     * @return 个人中心重定向
     */
    private ResponseEntity<String> saved(HttpServletRequest request, String message) {
        request.getSession().setAttribute(NOTICE, message);
        return ReaderPages.redirect(PATH);
    }
}
