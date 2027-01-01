package cn.alexb.blog.web;

import static cn.alexb.blog.web.CatalogPages.*;
import static cn.alexb.blog.dao.Database.*;
import static cn.alexb.blog.web.ReaderPages.*;

import cn.alexb.blog.dao.Database;
import cn.alexb.blog.manager.Analytics;
import cn.alexb.blog.security.LoginGuard;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.view.Pages;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.time.*;
import java.util.*;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/**
 * 提供写作后台、登录以及其他后台页面共用的布局数据。
 *
 * <p>模型注册表为 {@link StudioLists}、{@link StudioModels} 和 {@link cn.alexb.blog.security.AdminRoles} 提供共享的模型标识。
 * 新增后台入口时核对权限、导航和标题。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@RestController
public class Studio {
    /**
     * 描述注册到后台的业务模型及其路由。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param app 后台所属应用标识
     * @param key 列表与编辑路径中的模型键
     * @param label 后台导航显示名
     * @param table 用于查询和保存的数据库表
     * @param display 用于辨认单条记录的主要显示字段
     * @author Codex
     * @since 1.0.0
     */
    public record Model(String app, String key, String label, String table, String display) {
        /**
         * 生成后台模型列表入口。
         *
         * @return 当前模型在后台的列表路径
         */
        String root() {
            return "/admin/" + app + "/" + key + "/";
        }

        /**
         * 生成一条模型记录的编辑入口。
         *
         * @param pk 模型记录的主键
         * @return 指定记录的后台修改路径
         */
        public String change(Object pk) {
            return root() + pk + "/change/";
        }

        /**
         * 生成该模型的新增入口。
         *
         * @return 当前模型的新增表单路径
         */
        public String add() {
            return root() + "add/";
        }
    }

    /** 后台可管理模型的注册表，统一决定应用、路径、表名和展示列。 */
    public static final List<Model> MODELS =
            List.of(
                    new Model("blog", "post", "文章与笔记", "blog_post", "title"),
                    new Model("blog", "comment", "评论审核", "blog_comment", "name"),
                    new Model("blog", "project", "项目", "blog_project", "name"),
                    new Model("blog", "site", "站点设置", "blog_site", "name"),
                    new Model("blog", "drivefile", "网盘", "blog_drivefile", "name"),
                    new Model("blog", "librarybook", "图书馆书目", "blog_librarybook", "title"),
                    new Model("blog", "category", "分类", "blog_category", "name"),
                    new Model("blog", "tag", "标签", "blog_tag", "name"),
                    new Model("blog", "link", "友链", "blog_link", "name"),
                    new Model("blog", "page", "独立页面", "blog_page", "title"),
                    new Model("auth", "user", "用户管理", "auth_user", "username"),
                    new Model("auth", "group", "角色管理", "auth_group", "name"));

    /**
     * 只在服务端注册的模型中查找后台入口。
     *
     * @param app 后台路径中的应用标识，如 blog 或 auth
     * @param key 模型在应用内的路径键
     * @return 服务端登记的模型定义，未匹配时为 {@code null}
     */
    public static Model lookup(String app, String key) {
        return MODELS.stream()
                .filter(model -> model.app().equals(app) && model.key().equals(key))
                .findFirst()
                .orElse(null);
    }

    /**
     * 回到当前模型列表并保留搜索、排序、分页和已知筛选条件。
     *
     * @param request 刚完成写操作的请求
     * @param model 当前对象模型
     * @return 站内且仅指向当前模型列表的地址
     */
    public static String listReturn(HttpServletRequest request, Model model) {
        String provided = param(request, "list_return");
        if (!provided.isBlank()) {
            try {
                URI uri = URI.create(provided);
                if (!uri.isAbsolute()
                        && uri.getRawAuthority() == null
                        && uri.getRawFragment() == null
                        && model.root().equals(uri.getPath())) {
                    return provided;
                }
            } catch (IllegalArgumentException ignored) {
                // 不信任表单携带的返回链接，按当前筛选条件重新生成。
            }
        }
        var allowed = new HashSet<>(List.of("q", "o", "p", "_facets"));
        allowed.addAll(
                switch (model.key()) {
                    case "post" -> Set.of("publication", "kind__exact", "category__id__exact",
                            "pinned__exact", "allow_comments__exact",
                            "updated__year", "updated__month", "updated__day");
                    case "comment" -> Set.of("status__exact");
                    case "project", "page" -> Set.of("public__exact");
                    case "librarybook" -> Set.of("reading_status__exact");
                    case "user" -> Set.of("is_staff__exact", "is_active__exact", "is_superuser__exact");
                    case "drivefile" -> Set.of("shared");
                    default -> Set.of();
                });
        var parts = new ArrayList<String>();
        request.getParameterMap().forEach(
                (key, values) -> {
                    if (allowed.contains(key) && values.length > 0) {
                        for (String value : values) {
                            parts.add(URLEncoder.encode(key, StandardCharsets.UTF_8)
                                    + "=" + URLEncoder.encode(value, StandardCharsets.UTF_8));
                        }
                    }
                });
        return model.root() + (parts.isEmpty() ? "" : "?" + String.join("&", parts));
    }

    /**
     * 解析可选整数参数，格式非法时使用调用方回退值。
     *
     * @param value 原始参数文本
     * @param fallback 无法解析时使用的整数
     * @return 十进制整数或解析失败时的后备值
     */
    static int integer(String value, int fallback) {
        try {
            return Integer.parseInt(value);
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 为当前视图提供页面数据的响应入口。 */
    private final Pages pages;

    /** 验证会话、CSRF 与工作人员权限的过滤器。 */
    private final SessionGate access;

    /** 文章访问与后台工作台统计服务。 */
    private final Analytics analytics;

    /** 首页和写作后台共用的登录限制及验证码校验。 */
    private final LoginGuard loginGuard;

    /**
     * 组织后台公共页面、会话提示和工作台统计。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param pages 组装页面 JSON 模型和响应头的服务
     * @param access 当前账号和后台访问权限的查询入口
     * @param analytics 文章访问量的记录与汇总服务
     * @param loginGuard 登录限制及验证码校验
     */
    Studio(
            Database db,
            Pages pages,
            SessionGate access,
            Analytics analytics,
            LoginGuard loginGuard) {
        this.db = db;
        this.pages = pages;
        this.access = access;
        this.analytics = analytics;
        this.loginGuard = loginGuard;
    }

    /**
     * 显示后台登录界面或验证账号后返回目标页。
     *
     * @param req 本次页面或接口请求
     * @return 登录表单、验证失败提示或登录成功后的站内跳转
     */
    @RequestMapping(
            path = "/admin/login/",
            method = {RequestMethod.GET, RequestMethod.HEAD, RequestMethod.POST})
    ResponseEntity<String> login(HttpServletRequest req) {
        String next = safeNext(param(req, "next"));
        if (!req.getMethod().equals("POST") && access.user(req).staff()) {
            return redirect("/admin/");
        }
        String user = param(req, "username");
        String error = "";
        if (req.getMethod().equals("POST")) {
            int status =
                    loginGuard.authenticate(
                            req,
                            user,
                            string(req.getParameter("password")),
                            req.getParameter("code"),
                            true);
            if (status == 204) {
                return redirect(next);
            }
            error = status == 429 ? "登录尝试过多，请 15 分钟后再试。" : "无法登录，请核对工作人员账号、密码及已启用的验证码。";
        }
        return view(
                req,
                "login",
                map(
                        "title",
                        "登录",
                        "next",
                        next,
                        "app_path",
                        "/admin/login/",
                        "username",
                        user,
                        "error",
                        error,
                        "body_class",
                        "studio-login",
                        "display_title",
                        false,
                        "breadcrumbs",
                        false));
    }

    /**
     * 返回旧后台日期控件等使用的中文词典。
     *
     * @return 后台日期、时间与多选控件共用的本地化脚本
     */
    @GetMapping(value = "/admin/jsi18n/", produces = "text/javascript;charset=UTF-8")
    org.springframework.core.io.Resource javascriptTranslations() {
        return new org.springframework.core.io.ClassPathResource("static/blog/admin-i18n.js");
    }

    /**
     * 销毁当前后台会话并显示退出提示。
     *
     * @param req 本次页面或接口请求
     * @return 后台退出确认或已退出页面
     */
    @PostMapping("/admin/logout/")
    ResponseEntity<String> logout(HttpServletRequest req) {
        var operator = access.user(req);
        if (operator.id() > 0) {
            loginGuard.event(operator.id(), operator.name(), "退出登录", "写作后台");
        }
        var session = req.getSession(false);
        if (session != null) {
            session.invalidate();
        }
        req.removeAttribute("alexb.account");
        return view(
                req,
                "message",
                map(
                        "title",
                        "已退出登录",
                        "message",
                        "当前设备已退出写作后台。",
                        "breadcrumbs",
                        false,
                        "message_link",
                        "重新登录",
                        "message_url",
                        "/admin/login/"));
    }

    /**
     * 汇总待写内容、计划发布、评论审核和后台入口。
     *
     * @param req 本次页面或接口请求
     * @return 当前工作人员可见的工作台及统计摘要
     */
    @GetMapping({"/admin/", "/admin/blog/", "/admin/auth/"})
    ResponseEntity<String> home(HttpServletRequest req) {
        var account = access.user(req);
        boolean authApp = req.getRequestURI().equals("/admin/auth/");
        boolean app = authApp || req.getRequestURI().equals("/admin/blog/");
        if (authApp
                && !account.view("user")
                && !account.view("group")
                && !account.can("add_user")) {
            return forbidden();
        }
        var model =
                map(
                        "title",
                        authApp ? "用户与角色" : app ? "内容管理" : "写作工作台",
                        "display_title",
                        app,
                        "breadcrumbs",
                        app,
                        "route_name",
                        app ? "app_list" : "index");
        var modules = new ArrayList<Map<String, Object>>();
        for (var item : MODELS) {
            if (app && !item.app().equals(authApp ? "auth" : "blog")) {
                continue;
            }
            boolean canAdd =
                    account.can("add_" + item.key())
                            && !Set.of("site", "comment").contains(item.key())
                            && (!item.key().equals("group") || account.superuser());
            if (app && (account.view(item.key()) || canAdd)
                    || !app && canAdd && !account.view(item.key())) {
                modules.add(
                        map(
                                "name",
                                item.label(),
                                "admin_url",
                                account.view(item.key()) ? item.root() : null,
                                "add_url",
                                canAdd ? item.add() : null));
            }
        }
        model.put(
                "app_list",
                modules.isEmpty()
                        ? List.of()
                        : List.of(
                                map(
                                        "models",
                                        modules,
                                        "label",
                                        authApp ? "用户与角色" : app ? "内容管理" : "快捷新增",
                                        "url",
                                        authApp ? "/admin/auth/" : "/admin/blog/")));
        if (app) {
            return view(req, "app", model);
        }
        if (account.view("post")) {
            var posts = db.rows("StudioMapper.homeSelectPost");
            for (var post : posts) {
                post.put("pk", post.get("id"));
                post.put("get_kind_display", BlogContent.KINDS.get(post.get("kind")));
            }
            var now = Instant.now();
            var draft =
                    select(posts, p -> "draft".equals(p.get("status"))).stream()
                            .sorted(
                                    Comparator.comparing(
                                                    (Map<String, Object> p) ->
                                                            string(p.get("updated")))
                                            .reversed())
                            .toList();
            var queued =
                    select(
                            posts,
                            p ->
                                    "scheduled".equals(p.get("status"))
                                            && p.get("publish_at") != null
                                            && instant(p.get("publish_at")).isAfter(now));
            model.put(
                    "post_counts",
                    map(
                            "drafts",
                            draft.size(),
                            "scheduled",
                            queued.size(),
                            "published",
                            posts.stream().filter(post -> BlogContent.isLive(post, now)).count(),
                            "trash",
                            posts.stream().filter(p -> "trash".equals(p.get("status"))).count()));
            model.put("recent_drafts", BlogContent.take(draft, 5));
            if (draft.isEmpty()) {
                // 没有草稿时，个人作者仍可从工作台直接打开最近编辑的公开文章。
                model.put(
                        "recent_articles",
                        posts.stream()
                                .filter(post -> BlogContent.isLive(post, now))
                                .sorted(
                                        Comparator.comparing(
                                                        (Map<String, Object> p) ->
                                                                instant(p.get("updated")))
                                                .thenComparingLong(p -> number(p.get("id")))
                                                .reversed())
                                .limit(4)
                                .toList());
            }
            model.put(
                    "scheduled_posts",
                    queued.stream().sorted(BlogContent.NEWEST.reversed()).limit(5).toList());
            model.putAll(analytics.dashboard());
        }
        if (account.view("comment")) {
            var pending =
                    db.rows("StudioMapper.homeSelectComment");
            for (var row : pending) {
                row.put("pk", row.get("id"));
                row.put("post", row.get("title"));
            }
            model.put("pending_comments", BlogContent.take(pending, 5));
            model.put("moderation", pending.size());
        }
        if (account.superuser()) {
            model.put("operations", analytics.operations());
        }
        return view(req, "studio_index", model);
    }

    /**
     * 核对当前口令并保存新口令。
     *
     * @param req 本次页面或接口请求
     * @return 修改表单、字段错误或修改成功后的跳转
     */
    @RequestMapping(
            path = "/admin/password_change/",
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> password(HttpServletRequest req) {
        var account = access.user(req);
        var rows = new ArrayList<Map<String, Object>>();
        rows.add(field("old_password", "旧密码", "password", "", true, 128));
        rows.add(field("new_password1", "新密码", "password", "", true, 128));
        rows.add(field("new_password2", "新密码确认", "password", "", true, 128));
        Map<String, Object> errors = map();
        if (req.getMethod().equals("POST")) {
            var row = db.optional("StudioMapper.passwordSelectAuthUser", account.id());
            if (!SessionGate.checkPassword(
                    string(req.getParameter("old_password")), string(row.get("password")))) {
                errors.put("old_password", "您的旧密码输入不正确。请重新输入。");
            }
            var first = string(req.getParameter("new_password1"));
            var second = string(req.getParameter("new_password2"));
            if (!first.equals(second)) {
                errors.put("new_password2", "两次输入的密码不一致。");
            } else if (first.length() > 128 || !strongPassword(first, account.name())) {
                errors.put("new_password2", "密码须为 8～128 个字符，不能全部为数字、过于常见或与用户名过于相似。");
            }
            if (errors.isEmpty()) {
                db.execute(
                        "StudioMapper.passwordUpdateAuthUser",
                        SessionGate.encodePassword(first),
                        account.id());
                access.revokeAll(account.id());
                db.execute(
                        "StudioMapper.passwordDeleteLoginFailure",
                        LoginGuard.accountKey(account.name()));
                access.signIn(req, account.id());
                flash(req, "success", "您的密码已设置。");
                return redirect("/admin/password_change/done/");
            }
        }
        return view(
                req,
                "form",
                form(
                        "修改密码",
                        "password_change_form",
                        List.of(section("", rows)),
                        errors,
                        true,
                        List.of(),
                        false,
                        "",
                        false,
                        false,
                        false,
                        0));
    }

    /**
     * 显示密码修改成功页面。
     *
     * @param req 本次页面或接口请求
     * @return 密码变更确认页
     */
    @GetMapping("/admin/password_change/done/")
    ResponseEntity<String> changed(HttpServletRequest req) {
        return view(
                req,
                "message",
                map(
                        "title",
                        "密码修改成功",
                        "message",
                        "您的密码已设置。",
                        "message_link",
                        "返回工作台",
                        "message_url",
                        "/admin/"));
    }

    /**
     * 补齐通用后台上下文以及一次性结果提示。
     *
     * @param req 本次页面或接口请求
     * @param name 不含 admin 前缀的后台模板名
     * @param data 需要补充账号、面包屑和提示信息的页面数据
     * @return 供网关和 Vue 后台外壳使用的 JSON 页面模型
     */
    public ResponseEntity<String> view(HttpServletRequest req, String name, Map<String, Object> data) {
        data.putIfAbsent("breadcrumbs", true);
        var account = access.user(req);
        data.put(
                "studio_links",
                account.staff() ? navigation(req.getRequestURI(), account) : List.of());
        var session = req.getSession(false);
        if (session != null && session.getAttribute("studio.flash") instanceof Map<?, ?> value) {
            data.put("messages", List.of(value));
            session.removeAttribute("studio.flash");
        }
        if (session != null && session.getAttribute("studio.savedDraft") instanceof String saved) {
            data.put("saved_draft_key", saved);
            session.removeAttribute("studio.savedDraft");
        }
        return pages.page(req, "admin-" + name, data);
    }

    /**
     * 保存一条供下次导航渲染的后台通知。
     *
     * @param req 本次页面或接口请求
     * @param kind 通知的样式类别
     * @param text 下一页面显示的提示文字
     */
    public static void flash(HttpServletRequest req, String kind, String text) {
        req.getSession(true).setAttribute("studio.flash", map("type", kind, "text", text));
    }

    /**
     * 限制后台登录完成后的返回地址为站内路径。
     *
     * @param path 登录表单提供的返回路径
     * @return 校验后的站内返回路径，不合规时回到后台入口
     */
    static String safeNext(String path) {
        return path.startsWith("/")
                        && !path.startsWith("//")
                        && !path.contains("\\")
                        && path.chars().noneMatch(c -> c < 32)
                        && !path.toLowerCase(Locale.ROOT).startsWith("/%2f")
                ? path
                : "/admin/";
    }

    /**
     * 按当前后台规则拒绝过弱或相同用户名的口令。
     *
     * @param value 待验证的新口令
     * @param name 当前账号名
     * @return 输入是否满足当前账号的口令要求
     */
    public static boolean strongPassword(String value, String name) {
        return value.length() >= 8
                && !value.chars().allMatch(Character::isDigit)
                && !value.equalsIgnoreCase(name)
                && !Set.of(
                                "password",
                                "password123",
                                "qwerty123",
                                "12345678",
                                "123456789",
                                "admin123",
                                "iloveyou")
                        .contains(value.toLowerCase(Locale.ROOT));
    }

    /**
     * 组装管理后台录入表单所需的统一模型。
     *
     * @param title 本次编辑的页面标题
     * @param id 表单元素的 HTML 标识
     * @param sections 按显示顺序排列的字段分组
     * @param errors 校验结果，按字段名索引
     * @param editable 当前账号是否可以提交变更
     * @param tools 与此记录关联的操作入口
     * @param upload 表单是否需要上传文件
     * @param delete 删除确认页的地址，留空时隐藏删除入口
     * @param canAdd 是否允许保存后继续新增
     * @param canContinue 是否允许保存后继续编辑
     * @param authoring 是否加载 Markdown 写作控件
     * @param post 写作页关联的文章主键，未指定文章时为零
     * @return 可直接交给管理表单模板的数据
     */
    static Map<String, Object> form(
            String title,
            String id,
            List<Map<String, Object>> sections,
            Map<String, Object> errors,
            boolean editable,
            List<Map<String, Object>> tools,
            boolean upload,
            String delete,
            boolean canAdd,
            boolean canContinue,
            boolean authoring,
            long post) {
        return map(
                "title",
                title,
                "form_id",
                id,
                "fieldsets",
                sections,
                "errors",
                errors,
                "editable",
                editable,
                "tools",
                tools,
                "upload",
                upload,
                "delete_url",
                delete,
                "can_add",
                canAdd,
                "can_continue",
                canContinue,
                "authoring",
                authoring,
                "post_id",
                post,
                "body_class",
                "change-form " + (authoring ? "app-blog model-post authoring-page" : ""));
    }

    /**
     * 将相关字段归入有标题的表单分组。
     *
     * @param title 分组标题
     * @param fields 该组中按展示顺序排列的字段
     * @return 包含标题及控件的表单分组
     */
    public static Map<String, Object> section(String title, List<Map<String, Object>> fields) {
        return map("title", title, "fields", fields);
    }

    /**
     * 构建表单输入及其校验属性。
     *
     * @param name 提交参数名
     * @param label 字段显示名称
     * @param type 控件类型
     * @param value 当前值或回填值
     * @param required 是否必填
     * @param length 最大允许长度，零表示不限制
     * @return 用于渲染单个表单控件的字段定义
     */
    public static Map<String, Object> field(
            String name, String label, String type, Object value, boolean required, int length) {
        return map(
                "name",
                name,
                "label",
                label,
                "type",
                type,
                "value",
                value,
                "required",
                required,
                "max",
                length);
    }

    /**
     * 提供带当前值和选项的字段描述。
     *
     * @param name 提交参数名
     * @param label 字段显示名称
     * @param value 当前选中的值
     * @param req 该选择项是否必填
     * @param choices 选项值和显示文字的配对列表
     * @param multi 是否允许选择多个值
     * @param add 关联对象的新增入口，留空时不显示
     * @return 带选项列表、选择模式和可选新增入口的字段定义
     */
    public static Map<String, Object> options(
            String name,
            String label,
            Object value,
            boolean req,
            List<?> choices,
            boolean multi,
            String add) {
        var f = field(name, label, "select", value, req, 0);
        f.putAll(map("options", choices, "multi", multi, "add", add));
        return f;
    }

    /**
     * 将数据库关联记录转换为下拉选择项。
     *
     * @param rows 关联表的候选记录
     * @param label 作为显示名称的列名
     * @param empty 是否提供未选择选项
     * @return 由记录主键和显示文字构成的选项列表
     */
    public static List<List<?>> choices(List<Map<String, Object>> rows, String label, boolean empty) {
        List<List<?>> choices = new ArrayList<>();
        if (empty) {
            choices.add(List.of("", "---------"));
        }
        for (var row : rows) {
            choices.add(List.of(row.get("id"), row.get(label)));
        }
        return choices;
    }

    /**
     * 以权限错误状态拒绝访问后台功能。
     *
     * @return 状态码为 403 的纯文本响应
     */
    static ResponseEntity<String> forbidden() {
        return text(403, "禁止访问。");
    }

    /**
     * 根据后台角色和当前路径生成导航，统一处理模型子页及独立管理页。
     *
     * @param path 当前请求路径
     * @param account 经会话验证的后台账号
     * @return 中文名称、后台路径及当前选中状态
     */
    private static List<List<Object>> navigation(String path, SessionGate.Account account) {
        var items = new ArrayList<List<Object>>();
        items.add(List.of("工作台", "/admin/", path.equals("/admin/")));
        for (var model : MODELS) {
            if (!account.view(model.key())) {
                continue;
            }
            boolean active =
                    path.startsWith(model.root())
                            || model.key().equals("librarybook") && path.startsWith("/admin/library/")
                            || model.key().equals("post")
                                    && (path.startsWith("/admin/editor/")
                                            || path.equals("/admin/blog/"));
            items.add(List.of(model.label(), model.root(), active));
        }
        items.add(
                List.of(
                        "本地笔记本",
                        "/admin/blog/notebook-sync/",
                        path.startsWith("/admin/blog/notebook-sync/")));
        if (account.view("user") || account.view("group") || account.can("add_user")) {
            items.add(List.of("用户与角色", "/admin/auth/", path.startsWith("/admin/auth/")));
        }
        if (account.superuser()) {
            for (var item :
                    List.of(
                            List.of("审计日志", "audit"),
                            List.of("备份", "backup"),
                            List.of("公告与 SEO", "presentation"))) {
                String url = "/admin/operations/" + item.get(1) + "/";
                items.add(List.of(item.get(0), url, path.startsWith(url)));
            }
        }
        return items;
    }
}
