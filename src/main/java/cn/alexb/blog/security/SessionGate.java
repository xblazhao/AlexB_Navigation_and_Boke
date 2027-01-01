package cn.alexb.blog.security;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.service.SitePresentation;

import jakarta.servlet.*;
import jakarta.servlet.http.*;

import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.net.URLDecoder;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.time.Instant;
import java.util.*;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/**
 * 处理管理会话、密码兼容、CSRF 及公网入口边界。
 *
 * <p>过滤器在控制器前建立请求访问边界。
 * 增加入口或表单时，联查 {@code BlogErrors} 的响应、现有会话 Cookie 以及 {@code AdminEntryTest} 覆盖的访问约定。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Component
@Order(5)
public class SessionGate extends OncePerRequestFilter {
    /**
     * 在设备活动时间更新时同步延长浏览器 Cookie 的有效期。
     *
     * @param request 已通过设备校验的请求
     */
    static void renewSessionCookie(HttpServletRequest request) {
        var session = request.getSession(false);
        var response = (HttpServletResponse) request.getAttribute("alexb.response");
        if (session == null || response == null || response.isCommitted()) {
            return;
        }
        var config = request.getServletContext().getSessionCookieConfig();
        var cookie = new Cookie(config.getName(), session.getId());
        cookie.setPath("/");
        cookie.setMaxAge(session.getMaxInactiveInterval());
        cookie.setHttpOnly(true);
        cookie.setSecure(config.isSecure() || request.isSecure());
        cookie.setAttribute("SameSite", "Lax");
        response.addCookie(cookie);
    }

    /** 为表单令牌和密码盐生成不可预测随机值的来源。 */
    private static final SecureRandom RANDOM = new SecureRandom();

    /** 无需验证 CSRF 的只读 HTTP 方法。 */
    private static final Set<String> SAFE = Set.of("GET", "HEAD", "OPTIONS");

    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 转发端口可使用配置的站点域名，直接访问仍按本机入口校验。 */
    private final PublicAddress publicAddress;

    /** 公开页面是否临时暂停服务。 */
    private final SitePresentation presentation;

    /** 管理前台和后台共用会话的登录设备。 */
    private final AccountDevices devices;

    /**
     * 按站点部署入口与账号权限为请求建立统一的访问上下文。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param publicAddress 生成对外链接时使用的站点地址服务
     * @param presentation 提供维护开关
     */
    SessionGate(Database db, BlogSettings settings, PublicAddress publicAddress, SitePresentation presentation) {
        this.publicAddress = publicAddress;
        this.presentation = presentation;
        this.db = db;
        this.settings = settings;
        this.devices = new AccountDevices(db);
    }

    /**
     * 当前请求的后台身份和授权快照，供模板与请求处理逻辑共用。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param id 站内账号主键
     * @param name 后台账号名
     * @param staff 是否为工作人员
     * @param superuser 是否拥有超级管理员权限
     * @param usable 是否设置了可用的口令
     * @param permissions 账号及所属群组授予的权限代码
     * @author Codex
     * @since 1.0.0
     */
    public record Account(
            long id,
            String name,
            boolean staff,
            boolean superuser,
            boolean usable,
            Set<String> permissions) {
        /**
         * 判断工作人员是否拥有指定的管理权限。
         *
         * @param permission 后台权限代码
         * @return 当前工作人员是否有权执行该操作
         */
        public boolean can(String permission) {
            return staff && (superuser || permissions.contains(permission));
        }

        /**
         * 接受对模型的浏览或编辑权限。
         *
         * @param model 用于匹配浏览或修改权限的模型键
         * @return 当前账号是否能够查看此类记录
         */
        public boolean view(String model) {
            return can("view_" + model) || can("change_" + model);
        }

        /**
         * 生成后台菜单和工具按钮需要的细粒度权限数据。
         *
         * @return 按应用和权限名称组织的模板开关
         */
        public Map<String, Object> templatePermissions() {
            var blog = new HashMap<String, Boolean>();
            for (var model :
                    List.of(
                            "post",
                            "comment",
                            "site",
                            "drivefile",
                            "librarybook",
                            "project",
                            "category",
                            "tag",
                            "link",
                            "page")) {
                for (var action : List.of("add", "view", "change", "delete")) {
                    var key = action + "_" + model;
                    blog.put(key, can(key));
                }
            }
            return map("blog", blog);
        }
    }

    /**
     * 读取本次请求的会话及账号关联权限。
     *
     * @param request 当前 HTTP 请求
     * @return 本次请求可复用的账号快照，未登录时返回访客身份
     */
    public Account user(HttpServletRequest request) {
        if (request.getAttribute("alexb.account") instanceof Account existing) {
            return existing;
        }
        String authorization = request.getHeader("Authorization");
        if (authorization != null && authorization.startsWith("Bearer ")) {
            String raw = authorization.substring(7).strip();
            Account bearer = raw.matches("abn_[A-Za-z0-9_-]{32,64}") ? tokenUser(request, raw) : null;
            if (bearer != null) {
                request.setAttribute("alexb.account", bearer);
                return bearer;
            }
            boolean syncRequest = request.getRequestURI().startsWith("/notebook-sync/");
            if (syncRequest) {
                Account guest = new Account(0, "", false, false, false, Set.of());
                request.setAttribute("alexb.account", guest);
                return guest;
            }
        }
        var session = request.getSession(false);
        Map<String, Object> row = null;
        if (session != null && session.getAttribute("uid") instanceof Long id) {
            row =
                    db.optional(
                            "SessionGateMapper.userSelectAuthUser",
                            id);
        }
        Account found = new Account(0, "", false, false, false, Set.of());
        if (row != null
                && flag(row.get("is_active"))
                && devices.active(request, number(row.get("id")), string(row.get("password")))) {
            long id = number(row.get("id"));
            var permissions = new HashSet<String>();
            var results =
                    db.rows(
                            "SessionGateMapper.userSelectAuthPermission",
                            id,
                            id);
            for (var perm : results) {
                if (Set.of("blog", "auth").contains(perm.get("app_label"))) {
                    permissions.add(string(perm.get("codename")));
                }
            }
            found =
                    new Account(
                            id,
                            string(row.get("username")),
                            flag(row.get("is_staff")),
                            flag(row.get("is_superuser")),
                            !string(row.get("password")).startsWith("!"),
                            permissions);
        }
        request.setAttribute("alexb.account", found);
        return found;
    }

    /**
     * 按 Bearer 令牌摘要读取仍然有效的员工身份，并写入同步来源标记。
     *
     * @param request 当前 HTTP 请求
     * @param raw 未落库的原始令牌
     * @return 令牌有效且账号仍为工作人员时返回身份快照，否则返回 null
     */
    private Account tokenUser(HttpServletRequest request, String raw) {
        Map<String, Object> row;
        try {
            row = db.optional("NotebookSyncMapper.tokenAuthSelect", AccountDevices.digest(raw));
        } catch (Database.DatabaseException failure) {
            return null;
        }
        if (row == null || !flag(row.get("is_staff")) || !flag(row.get("is_active"))) {
            return null;
        }
        long id = number(row.get("id"));
        var permissions = new HashSet<String>();
        for (var perm : db.rows("SessionGateMapper.userSelectAuthPermission", id, id)) {
            if (Set.of("blog", "auth").contains(perm.get("app_label"))) {
                permissions.add(string(perm.get("codename")));
            }
        }
        var found =
                new Account(
                        id,
                        string(row.get("username")),
                        true,
                        flag(row.get("is_superuser")),
                        !string(row.get("password")).startsWith("!"),
                        permissions);
        request.setAttribute("alexb.sync.token", string(row.get("token_id")));
        request.setAttribute("alexb.sync.origin", "device:" + string(row.get("device_id")));
        request.setAttribute("alexb.sync.device", string(row.get("device_id")));
        try {
            db.execute("NotebookSyncMapper.tokenTouch", string(row.get("token_id")));
        } catch (Database.DatabaseException ignored) {
            // 活动时间节流更新失败不影响本次认证。
        }
        return found;
    }

    /**
     * 直接输出不跳登录页的 JSON 拒绝响应。
     *
     * @param response 当前 HTTP 响应
     * @param status 401、403 等状态码
     * @param message 中文错误说明
     * @throws IOException 写入响应失败时
     */
    private static void rejectJson(HttpServletResponse response, int status, String message)
            throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write("{\"message\":\"" + message.replace("\"", "") + "\"}");
    }

    /**
     * 验证已有账号口令，更新登录时间并更换会话标识。
     *
     * @param request 当前 HTTP 请求
     * @param username 表单提交的账号名
     * @param password 本次登录表单提交的口令
     * @param staffOnly 后台登录仅接受工作人员，首页允许所有启用的账号
     * @return 是否成功建立对应入口允许的登录状态
     */
    boolean login(HttpServletRequest request, String username, String password, boolean staffOnly) {
        var matches =
                db.rows(
                        "SessionGateMapper.loginSelectAuthUser",
                        username.strip());
        var row = matches.size() == 1 ? matches.getFirst() : null;
        if (row == null
                || !checkPassword(password, string(row.get("password")))
                || (staffOnly && !flag(row.get("is_staff")))
                || !flag(row.get("is_active"))) {
            return false;
        }
        signIn(request, number(row.get("id")), string(row.get("password")));
        return true;
    }

    /**
     * 判断是否为工作人员主动切换的访客预览。
     *
     * @param request 当前页面请求
     * @return 工作人员带有访客预览参数时为真
     */
    public boolean guestView(HttpServletRequest request) {
        return user(request).staff() && "guest".equals(request.getParameter("mode"));
    }

    /**
     * 将已核验的账号绑定到新会话，避免账号切换时沿用旧用户的页面提示。
     *
     * @param request 当前注册或登录请求
     * @param id 已注册成功或验证通过的账号主键
     */
    public void signIn(HttpServletRequest request, long id) {
        var row = db.optional("SessionGateMapper.signInSelectAuthUser", id);
        if (row != null) {
            signIn(request, id, string(row.get("password")));
        }
    }

    /**
     * 为确认通过的密码版本创建会话。并发改密后本次会话会在下一次请求中失效。
     *
     * @param request 当前请求
     * @param id 已验证的账号主键
     * @param passwordMark 验证时读取的加盐密码摘要
     */
    public void signIn(HttpServletRequest request, long id, String passwordMark) {
        var previous = request.getSession(false);
        if (previous != null) {
            previous.invalidate();
        }
        var session = request.getSession(true);
        session.setAttribute("uid", id);
        devices.bind(request, id, passwordMark);
        request.removeAttribute("alexb.account");
        db.execute("SessionGateMapper.signInUpdateAuthUser", Instant.now(), id);
    }

    /**
     * 共享当前账号的设备查询和撤销逻辑。
     *
     * @return 登录设备管理器
     */
    public AccountDevices devices() {
        return devices;
    }

    /**
     * 从所有已登录浏览器注销指定用户。
     *
     * @param owner 指定账号主键
     */
    public void revokeAll(long owner) {
        devices.revokeAll(owner);
    }

    /**
     * 判断当前访问是否经过独立公网转发入口。
     *
     * @param request 当前访问
     * @return 转发入口访问时为 true
     */
    public boolean forwarded(HttpServletRequest request) {
        return settings.multipleListeners() && request.getLocalPort() == BlogSettings.FORWARD_API_PORT;
    }

    /**
     * 对页面提供防跨站请求所需的令牌。
     *
     * @param request 当前 HTTP 请求
     * @return 供当前页面提交表单时使用的令牌
     */
    public String csrf(HttpServletRequest request) {
        var response = (HttpServletResponse) request.getAttribute("alexb.response");
        if (response == null) {
            return "";
        }
        var token = request.getAttribute("alexb.csrf");
        if (token instanceof String value) {
            return value;
        }
        String existing = cookie(request, "csrftoken");
        if (!existing.matches("[a-zA-Z0-9_-]{32,64}")) {
            byte[] random = new byte[24];
            RANDOM.nextBytes(random);
            existing = Base64.getUrlEncoder().withoutPadding().encodeToString(random);
            var cookie = new Cookie("csrftoken", existing);
            cookie.setPath("/");
            cookie.setAttribute("SameSite", "Lax");
            cookie.setSecure(request.isSecure());
            cookie.setMaxAge(31449600);
            response.addCookie(cookie);
            response.addHeader("Vary", "Cookie");
        }
        request.setAttribute("alexb.csrf", existing);
        return existing;
    }

    /**
     * 从请求中查找指定 Cookie。
     *
     * @param request 当前 HTTP 请求
     * @param name 需要读取的 Cookie 名称
     * @return 首个同名 Cookie 的值，未提供时为空字符串
     */
    private static String cookie(HttpServletRequest request, String name) {
        if (request.getCookies() != null) {
            for (var cookie : request.getCookies()) {
                if (cookie.getName().equals(name)) {
                    return cookie.getValue();
                }
            }
        }
        return "";
    }

    /**
     * 核对表单或请求头令牌与浏览器会话及来源。
     *
     * @param request 当前 HTTP 请求
     * @return 当前提交的来源与校验信息是否符合要求
     */
    private boolean validCsrf(HttpServletRequest request) {
        String expected = cookie(request, "csrftoken");
        String supplied = request.getHeader("X-CSRFToken");
        if (supplied == null) {
            supplied = request.getParameter("csrfmiddlewaretoken");
        }
        if (!expected.matches("[a-zA-Z0-9_-]{32,64}")
                || supplied == null
                || !MessageDigest.isEqual(
                        expected.getBytes(StandardCharsets.UTF_8),
                        supplied.getBytes(StandardCharsets.UTF_8))) {
            return false;
        }
        var origin = request.getHeader("Origin");
        if (origin != null) {
            return matchesOrigin(request, origin);
        }
        if (!request.isSecure()) {
            return true;
        }
        try {
            URI referer = URI.create(string(request.getHeader("Referer")));
            return matchesOrigin(request, referer.getScheme() + "://" + referer.getRawAuthority());
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    /**
     * 通过 FRP 提交时使用已配置的公网来源，直连表单保持本机来源判断。
     *
     * @param request 提供实际监听端口的请求
     * @param origin 浏览器报告的来源
     * @return 该来源是否适用于当前入口
     */
    private boolean matchesOrigin(HttpServletRequest request, String origin) {
        if (forwarded(request)) {
            return !origin.isBlank()
                    && (origin.equals(publicAddress.configured())
                            || origin.equals(settings.tunnelUrl()));
        }
        return origin.equals(settings.origin(request));
    }

    /**
     * 在业务控制器前限制公网入口、写操作及后台会话。
     *
     * @param request 当前 HTTP 请求
     * @param response 用于发送跳转或拒绝响应的输出对象
     * @param chain 当前请求通过校验后交给的后续过滤器
     * @throws IOException 写入响应或传递请求时出现输入输出错误
     * @throws ServletException 后续过滤器或控制器无法处理请求时
     */
    @Override
    protected void doFilterInternal(
            HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws IOException, ServletException {
        request.setCharacterEncoding("UTF-8");
        request.setAttribute("alexb.response", response);
        if (!settings.allowedHost(request) && !publicAddress.matchesForwardedHost(request)) {
            response.sendError(400);
            return;
        }
        var path = normalizedPath(request);
        if (path == null) {
            response.sendError(400);
            return;
        }
        var method = request.getMethod();
        boolean read = Set.of("GET", "HEAD", "OPTIONS").contains(method);
        boolean admin = path.equals("/admin") || path.startsWith("/admin/");
        boolean account = path.startsWith("/account/");
        boolean syncPath = path.startsWith("/notebook-sync/");
        if (syncPath) {
            response.setHeader("X-Robots-Tag", "noindex");
            response.setHeader("Cache-Control", "no-store");
        }
        if (forwarded(request)) {
            // 转发入口允许账号、笔记本同步和后台写入，公开文章下的评论仍按只读处理。
            if (!read && !admin && !account && !syncPath) {
                response.setHeader("Allow", "GET, HEAD, OPTIONS");
                response.sendError(405);
                return;
            }
        }
        if (admin || account) {
            response.setHeader("X-Robots-Tag", "noindex, nofollow");
            response.setHeader(
                    "Cache-Control", "max-age=0, no-cache, no-store, must-revalidate, private");
        }
        if (read && (path.equals("/admin") || path.equals("/admin/login"))) {
            var query = request.getQueryString();
            response.sendRedirect(path + "/" + (query == null ? "" : "?" + query));
            return;
        }
        String authorization = request.getHeader("Authorization");
        // 网页表单用 CSRF 令牌确认提交来源。同步客户端使用独立的 Bearer 身份，下面还要检查账号和工作人员权限。
        boolean bearerCsrf = syncPath
                && authorization != null
                && authorization.startsWith("Bearer ");
        if (!SAFE.contains(request.getMethod())
                && !request.getMethod().equals("TRACE")
                && !bearerCsrf
                && !validCsrf(request)) {
            if (syncPath) {
                rejectJson(response, 403, "CSRF 校验失败，请携带有效令牌。");
            } else {
                response.sendError(403);
            }
            return;
        }
        if (syncPath && !user(request).staff()) {
            Account actor = user(request);
            rejectJson(
                    response,
                    actor.id() == 0 ? 401 : 403,
                    actor.id() == 0 ? "同步身份无效或已过期，请重新配对。" : "笔记本同步仅对工作人员开放。");
            return;
        }
        // 这里只判断能否进入后台。查看、修改或删除具体记录，还要在对应控制器检查模型权限。
        if (admin && !path.equals("/admin/login/") && !user(request).staff()) {
            var destination =
                    (path.equals("/admin") ? "/admin/" : path)
                            + (request.getQueryString() == null ? "" : "?" + request.getQueryString());
            response.sendRedirect(
                    "/admin/login/?next=" + BlogContent.path(destination).replace("%2F", "/"));
            return;
        }
        if (!admin && !account && !syncPath && !path.startsWith("/static/") && !path.equals("/offline-worker.js")
                && !path.equals("/offline/") && !path.startsWith("/offline/entry/")
                && !path.equals("/preview/post/") && !path.startsWith("/preview/post/view/")
                && presentation.maintenance() && !user(request).staff()) {
            response.setStatus(503);
            response.setContentType("text/html;charset=UTF-8");
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("X-Robots-Tag", "noindex");
            response.setHeader("Retry-After", "1800");
            if ("GET".equals(method)) {
                response.getWriter().write("""
                        <!doctype html><html lang="zh-CN"><meta charset="utf-8">
                        <meta name="viewport" content="width=device-width,initial-scale=1">
                        <title>站点维护中</title><script src="/static/blog/theme.js"></script>
                        <link rel="icon" href="/static/blog/yunqi/favicon.png">
                        <link rel="stylesheet" href="/static/blog/palette.css">
                        <link rel="stylesheet" href="/static/blog/pwa/reader.css">
                        <main class="offline-sheet"><header><h1>站点维护中</h1></header><p>请稍后再访问。</p>
                        <a href="/admin/login/">工作人员登录</a></main></html>
                        """);
            }
            return;
        }
        chain.doFilter(request, response);
    }

    /**
     * 在固定时间桶内登记来自同一地址的操作频率。
     *
     * @param request 当前 HTTP 请求
     * @param action 区分不同业务操作的计数名称
     * @param limit 单个时间窗口内的上限
     * @param window 统计窗口长度，单位为秒
     * @return 本次操作是否仍处于允许的频次范围内
     */
    public boolean rate(HttpServletRequest request, String action, int limit, int window) {
        long bucket = Instant.now().getEpochSecond() / window;
        String merged = action + "/" + rateClient(request) + "/" + bucket;
        String key;
        try {
            key =
                    HexFormat.of()
                            .formatHex(
                                    MessageDigest.getInstance("SHA-256")
                                            .digest(merged.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
        return db.transaction(
                () -> {
                    db.execute(
                            "SessionGateMapper.rateInsertRatebucket",
                            key,
                            Instant.ofEpochSecond((bucket + 1) * window));
                    return db.execute(
                                    "SessionGateMapper.rateUpdateRatebucket",
                                    key,
                                    limit)
                            != 0;
                });
    }

    /**
     * 仅信任显式登记的代理地址。FRP 原始 TCP 入口没有客户端地址头时按会话隔离限流桶。
     *
     * @param request 当前请求
     * @return 用于本次操作限流的客户端标识
     */
    String rateClient(HttpServletRequest request) {
        String remote = request.getRemoteAddr();
        var trusted =
                Arrays.stream(settings.get("BLOG_TRUSTED_PROXIES", "").split(","))
                        .map(String::strip)
                        .filter(value -> !value.isEmpty())
                        .collect(java.util.stream.Collectors.toSet());
        if (trusted.contains(remote)) {
            String forwardedFor = request.getHeader("X-Forwarded-For");
            if (forwardedFor != null && !forwardedFor.isBlank()) {
                var chain = Arrays.stream(forwardedFor.split(","))
                        .map(String::strip)
                        .filter(value -> value.matches("[0-9a-fA-F:.]{3,64}"))
                        .toList();
                for (int index = chain.size() - 1; index >= 0; index--) {
                    String candidate = chain.get(index);
                    if (!trusted.contains(candidate)) {
                        return candidate;
                    }
                }
            }
            String real = request.getHeader("X-Real-IP");
            if (real != null && real.strip().matches("[0-9a-fA-F:.]{3,64}")) {
                return real.strip();
            }
        }
        if (forwarded(request)) {
            return remote + "/session/" + request.getSession(true).getId();
        }
        return remote;
    }

    /**
     * 对原始 URI 解码、去除矩阵参数并拒绝路径穿越或二次编码。
     *
     * @param request 本次 HTTP 请求
     * @return 规范化路径，输入不安全或无法解码时返回 null
     */
    private static String normalizedPath(HttpServletRequest request) {
        String raw = request.getRequestURI();
        String context = request.getContextPath();
        if (!context.isEmpty() && raw.startsWith(context)) {
            raw = raw.substring(context.length());
        }
        try {
            String decoded = URLDecoder.decode(raw.replace("+", "%2B"), StandardCharsets.UTF_8);
            if (!decoded.startsWith("/") || decoded.contains("\\") || decoded.contains("%")) {
                return null;
            }
            var clean = new ArrayList<String>();
            for (String segment : decoded.split("/", -1)) {
                String plain = segment.split(";", 2)[0];
                if (plain.equals("..") || plain.equals(".")) {
                    return null;
                }
                clean.add(plain);
            }
            return String.join("/", clean);
        } catch (IllegalArgumentException ex) {
            return null;
        }
    }

    /**
     * 验证旧库中 Django 格式的密码散列。
     *
     * @param password 用户本次输入的口令
     * @param hash 历史账号表保存的编码结果
     * @return 本次输入是否与账号保存的凭据相符
     */
    public static boolean checkPassword(String password, String hash) {
        var values = hash.split("\\$", 4);
        if (values.length != 4 || !values[0].equals("pbkdf2_sha256")) {
            return false;
        }
        try {
            int rounds = Integer.parseInt(values[1]);
            if (rounds <= 0 || rounds > 25_000_000) {
                return false;
            }
            return MessageDigest.isEqual(
                    Base64.getDecoder().decode(values[3]), pbkdf2(password, values[2], rounds));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    /**
     * 用随机盐生成与历史账户表兼容的口令散列。
     *
     * @param password 用户本次设置的新口令
     * @return 可供账号表保存的编码字符串
     */
    public static String encodePassword(String password) {
        var salt = new StringBuilder();
        var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
        for (int i = 0; i < 22; i++) {
            salt.append(alphabet.charAt(RANDOM.nextInt(alphabet.length())));
        }
        int rounds = 1_000_000;
        return "pbkdf2_sha256$"
                + rounds
                + "$"
                + salt
                + "$"
                + Base64.getEncoder().encodeToString(pbkdf2(password, salt.toString(), rounds));
    }

    /**
     * 按账号记录中的参数派生口令摘要，供设置和校验口令的流程共用。
     *
     * @param password 待处理的口令
     * @param salt 该账号当前使用的盐值
     * @param rounds 编码记录指定的迭代次数
     * @return 供账号口令编码或校验使用的派生结果
     */
    private static byte[] pbkdf2(String password, String salt, int rounds) {
        var spec =
                new PBEKeySpec(
                        password.toCharArray(), salt.getBytes(StandardCharsets.UTF_8), rounds, 256);
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                    .generateSecret(spec)
                    .getEncoded();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        } finally {
            spec.clearPassword();
        }
    }
}
