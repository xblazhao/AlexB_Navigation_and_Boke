package cn.alexb.blog;

import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.Database.number;
import static cn.alexb.blog.Database.string;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * 提供首页注册、登录和个人导航。登录使用原有用户表，注册不会授予任何后台权限。
 *
 * <p>创建日期 2026-12-16。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
class HomeAccounts {
    /** 用户名允许常用中文、字母、数字及中间的连接符。 */
    private static final Pattern NAME =
            Pattern.compile("[\\p{IsHan}a-zA-Z0-9][\\p{IsHan}a-zA-Z0-9_-]{1,31}");

    /** 防止重复尝试在一次请求中处理超长口令。 */
    private static final int MAX_PASSWORD = 128;

    /** 限制同一来源在十五分钟窗口内创建的账号数。 */
    private static final int REGISTER_LIMIT = 6;

    /** 登录和注册采用相同的计数窗口，单位为秒。 */
    private static final int WINDOW_SECONDS = 900;

    /** 个人添加的站点数量上限，另外保留最多三十个公共入口的位置。 */
    private static final int MAX_LINKS = 500;

    /** 导航分组最大字符数，与首页输入框一致。 */
    private static final int MAX_GROUP = 24;

    /** 限制单份导航快照大小，避免大量重复地址撑大页面。 */
    private static final int MAX_DATA = 600_000;

    /** 账号和导航数据共用站点数据库。 */
    private final Database db;

    /** 所属账号只从当前登录会话取得。 */
    private final SessionGate access;

    /** 将浏览器提交的导航解析为限定字段的映射。 */
    private final ObjectMapper json;

    /** 首页与后台共用的注册和登录策略。 */
    private final LoginGuard guard;

    /**
     * 首次启动时补充个人导航表，删除账号时随之删除个人偏好。
     *
     * @param db 站点数据库
     * @param access 当前请求的身份与权限服务
     * @param json JSON 解析器
     * @param guard 注册和身份验证策略
     */
    HomeAccounts(Database db, SessionGate access, ObjectMapper json, LoginGuard guard) {
        this.db = db;
        this.access = access;
        this.json = json;
        this.guard = guard;
        db.execute(
                """
                create table if not exists blog_user_navigation (
                    owner_id bigint primary key references auth_user(id) on delete cascade,
                    revision bigint not null,
                    preferences text not null)
                """);
        if (db.optional(
                        "select lower(username) as name from auth_user group by lower(username) having count(*)>1 limit 1")
                == null) {
            db.executeDdl(
                    "create unique index if not exists auth_user_username_case_unique on auth_user(lower(username))");
        }
    }

    /**
     * 新账号使用数据库唯一约束去重，成功后直接回到已登录的首页。
     *
     * @param request 本次注册请求
     * @param username 读者选择的用户名
     * @param password 注册口令原文，不去掉首尾空白
     * @param confirmation 二次确认的口令
     * @param invite 可选的站点注册邀请码
     * @return 注册成功返回 204，字段不合法或用户名冲突时返回提示
     */
    @PostMapping(
            path = "/account/register/",
            consumes = MediaType.APPLICATION_FORM_URLENCODED_VALUE)
    ResponseEntity<?> register(
            HttpServletRequest request,
            @RequestParam String username,
            @RequestParam String password,
            @RequestParam String confirmation,
            @RequestParam(name = "invite", required = false) String invite) {
        if (access.user(request).id() > 0) {
            return error(409, "已登录，请刷新首页。");
        }
        if (!access.rate(request, "home-register", REGISTER_LIMIT, WINDOW_SECONDS)) {
            return error(429, "注册过于频繁，请稍后再试。");
        }
        if (!guard.allowsRegistration(invite)) {
            return error(403, "closed".equals(guard.registration()) ? "本站暂未开放注册。" : "请填写有效的邀请码。");
        }
        String name = username.strip().toLowerCase(Locale.ROOT);
        if (!NAME.matcher(name).matches()) {
            return error(400, "用户名需为 2～32 位，以中文、字母或数字开头，可含下划线和短横线。");
        }
        if (!password.equals(confirmation)) {
            return error(400, "两次输入的密码不一致。");
        }
        if (password.length() > MAX_PASSWORD
                || password.isBlank()
                || !Studio.strongPassword(password, name)) {
            return error(400, "密码需为 8～128 位，不能为纯数字、常见密码或与用户名相同。");
        }
        if (db.optional("select id from auth_user where lower(username)=lower(?)", name) != null) {
            return error(409, "用户名已使用，请更换用户名或直接登录。");
        }
        var row =
                db.optional(
                        """
                        insert into auth_user(username,password,is_staff,is_active,is_superuser,
                                              first_name,last_name,email,date_joined)
                        values(?,?,false,true,false,'','','',?) on conflict(username) do nothing returning id
                        """,
                        name,
                        SessionGate.encodePassword(password),
                        Instant.now());
        if (row == null) {
            return error(409, "用户名已使用，请更换用户名或直接登录。");
        }
        access.signIn(request, number(row.get("id")));
        guard.event(number(row.get("id")), name, "注册成功", "首页");
        return ResponseEntity.noContent().build();
    }

    /**
     * 前台登录不要求工作人员身份，也不改变账号原有的后台权限。
     *
     * @param request 当前登录请求
     * @param username 登录名
     * @param password 表单中的口令
     * @param code 工作人员已启用时使用的一次性验证码
     * @return 成功返回 204，验证失败返回通用错误消息
     */
    @PostMapping(path = "/account/login/", consumes = MediaType.APPLICATION_FORM_URLENCODED_VALUE)
    ResponseEntity<?> login(
            HttpServletRequest request,
            @RequestParam String username,
            @RequestParam String password,
            @RequestParam(name = "code", required = false) String code) {
        int status = guard.authenticate(request, username, password, code, false);
        if (status == 429) {
            return error(status, "登录尝试过多，请 15 分钟后再试。");
        }
        if (status != 204) {
            return error(status, "无法登录，请核对用户名、密码及已启用的验证码。");
        }
        return ResponseEntity.noContent().build();
    }

    /**
     * 退出当前站点会话。下一次打开首页将使用访客导航。
     *
     * @param request 当前浏览器的退出请求
     * @return 退出完成的空响应
     */
    @PostMapping("/account/logout/")
    ResponseEntity<Void> logout(HttpServletRequest request) {
        var session = request.getSession(false);
        if (session != null) {
            var user = access.user(request);
            if (user.id() > 0) {
                guard.event(user.id(), user.name(), "退出登录", "首页");
            }
            session.invalidate();
        }
        return ResponseEntity.noContent().build();
    }

    /**
     * 首页首屏和后续同步使用相同的数据结构。主键用字符串传送，避免 JS 数值精度问题。
     *
     * @param user 已登录的当前账号
     * @return 登录名、账号标识、版本号和导航偏好，未自定义时偏好为空
     */
    Map<String, Object> snapshot(SessionGate.Account user) {
        var row =
                db.optional(
                        "select revision,preferences from blog_user_navigation where owner_id=?",
                        user.id());
        return map(
                "owner",
                Long.toString(user.id()),
                "name",
                user.name(),
                "revision",
                row == null ? "0" : string(row.get("revision")),
                "preferences",
                row == null ? null : db.jsonMap(row.get("preferences")));
    }

    /**
     * 重新聚焦标签页时取回其他设备保存的导航。
     *
     * @param request 当前页面请求
     * @return 本账号的导航快照，未登录时返回 401
     */
    @GetMapping("/account/navigation/")
    ResponseEntity<?> navigation(HttpServletRequest request) {
        var user = access.user(request);
        return user.id() == 0 ? error(401, "登录已过期，请重新登录。") : ResponseEntity.ok(snapshot(user));
    }

    /**
     * 仅在版本一致时接受整份修改。首次写入和已有记录更新都通过原子 SQL 防止并发覆盖。
     *
     * @param request 当前页面请求
     * @param owner 打开首页时的账号标识，只用于识别账号切换
     * @param revision 浏览器最后读到的版本
     * @param preferences 个人新增、隐藏和排序偏好
     * @return 新版本号，其他设备已修改或本机已切换账号时返回 409
     */
    @PostMapping(
            path = "/account/navigation/",
            consumes = MediaType.APPLICATION_FORM_URLENCODED_VALUE)
    ResponseEntity<?> save(
            HttpServletRequest request,
            @RequestParam String owner,
            @RequestParam long revision,
            @RequestParam String preferences) {
        var user = access.user(request);
        if (user.id() == 0) {
            return error(401, "登录已过期，请重新登录。");
        }
        if (!owner.equals(Long.toString(user.id()))) {
            return error(409, "登录账号已切换，请刷新首页。");
        }
        if (revision < 0 || revision == Long.MAX_VALUE || preferences.length() > MAX_DATA) {
            return error(400, "导航数据过大或版本无效。");
        }
        String data;
        try {
            data = validated(preferences);
        } catch (JsonProcessingException | IllegalArgumentException ex) {
            return error(400, "导航格式有误，请检查名称、分组、链接和数量。");
        }
        int written =
                revision == 0
                        ? db.execute(
                                "insert into blog_user_navigation(owner_id,revision,preferences) values(?,1,?)"
                                        + " on conflict(owner_id) do nothing",
                                user.id(),
                                data)
                        : db.execute(
                                "update blog_user_navigation set preferences=?,revision=revision+1"
                                        + " where owner_id=? and revision=?",
                                data,
                                user.id(),
                                revision);
        if (written != 1) {
            return error(409, "其他设备已更新导航，请先加载最新版本。");
        }
        return ResponseEntity.ok(map("revision", Long.toString(revision + 1)));
    }

    /**
     * 仅保留个人可编辑字段，不接受自定义的状态检查接口、图标脚本或权限标记。
     *
     * @param raw 客户端提交的完整导航偏好
     * @return 经字段校验和去重的 JSON 字符串
     * @throws JsonProcessingException JSON 结构不合法时
     * @throws IllegalArgumentException 字段长度、站点数或目标地址不符合要求时
     */
    private String validated(String raw) throws JsonProcessingException {
        var data = json.readValue(raw, new TypeReference<Map<String, Object>>() {});
        if (data == null
                || !(data.get("extra") instanceof List<?> extra)
                || extra.size() > MAX_LINKS) {
            throw new IllegalArgumentException();
        }
        var links = new ArrayList<Map<String, Object>>();
        var urls = new HashSet<String>();
        for (Object item : extra) {
            if (!(item instanceof Map<?, ?> link)
                    || !(link.get("url") instanceof String url)
                    || !HomeTools.validUrl(url)
                    || !urls.add(url)
                    || !(link.get("label") instanceof String label)
                    || label.isBlank()
                    || label.length() > HomeTools.MAX_LABEL
                    || !(link.get("group") instanceof String group)
                    || group.isBlank()
                    || group.length() > MAX_GROUP) {
                throw new IllegalArgumentException();
            }
            links.add(map("url", url, "label", label.strip(), "group", group.strip()));
        }
        return db.json(
                map(
                        "extra",
                        links,
                        "hidden",
                        addresses(data.get("hidden")),
                        "order",
                        addresses(data.get("order"))));
    }

    /**
     * 校验隐藏项和排序中的地址，保持原始先后顺序。
     *
     * @param raw 地址列表
     * @return 不含重复或无效地址的列表
     */
    private List<String> addresses(Object raw) {
        if (!(raw instanceof List<?> values) || values.size() > MAX_LINKS + HomeTools.MAX_LINKS) {
            throw new IllegalArgumentException();
        }
        var result = new ArrayList<String>();
        var seen = new HashSet<String>();
        for (Object value : values) {
            if (!(value instanceof String url) || !HomeTools.validUrl(url) || !seen.add(url)) {
                throw new IllegalArgumentException();
            }
            result.add(url);
        }
        return result;
    }

    /**
     * 统一账户表单和导航同步的错误响应。
     *
     * @param status HTTP 状态码
     * @param message 可直接展示的中文提示
     * @return 仅包含提示文本的 JSON 响应
     */
    private ResponseEntity<?> error(int status, String message) {
        return ResponseEntity.status(status).body(map("error", message));
    }
}
