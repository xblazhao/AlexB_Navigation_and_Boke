package cn.alexb.blog.web;

import static cn.alexb.blog.service.BlogContent.*;
import static cn.alexb.blog.web.CatalogPages.*;
import static cn.alexb.blog.dao.Database.*;
import static cn.alexb.blog.web.ReaderPages.*;
import static cn.alexb.blog.web.Studio.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.AdminRoles;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.HomeTools;
import cn.alexb.blog.service.PostDeletion;
import cn.alexb.blog.service.PostEditing;
import cn.alexb.blog.service.Projects;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.view.Pages;
import cn.alexb.blog.view.StudioDisplay;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import java.util.zip.*;

/**
 * 按权限组织后台模型列表、筛选、排序和批量操作。
 *
 * <p>模型定义来自 {@link Studio}，字段及写入约定与 {@link StudioModels} 配套。新增筛选项时同时检查排序链接、分页和批量提交保留的条件。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@RestController
class StudioLists {
    /** 读取后台模型列表并提交批量操作的数据库访问服务。 */
    private final Database db;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 读取文章和站点设置并转换页面数据的业务对象。 */
    private final BlogContent content;

    /** 为当前视图提供页面数据的响应入口。 */
    private final Pages pages;

    /** 后台页面布局和通知消息的入口。 */
    private final Studio studio;

    /** 验证会话、CSRF 与工作人员权限的过滤器。 */
    private final SessionGate access;

    /** 保存文章和编辑历史的应用服务。 */
    private final PostEditing editing;

    /** 处理永久删除的二次确认和关联清理。 */
    private final PostDeletion postDeletion;

    /** 维护项目公开元数据的服务。 */
    private final Projects projects;

    /** 列表与表单共享的日期、文件大小和分享链接格式。 */
    private final StudioDisplay display;

    /** 统一后台批量审核和详情审核的评论状态规则。 */
    private final CommentThreads comments;

    /**
     * 组合后台模型查找、权限、批量操作与列表显示所需的服务。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param content 统一装配文章、栏目和站点展示数据的服务
     * @param pages 组装页面 JSON 模型和响应头的服务
     * @param studio 提供后台公共布局、表单和操作提示的服务
     * @param access 当前账号和后台访问权限的查询入口
     * @param editing 处理文章表单和版本快照的服务
     * @param postDeletion 核对确认清单并永久删除文章的服务
     * @param projects 处理项目同步和关联记录清理的服务
     * @param display 格式化列表的日期、文件大小和分享链接
     * @param comments 统一评论审核状态转换
     */
    StudioLists(
            Database db,
            BlogSettings settings,
            BlogContent content,
            Pages pages,
            Studio studio,
            SessionGate access,
            PostEditing editing,
            PostDeletion postDeletion,
            Projects projects,
            StudioDisplay display,
            CommentThreads comments) {
        this.postDeletion = postDeletion;
        this.display = display;
        this.db = db;
        this.settings = settings;
        this.content = content;
        this.pages = pages;
        this.studio = studio;
        this.access = access;
        this.editing = editing;
        this.projects = projects;
        this.comments = comments;
    }

    /**
     * 显示后台列表或执行所选记录动作。
     *
     * @param req 本次页面或接口请求
     * @param app 后台路径中的应用标识，如 blog 或 auth
     * @param name 后台模型键
     * @return 可见的模型列表、所选动作的响应或访问错误
     * @throws java.io.IOException 处理列表下载或导出时发生输入输出错误
     */
    @RequestMapping(
            path = "/admin/{app:blog|auth}/{name}/",
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<?> listing(
            HttpServletRequest req, @PathVariable String app, @PathVariable String name)
            throws java.io.IOException {
        var model = lookup(app, name);
        if (model == null) {
            return pages.missing(req);
        }
        var account = access.user(req);
        if (!account.view(name)) {
            return forbidden();
        }
        // admin-list.vue 中点击状态会提交 quick。先处理这一行并直接返回，下面的筛选和批量动作不参与本次请求。
        if ("POST".equals(req.getMethod()) && req.getParameter("quick") != null) {
            return quickChange(req, model, account);
        }
        var filters = filters(req, name);
        var entries = records(model, req, filters);
        var actions = actions(model, account);
        if (req.getMethod().equals("POST")) {
            var action = param(req, "action");
            if (!action.isBlank()) {
                return action(req, model, entries, actions, action);
            }
        }
        var columns = columns(name);
        int size = name.equals("drivefile") ? 25 : 100;
        int lastPage = Math.max(1, Math.ceilDiv(entries.size(), size));
        int n = Math.clamp(integer(param(req, "p"), 1), 1, lastPage);
        int end = Math.min(entries.size(), n * size);
        int start = Math.min(end, (n - 1) * size);
        var params = new ArrayList<Map<String, Object>>();
        req.getParameterMap()
                .forEach(
                        (k, value) -> {
                            if (!Set.of("q", "p", "_facets").contains(k) && value.length > 0) {
                                params.add(map("name", k, "value", value[0]));
                            }
                        });
        String returnUrl = listReturn(req, model);
        String returnQuery = "?list_return=" + java.net.URLEncoder.encode(returnUrl, StandardCharsets.UTF_8);
        var cells =
                entries.subList(start, end).stream()
                        .map(
                                row ->
                                        map(
                                                "id",
                                                string(row.get("id")),
                                                "url",
                                                model.change(row.get("id")) + returnQuery,
                                                "quick",
                                                account.can("change_" + name)
                                                        ? quickOptions(name, row) : Map.of(),
                                                "name",
                                                row.get(model.display()),
                                                "cells",
                                                columns.stream()
                                                        .map(
                                                                col ->
                                                                        cell(
                                                                                model,
                                                                                string(
                                                                                        col.get(
                                                                                                "key")),
                                                                                row,
                                                                                req))
                                                        .toList()))
                        .toList();
        int sorted = integer(
                param(req, "o").split("\\.", 2)[0],
                switch (name) {
                    case "post" -> -6;
                    case "comment" -> -5;
                    case "drivefile" -> -3;
                    case "project" -> 4;
                    case "link" -> 4;
                    default -> 1;
                });
        for (int i = 0; i < columns.size(); i++) {
            var column = columns.get(i);
            if (Set.of("state", "review_state", "download_link", "share_link", "address")
                    .contains(column.get("key"))) {
                continue;
            }
            int index = i + 1;
            boolean active = Math.abs(sorted) == index;
            column.put(
                    "url",
                    query(
                            req,
                            "o",
                            active
                                    ? Integer.toString(-sorted)
                                    : index + (sorted == 0 ? "" : "." + sorted)));
            column.put("sorted", active);
            column.put("order", sorted < 0 ? "descending" : "ascending");
            column.put("reset", query(req, "o", ""));
        }
        boolean add =
                account.can("add_" + name)
                        && !name.equals("comment")
                        && (!name.equals("group") || account.superuser())
                        && (!name.equals("site") || entries.isEmpty());
        return studio.view(
                req,
                "list",
                map(
                        "title",
                        model.label(),
                        "body_class",
                        "change-list app-" + app + " model-" + name,
                        "add_url",
                        add ? model.add() : "",
                        "add_label",
                        switch (name) {
                            case "post" -> "新建文章";
                            case "librarybook" -> "上传电子书或新建书目";
                            case "drivefile" -> "上传文件";
                            case "project" -> "新建项目";
                            case "user" -> "新建用户";
                            case "group" -> "新建角色";
                            default -> "新建" + model.label();
                        },
                        "home_tools_url",
                        name.equals("site") ? HomeTools.SETTINGS_PATH : "",
                        "public_url_settings",
                        Set.of("site", "drivefile").contains(name) && account.view("site")
                                ? PublicAddress.PATH
                                : "",
                        "singular",
                        name.equals("drivefile")
                                ? "网盘文件"
                                : name.equals("comment") ? "评论" : model.label(),
                        "crumb_model",
                        model.label(),
                        "list_return",
                        returnUrl,
                        "query",
                        param(req, "q"),
                        "searchable",
                        !searchable(name).isEmpty(),
                        "filter_parameters",
                        params,
                        "rows",
                        cells,
                        "columns",
                        columns,
                        "actions",
                        actions,
                        "model_key",
                        name,
                        "filters",
                        filters,
                        "hierarchy",
                        name.equals("post") ? hierarchy(req, entries) : List.of(),
                        "facets",
                        query(req, "_facets", param(req, "_facets").isEmpty() ? "True" : ""),
                        "facets_label",
                        param(req, "_facets").isEmpty() ? "显示计数" : "隐藏计数",
                        "total",
                        entries.size(),
                        "page_number",
                        n,
                        "previous_page",
                        start > 0 ? model.root() + query(req, "p", Integer.toString(n - 1)) : "",
                        "next_page",
                        end < entries.size()
                                ? model.root() + query(req, "p", Integer.toString(n + 1))
                                : "",
                        "clear_filters",
                        params.stream().anyMatch(p -> !Set.of("o", "p").contains(p.get("name")))
                                ? model.root() + query(req, Map.of(), true)
                                : ""));
    }

    /**
     * 读取在搜索和过滤条件下可显示的记录。
     *
     * @param model 后台登记的模型定义
     * @param req 本次页面或接口请求
     * @param filters 当前模型筛选栏，开启计数时一并更新选项数量
     * @return 经过该模型搜索、过滤与排序的记录列表
     */
    private List<Map<String, Object>> records(
            Model model, HttpServletRequest req, List<Map<String, Object>> filters) {
        var name = model.key();
        // 完整文章关联只用于 Markdown 导出。列表和其他操作直接读取需要的列。
        List<Map<String, Object>> rows =
                switch (name) {
                    case "post" ->
                            "POST".equals(req.getMethod())
                                            && "export_selected".equals(param(req, "action"))
                                    ? content.posts("BlogContentMapper.listAll")
                                    : db.rows(
                                            "StudioListsMapper.recordsSelectPost", !param(req, "q").isBlank());
                    case "comment" ->
                            db.rows("StudioListsMapper.recordsSelectComment");
                    case "librarybook" -> db.rows("EbookMapper.adminList");
                    default -> db.rows("StudioListsMapper.listModelRows", model.table());
                };
        String order = param(req, "o");
        var definitions = columns(name);
        int column = integer(order.split("\\.", 2)[0], 0);
        var comparator = Comparator.comparingLong((Map<String, Object> r) -> number(r.get("id")));
        if (column != 0 && Math.abs((long) column) <= definitions.size()) {
            String key = string(definitions.get(Math.abs(column) - 1).get("key"));
            comparator =
                    switch (key) {
                        case "order" ->
                                Comparator.comparingLong(
                                                (Map<String, Object> r) -> number(r.get("order")))
                                        .thenComparing(comparator);
                        case "formatted_size" ->
                                Comparator.comparingLong(
                                                (Map<String, Object> r) -> number(r.get("size")))
                                        .thenComparing(comparator);
                        case "excerpt" ->
                                Comparator.comparing(
                                                (Map<String, Object> r) -> string(r.get("body")))
                                        .thenComparing(comparator);
                        case "thumbnail" ->
                                Comparator.comparing(
                                                (Map<String, Object> r) -> string(r.get("label")))
                                        .thenComparing(comparator);
                        default ->
                                Comparator.comparing((Map<String, Object> r) -> string(r.get(key)))
                                        .thenComparing(comparator);
                    };
            if (column < 0) {
                comparator = comparator.reversed();
            }
        } else {
            comparator =
                    switch (name) {
                        case "post" ->
                                Comparator.comparing(
                                                (Map<String, Object> r) -> string(r.get("updated")))
                                        .reversed()
                                        .thenComparing(comparator.reversed());
                        case "comment", "drivefile" ->
                                Comparator.comparing(
                                                (Map<String, Object> r) -> string(r.get("created")))
                                        .reversed()
                                        .thenComparing(comparator.reversed());
                        case "project", "link" ->
                                Comparator.comparingLong(
                                                (Map<String, Object> r) -> number(r.get("order")))
                                        .thenComparing(comparator);
                        default ->
                                Comparator.comparing(
                                                (Map<String, Object> r) ->
                                                        string(r.get(model.display())))
                                        .thenComparing(comparator);
                    };
        }
        var words = param(req, "q").toLowerCase(Locale.ROOT).split("(?U)\\s+");
        var fields = searchable(name);
        var account = access.user(req);
        var result = new ArrayList<Map<String, Object>>();
        boolean countOptions = !param(req, "_facets").isEmpty();
        Instant now = Instant.now();
        for (var row : rows) {
            if (name.equals("user") && !AdminRoles.canReadUser(account, row)) {
                continue;
            }
            if (!fields.isEmpty()
                    && Arrays.stream(words)
                            .anyMatch(
                                    word ->
                                            !word.isEmpty()
                                                    && fields.stream()
                                                            .noneMatch(
                                                                    field ->
                                                                            string(row.get(field))
                                                                                    .toLowerCase(
                                                                                            Locale
                                                                                                    .ROOT)
                                                                                    .contains(
                                                                                            word)))) {
                continue;
            }
            if (name.equals("post") && !param(req, "updated__year").isBlank()) {
                var local = instant(row.get("updated")).atZone(settings.zone());
                if (!filter(req, "updated__year", local.getYear())
                        || !filter(req, "updated__month", local.getMonthValue())
                        || !filter(req, "updated__day", local.getDayOfMonth())) {
                    continue;
                }
            }
            if (matchesFilters(req, filters, row, now, countOptions)) {
                result.add(row);
            }
        }
        result.sort(comparator);
        return result;
    }

    /**
     * 用同一份筛选定义判断记录是否命中。选项计数保留搜索、日期和其他组条件， 排除本组选择，便于直接比较切换条件后的结果。
     *
     * @param req 当前查询请求
     * @param filters 由后台模型定义的筛选组
     * @param row 已通过权限和搜索检查的记录
     * @param now 本批记录使用的统一发布时间点
     * @param count 是否同时累计各选项的命中数
     * @return 当前记录是否符合全部选中条件
     */
    @SuppressWarnings("unchecked")
    private boolean matchesFilters(
            HttpServletRequest req,
            List<Map<String, Object>> filters,
            Map<String, Object> row,
            Instant now,
            boolean count) {
        String mismatch = null;
        for (var group : filters) {
            String key = string(group.get("key"));
            if (!filter(req, key, facetValue(key, row, now))) {
                if (!count || mismatch != null) {
                    return false;
                }
                mismatch = key;
            }
        }
        if (count) {
            for (var group : filters) {
                String key = string(group.get("key"));
                if (mismatch != null && !key.equals(mismatch)) {
                    continue;
                }
                var value = facetValue(key, row, now);
                var counts = (Map<String, Integer>) group.get("counts");
                counts.merge("", 1, Integer::sum);
                if (!value.isBlank()) {
                    counts.merge(value, 1, Integer::sum);
                }
            }
        }
        return mismatch == null;
    }

    /**
     * 将模型原始值转换为筛选控件使用的参数值。
     *
     * @param key 对应选项的请求参数名
     * @param row 当前记录
     * @param now 检查定时发布的时间
     * @return 与 URL 参数一致的状态、主键或布尔值
     */
    private static String facetValue(String key, Map<String, Object> row, Instant now) {
        return switch (key) {
            case "publication" -> {
                if (isLive(row, now)) {
                    yield "live";
                }
                yield "scheduled".equals(row.get("status")) && row.get("publish_at") != null
                        ? "queued"
                        : string(row.get("status"));
            }
            case "category__id__exact" -> string(row.get("category_id"));
            case "status__exact", "kind__exact", "reading_status__exact" ->
                    string(row.get(key.substring(0, key.indexOf("__"))));
            default -> flag(row.get(key.substring(0, key.indexOf("__")))) ? "1" : "0";
        };
    }

    /**
     * 将当前请求的筛选参数与单行记录的值比较。
     *
     * @param req 本次页面或接口请求
     * @param key 请求筛选参数名
     * @param value 当前行中参与筛选的字段值
     * @return 未指定筛选条件或条件匹配时为 {@code true}
     */
    private boolean filter(HttpServletRequest req, String key, Object value) {
        String requested = param(req, key);
        return requested.isBlank() || requested.equals(string(value));
    }

    /**
     * 为后台模型提供可用的筛选项。
     *
     * @param req 本次页面或接口请求
     * @param name 决定可用筛选项的后台模型键
     * @return 带选中状态与跳转链接的筛选组
     */
    private List<Map<String, Object>> filters(HttpServletRequest req, String name) {
        var result = new ArrayList<Map<String, Object>>();
        if (name.equals("post")) {
            result.add(
                    filter(
                            req,
                            "发布状态",
                            "publication",
                            List.of(
                                    List.of("draft", "草稿"),
                                    List.of("live", "已发布"),
                                    List.of("queued", "待定时发布"),
                                    List.of("trash", "回收站"))));
            result.add(filter(req, "类型", "kind__exact", PostEditing.TYPES));
            result.add(
                    filter(
                            req,
                            "分类",
                            "category__id__exact",
                            choices(
                                    db.rows("StudioListsMapper.filtersSelectCategory"),
                                    "name",
                                    false)));
            result.add(filter(req, "置顶", "pinned__exact", yesNo()));
            result.add(filter(req, "开放评论", "allow_comments__exact", yesNo()));
        }
        if (name.equals("comment")) {
            result.add(
                    filter(
                            req,
                            "状态",
                            "status__exact",
                            List.of(
                                    List.of("pending", "待审核"),
                                    List.of("approved", "已通过"),
                                    List.of("rejected", "已拒绝"))));
        }
        if (name.equals("librarybook")) {
            result.add(
                    filter(
                            req,
                            "阅读状态",
                            "reading_status__exact",
                            List.of(
                                    List.of("planned", "待读"),
                                    List.of("reading", "在读"),
                                    List.of("finished", "已读"))));
        }
        if (Set.of("page", "project").contains(name)) {
            result.add(filter(req, "允许公开访问", "public__exact", yesNo()));
        }
        if (name.equals("user")) {
            result.add(filter(req, "职员状态", "is_staff__exact", yesNo()));
            result.add(filter(req, "超级用户状态", "is_superuser__exact", yesNo()));
            result.add(filter(req, "有效", "is_active__exact", yesNo()));
        }
        return result;
    }

    /**
     * 生成布尔筛选栏的显示选项。
     *
     * @return 分别对应肯定与否定值的选项
     */
    private List<List<String>> yesNo() {
        return List.of(List.of("1", "是"), List.of("0", "否"));
    }

    /**
     * 将可选值转换为保留当前查询条件的筛选链接。
     *
     * @param req 本次页面或接口请求
     * @param title 侧栏显示标题
     * @param key 修改的筛选参数名
     * @param options 可选参数值与显示名称
     * @return 带标题和选中状态的列表筛选组
     */
    private Map<String, Object> filter(
            HttpServletRequest req, String title, String key, List<? extends List<?>> options) {
        var items = new ArrayList<Map<String, Object>>();
        items.add(
                map(
                        "label",
                        "全部",
                        "value",
                        "",
                        "url",
                        query(req, key, ""),
                        "selected",
                        param(req, key).isEmpty()));
        for (var row : options) {
            items.add(
                    map(
                            "label",
                            row.get(1),
                            "value",
                            string(row.get(0)),
                            "url",
                            query(req, key, string(row.get(0))),
                            "selected",
                            param(req, key).equals(string(row.get(0)))));
        }
        return map(
                "title",
                title,
                "key",
                key,
                "items",
                items,
                "counts",
                param(req, "_facets").isEmpty() ? null : new HashMap<String, Integer>());
    }

    /**
     * 按列约定生成后台列表值或按钮。
     *
     * @param model 后台登记的模型定义
     * @param field 当前列表列名
     * @param row 待展示的模型记录
     * @param req 本次页面或接口请求
     * @return 表格单元格使用的字段文本或操作标记
     */
    private String cell(
            Model model, String field, Map<String, Object> row, HttpServletRequest req) {
        Object value = row.get(field);
        return switch (field) {
            case "kind" -> Pages.escape(KINDS.get(value));
            case "reading_status" -> Pages.escape(BOOK_STATES.get(value));
            case "format" -> value == null ? "仅书目" : "<a href=\"/library/" + path(row.get("slug"))
                    + "/read/\" target=\"_blank\" rel=\"noopener\">"
                    + Pages.escape(string(value).toUpperCase(Locale.ROOT)) + " · 阅读 ↗</a>";
            case "state" -> {
                String state = string(row.get("status"));
                boolean live = isLive(row, Instant.now());
                yield "<span class=\"studio-state "
                        + (live ? "live" : Pages.escape(state))
                        + "\">"
                        + (live ? "已发布" : Pages.escape(STATUS.get(state)))
                        + "</span>";
            }
            case "review_state" -> {
                var state = string(row.get("status"));
                yield "<span class=\"studio-state "
                        + Pages.escape(state)
                        + "\">"
                        + Map.of("pending", "待审核", "approved", "已通过", "rejected", "已拒绝").get(state)
                        + "</span>";
            }
            case "excerpt" -> Pages.escape(limit(string(row.get("body")), 70));
            case "description" -> Pages.escape(limit(string(value), 80));
            case "post" -> Pages.escape(row.get("post"));
            case "download_link" ->
                    "<a href=\"" + model.root() + row.get("id") + "/download/\">下载</a>";
            case "share_link" -> display.shareLink(row, req);
            case "repository" -> {
                String repository = string(value);
                yield Projects.validRepository(repository)
                        ? projectLink("https://github.com/" + repository, repository)
                        : "-";
            }
            case "demo_url" -> Projects.validUsageUrl(string(value))
                    ? projectLink(string(value), "打开项目 ↗") : "-";
            case "formatted_size" -> display.formatSize(number(row.get("size")));
            case "created", "share_until", "publish_at", "updated", "synced" ->
                    display.formatTime(value);
            case "pinned", "allow_comments", "public", "is_staff", "is_active", "is_superuser" ->
                    flag(value) ? "是" : "否";
            default -> value == null || string(value).isBlank() ? "-" : Pages.escape(value);
        };
    }

    /**
     * 提供后台核对入口，表格以 HTML 渲染单元格，地址和链接文字都需转义。
     *
     * @param address 已校验的目标网址
     * @param label 表格内显示的文字
     * @return 在新标签打开的项目链接
     */
    private static String projectLink(String address, String label) {
        return "<a target=\"_blank\" rel=\"noopener noreferrer\" href=\""
                + Pages.escape(address) + "\">" + Pages.escape(label) + "</a>";
    }

    /**
     * 根据当前状态提供明确的单行操作。令牌绑定原值，旧页面或双击不能把状态切换两次。
     *
     * @param name 已登记的模型
     * @param row 生成列表时的记录或提交时锁定的记录
     * @return 按可点击列给出的动作、说明和原状态
     */
    private static Map<String, Map<String, String>> quickOptions(String name, Map<String, Object> row) {
        var result = new LinkedHashMap<String, Map<String, String>>();
        String state = string(row.get("status"));
        String version = row.get("id") + ":" + state + ":" + string(row.get("updated"));
        switch (name) {
            case "post" -> {
                // state 是这一行现在的状态，action 是点击后要做的事。回收站的文章先恢复为草稿，不能一步公开。
                String action = switch (state) {
                    case "draft" -> "publish";
                    case "trash" -> "recover";
                    default -> "withdraw";
                };
                String label = switch (action) {
                    case "publish" -> "立即发布";
                    case "recover" -> "恢复为草稿";
                    default -> "scheduled".equals(state) && !isLive(row, Instant.now())
                            ? "取消定时发布并撤回为草稿" : "撤回为草稿";
                };
                // 这里的键要和列表列名一致。Vue 用列名找按钮，显示当前状态，悬停提示才显示下一步动作。
                result.put("state", quickOption(version, action, label));
                if (!"trash".equals(state)) {
                    boolean pinned = flag(row.get("pinned"));
                    result.put("pinned", quickOption(version, pinned ? "unpin" : "pin", pinned ? "取消置顶" : "置顶"));
                }
            }
            case "project", "page" -> {
                boolean visible = flag(row.get("public"));
                result.put("public", quickOption(version, visible ? "make_private" : "make_public",
                        visible ? "取消公开" : "公开展示"));
            }
            case "comment" -> {
                boolean pending = "pending".equals(state);
                result.put("review_state", quickOption(version, pending ? "approve" : "return_to_queue",
                        pending ? "审核通过" : "退回待审核"));
            }
            case "librarybook" -> {
                String next = switch (string(row.get("reading_status"))) {
                    case "planned" -> "reading";
                    case "reading" -> "finished";
                    default -> "planned";
                };
                result.put("reading_status", quickOption(version, "book_" + next, "标记为" + BOOK_STATES.get(next)));
            }
            default -> { }
        }
        return result;
    }

    /**
     * 生成可直接由普通表单提交的动作参数。
     *
     * @param version 当前记录编号和状态
     * @param action 目标操作
     * @param label 点击后的结果
     * @return 表格按钮模型
     */
    private static Map<String, String> quickOption(String version, String action, String label) {
        return Map.of("action", action, "label", label, "value", version + ":" + action);
    }

    /**
     * 单行表单只接受一项明确的状态操作。即使同时收到全选或批量参数也不会扩大写入范围。
     *
     * @param req 当前列表提交
     * @param model 当前模型
     * @param account 已登录账号
     * @return 保留筛选条件的列表跳转，权限不足时拒绝
     */
    private ResponseEntity<?> quickChange(HttpServletRequest req, Model model, SessionGate.Account account) {
        if (!account.can("change_" + model.key())
                || !Set.of("post", "project", "page", "comment", "librarybook").contains(model.key())) {
            return forbidden();
        }
        String value = param(req, "quick");
        long id;
        try {
            id = Long.parseLong(value.split(":", 2)[0]);
        } catch (NumberFormatException e) {
            return ResponseEntity.badRequest().build();
        }
        return db.transaction(() -> {
            // 先锁定记录，再按数据库里的当前状态重新生成可选操作。若其他窗口刚改过，原按钮携带的值就会失效。
            var row = db.optional("StudioListsMapper.lockListRow", model.table(), id);
            if (row != null) {
                for (var option : quickOptions(model.key(), row).values()) {
                    if (value.equals(option.get("value"))) {
                        // 单行操作也走批量修改的业务规则，只把已经核对过的这一条记录交给它。
                        change(req, model, List.of(row), option.get("action"));
                        return redirect(listReturn(req, model));
                    }
                }
            }
            flash(req, "warning", "记录已更新或操作已失效，未重复修改。请核对当前状态。");
            return redirect(listReturn(req, model));
        });
    }

    /**
     * 根据账号的模型权限生成可执行的操作。
     *
     * @param model 后台登记的模型定义
     * @param user 发起操作的后台账号
     * @return 可供当前用户执行的动作标识和名称
     */
    private List<List<String>> actions(Model model, SessionGate.Account user) {
        var name = model.key();
        var result = new ArrayList<List<String>>();
        if (user.can("delete_" + name) && !Set.of("post", "site", "user", "group").contains(name)) {
            result.add(List.of("delete_selected", "删除所选的 " + model.label()));
        }
        if (user.can("change_" + name)) {
            switch (name) {
                case "post" ->
                        result.addAll(
                                List.of(
                                        List.of("publish", "发布所选草稿"),
                                        List.of("withdraw", "撤回为草稿"),
                                        List.of("trash", "移至回收站"),
                                        List.of("recover", "从回收站恢复到草稿"),
                                        List.of("pin", "置顶所选内容"),
                                        List.of("unpin", "取消置顶"),
                                        List.of("close_comments", "关闭所选内容的评论"),
                                        List.of("open_comments", "重新开放所选内容的评论")));
                case "comment" ->
                        result.addAll(
                                List.of(
                                        List.of("approve", "审核通过"),
                                        List.of("reject", "拒绝评论"),
                                        List.of("return_to_queue", "退回待审核")));
                case "drivefile" ->
                        result.addAll(
                                List.of(
                                        List.of("create_share", "生成或更新分享外链（7 天有效）"),
                                        List.of("revoke_share", "撤销分享外链")));
                case "project" ->
                        result.addAll(
                                List.of(
                                        List.of("sync", "同步 GitHub 公开仓库"),
                                        List.of("make_public", "公开所选记录"),
                                        List.of("make_private", "设为私有")));
                case "page" ->
                        result.addAll(
                                List.of(
                                        List.of("make_public", "公开所选记录"),
                                        List.of("make_private", "设为私有")));
                case "librarybook" ->
                        result.addAll(
                                List.of(
                                        List.of("book_reading", "标记为在读"),
                                        List.of("book_finished", "标记为已读"),
                                        List.of("book_planned", "标记为待读")));
            }
        }
        if (name.equals("post") && user.view("post")) {
            result.add(List.of("export_selected", "批量导出 Markdown（ZIP）"));
            if (user.can("delete_post")) {
                result.add(List.of("delete_selected", "永久删除所选文章"));
            }
        }
        return result;
    }

    /**
     * 校验批量动作并处理导出、改状态或删除。
     *
     * @param req 本次页面或接口请求
     * @param model 后台登记的模型定义
     * @param candidates 在当前筛选范围内允许选择的记录
     * @param actions 账号对该模型可使用的操作列表
     * @param action 用户提交的动作标识
     * @return 下载附件、确认页、完成后的跳转或错误提示
     * @throws java.io.IOException 批量导出时无法生成目标文件
     */
    private ResponseEntity<?> action(
            HttpServletRequest req,
            Model model,
            List<Map<String, Object>> candidates,
            List<List<String>> actions,
            String action)
            throws java.io.IOException {
        if (actions.stream().noneMatch(a -> a.getFirst().equals(action))) {
            return forbidden();
        }
        var raw = req.getParameterValues("_selected_action");
        var ids = raw == null ? Set.<String>of() : new HashSet<>(Arrays.asList(raw));
        var rows =
                select(
                        candidates,
                        p ->
                                "1".equals(param(req, "select_across"))
                                        || ids.contains(string(p.get("id"))));
        if (rows.isEmpty()) {
            flash(req, "warning", "没有选中任何项目。");
            return redirect(listReturn(req, model));
        }
        if (action.equals("export_selected")) {
            if (rows.size() > 200) {
                flash(req, "error", "一次最多导出 200 篇。请缩小筛选范围后重试。");
                return redirect(listReturn(req, model));
            }
            var buffer = new ByteArrayOutputStream();
            try (var zip = new ZipOutputStream(buffer)) {
                for (var post :
                        rows.stream()
                                .sorted(Comparator.comparingLong(p -> number(p.get("id"))))
                                .toList()) {
                    zip.putNextEntry(new ZipEntry("post-" + post.get("id") + ".md"));
                    zip.write(editing.export(post).getBytes(StandardCharsets.UTF_8));
                    zip.closeEntry();
                }
            }
            return ResponseEntity.ok()
                    .header("Content-Disposition", "attachment; filename=\"alexb-markdown.zip\"")
                    .header("Cache-Control", "private, no-store")
                    .contentType(MediaType.parseMediaType("application/zip"))
                    .body(buffer.toByteArray());
        }
        if (action.equals("delete_selected")) {
            if (model.key().equals("post")) {
                return postDeletion.handle(req, model, rows, true);
            }
            if (!"yes".equals(param(req, "post"))) {
                return studio.view(
                        req,
                        "confirm",
                        map(
                                "title",
                                "您确定吗？",
                                "message",
                                "librarybook".equals(model.key())
                                        ? "删除所选书目及电子书？关联文章将保留并解除关联。" : "确定要删除所选项目吗？",
                                "post_token",
                                "",
                                "objects",
                                rows.stream().map(row -> row.get(model.display())).toList(),
                                "selected",
                                rows.stream().map(row -> row.get("id")).toList(),
                                "action",
                                action,
                                "cancel",
                                listReturn(req, model),
                                "confirm_label",
                                "是的，我确定"));
            }
            try {
                db.transaction(
                        () -> {
                            if (Set.of("category", "tag", "librarybook").contains(model.key())) {
                                for (var row : rows) {
                                    snapshotRelatedPosts(model.key(), number(row.get("id")));
                                }
                            }
                            projects.delete(model, rows);
                            return null;
                        });
            } catch (IllegalArgumentException e) {
                flash(req, "error", e.getMessage());
                return redirect(listReturn(req, model));
            }
        } else if (action.equals("sync")) {
            for (var row : rows) {
                try {
                    projects.sync(row);
                    flash(req, "success", row.get("name") + " 已同步。");
                } catch (IllegalArgumentException ex) {
                    flash(req, "error", row.get("name") + " · " + ex.getMessage());
                }
            }
        } else {
            change(req, model, rows, action);
        }
        return redirect(listReturn(req, model));
    }

    /**
     * 单条和批量操作共用同一状态流转、版本记录、审核和提示逻辑。
     *
     * @param req 当前已通过权限校验的请求
     * @param model 当前模型
     * @param rows 有权修改的记录
     * @param action 已允许的动作
     */
    private void change(HttpServletRequest req, Model model, List<Map<String, Object>> rows, String action) {
        var actionErrors = new ArrayList<String>();
        int changed =
                db.transaction(
                        () -> {
                            int count = 0;
                            var when = Instant.now();
                            var deadline = when.plus(Duration.ofDays(7));
                            boolean recordsVersion =
                                    Set.of("pin", "unpin", "open_comments", "close_comments", "publish")
                                            .contains(action);
                            for (var row : rows) {
                                long id = number(row.get("id"));
                                if (recordsVersion) {
                                    editing.snapshot(id);
                                }
                                count +=
                                        switch (action) {
                                            case "publish" ->
                                                    db.execute(
                                                            "StudioListsMapper.actionUpdatePost",
                                                            when,
                                                            when,
                                                            id);
                                            case "withdraw" ->
                                                    db.execute(
                                                            "StudioListsMapper.actionUpdatePost2",
                                                            when,
                                                            id);
                                            case "trash" ->
                                                    db.execute(
                                                            "StudioListsMapper.actionUpdatePost3",
                                                            when,
                                                            id);
                                            case "recover" ->
                                                    db.execute(
                                                            "StudioListsMapper.actionUpdatePost4",
                                                            when,
                                                            id);
                                            case "pin" ->
                                                    db.execute(
                                                            "StudioListsMapper.actionUpdatePost5",
                                                            when,
                                                            id);
                                            case "unpin" ->
                                                    db.execute(
                                                            "StudioListsMapper.actionUpdatePost6",
                                                            when,
                                                            id);
                                            case "open_comments", "close_comments" ->
                                                    db.execute(
                                                            "StudioListsMapper.actionUpdatePost7",
                                                            action.equals("open_comments"),
                                                            when,
                                                            id);
                                            case "approve", "reject", "return_to_queue" -> {
                                                try {
                                                    yield comments.moderate(
                                                                    id,
                                                                    action.equals("approve")
                                                                            ? "approved"
                                                                            : action.equals("reject")
                                                                                    ? "rejected"
                                                                                    : "pending")
                                                            ? 1
                                                            : 0;
                                                } catch (IllegalArgumentException ex) {
                                                    actionErrors.add(ex.getMessage());
                                                    yield 0;
                                                }
                                            }
                                            case "create_share" ->
                                                    db.execute(
                                                            "StudioListsMapper.actionUpdateDrivefile",
                                                            db.uuid(UUID.randomUUID()),
                                                            deadline,
                                                            id);
                                            case "revoke_share" ->
                                                    db.execute(
                                                            "StudioListsMapper.actionUpdateDrivefile2",
                                                            id);
                                            case "make_public", "make_private" ->
                                                    db.execute(
                                                            "StudioListsMapper.updateVisibility", model.table(),
                                                            action.equals("make_public"),
                                                            id, when);
                                            case "book_reading", "book_finished", "book_planned" ->
                                                    db.execute(
                                                            "StudioListsMapper.actionUpdateLibrarybook",
                                                            action.equals("book_reading")
                                                                    ? "reading"
                                                                    : action.equals("book_finished")
                                                                            ? "finished" : "planned",
                                                            id);
                                            default -> 0;
                                        };
                                if (recordsVersion) {
                                    editing.snapshot(id);
                                }
                            }
                            return count;
                        });
        String message =
                switch (action) {
                    case "withdraw" -> "已将 " + changed + " 项撤回为草稿。";
                    case "publish" -> "已发布 " + changed + " 篇草稿。";
                    case "trash" -> "已将 " + changed + " 项移至回收站。";
                    case "recover" -> "已将 " + changed + " 项恢复为草稿。";
                    case "pin" -> "已置顶 " + changed + " 项内容。";
                    case "unpin" -> "已取消 " + changed + " 项置顶。";
                    case "close_comments" -> "已关闭 " + changed + " 项内容的新评论。";
                    case "open_comments" -> "已开放 " + changed + " 项内容的新评论。";
                    case "approve" -> changed == 0 ? "" : "已通过 " + changed + " 条评论。";
                    case "reject" -> changed == 0 ? "" : "已拒绝 " + changed + " 条评论。";
                    case "return_to_queue" -> changed == 0 ? "" : "已将 " + changed + " 条评论退回待审核。";
                    case "create_share" -> "已为 " + changed + " 个文件生成链接。请从「分享外链」列复制地址。";
                    case "revoke_share" -> "已撤销 " + changed + " 个文件的分享链接。";
                    case "make_public" -> "已公开 " + changed + " 项记录。";
                    case "make_private" -> "已将 " + changed + " 项记录设为私有。";
                    case "book_reading" -> "已将 " + changed + " 本书标记为在读。";
                    case "book_finished" -> "已将 " + changed + " 本书标记为已读。";
                    case "book_planned" -> "已将 " + changed + " 本书标记为待读。";
                    default -> "";
                };
        if (!message.isBlank()) {
            flash(req, "success", message);
        }
        if (!actionErrors.isEmpty()) {
            flash(req, "warning", String.join(" ", actionErrors));
        }
    }

    /**
     * 为批量删除的目录对象保留所有关联文章的变更前版本。
     *
     * @param model 目录模型键
     * @param id 当前目录对象编号
     */
    private void snapshotRelatedPosts(String model, long id) {
        String statementId =
                switch (model) {
                    case "category" -> "PostMapper.listByCategory";
                    case "librarybook" -> "PostMapper.listByLibraryBook";
                    case "tag" -> "PostMapper.listByTag";
                    default -> "";
                };
        if (statementId.isEmpty()) {
            return;
        }
        Instant now = Instant.now();
        for (var post : db.rows(statementId, id)) {
            long postId = number(post.get("id"));
            editing.snapshot(postId);
            db.execute("StudioListsMapper.snapshotRelatedPostsUpdatePost", now, postId);
        }
    }

    /**
     * 按文章更新时间组织后台层级导航。
     *
     * @param req 本次页面或接口请求
     * @param rows 用于生成时间范围选项的文章记录
     * @return 带日期层级与跳转参数的导航项
     */
    private List<Map<String, Object>> hierarchy(
            HttpServletRequest req, List<Map<String, Object>> rows) {
        var dates =
                rows.stream()
                        .map(
                                row ->
                                        instant(row.get("updated"))
                                                .atZone(settings.zone())
                                                .toLocalDate())
                        .distinct()
                        .sorted()
                        .toList();
        if (dates.isEmpty()) {
            return List.of();
        }
        var result = new ArrayList<Map<String, Object>>();
        var years = dates.stream().map(LocalDate::getYear).distinct().toList();
        var months = dates.stream().map(YearMonth::from).distinct().toList();
        String rawYear = param(req, "updated__year"),
                rawMonth = param(req, "updated__month"),
                rawDay = param(req, "updated__day");
        if (rawYear.isEmpty() && years.size() > 1) {
            for (var year : years) {
                result.add(
                        map(
                                "label",
                                year + "年",
                                "url",
                                query(req, "updated__year", year.toString())));
            }
        } else if (rawMonth.isEmpty() && months.size() > 1) {
            var year = dates.getFirst().getYear();
            for (var month : months) {
                result.add(
                        map(
                                "label",
                                month.getMonthValue() + "月",
                                "url",
                                query(
                                        req,
                                        Map.of(
                                                "updated__year",
                                                Integer.toString(year),
                                                "updated__month",
                                                Integer.toString(month.getMonthValue())),
                                        false)));
            }
        } else {
            var month = months.getFirst();
            result.add(
                    map(
                            "label",
                            "‹ " + month.getYear(),
                            "url",
                            query(
                                    req,
                                    Map.of(
                                            "updated__year",
                                            Integer.toString(month.getYear()),
                                            "updated__month",
                                            "",
                                            "updated__day",
                                            ""),
                                    false),
                            "back",
                            true));
            for (var day : dates) {
                result.add(
                        map(
                                "label",
                                day.getMonthValue() + "月" + day.getDayOfMonth() + "日",
                                "url",
                                rawDay.isEmpty()
                                        ? query(
                                                req,
                                                Map.of(
                                                        "updated__year",
                                                        Integer.toString(day.getYear()),
                                                        "updated__month",
                                                        Integer.toString(day.getMonthValue()),
                                                        "updated__day",
                                                        Integer.toString(day.getDayOfMonth())),
                                                false)
                                        : null));
            }
        }
        return result;
    }

    /**
     * 提供模型列表的列标识和表头。
     *
     * @param name 后台模型键
     * @return 列表展示顺序中的字段定义及标题
     */
    private static List<Map<String, Object>> columns(String name) {
        String spec =
                switch (name) {
                    case "post" ->
                            "title:标题,kind:类型,state:状态,publish_at:发布时间,pinned:置顶,updated:最后更新";
                    case "comment" -> "name:昵称,excerpt:评论内容,post:文章,review_state:审核状态,created:提交时间";
                    case "drivefile" ->
                            "name:文件名,formatted_size:大小,created:上传时间,download_link:私有下载,"
                                    + "share_link:分享外链,share_until:链接到期";
                    case "site" -> "name:博客名称,author:作者,description:站点简介";
                    case "librarybook" -> "title:书名,author:作者,format:电子书,reading_status:阅读状态";
                    case "project" ->
                            "name:项目名称,technology:技术栈,repository:GitHub 仓库,order:排序,public:公开展示,"
                                    + "synced:同步时间,demo_url:使用链接";
                    case "category", "tag" -> "name:名称,slug:链接标识";
                    case "link" -> "name:名称,url:网址,description:简介,order:排序";
                    case "page" -> "title:页面标题,slug:链接标识,public:公开,updated:最后更新";
                    case "user" ->
                            "username:用户名,email:电子邮件地址,first_name:名字,last_name:姓氏,is_staff:职员状态,"
                                    + "is_active:允许登录,is_superuser:超级管理员";
                    default -> "name:名称";
                };
        return Arrays.stream(spec.split(","))
                .map(
                        column -> {
                            var pair = column.split(":", 2);
                            return map("key", pair[0], "label", pair[1]);
                        })
                .toList();
    }

    /**
     * 限定参与后台搜索的字段。
     *
     * @param name 后台模型键
     * @return 允许加入关键词检索的列名列表
     */
    private static List<String> searchable(String name) {
        return switch (name) {
            case "post" -> List.of("title", "excerpt", "body", "slug");
            case "page" -> List.of("title", "description", "body", "slug");
            case "comment" -> List.of("name", "body", "post");
            case "drivefile" -> List.of("name");
            case "site" -> List.of();
            case "librarybook" -> List.of("title", "author");
            case "project" -> List.of("name", "repository");
            case "link" -> List.of("name", "url", "description");
            case "user" -> List.of("username", "first_name", "last_name", "email");
            case "group" -> List.of("name");
            default -> List.of("name", "slug");
        };
    }

    /**
     * 更新一个后台过滤参数并保留其他参数。
     *
     * @param req 本次页面或接口请求
     * @param key 要更新的筛选参数名
     * @param value 该参数的新值
     * @return 重新编码的站内查询字符串
     */
    private static String query(HttpServletRequest req, String key, String value) {
        return query(req, Map.of(key, value), false);
    }

    /**
     * 合并筛选与日期条件，切换范围时重新从第一页开始。
     *
     * @param req 原始请求
     * @param changes 需要替换的参数，空值表示取消该条件
     * @param clearFilters 是否只保留关键词和排序条件
     * @return 编码后的站内查询字符串
     */
    private static String query(
            HttpServletRequest req, Map<String, String> changes, boolean clearFilters) {
        var result = new StringJoiner("&", "?", "");
        req.getParameterMap()
                .forEach(
                        (key, values) -> {
                            if (!changes.containsKey(key)
                                    && !key.equals("p")
                                    && (!clearFilters || Set.of("q", "o").contains(key))) {
                                for (String value : values) {
                                    result.add(path(key) + "=" + path(value));
                                }
                            }
                        });
        changes.forEach(
                (key, value) -> {
                    if (!value.isBlank()) {
                        result.add(path(key) + "=" + path(value));
                    }
                });
        return result.toString();
    }
}
