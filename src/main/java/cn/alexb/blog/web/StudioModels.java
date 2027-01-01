package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.*;
import static cn.alexb.blog.web.ReaderPages.*;
import static cn.alexb.blog.web.Studio.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.AuditTrail;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.document.EbookImport;
import cn.alexb.blog.service.EbookShelf;
import cn.alexb.blog.manager.AccountMail;
import cn.alexb.blog.manager.AssetStore;
import cn.alexb.blog.security.AdminRoles;
import cn.alexb.blog.security.LoginGuard;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.HomeTools;
import cn.alexb.blog.service.PostDeletion;
import cn.alexb.blog.service.PostEditing;
import cn.alexb.blog.service.Projects;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.util.ExternalUrls;
import cn.alexb.blog.view.Markdown;
import cn.alexb.blog.view.Pages;
import cn.alexb.blog.view.StudioDisplay;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.net.URI;
import java.time.Instant;
import java.util.*;

/**
 * 处理后台公开注册模型的新增、维护、删除和历史。
 *
 * <p>通用表单使用模型登记、字段定义、关联表和审计记录。扩展字段时，从表单解析、校验到保存逐一核对，并确认列表和历史页的展示。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@RestController
class StudioModels {
    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 为当前视图提供页面数据的响应入口。 */
    private final Pages pages;

    /** 后台页面布局和通知消息的入口。 */
    private final Studio studio;

    /** 验证会话、CSRF 与工作人员权限的过滤器。 */
    private final SessionGate access;

    /** 保存网盘文件并登记文件元数据。 */
    private final AssetStore assets;

    /** 电子书原件、章节和插图。 */
    private final EbookShelf shelf;

    /** 提供文章预览、媒体及网盘响应的控制器。 */
    private final ReaderPages reader;

    /** 维护项目公开元数据的服务。 */
    private final Projects projects;

    /** 与列表共用日期、大小和分享地址等显示规则。 */
    private final StudioDisplay display;

    /** 单篇文章与列表批量永久删除使用同一确认流程。 */
    private final PostDeletion postDeletion;

    /** 对外分享地址独立于本机监听和登录来源。 */
    private final PublicAddress publicAddress;

    /** 复用读者页面的 Markdown 渲染及清理规则。 */
    private final Markdown markdown;

    /** 为可回复的公开评论提供后台入口。 */
    private final CommentThreads comments;

    /** 为全局分类、标签和书目变更记录受影响文章版本。 */
    private final PostEditing editing;

    /** 邮箱修改时清理已验证地址及其邮件令牌和订阅。 */
    private final AccountMail mail;

    /**
     * 接入模型表单、关联选项、电子书存储和网盘文件服务。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param pages 组装页面 JSON 模型和响应头的服务
     * @param studio 提供后台公共布局、表单和操作提示的服务
     * @param access 当前账号和后台访问权限的查询入口
     * @param assets 登记上传文件及磁盘位置的网盘服务
     * @param shelf 处理电子书与书目的关联
     * @param reader 提供与公开页面一致的正文或附件响应的控制器
     * @param projects 处理项目同步和关联记录清理的服务
     * @param display 为后台编辑和列表页提供一致的显示值
     * @param postDeletion 核对确认清单并永久删除文章的服务
     * @param publicAddress 生成对外链接时使用的站点地址服务
     * @param markdown 预览站点介绍的 Markdown 服务
     * @param comments 校验后台评论回复入口
     * @param editing 保存受全局分类目录影响的文章版本
     * @param mail 邮箱地址变更时清理验证与订阅记录
     */
    StudioModels(
            Database db,
            Pages pages,
            Studio studio,
            SessionGate access,
            AssetStore assets,
            EbookShelf shelf,
            ReaderPages reader,
            Projects projects,
            StudioDisplay display,
            PostDeletion postDeletion,
            PublicAddress publicAddress,
            Markdown markdown,
            CommentThreads comments,
            PostEditing editing,
            AccountMail mail) {
        this.postDeletion = postDeletion;
        this.publicAddress = publicAddress;
        this.db = db;
        this.pages = pages;
        this.studio = studio;
        this.access = access;
        this.assets = assets;
        this.shelf = shelf;
        this.reader = reader;
        this.projects = projects;
        this.display = display;
        this.markdown = markdown;
        this.comments = comments;
        this.editing = editing;
        this.mail = mail;
    }

    /**
     * 单独保存公网入口，修改域名不需要重新提交站点介绍、导航或网盘记录。
     *
     * @param req 本次页面或接口请求
     * @return 公开网址设置页、保存后的站内跳转或权限错误
     */
    @RequestMapping(
            path = PublicAddress.PATH,
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> publicUrl(HttpServletRequest req) {
        // 与站点设置共用查看和修改权限，网盘上传权限不能改变全站链接。
        var account = access.user(req);
        boolean editable = account.can("change_site");
        boolean submitting = "POST".equals(req.getMethod());
        if (!account.view("site") || submitting && !editable) {
            return forbidden();
        }
        // 校验失败时保留输入，另行展示仍在使用的地址。
        var errors = map();
        String value = submitting ? param(req, "public_url") : publicAddress.override();
        if (submitting) {
            if (req.getParameter("public_url") == null) {
                return ResponseEntity.badRequest().build();
            }
            try {
                publicAddress.save(value);
                flash(req, "success", value.isEmpty() ? "已恢复默认地址。" : "网站公网地址已保存。有效分享可直接重新复制。");
                return redirect(PublicAddress.PATH);
            } catch (IllegalArgumentException invalid) {
                errors.put("public_url", invalid.getMessage());
            }
        }
        // 只展示不含令牌的示例，避免将真实网盘文件地址发给仅有站点权限的账号。
        var address = field("public_url", "网站公网地址", "url", value, false, PublicAddress.MAX_LENGTH);
        address.put(
                "help",
                "例如 https://blog.example.com 或 http://公网IP:端口。用于网盘外链、文章分享和站点地图。"
                        + "邮箱验证、找回密码及邮件订阅要求使用 HTTPS，或在本机回环地址访问。留空恢复部署默认值。");
        var current =
                field(
                        "effective_url",
                        "当前使用地址",
                        "readonly",
                        Pages.escape(publicAddress.origin(req)),
                        false,
                        0);
        current.put(
                "help",
                (publicAddress.configured().isBlank()
                                ? "未配置公网地址，链接使用当前访问地址。"
                                : publicAddress.override().isEmpty() ? "来自部署配置。" : "来自后台设置。")
                        + "保存只改变链接，不会开通公网访问或更改本机监听。使用 FRP 时转发到 127.0.0.1:"
                        + BlogSettings.FORWARD_PORT
                        + "。");
        // 有网盘权限的管理员可直接回到文件列表重新复制有效链接。
        var tools = new ArrayList<Map<String, Object>>();
        if (account.view("drivefile")) {
            tools.add(map("label", "返回网盘", "url", "/admin/blog/drivefile/"));
        }
        tools.add(map("label", "站点资料", "url", "/admin/blog/site/"));
        tools.add(map("label", "首页与导航", "url", HomeTools.SETTINGS_PATH));
        if (account.superuser()) {
            tools.add(map("label", "公告与搜索展示", "url", "/admin/operations/presentation/"));
        }
        var data =
                form(
                        "网站公网地址",
                        "public-address-form",
                        List.of(section("", List.of(address, current))),
                        errors,
                        editable,
                        tools,
                        false,
                        "",
                        false,
                        false,
                        false,
                        0);
        data.put("crumb_model", "站点设置");
        data.put("crumb_url", "/admin/blog/site/");
        return studio.view(req, "form", data);
    }

    /**
     * 记录后台字段的显示名、类型和校验规则。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param name 请求及存储使用的字段名
     * @param label 表单标签
     * @param type 输入控件类型
     * @param required 是否必须填写
     * @param length 可接受的最大长度，零表示不限制
     * @author Codex
     * @since 1.0.0
     */
    record Field(String name, String label, String type, boolean required, int length) {}

    /**
     * 从工作台直达电子书上传，与书目管理共用同一套权限、验证和保存逻辑。
     *
     * @param req 当前请求
     * @param file 上传的电子书文件
     * @return 书目表单或保存结果
     */
    @RequestMapping(path = "/admin/library/upload/", method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> uploadBook(HttpServletRequest req,
            @RequestParam(name = "file", required = false) MultipartFile file) {
        return editor(req, "blog", "librarybook", null, null, file);
    }

    /**
     * 校验权限后打开管理表单或保存提交。
     *
     * @param req 本次页面或接口请求
     * @param app 后台路径中的应用标识，如 blog 或 auth
     * @param model 后台路径中的模型标识
     * @param id 编辑时的记录主键，新增时为空
     * @param blob 新增网盘记录时上传的文件
     * @param file 上传或替换的电子书文件
     * @return 表单页面、带错误的回填表单或保存成功后的跳转
     */
    @RequestMapping(
            path = {
                "/admin/{app:blog|auth}/{model}/add/",
                "/admin/{app:blog|auth}/{model}/{id}/change/"
            },
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> editor(
            HttpServletRequest req,
            @PathVariable String app,
            @PathVariable String model,
            @PathVariable(required = false) Long id,
            @RequestParam(name = "blob", required = false) MultipartFile blob,
            @RequestParam(name = "file", required = false) MultipartFile file) {
        var type = lookup(app, model);
        if (type == null || model.equals("post")) {
            return pages.missing(req);
        }
        var user = access.user(req);
        if (model.equals("group")
                && !user.superuser()
                && (id == null || req.getMethod().equals("POST"))) {
            return forbidden();
        }
        if (id == null
                ? (!user.can("add_" + model) || model.equals("comment"))
                : !user.view(model)) {
            return forbidden();
        }
        if (id == null
                && model.equals("site")
                && db.optional("StudioModelsMapper.editorSelectSite") != null) {
            return forbidden();
        }
        Map<String, Object> existing =
                id == null
                        ? newRow(type)
                        : db.optional("StudioModelsMapper.getModelForEdit", type.table(), id);
        if (existing == null) {
            return pages.missing(req);
        }
        boolean library = model.equals("librarybook");
        var ebook = library && id != null ? db.optional("EbookMapper.info", id) : null;
        var definitions = fields(model, id == null);
        if (model.equals("user")) {
            if (!AdminRoles.canReadUser(user, existing)) {
                return forbidden();
            }
            definitions =
                    definitions.stream()
                            .filter(
                                    field ->
                                            user.superuser()
                                                    || !Set.of(
                                                                    "is_superuser",
                                                                    "is_staff",
                                                                    "groups",
                                                                    "user_permissions")
                                                            .contains(field.name()))
                            .filter(
                                    field ->
                                            id == null
                                                    || user.id() != id
                                                    || !Set.of(
                                                                    "is_active",
                                                                    "is_staff",
                                                                    "is_superuser")
                                                            .contains(field.name()))
                            .toList();
        }
        var errors = map();
        var values = new LinkedHashMap<String, Object>(existing);
        boolean writable =
                user.can((id == null ? "add_" : "change_") + model)
                        && (!model.equals("group") || user.superuser())
                        && !(model.equals("drivefile") && id != null);
        if (req.getMethod().equals("POST")) {
            if (!writable) {
                return forbidden();
            }
            try {
                var changes = validate(req, type, definitions, id, errors);
                EbookImport.Book upload = null;
                boolean removeBook = library && id != null && req.getParameter("remove_ebook") != null;
                if (library) {
                    if (file != null && (file.getSize() > 0 || !string(file.getOriginalFilename()).isBlank())) {
                        if (removeBook) {
                            throw new IllegalArgumentException("更换文件和移除文件请选择一项。");
                        }
                        // 这里只解析和验证上传文件。书目字段也全部通过后，才会在下面的事务里写入数据库。
                        upload = EbookImport.read(file);
                    }
                    shelf.fill(changes, id, upload, existing, errors);
                }
                values.putAll(changes);
                if (errors.isEmpty()) {
                    var book = upload;
                    // 只改书名时保留原件和进度。换书或移除原件时，把书目和文件放进同一事务，任一步失败都回滚。
                    long saved = book == null && !removeBook ? save(req, type, id, changes, blob, existing)
                            : db.transaction(() -> {
                                long pk = save(req, type, id, changes, blob, existing);
                                shelf.replace(pk, param(req, "ebook_revision"), book);
                                return pk;
                            });
                    if (req.getParameter("_popup") != null
                            || req.getQueryString() != null
                                    && req.getQueryString().contains("_popup=1")) {
                        var name = string(values.get(type.display()));
                        return ResponseEntity.ok()
                                .body(
                                        "<!doctype html><html><head><meta"
                                                + " charset=\"utf-8\"></head><body><script"
                                                + " id=\"django-admin-popup-response-constants\""
                                                + " src=\"/static/admin/js/popup_response.js\""
                                                + " data-popup-response=\""
                                                + Pages.escape(
                                                        db.json(
                                                                map(
                                                                        "value",
                                                                        string(saved),
                                                                        "obj",
                                                                        name)))
                                                + "\"></script></body></html>");
                    }
                    String message = type.label() + "已成功" + (id == null ? "添加。" : "修改。");
                    if (book != null) {
                        message = "《" + values.get("title") + "》已上传，可在前台图书馆直接阅读。";
                    } else if (removeBook) {
                        message = "已移除电子书，书目和关联文章已保留。";
                    }
                    if (model.equals("project")
                            && id != null
                            && !Objects.equals(values.get("repository"), existing.get("repository"))) {
                        message += "仓库地址已更换，请使用详情页的“同步 GitHub”按钮刷新仓库信息。";
                    }
                    flash(req, "success", message);
                    if (req.getParameter("_continue") != null) {
                        return redirect(type.change(saved));
                    }
                    if (req.getParameter("_addanother") != null && user.can("add_" + model)) {
                        return redirect(type.add());
                    }
                    return redirect(user.view(model) ? listReturn(req, type) : "/admin/");
                }
            } catch (IllegalArgumentException e) {
                errors.put(model.equals("drivefile") ? "blob" : definitions.getFirst().name(), e.getMessage());
                if (library) {
                    for (String field : List.of("title", "slug", "author", "reading_status", "recommendation")) {
                        values.put(field, param(req, field));
                    }
                }
            }
        }
        var tools = new ArrayList<Map<String, Object>>();
        if (id != null) {
            tools.add(map("label", "历史", "url", type.root() + id + "/history/"));
            if (library) {
                String link = "/library/" + BlogContent.path(existing.get("slug")) + "/";
                tools.add(map("label", ebook == null ? "前台书目" : "在线阅读",
                        "url", link + (ebook == null ? "" : "read/"), "target", "_blank"));
                if (ebook != null) {
                    tools.add(map("label", "下载原件", "url", type.root() + id + "/original/"));
                }
            }
            if (model.equals("comment") && comments.replyTarget(user, id) != null) {
                tools.add(map("label", "回复评论", "url", type.root() + id + "/reply/"));
            }
        }
        if (model.equals("drivefile") && id != null && user.can("change_drivefile")) {
            tools.add(
                    map(
                            "label",
                            values.get("share_token") == null ? "生成分享链接" : "撤销分享链接",
                            "url",
                            type.root() + id + (values.get("share_token") == null ? "/share/" : "/revoke-share/"),
                            "method",
                            "post"));
        }
        if (model.equals("project") && id != null && user.can("change_project")) {
            tools.add(
                    map(
                            "label", "同步 GitHub",
                            "url", type.root() + id + "/sync/",
                            "method", "post"));
        }
        if (model.equals("site")) {
            tools.add(map("label", "首页工具", "url", HomeTools.SETTINGS_PATH));
            tools.add(map("label", "网站公网地址", "url", PublicAddress.PATH));
            if (user.superuser()) {
                tools.add(map("label", "公告与搜索展示", "url", "/admin/operations/presentation/"));
            }
        }
        if (model.equals("drivefile") && user.view("site")) {
            tools.add(map("label", "网站公网地址", "url", PublicAddress.PATH));
        }
        var viewsForm =
                form(
                        (id == null ? "新建" : writable ? "编辑" : "查看")
                                + switch (model) {
                                    case "drivefile" -> "网盘文件";
                                    case "user" -> "用户";
                                    case "group" -> "角色";
                                    case "comment" -> "评论";
                                    case "project" -> "项目";
                                    default -> type.label();
                                },
                        model + "_form",
                        List.of(
                                section(
                                        "",
                                        definitions.stream()
                                                .map(
                                                        definition ->
                                                                widget(
                                                                        definition,
                                                                        values,
                                                                        type,
                                                                        req,
                                                                        id))
                                                .toList())),
                        errors,
                        writable,
                        tools,
                        library || id == null && model.equals("drivefile"),
                        id != null
                                        && !Set.of("site", "user").contains(model)
                                        && (!model.equals("group") || user.superuser())
                                        && user.can("delete_" + model)
                                ? type.root() + id + "/delete/"
                                : "",
                        user.can("add_" + model) && !Set.of("site", "comment").contains(model),
                        user.view(model),
                        false,
                        0);
        viewsForm.put("list_return", listReturn(req, type));
        if (library) {
            viewsForm.put("ebook", ebook);
            viewsForm.put("title", id == null ? "上传电子书或新建书目" : writable ? "编辑书目" : "查看书目");
        }
        viewsForm.put("crumb_model", type.label());
        viewsForm.put("crumb_url", type.root());
        if (model.equals("comment") && id != null && comments.replyTarget(user, id) == null) {
            viewsForm.put("reply_disabled_reason", replyUnavailable(user, existing));
        }
        return studio.view(req, "form", viewsForm);
    }

    /**
     * 展示删除确认，并在授权且确认后清理记录。
     *
     * @param req 本次页面或接口请求
     * @param app 后台路径中的应用标识，如 blog 或 auth
     * @param model 后台路径中的模型标识
     * @param id 目标记录的主键
     * @return 删除确认页、操作结果跳转或错误响应
     */
    @RequestMapping(
            path = "/admin/{app:blog|auth}/{model}/{id}/delete/",
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> delete(
            HttpServletRequest req,
            @PathVariable String app,
            @PathVariable String model,
            @PathVariable long id) {
        var type = lookup(app, model);
        if (type == null) {
            return pages.missing(req);
        }
        var account = access.user(req);
        if (Set.of("site", "user").contains(model)
                || model.equals("group") && !account.superuser()
                || !account.can("delete_" + model)
                || (model.equals("post") && !account.view("post"))) {
            return forbidden();
        }
        var item = db.optional("StudioModelsMapper.getModelForDeletion", type.table(), id);
        if (item == null) {
            return pages.missing(req);
        }
        if (model.equals("post")) {
            return postDeletion.handle(req, type, List.of(item), false);
        }
        if (req.getMethod().equals("POST") && "yes".equals(param(req, "post"))) {
            try {
                db.transaction(
                        () -> {
                            if (Set.of("category", "tag", "librarybook").contains(model)) {
                                snapshotRelatedPosts(model, id);
                            }
                            projects.delete(type, List.of(item));
                            return null;
                        });
            } catch (IllegalArgumentException e) {
                flash(req, "error", e.getMessage());
                return redirect(listReturn(req, type));
            }
            flash(req, "success", type.label() + "已成功删除。");
            return redirect(listReturn(req, type));
        }
        return studio.view(
                req,
                "confirm",
                map(
                        "title",
                        "您确定吗？",
                        "message",
                        deleteImpact(model),
                        "post_token",
                        "",
                        "objects",
                        List.of(item.get(type.display())),
                        "selected",
                        List.of(),
                        "action",
                        "",
                        "cancel",
                        listReturn(req, type),
                        "confirm_label",
                        "确认永久删除"));
    }

    /**
     * 在网盘文件详情页生成或撤销分享，不再提交无效的只读表单。
     *
     * @param req 本次后台操作请求
     * @param id 网盘文件主键
     * @return 文件详情页或相应权限错误
     */
    @PostMapping({"/admin/blog/drivefile/{id}/share/", "/admin/blog/drivefile/{id}/revoke-share/"})
    ResponseEntity<String> shareDrivefile(HttpServletRequest req, @PathVariable long id) {
        var user = access.user(req);
        if (!user.can("change_drivefile")) {
            return forbidden();
        }
        var row = db.optional("StudioModelsMapper.shareDrivefileSelectDrivefile", id);
        if (row == null) {
            return pages.missing(req);
        }
        boolean revoke = req.getRequestURI().endsWith("/revoke-share/");
        if (revoke) {
            db.execute(
                    "StudioModelsMapper.shareDrivefileUpdateDrivefile",
                    id);
            flash(req, "success", "分享链接已撤销。");
        } else {
            db.execute(
                    "StudioModelsMapper.shareDrivefileUpdateDrivefile2",
                    UUID.randomUUID().toString().replace("-", ""),
                    Instant.now().plus(java.time.Duration.ofDays(7)),
                    id);
            flash(req, "success", "分享链接已生成，有效期为 7 天。");
        }
        return redirect(Studio.lookup("blog", "drivefile").change(id));
    }

    /**
     * 从项目详情页更新 GitHub 仓库元数据。
     *
     * @param req 本次后台操作请求
     * @param id 项目主键
     * @return 项目详情页或相应权限错误
     */
    @PostMapping("/admin/blog/project/{id}/sync/")
    ResponseEntity<String> syncProject(HttpServletRequest req, @PathVariable long id) {
        var user = access.user(req);
        if (!user.can("change_project")) {
            return forbidden();
        }
        var row = db.optional("StudioModelsMapper.syncProjectSelectProject", id);
        if (row == null) {
            return pages.missing(req);
        }
        try {
            projects.sync(row);
            flash(req, "success", "GitHub 项目已同步。");
        } catch (IllegalArgumentException ex) {
            flash(req, "error", ex.getMessage());
        }
        return redirect(Studio.lookup("blog", "project").change(id));
    }

    /**
     * 按模型说明永久删除会影响的关联数据。
     *
     * @param model 后台模型键
     * @return 适用于删除确认页的影响说明
     */
    private static String deleteImpact(String model) {
        return switch (model) {
            case "comment" -> "确定永久删除该评论及其回复？此操作无法撤销。";
            case "drivefile" -> "确定永久删除该网盘条目和对应磁盘文件？此操作无法撤销。";
            case "category" -> "确定删除该分类？关联文章会保留并清除分类。";
            case "tag" -> "确定删除该标签？关联文章会保留并解除该标签。";
            case "librarybook" -> "确定删除该书目、电子书和阅读进度？关联文章会保留并解除书目关联。";
            case "group" -> "确定删除该角色？其成员的该角色权限会一并移除。";
            default -> "确定永久删除该记录？此操作无法撤销。";
        };
    }

    /**
     * 说明评论详情页暂时没有回复操作的原因。
     *
     * @param account 当前后台账号
     * @param comment 当前评论记录
     * @return 简明说明或已具备回复权限时的空提示
     */
    private static String replyUnavailable(SessionGate.Account account, Map<String, Object> comment) {
        if (!account.can("add_comment")) {
            return "当前账号没有回复评论权限。";
        }
        if (comment.get("parent_id") != null) {
            return "回复只开放在顶级评论下，无法继续嵌套回复。";
        }
        if (!"approved".equals(comment.get("status"))) {
            return "只有已通过审核的评论可以回复。";
        }
        return "文章已关闭评论或不再公开，当前无法回复。";
    }

    /**
     * 将父评论正文压缩为一行摘要并按 Unicode 码点截断。
     *
     * @param source 父评论原文
     * @return 最多 90 个 Unicode 码点的摘要
     */
    private static String commentExcerpt(String source) {
        String text = source.strip().replaceAll("(?U)\\s+", " ");
        return text.codePointCount(0, text.length()) <= 90
                ? text
                : text.substring(0, text.offsetByCodePoints(0, 90)) + "…";
    }

    /**
     * 为受全局分类目录修改或删除影响的文章保存前置版本并更新时间。
     *
     * @param model 关联对象模型键
     * @param id 分类、标签或书目主键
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
        for (var row : db.rows(statementId, id)) {
            long post = number(row.get("id"));
            editing.snapshot(post);
            db.execute("StudioModelsMapper.snapshotRelatedPostsUpdatePost", now, post);
        }
    }

    /**
     * 读取指定管理对象的后台操作历史。
     *
     * @param req 本次页面或接口请求
     * @param app 后台路径中的应用标识，如 blog 或 auth
     * @param model 后台路径中的模型标识
     * @param id 目标记录的主键
     * @return 指定对象的后台历史页面，记录不存在时返回错误页
     */
    @GetMapping("/admin/{app:blog|auth}/{model}/{id}/history/")
    ResponseEntity<String> history(
            HttpServletRequest req,
            @PathVariable String app,
            @PathVariable String model,
            @PathVariable long id) {
        var type = lookup(app, model);
        if (type == null) {
            return pages.missing(req);
        }
        var account = access.user(req);
        if (!account.view(model)) {
            return forbidden();
        }
        var item = db.optional("StudioModelsMapper.getModelForHistory", type.table(), id);
        if (item == null) {
            return pages.missing(req);
        }
        if (model.equals("user") && !AdminRoles.canReadUser(account, item)) {
            return forbidden();
        }
        var history = new ArrayList<>(db.rows(
                        "StudioModelsMapper.historySelectAdminHistory",
                        app,
                        model,
                        string(id)));
        AuditTrail.appendHistory(db, type, id, history);
        return studio.view(
                req,
                "history",
                map("title", "操作历史", "record_name", item.get(type.display()), "record_url", type.change(id),
                        "crumb_model", type.label(), "crumb_url", type.root(), "history", history));
    }

    /**
     * 按公开页面使用的 Markdown 规则预览未保存的站点介绍。
     *
     * @param req 已通过后台访问和 CSRF 校验的请求
     * @return 经清理的 HTML 及输入校验结果
     */
    @PostMapping("/admin/blog/site/introduction-preview/")
    ResponseEntity<Map<String, Object>> introductionPreview(HttpServletRequest req) {
        if (!access.user(req).can("change_site")) {
            return ResponseEntity.status(403).build();
        }
        String source = string(req.getParameter("body"));
        if (source.codePointCount(0, source.length()) > 200_000) {
            return ResponseEntity.badRequest().body(map("message", "介绍最多可填写 200000 个字符。"));
        }
        return ResponseEntity.ok(map("html", markdown.render(source).html()));
    }

    /**
     * 校验网盘权限之后发送下载。
     *
     * @param req 本次页面或接口请求
     * @param id 网盘记录的主键
     * @return 所选网盘文件的附件响应或权限错误
     */
    @GetMapping("/admin/blog/drivefile/{id}/download/")
    ResponseEntity<?> download(HttpServletRequest req, @PathVariable long id) {
        if (!access.user(req).view("drivefile")) {
            return forbidden();
        }
        var file = db.optional("StudioModelsMapper.downloadSelectDrivefile", id);
        return file == null ? pages.missing(req) : reader.download(req, file);
    }

    /**
     * 维护允许操作的账号口令。
     *
     * @param req 本次页面或接口请求
     * @param id 目标后台账号的主键
     * @return 账号口令修改表单、校验错误或完成后的跳转
     */
    @RequestMapping(
            path = "/admin/auth/user/{id}/password/",
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> userPassword(HttpServletRequest req, @PathVariable long id) {
        if (lookup("auth", "user") == null) {
            return pages.missing(req);
        }
        var editor = access.user(req);
        if (!editor.can("change_user")) {
            return forbidden();
        }
        if (editor.id() == id) {
            return redirect("/admin/password_change/");
        }
        var user =
                db.optional("StudioModelsMapper.userPasswordSelectAuthUser", id);
        if (user == null) {
            return pages.missing(req);
        }
        if (!AdminRoles.canReadUser(editor, user)) {
            return forbidden();
        }
        var errors = map();
        if (req.getMethod().equals("POST")) {
            var first = string(req.getParameter("password1"));
            if (!first.equals(string(req.getParameter("password2")))) {
                errors.put("password2", "两次输入的密码不一致。");
            } else if (first.length() > 128
                    || !strongPassword(first, string(user.get("username")))) {
                errors.put("password1", "请输入合适的密码。");
            } else {
                var digest = SessionGate.encodePassword(first);
                try {
                    db.transaction(
                            () -> {
                                AdminRoles.requireUserWrite(db, editor, id);
                                db.update("auth_user", id, map("password", digest));
                                LoginGuard.clearFailures(db, string(user.get("username")));
                                return null;
                            });
                    flash(req, "success", "密码已重置，账号的现有登录会话已失效。");
                    return redirect("/admin/auth/user/" + id + "/change/");
                } catch (IllegalArgumentException ex) {
                    errors.put("password1", ex.getMessage());
                }
            }
        }
        return studio.view(
                req,
                "form",
                form(
                        "修改密码",
                        "user_form",
                        List.of(
                                section(
                                        "",
                                        List.of(
                                                Studio.field(
                                                        "password1",
                                                        "密码",
                                                        "password",
                                                        "",
                                                        true,
                                                        128),
                                                Studio.field(
                                                        "password2",
                                                        "密码确认",
                                                        "password",
                                                        "",
                                                        true,
                                                        128)))),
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
     * 按模型和添加状态选择录入字段。
     *
     * @param model 后台已登记的模型键，用于选择对应的表单字段
     * @param adding 当前是否为新增表单
     * @return 适用于新增或编辑场景的字段定义列表
     */
    private List<Field> fields(String model, boolean adding) {
        return switch (model) {
            case "category", "tag" -> parse("name:名称:text:50!,slug:链接标识:text:70!");
            case "librarybook" ->
                    parse(
                            "file:电子书:file,title:书名:text:140,slug:链接标识:text:100,author:作者:text:100,"
                                    + "reading_status:阅读状态:select!,recommendation:推荐理由:textarea:600");
            case "project" ->
                    parse(
                            "name:项目名称:text:90!,description:项目简介:textarea:300,repository:GitHub"
                                    + " 仓库链接:text:140,demo_url:使用链接:text:200,"
                                    + "technology:技术栈:text:120,order:排序:number!,public:公开展示:checkbox,"
                                    + "synced:同步时间:readonly,github:GitHub 同步数据:readonly");
            case "link" ->
                    parse(
                            "name:名称:text:70!,url:网址:url:200!,description:简介:text:180,order:排序:number!");
            case "page" ->
                    parse(
                            "title:页面标题:text:100!,slug:链接标识:text:80!,description:摘要:text:220,body:Markdown"
                                    + " 正文:textarea:200000,public:公开:checkbox");
            case "site" ->
                    parse(
                            "name:博客名称:text:28!,author:作者:text:50!,"
                                    + "description:站点简介:text:220!,introduction:关于我"
                                    + " Markdown:textarea:200000!,navigation:导航链接:link-rows,"
                                    + "social:社交链接:link-rows,footer:页脚说明:text:130");
            case "comment" ->
                    parse(
                            "post:文章:readonly,parent:回复对象:readonly,name:昵称:readonly,"
                                    + "email:邮箱:readonly,body:评论:readonly,created:提交时间:readonly,"
                                    + "status:状态:select!");
            case "drivefile" ->
                    parse(
                            adding
                                    ? "blob:上传文件:file!"
                                    : "name:文件名:readonly,formatted_size:大小:readonly,"
                                            + "created:上传时间:readonly,download_link:私有下载:readonly,"
                                            + "share_link:分享外链:readonly,share_until:链接到期:readonly");
            case "user" ->
                    parse(
                            "username:用户名:text:150!,"
                                    + (adding
                                            ? "password1:初始密码:password:128!,password2:密码确认:password:128!,"
                                            : "password:密码:readonly,is_superuser:超级管理员:checkbox,")
                                    + "first_name:名字:text:150,last_name:姓氏:text:150,"
                                    + "email:电子邮件地址:email:254,is_active:允许登录:checkbox,"
                                    + "is_staff:允许访问后台:checkbox,groups:角色:select,user_permissions:单独权限:select");
            case "group" ->
                    parse(
                            "name:名称:text:150!,"
                                    + (adding ? "role_template:权限模板:select," : "")
                                    + "permissions:模型权限:select");
            default -> List.of();
        };
    }

    /**
     * 将后台字段配置转换为表单定义。
     *
     * @param definitions 包含字段名、显示名、类型和约束的简写定义
     * @return 按原顺序生成的字段定义列表
     */
    private List<Field> parse(String definitions) {
        var result = new ArrayList<Field>();
        for (var raw : definitions.split(",")) {
            var parts = raw.replace("!", "").split(":");
            result.add(
                    new Field(
                            parts[0],
                            parts[1],
                            parts[2],
                            raw.endsWith("!"),
                            parts.length < 4 ? 0 : Integer.parseInt(parts[3])));
        }
        return result;
    }

    /**
     * 按模型提供新记录初始值。
     *
     * @param model 后台登记的模型定义
     * @return 新建表单需要的字段默认值
     */
    private Map<String, Object> newRow(Model model) {
        return switch (model.key()) {
            case "librarybook" -> map("reading_status", "planned");
            case "page", "project" -> map("public", true, "order", 0);
            case "link" -> map(
                    "order",
                    number(db.optional("StudioModelsMapper.newRowSelectLink").get("next")));
            case "user" -> map("is_active", true);
            default -> map();
        };
    }

    /**
     * 把业务值转换为可渲染的后台录入控件。
     *
     * @param def 当前字段的元数据
     * @param values 原记录或提交后需回填的字段值
     * @param model 后台登记的模型定义
     * @param req 本次页面或接口请求
     * @param id 当前记录主键，新增时为空
     * @return 带当前值和可选项的控件描述
     */
    private Map<String, Object> widget(
            Field def, Map<String, Object> values, Model model, HttpServletRequest req, Long id) {
        Object value = values.get(def.name());
        var doc =
                Studio.field(
                        def.name(),
                        def.label(),
                        def.type(),
                        def.type().equals("checkbox")
                                ? flag(value)
                                : def.type().equals("password") ? "" : value,
                        def.required(),
                        def.length());
        if (model.key().equals("librarybook")) {
            switch (def.name()) {
                case "file" -> {
                    doc.put("accept", "." + String.join(",.", EbookImport.LIMITS.keySet().stream().sorted().toList()));
                    doc.put("limits", EbookImport.LIMITS);
                    doc.put("help", "保存后公开阅读。TXT 最大 24 MB，EPUB、MOBI、AZW3 最大 48 MB，PDF 最大 96 MB。"
                            + "FB2、Markdown、DOCX、HTML 最大 8 MB。请使用无密码、无 DRM 的文件。");
                }
                case "title" -> doc.put("help", "上传文件时可留空，自动使用书内标题或文件名。");
                case "slug" -> doc.put("help", "留空自动生成，修改书目时留空沿用原地址。");
                case "author" -> doc.put("help", "新书可自动读取 EPUB 和 PDF 的作者。");
                default -> { }
            }
        }
        if (def.name().equals("repository")) {
            // 服务端最终存储 owner/repo。输入框保留完整链接，避免编辑时截去主机名。
            doc.put("max", HomeTools.MAX_URL);
            doc.put(
                    "help",
                    "选填。可填写用户名/仓库名，或粘贴 https://github.com/用户名/仓库名 与 Git 克隆地址。");
        }
        if (model.key().equals("link") && def.name().equals("url")) {
            doc.put("help", "仅允许 HTTP 或 HTTPS 地址，不要包含用户名或密码。");
        }
        if (model.key().equals("link") && def.name().equals("order")) {
            doc.put("help", "前台按排序值从小到大展示，相同排序值按记录编号排列。");
        }
        if (def.name().equals("demo_url")) {
            // 接受完整应用网址和站内路由，实际数据库上限仍由服务端校验。
            doc.put("max", HomeTools.MAX_URL);
            doc.put(
                    "help",
                    "选填。粘贴在线使用或测试网址，也可输入 /tools/ 这样的站内路径。域名默认补全 HTTPS。");
        }
        if (def.type().equals("textarea")) {
            doc.put("rows", Set.of("body", "introduction").contains(def.name()) ? 10 : 4);
        }
        if (def.type().equals("link-rows")) {
            doc.put("links", db.jsonList(value).stream().filter(Objects::nonNull).toList());
            doc.put("help", "每组最多 15 条。地址可填写站内路径或 HTTP / HTTPS 链接。");
        }
        if (def.type().equals("select")) {
            List<?> choices =
                    switch (def.name()) {
                        case "reading_status" ->
                                List.of(
                                        List.of("planned", "待读"),
                                        List.of("reading", "在读"),
                                        List.of("finished", "已读"));
                        case "status" ->
                                List.of(
                                        List.of("pending", "待审核"),
                                        List.of("approved", "已通过"),
                                        List.of("rejected", "已拒绝"));
                        case "groups" ->
                                Studio.choices(
                                        db.rows("StudioModelsMapper.widgetSelectAuthGroup"),
                                        "name",
                                        false);
                        case "role_template" -> AdminRoles.options();
                        default -> AdminRoles.permissionOptions(db);
                    };
            if (def.name().equals("role_template")) {
                doc.put("help", "模板会添加预设的模型权限，也可以在下方补充权限。");
            }
            var relation = relations(def.name());
            if (relation != null) {
                value = values.get(def.name());
                if (!(value instanceof List<?>)) {
                    value =
                            id == null
                                    ? List.of()
                                    : db
                                            .rows(
                                                    "StudioModelsMapper.listWidgetRelations", relation[2],
                                                            relation[0], relation[1],
                                                    id)
                                            .stream()
                                            .map(r -> string(r.get(relation[2])))
                                            .toList();
                }
            }
            doc.putAll(map("value", value, "options", choices, "multi", relation != null));
        }
        if (def.type().equals("readonly")) {
            value =
                    switch (def.name()) {
                        case "password" ->
                                "<a href=\"" + model.root() + id + "/password/\">更改密码</a>";
                        case "download_link" ->
                                "<a href=\"" + model.root() + id + "/download/\">下载</a>";
                        case "share_link" -> display.shareLink(values, req);
                        case "formatted_size" -> display.formatSize(number(values.get("size")));
                        case "created", "share_until", "synced" -> display.formatTime(value);
                        case "post" -> {
                            var row =
                                    db.optional(
                                            "StudioModelsMapper.widgetSelectPost",
                                            values.get("post_id"));
                            yield row == null
                                    ? "-"
                                    : "<a href=\"/admin/blog/post/"
                                            + row.get("id")
                                            + "/change/\">"
                                            + Pages.escape(row.get("title"))
                                            + "</a>";
                        }
                        case "parent" -> {
                            var parent =
                                    db.optional(
                                            "StudioModelsMapper.widgetSelectComment",
                                            values.get("parent_id"));
                            yield parent == null
                                    ? "-"
                                    : "<a href=\"/admin/blog/comment/"
                                            + parent.get("id")
                                            + "/change/\">"
                                            + Pages.escape(parent.get("name"))
                                            + " · "
                                            + Pages.escape(commentExcerpt(string(parent.get("body"))))
                                            + "</a>";
                        }
                        default -> Pages.escape(value);
                    };
            doc.put("value", value);
        }
        return doc;
    }

    /**
     * 校验通用模型表单及其业务约束。
     *
     * @param req 本次页面或接口请求
     * @param model 后台登记的模型定义
     * @param fields 当前操作允许编辑的字段定义
     * @param id 当前记录主键，新增时为空
     * @param errors 按字段名收集错误信息的可变映射
     * @return 经转换且允许写入的字段映射，调用方还需检查校验错误
     */
    private Map<String, Object> validate(
            HttpServletRequest req,
            Model model,
            List<Field> fields,
            Long id,
            Map<String, Object> errors) {
        var changes = map();
        for (var f : fields) {
            if (Set.of("file", "readonly").contains(f.type())) {
                continue;
            }
            var key = f.name();
            var raw = param(req, key);
            if (model.key().equals("librarybook") && key.equals("reading_status") && raw.isBlank()) {
                raw = "planned";
            }
            if (model.key().equals("user") && key.equals("username")) {
                raw = raw.toLowerCase(Locale.ROOT);
            }
            var relation = relations(key);
            if (relation != null) {
                var values = req.getParameterValues(key);
                var requested = values == null ? List.<String>of() : List.of(values);
                if (!relationIds(key).containsAll(requested)) {
                    errors.put(key, "请选择有效的角色或模型权限。");
                }
                changes.put(key, List.copyOf(new LinkedHashSet<>(requested)));
                continue;
            }
            if (f.type().equals("link-rows")) {
                var links = submittedLinks(req, key, errors);
                if (links != null) {
                    changes.put(key, links);
                }
                continue;
            }
            // 先转换为实际存储格式再校验长度。格式错误时保留输入供作者修正。
            if (key.equals("repository") && !raw.isEmpty()) {
                String repository = Projects.normalizeRepository(raw);
                if (raw.length() > HomeTools.MAX_URL || !Projects.validRepository(repository)) {
                    errors.put(key, "请填写 GitHub 仓库首页链接或用户名/仓库名。");
                    changes.put(key, raw);
                    continue;
                }
                raw = repository;
            }
            if (key.equals("demo_url") && !raw.isEmpty()) {
                String address = Projects.normalizeUsageUrl(raw);
                if (!Projects.validUsageUrl(address)) {
                    errors.put(key, "请填写有效的 HTTP、HTTPS 网址或以 / 开头的站内路径。");
                    changes.put(key, raw);
                    continue;
                }
                raw = address;
            }
            Object value = raw;
            if (f.required() && raw.isEmpty()) {
                errors.put(key, "这个字段是必填项。");
            } else if (f.length() > 0 && raw.codePointCount(0, raw.length()) > f.length()) {
                errors.put(key, "请确认该值最多包含 " + f.length() + " 个字符。");
            }
            switch (f.type()) {
                case "checkbox" -> value = req.getParameter(key) != null;
                case "number" -> {
                    int n = integer(raw, -1);
                    value = n;
                    if (n < 0) {
                        errors.put(key, "确保该值大于或等于 0。");
                    }
                }
                case "url" -> {
                    if (!raw.isEmpty()) {
                        String normalized = ExternalUrls.normalize(raw);
                        if (normalized.isEmpty()) {
                            errors.put(key, "输入一个不含用户名信息的 HTTP 或 HTTPS 地址。");
                        } else {
                            value = normalized;
                        }
                    }
                }
                case "email" -> {
                    if (!raw.isEmpty() && !raw.matches("[^\\s@]+@[^\\s@]+\\.[^\\s@]+")) {
                        errors.put(key, "输入一个有效的电子邮件地址。");
                    }
                }
            }
            if (key.equals("slug") && !raw.isBlank() && !raw.matches("(?U)[\\w-]+")) {
                errors.put(key, "只能包含字母、数字、下划线或连字符。");
            }
            if (key.equals("status") && !Set.of("pending", "approved", "rejected").contains(raw)
                    || key.equals("reading_status") && !BlogContent.BOOK_STATES.containsKey(raw)) {
                errors.put(key, "请选择一个有效的选项。");
            }
            if ((key.equals("slug") && !raw.isBlank()
                            || key.equals("username")
                            || key.equals("name")
                                    && Set.of("group", "category", "tag").contains(model.key()))
                    && db.optional(
                                    "StudioModelsMapper.getDuplicateId", model.table(), key,
                                    model.key().equals("user") && key.equals("username"),
                                    raw,
                                    id == null ? 0 : id)
                            != null) {
                errors.put(key, "具有该值的记录已存在。");
            }
            changes.put(key, value);
        }
        if (model.key().equals("user") && id == null) {
            var pass = string(req.getParameter("password1"));
            if (!pass.equals(string(req.getParameter("password2")))) {
                errors.put("password2", "两次输入的密码不一致。");
            } else if (!strongPassword(pass, string(changes.get("username")))) {
                errors.put("password1", "请输入合适的密码。");
            }
        }
        var template = string(changes.get("role_template"));
        if (!template.isEmpty()) {
            try {
                var combined = new LinkedHashSet<>(AdminRoles.templatePermissions(db, template));
                if (changes.get("permissions") instanceof List<?> selected) {
                    selected.forEach(value -> combined.add(string(value)));
                }
                changes.put("permissions", List.copyOf(combined));
            } catch (IllegalArgumentException ex) {
                errors.put("role_template", ex.getMessage());
            }
        }
        return changes;
    }

    /**
     * 接收可排序的站点链接行，同时保留旧后台表单提交的 JSON 兼容性。
     *
     * @param req 包含标签和地址列的表单请求
     * @param key 导航或社交链接的字段名
     * @param errors 表单错误收集器
     * @return 用现有结构保存的链接数组，字段未提交时为 null
     */
    private String submittedLinks(HttpServletRequest req, String key, Map<String, Object> errors) {
        var labels = req.getParameterValues(key + "_label");
        var urls = req.getParameterValues(key + "_url");
        String value;
        if (req.getParameter(key + "_rows") == null && labels == null && urls == null) {
            value = req.getParameter(key);
            if (value == null) {
                return null;
            }
            if (value.isBlank()) {
                value = "[]";
            }
        } else {
            var links = new ArrayList<Map<String, Object>>();
            int labelCount = labels == null ? 0 : labels.length;
            int urlCount = urls == null ? 0 : urls.length;
            if (labelCount != urlCount || labelCount > 15) {
                errors.put(key, "请为每条链接填写对应的标签和地址，每组最多 15 条。");
            }
            for (int i = 0; i < Math.min(15, Math.min(labelCount, urlCount)); i++) {
                String label = labels[i].strip();
                String address = urls[i].strip();
                if (!label.isEmpty() || !address.isEmpty()) {
                    links.add(map("label", label, "url", address));
                }
            }
            value = db.json(links);
        }
        if (value.strip().startsWith("[")) {
            var parsed = db.jsonList(value);
            for (var link : parsed) {
                if (link == null || !(link.get("url") instanceof String address)
                        || address.startsWith("/")) {
                    continue;
                }
                String normalized = ExternalUrls.normalize(address);
                if (!normalized.isEmpty()) {
                    link.put("url", normalized);
                }
            }
            value = db.json(parsed);
        }
        if (!validLinks(value)) {
            errors.put(key, "每条链接需要 1–30 字的标签和最长 250 字的站内路径或 HTTP 地址。");
        }
        return value;
    }

    /**
     * 校验站点导航及社交入口的历史 JSON 配置。
     *
     * @param value 站点导航或社交链接的 JSON 文本
     * @return 是否为符合数量和链接格式要求的导航数组
     */
    private boolean validLinks(String value) {
        if (!value.strip().startsWith("[")) {
            return false;
        }
        List<Map<String, Object>> links = db.jsonList(value);
        if (links.isEmpty()) {
            return value.strip().replaceAll("\\s+", "").equals("[]");
        }
        if (links.size() > 15) {
            return false;
        }
        for (var row : links) {
            if (row == null
                    || !(row.get("label") instanceof String label)
                    || !(row.get("url") instanceof String address)
                    || label.isBlank()
                    || label.strip().codePointCount(0, label.strip().length()) > 30
                    || address.length() > 250
                    || !siteLink(address)) {
                return false;
            }
        }
        return true;
    }

    /**
     * 允许本域路径与显式使用 HTTP 或 HTTPS 的绝对链接。
     *
     * @param address 管理员录入的地址
     * @return 可安全作为站点链接时返回真
     */
    private boolean siteLink(String address) {
        try {
            URI uri = URI.create(address);
            return address.startsWith("/")
                    ? !address.startsWith("//") && uri.getRawAuthority() == null
                    : !ExternalUrls.normalize(address).isEmpty();
        } catch (IllegalArgumentException ex) {
            return false;
        }
    }

    /**
     * 校验可公开使用的 HTTP 地址。
     *
     * @param text 待写入的 URL 文本
     * @return 地址是否含有效的 HTTP 或 HTTPS 协议及主机
     */
    private boolean url(String text) {
        try {
            var url = URI.create(text);
            return Set.of("http", "https").contains(url.getScheme()) && url.getHost() != null;
        } catch (IllegalArgumentException | NullPointerException ex) {
            return false;
        }
    }

    /**
     * 保存模型字段、关系和适用的附件文件。
     *
     * @param req 本次页面或接口请求
     * @param model 后台登记的模型定义
     * @param id 当前记录主键，新增时为空
     * @param data 通过校验的模型字段
     * @param blob 新增网盘记录时上传的文件
     * @param existing 修改前的数据库记录，新增时可为空
     * @return 创建或更新后的记录主键
     */
    private long save(
            HttpServletRequest req,
            Model model,
            Long id,
            Map<String, Object> data,
            MultipartFile blob,
            Map<String, Object> existing) {
        if (model.key().equals("drivefile")) {
            return id == null ? assets.addDrive(blob) : id;
        }
        if (model.key().equals("comment")) {
            if (id == null || !comments.moderate(id, string(data.get("status")))) {
                throw new IllegalArgumentException("评论状态未能更新，请刷新后重试。");
            }
            return id;
        }
        String password =
                model.key().equals("user") && id == null
                        ? SessionGate.encodePassword(string(data.get("password1")))
                        : null;
        return db.transaction(
                () -> {
                    var values = new LinkedHashMap<>(data);
                    values.remove("role_template");
                    Map<String, Object> relationships = map();
                    for (var key : List.of("groups", "permissions", "user_permissions")) {
                        if (values.containsKey(key)) {
                            relationships.put(key, values.remove(key));
                        }
                    }
                    switch (model.key()) {
                        case "post" -> {
                            boolean pinned = flag(values.get("pinned"));
                            Map<String, Object> old =
                                    id == null
                                            ? null
                                            : db.optional(
                                                    "StudioModelsMapper.saveSelectPost",
                                                    id);
                            Instant pinnedAt =
                                    pinned
                                            ? old != null && flag(old.get("pinned"))
                                                    ? instant(old.get("pinned_at")) == null
                                                            ? Instant.now()
                                                            : instant(old.get("pinned_at"))
                                                    : Instant.now()
                                            : null;
                            values.put("pinned_at", pinnedAt);
                        }
                        case "site" -> {
                            if (id == null) {
                                values.put("id", 1);
                                values.putIfAbsent("navigation", "[]");
                                values.putIfAbsent("social", "[]");
                            }
                        }
                        case "page" -> values.put("updated", Instant.now());
                        case "project" -> {
                            if (id == null
                                    || !Objects.equals(
                                            values.get("repository"), existing.get("repository"))) {
                                values.putAll(map("github", "{}", "synced", null));
                            }
                        }
                        case "user" -> {
                            if (id == null) {
                                values.remove("password1");
                                values.remove("password2");
                                values.put("password", password);
                                values.put("is_superuser", false);
                                values.putIfAbsent("is_staff", false);
                                values.put("date_joined", Instant.now());
                                values.put("last_login", null);
                            } else {
                                AdminRoles.requireUserWrite(db, access.user(req), id);
                            }
                        }
                    }
                    if (id != null
                            && Set.of("category", "tag", "librarybook").contains(model.key())
                            && values.entrySet().stream()
                                    .anyMatch(
                                            entry ->
                                                    !Objects.equals(
                                                            existing.get(entry.getKey()),
                                                            entry.getValue()))) {
                        snapshotRelatedPosts(model.key(), id);
                    }
                    if (id != null
                            && Set.of("category", "tag", "librarybook", "page").contains(model.key())
                            && !Objects.equals(string(existing.get("slug")), string(values.get("slug")))) {
                        String oldSlug = string(existing.get("slug"));
                        String newSlug = string(values.get("slug"));
                        String prefix =
                                switch (model.key()) {
                                    case "category" -> "/categories/";
                                    case "tag" -> "/tags/";
                                    case "librarybook" -> "/library/";
                                    default -> "/page/";
                                };
                        db.execute(
                                "StudioModelsMapper.saveDeleteSlugRedirect",
                                model.key(),
                                newSlug);
                        db.execute(
                                "StudioModelsMapper.saveInsertSlugRedirect",
                                model.key(),
                                oldSlug,
                                prefix + newSlug + "/");
                    }
                    if (model.key().equals("category")
                            && id != null
                            && "reading".equals(existing.get("slug"))) {
                        db.execute(
                                "StudioModelsMapper.saveInsertSiteCategoryBinding",
                                id);
                    }
                    long pk = id == null ? db.insert(model.table(), values) : id;
                    if (id != null && !values.isEmpty()) {
                        if (model.key().equals("user")
                                && values.containsKey("email")
                                && !AccountMail.normalize(string(existing.get("email")))
                                        .equals(AccountMail.normalize(string(values.get("email"))))) {
                            mail.clear(id);
                        }
                        db.update(model.table(), id, values);
                        if (model.key().equals("user") && values.containsKey("is_active")
                                && !flag(values.get("is_active"))) {
                            // 停用时立即撤销设备，重新启用也需重新登录。
                            access.revokeAll(id);
                        }
                    }
                    for (var entry : relationships.entrySet()) {
                        relate(entry.getKey(), pk, entry.getValue());
                    }
                    return pk;
                });
    }

    /**
     * 根据字段名定位已登记的授权关系表。
     *
     * @param name 可能代表多选关联的表单字段名
     * @return 对应的关系表和字段映射，普通字段返回 {@code null}
     */
    private String[] relations(String name) {
        return switch (name) {
            case "groups" -> new String[] {"auth_user_groups", "user_id", "group_id"};
            case "permissions" ->
                    new String[] {"auth_group_permissions", "group_id", "permission_id"};
            case "user_permissions" ->
                    new String[] {"auth_user_user_permissions", "user_id", "permission_id"};
            default -> null;
        };
    }

    /**
     * 返回当前表单可委派的角色或模型权限编号。
     *
     * @param name 关联字段名
     * @return 当前数据库中可用的编号
     */
    private Set<String> relationIds(String name) {
        var ids = new HashSet<String>();
        if (name.equals("groups")) {
            db.rows("StudioModelsMapper.relationIdsSelectAuthGroup").forEach(row -> ids.add(string(row.get("id"))));
        } else {
            AdminRoles.permissionOptions(db).forEach(choice -> ids.add(choice.getFirst()));
        }
        return ids;
    }

    /**
     * 替换目标模型的关联并保留有效记录。
     *
     * @param name 关联字段名
     * @param id 需要重建关系的记录主键
     * @param requested 表单提交的关联对象主键集合
     */
    private void relate(String name, long id, Object requested) {
        var target = relations(name);
        var retained = new LinkedHashSet<String>();
        if (!name.equals("groups")) {
            var editable = relationIds(name);
            db
                    .rows(
                            "StudioModelsMapper.listRelationIds", target[2], target[0], target[1],
                            id)
                    .stream()
                    .map(row -> string(row.get(target[2])))
                    .filter(permission -> !editable.contains(permission))
                    .forEach(retained::add);
        }
        db.execute("StudioModelsMapper.deleteRelations", target[0], target[1], id);
        if (requested instanceof List<?> values) {
            values.forEach(value -> retained.add(string(value)));
            for (var value : retained) {
                long pk = number(value);
                if (db.optional(
                                "StudioModelsMapper.getRelationTarget", name.equals("groups"),
                                pk)
                        != null) {
                    db.execute(
                            "StudioModelsMapper.insertRelation", target[0], target[1], target[2],
                            id,
                            pk);
                }
            }
        }
    }
}
