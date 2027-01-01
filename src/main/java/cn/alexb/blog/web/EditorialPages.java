package cn.alexb.blog.web;

import static cn.alexb.blog.service.BlogContent.*;
import static cn.alexb.blog.web.CatalogPages.*;
import static cn.alexb.blog.dao.Database.*;
import static cn.alexb.blog.web.ReaderPages.*;
import static cn.alexb.blog.web.Studio.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.document.ContentExports;
import cn.alexb.blog.document.ContentImports;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.PostDrafts;
import cn.alexb.blog.service.PostEditing;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.view.Markdown;
import cn.alexb.blog.view.Pages;

import jakarta.servlet.http.HttpServletRequest;

import org.jsoup.Jsoup;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;

/**
 * 提供文章编辑、版本、Markdown 导入导出及发布前接口。
 *
 * <p>本类负责编辑请求、权限与页面模型。
 * 正式文章和版本写入委托 {@link PostEditing}，自动保存委托 {@link PostDrafts}，前端入口在 {@code editor.js} 与 {@code editorial.js}。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@RestController
public class EditorialPages {
    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 读取文章和站点设置并转换页面数据的业务对象。 */
    private final BlogContent content;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 为当前视图提供页面数据的响应入口。 */
    private final Pages pages;

    /** 后台页面布局和通知消息的入口。 */
    private final Studio studio;

    /** 验证会话、CSRF 与工作人员权限的过滤器。 */
    private final SessionGate access;

    /** 保存文章和编辑历史的应用服务。 */
    private final PostEditing editing;

    /** 提供文章预览的控制器。 */
    private final ReaderPages reader;

    /** 文章正文及编辑器预览共用的 Markdown 渲染器。 */
    private final Markdown markdown;

    /** 识别作者从后台复制到正文的本站公网链接。 */
    private final PublicAddress publicAddress;

    /** 私有工作副本与正式文章、历史快照分别保存。 */
    private final PostDrafts drafts;

    /**
     * 连接后台权限、文章编辑和公开阅读服务，使预览与发布共用渲染逻辑。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param content 统一装配文章、栏目和站点展示数据的服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param pages 组装页面 JSON 模型和响应头的服务
     * @param studio 提供后台公共布局、表单和操作提示的服务
     * @param access 当前账号和后台访问权限的查询入口
     * @param editing 处理文章表单和版本快照的服务
     * @param reader 提供与公开页面一致的正文或附件响应的控制器
     * @param markdown 生成正文 HTML、锚点和阅读时间的 Markdown 服务
     * @param publicAddress 生成对外链接时使用的站点地址服务
     * @param drafts 保存跨设备工作副本并核对编辑基线的服务
     */
    EditorialPages(
            Database db,
            BlogContent content,
            BlogSettings settings,
            Pages pages,
            Studio studio,
            SessionGate access,
            PostEditing editing,
            ReaderPages reader,
            Markdown markdown,
            PublicAddress publicAddress,
            PostDrafts drafts) {
        this.publicAddress = publicAddress;
        this.db = db;
        this.content = content;
        this.settings = settings;
        this.pages = pages;
        this.studio = studio;
        this.access = access;
        this.editing = editing;
        this.reader = reader;
        this.markdown = markdown;
        this.drafts = drafts;
    }

    /**
     * 处理文章新增或编辑，校验后通过历史后台路径跳转。
     *
     * @param req 本次页面或接口请求
     * @param id 文章主键，新增时为空
     * @return 编辑表单、校验错误或保存后的后台跳转
     */
    @RequestMapping(
            path = {"/admin/blog/post/add/", "/admin/blog/post/{id}/change/"},
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> edit(HttpServletRequest req, @PathVariable(required = false) Long id) {
        var account = access.user(req);
        long pk = id == null ? 0 : id;
        if (pk == 0 ? !account.can("add_post") : !account.view("post")) {
            return forbidden();
        }
        var post = pk == 0 ? editing.defaults(req) : content.post(pk);
        long draftKey = pk > 0 ? pk : draftKey(req);
        if (post == null) {
            return pages.missing(req);
        }
        String publicUrl = pk != 0 && isLive(post, Instant.now()) ? string(post.get("get_absolute_url")) : "";
        boolean editable = account.can(pk == 0 ? "add_post" : "change_post");
        var errors = map();
        String baseUpdated = pk == 0 ? "" : time(post.get("updated"));
        Map<String, Object> conflict = null;
        if (req.getMethod().equals("POST")) {
            if (!editable) {
                return forbidden();
            }
            if (req.getParameter("base_updated") != null) {
                baseUpdated = param(req, "base_updated");
            }
            post = editing.fromForm(req, errors, pk);
            if (errors.isEmpty()) {
                long saved = 0;
                try {
                    saved = saveEditedPost(req, account.id(), pk, draftKey, post);
                } catch (PostDrafts.StaleArticle e) {
                    var current = content.post(pk);
                    var submitted = new LinkedHashMap<>(post);
                    submitted.put("tags", post.get("tag_ids"));
                    conflict =
                            map(
                                    "message", e.getMessage(),
                                    "latest_url",
                                            current == null
                                                    ? "/admin/blog/post/"
                                                    : postPath(pk, "change/"),
                                    "comparison",
                                            current == null
                                                    ? map()
                                                    : editing.compare(
                                                            current,
                                                            map("snapshot", db.json(submitted))));
                } catch (IllegalArgumentException e) {
                    errors.put("slug", e.getMessage());
                }
                if (saved != 0) {
                    req.getSession().setAttribute("studio.savedDraft",
                            account.id() + ":" + (pk == 0 ? "new" : pk));
                    flash(
                            req,
                            "success",
                            "文章与笔记“" + post.get("title") + "”已成功" + (pk == 0 ? "添加。" : "修改。"));
                    if (req.getParameter("_continue") != null) {
                        return redirect(postPath(saved, "change/"));
                    }
                    if (req.getParameter("_addanother") != null && account.can("add_post")) {
                        return redirect("/admin/blog/post/add/");
                    }
                    return redirect(account.view("post") ? "/admin/blog/post/" : "/admin/");
                }
            }
        }
        var tools = new ArrayList<Map<String, Object>>();
        var exports = new ArrayList<Map<String, Object>>();
        if (pk > 0) {
            tools.add(map("label", "私密预览 ↗", "url", postPath(pk, "preview/"), "target", "_blank"));
            if (account.can("change_post")) {
                tools.add(map("label", "版本历史", "url", postPath(pk, "versions/")));
                tools.add(map("label", "分享限时预览", "url", postPath(pk, "share-preview/")));
            }
            exports.add(map("label", "导出 Markdown", "url", postPath(pk, "markdown/")));
            exports.add(map("label", "导出 HTML", "url", postPath(pk, "export/html/")));
            exports.add(map("label", "导出 Word", "url", postPath(pk, "export/docx/")));
            exports.add(map("label", "导出 Notion ZIP", "url", postPath(pk, "export/notion/")));
            tools.add(map("label", "操作历史", "url", postPath(pk, "history/")));
            if (!publicUrl.isBlank()) {
                tools.add(map("label", "在站点上查看", "url", publicUrl));
            }
        }
        var model =
                form(
                        pk == 0 ? "新建" + KINDS.getOrDefault(post.get("kind"), "文章") : editable ? "编辑文章" : "查看文章",
                        "post_form",
                        editing.fields(post, account, req),
                        errors,
                        editable,
                        tools,
                        false,
                        pk > 0 && account.can("delete_post") ? postPath(pk, "delete/") : "",
                        account.can("add_post"),
                        account.view("post"),
                        true,
                        pk);
        model.put("exports", exports);
        model.put("crumb_model", "文章与笔记");
        model.put("crumb_url", "/admin/blog/post/");
        model.put("draft_key", account.id() + ":" + draftKey);
        model.put("draft_post", draftKey);
        model.put("draft_base_updated", baseUpdated);
        model.put(
                "draft_revision",
                req.getMethod().equals("POST") ? param(req, "draft_revision") : "");
        model.put("edit_conflict", conflict);
        var response = studio.view(req, "form", model);
        return conflict == null
                ? response
                : ResponseEntity.status(HttpStatus.CONFLICT)
                        .headers(response.getHeaders())
                        .body(response.getBody());
    }

    /**
     * 核对编辑基线并提交正式文章。只清理本次提交的工作副本版本。
     *
     * @param req 作者提交的文章编辑表单
     * @param owner 当前作者的账号编号
     * @param postId 文章主键，零表示新增
     * @param draftKey 当前编辑窗口使用的工作副本编号
     * @param post 校验后的文章字段
     * @return 正式文章主键
     */
    private long saveEditedPost(
            HttpServletRequest req, long owner, long postId, long draftKey, Map<String, Object> post) {
        return db.transaction(
                () -> {
                    // 编辑页带回打开文章时的修改时间。另一位作者先保存后，这个旧表单必须先处理冲突。
                    if (req.getParameter("base_updated") != null) {
                        drafts.requireCurrent(postId, param(req, "base_updated"));
                    }
                    long id = editing.save(postId, post);
                    // 只有正文、标签和版本写入成功才走到这里。传入的是本次提交的草稿版本，其他窗口的新草稿应当保留。
                    drafts.finish(owner, draftKey, param(req, "draft_revision"));
                    return id;
                });
    }

    /**
     * 为新文章编辑窗口分配独立的服务器草稿键。
     *
     * @param req 当前文章编辑请求
     * @return 当前窗口使用的负数草稿键
     */
    private static long draftKey(HttpServletRequest req) {
        if ("POST".equals(req.getMethod())) {
            try {
                long submitted = Long.parseLong(param(req, "draft_post"));
                if (submitted < 0) {
                    return submitted;
                }
            } catch (NumberFormatException ignored) {
                // 缺失或篡改的临时键会分配全新草稿，不能覆盖正式文章记录。
            }
        }
        return -((UUID.randomUUID().getLeastSignificantBits() & Long.MAX_VALUE) | 1L);
    }

    /**
     * 读取或保存当前编辑账号的工作副本，控制版本冲突并返回可恢复字段。
     *
     * @param req 已通过后台访问检查的表单请求
     * @param id 工作副本关联的文章编号，零为待新建文章
     * @return 私有的草稿状态、保存结果或版本冲突提示
     */
    @RequestMapping(
            path = "/admin/editor/draft/",
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> draft(HttpServletRequest req, @RequestParam("post") long id) {
        var account = access.user(req);
        if (!account.can(id <= 0 ? "add_post" : "change_post")) {
            return forbidden();
        }
        if (id > 0 && db.optional("EditorialPagesMapper.draftSelectPost", id) == null) {
            return api(404, map("message", "文章不存在。"));
        }
        if (req.getMethod().equals("GET")) {
            return api(200, drafts.find(account.id(), id));
        }
        var revision = param(req, "revision");
        var baseUpdated = param(req, "base_updated");
        if (revision.length() > 36 || baseUpdated.length() > 40) {
            return api(400, map("message", "草稿版本无效，请刷新后重试。"));
        }
        var fields = map();
        for (var entry : PostDrafts.FIELD_LENGTHS.entrySet()) {
            var value = string(req.getParameter(entry.getKey()));
            if (value.codePointCount(0, value.length()) > entry.getValue()) {
                return api(400, map("message", "草稿中有字段超出长度限制。"));
            }
            fields.put(entry.getKey(), value);
        }
        try {
            String saved = drafts.save(account.id(), id, revision, baseUpdated, fields);
            return saved.isEmpty()
                    ? api(409, map("message", "另一设备已保存工作副本，可先恢复并核对另一版。"))
                    : api(200, map("revision", saved));
        } catch (PostDrafts.StaleArticle e) {
            return api(409, map("stale", true, "message", e.getMessage()));
        }
    }

    /**
     * 在授权后台会话中显示未发布内容。
     *
     * @param req 本次页面或接口请求
     * @param id 文章主键
     * @return 与公开阅读页使用相同排版的私密预览，权限或文章无效时返回错误页
     */
    @GetMapping("/admin/blog/post/{id}/preview/")
    ResponseEntity<String> preview(HttpServletRequest req, @PathVariable long id) {
        if (!access.user(req).view("post")) {
            return forbidden();
        }
        var post = content.post(id);
        return post == null ? pages.missing(req) : reader.article(req, post, true, Map.of(), 200);
    }

    /**
     * 将一篇文章导出为可重新导入的 Markdown 文件。
     *
     * @param req 本次页面或接口请求
     * @param id 文章主键
     * @return 可下载的 Markdown 附件或访问错误
     */
    @GetMapping("/admin/blog/post/{id}/markdown/")
    ResponseEntity<String> export(HttpServletRequest req, @PathVariable long id) {
        if (!access.user(req).view("post")) {
            return forbidden();
        }
        var post = content.post(id);
        if (post == null) {
            return pages.missing(req);
        }
        return ResponseEntity.ok()
                .contentType(new MediaType("text", "markdown", StandardCharsets.UTF_8))
                .header("Content-Disposition", "attachment; filename=\"post-" + id + ".md\"")
                .header("Cache-Control", "private, no-store")
                .body(editing.export(post));
    }

    /**
     * 按文章查看权限下载 HTML、Word 或 Notion ZIP 副本。
     *
     * @param req 当前后台下载请求
     * @param id 要导出的文章主键
     * @param format 允许的下载格式
     * @return 编码完成的附件或文章访问错误
     * @throws java.io.IOException 写入压缩格式失败
     */
    @GetMapping("/admin/blog/post/{id}/export/{format:html|docx|notion}/")
    ResponseEntity<?> exportDocument(HttpServletRequest req, @PathVariable long id,
            @PathVariable String format) throws java.io.IOException {
        if (!access.user(req).view("post")) {
            return forbidden();
        }
        var post = content.post(id);
        if (post == null) {
            return pages.missing(req);
        }
        String title = limit(PostEditing.slugify(string(post.get("title"))), 70);
        String name = title.isBlank() ? "post-" + id : title + "-" + id;
        String extension = format.equals("notion") ? "zip" : format;
        byte[] bytes;
        MediaType type;
        if (format.equals("notion")) {
            bytes = ContentExports.notion(name, editing.export(post));
            type = MediaType.parseMediaType("application/zip");
        } else {
            var metadata = editing.exportMetadata(post);
            String rendered = markdown.render(string(post.get("body"))).html();
            if (format.equals("html")) {
                bytes = ContentExports.html(rendered, publicAddress.origin(req), metadata, db.json(metadata))
                        .getBytes(StandardCharsets.UTF_8);
                type = new MediaType("text", "html", StandardCharsets.UTF_8);
            } else {
                bytes = ContentExports.word(rendered, metadata, db.json(metadata));
                type = MediaType.parseMediaType(
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
            }
        }
        return ResponseEntity.ok()
                .contentType(type)
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                        .filename(name + "." + extension, StandardCharsets.UTF_8).build().toString())
                .header(HttpHeaders.CACHE_CONTROL, "private, no-store")
                .body(bytes);
    }

    /**
     * 列出保存版本或在核对版本及编辑时间后恢复内容。
     *
     * @param req 本次页面或接口请求
     * @param id 文章主键
     * @return 版本列表、恢复结果或并发修改提示
     */
    @RequestMapping(
            path = "/admin/blog/post/{id}/versions/",
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> versions(HttpServletRequest req, @PathVariable long id) {
        if (!access.user(req).can("change_post")) {
            return forbidden();
        }
        var post = content.post(id);
        if (post == null) {
            return pages.missing(req);
        }
        if (req.getMethod().equals("POST")) {
            var selected = version(id, param(req, "version"));
            if (selected == null) {
                return pages.missing(req);
            }
            try {
                return db.transaction(
                        () -> {
                            var current =
                                    db.optional(
                                            "EditorialPagesMapper.versionsSelectPost",
                                            id);
                            if (req.getParameter("base_updated") != null
                                    && !time(current.get("updated"))
                                            .equals(param(req, "base_updated"))) {
                                flash(req, "warning", "对比后内容已更新，请查看新的差异再恢复。");
                                return redirect(
                                        postPath(id, "versions/" + selected.get("id") + "/"));
                            }
                            editing.restore(id, selected);
                            flash(req, "success", "已恢复内容。发布状态和日期未被修改。");
                            return redirect(postPath(id, "change/"));
                        });
            } catch (IllegalArgumentException e) {
                flash(req, "error", e.getMessage());
            }
        }
        var versions =
                db.rows(
                        "EditorialPagesMapper.versionsSelectVersion",
                        id);
        for (var row : versions) {
            keyed(row);
            row.put("snapshot", db.jsonMap(row.get("snapshot")));
        }
        return studio.view(
                req, "versions", map("title", "版本历史", "post", post, "versions", versions));
    }

    /**
     * 显示选中的历史版本与当前正文和字段差异。
     *
     * @param req 本次页面或接口请求
     * @param id 文章主键
     * @param vid 选中的历史版本主键
     * @return 文章字段与正文的差异页，版本不属于本文时不予展示
     */
    @GetMapping("/admin/blog/post/{id}/versions/{vid}/")
    ResponseEntity<String> compare(
            HttpServletRequest req, @PathVariable long id, @PathVariable long vid) {
        if (!access.user(req).can("change_post")) {
            return forbidden();
        }
        var post = content.post(id);
        var version = version(id, Long.toString(vid));
        if (post == null || version == null) {
            return pages.missing(req);
        }
        return studio.view(
                req,
                "version_diff",
                map(
                        "title",
                        "对比历史版本",
                        "post",
                        post,
                        "version",
                        keyed(version),
                        "comparison",
                        editing.compare(post, version),
                        "base_updated",
                        time(post.get("updated"))));
    }

    /**
     * 将作者输入的 Markdown 转为编辑器预览 HTML。
     *
     * @param req 本次页面或接口请求
     * @return 预览内容或输入错误的接口响应
     */
    @PostMapping("/admin/editor/markdown/")
    ResponseEntity<?> previewMarkdown(HttpServletRequest req) {
        if (!canEdit(req)) {
            return forbidden();
        }
        var body = string(req.getParameter("body"));
        if (body.length() > 200000) {
            return api(400, map("error", "正文超出长度限制。"));
        }
        return api(200, map("html", markdown.render(body).html()));
    }

    /**
     * 编辑器按标题选取可引用的公开文章。未输入关键词时展示最近发布的内容。
     *
     * @param req 当前写作会话
     * @param q 作者输入的标题片段
     * @param current 当前正在编辑的文章，新增时为零
     * @return 匹配的标题与站内地址，排除当前文章、草稿、回收站和未来发布的内容
     */
    @GetMapping("/admin/editor/references/")
    ResponseEntity<?> references(HttpServletRequest req,
            @RequestParam(defaultValue = "") String q, @RequestParam(defaultValue = "0") long current) {
        if (!canEdit(req)) {
            return forbidden();
        }
        String keyword = limit(q.strip(), 140).replace("!", "!!").replace("%", "!%").replace("_", "!_");
        var matches = db.rows("EditorialPagesMapper.referencesSelectPost",
                Instant.now(), current, "%" + keyword + "%");
        return ResponseEntity.ok(matches.stream().map(row -> map("title", row.get("title"),
                "url", "/post/" + path(row.get("slug")) + "/")).toList());
    }

    /**
     * 检查摘要、图片替代文字和站内链接，并考虑计划发布时间。
     *
     * @param req 本次页面或接口请求
     * @return 带字段错误及发布提醒的检查结果，检查过程不保存文章
     */
    @PostMapping("/admin/editor/check/")
    ResponseEntity<?> check(HttpServletRequest req) {
        if (!canEdit(req)) {
            return forbidden();
        }
        String body = string(req.getParameter("body"));
        String excerpt = param(req, "excerpt"), slug = param(req, "slug");
        var errors = map();
        checkLength(errors, "body", body, 200000);
        checkLength(errors, "excerpt", excerpt, 300);
        checkLength(errors, "slug", slug, 100);
        Long postId = checkId(req, "post_id", errors);
        if (!errors.isEmpty()) {
            return api(400, map("errors", errors));
        }

        Instant deadline = Instant.now();
        if ("scheduled".equals(param(req, "status"))) {
            try {
                var time = editing.due(req);
                if (time != null) {
                    deadline = time;
                }
            } catch (java.time.DateTimeException ignored) {
                // 日期格式由编辑表单另行校验。预检仍按当前时刻检查其他链接。
            }
        }
        return api(200, map("issues", collectIssues(body, excerpt, slug, deadline, postId, req)));
    }

    /**
     * 供同步接口按结构化参数执行与编辑器一致的发布前检查。
     *
     * @param input 包含 body、excerpt、slug、status、publish_at、post_id 的参数
     * @param req 当前请求，用于解析本站公开来源
     * @return 发布前检查问题列表
     */
    public List<Map<String, Object>> precheckIssues(Map<String, Object> input, HttpServletRequest req) {
        String body = string(input.get("body"));
        String excerpt = string(input.get("excerpt"));
        String slug = string(input.get("slug"));
        var issues = new ArrayList<Map<String, Object>>();
        if (body.codePointCount(0, body.length()) > 200000) {
            issues.add(issue("body", "正文请确认最多包含 200000 个字符。"));
        }
        if (excerpt.codePointCount(0, excerpt.length()) > 300) {
            issues.add(issue("excerpt", "摘要请确认最多包含 300 个字符。"));
        }
        if (slug.codePointCount(0, slug.length()) > 100) {
            issues.add(issue("slug", "链接请确认最多包含 100 个字符。"));
        }
        Long postId = null;
        Object rawId = input.get("post_id");
        if (rawId != null && !string(rawId).isBlank()) {
            try {
                long value = Long.parseLong(string(rawId).replaceFirst("\\.0+$", ""));
                if (value > 0) {
                    postId = value;
                }
            } catch (NumberFormatException ex) {
                issues.add(issue("post_id", "文章编号必须是正整数。"));
            }
        }
        Instant deadline = Instant.now();
        if ("scheduled".equals(string(input.get("status"))) && input.get("publish_at") != null) {
            try {
                Instant due = instant(input.get("publish_at"));
                if (due != null) {
                    deadline = due;
                }
            } catch (java.time.DateTimeException ignored) {
                // 时间格式错误交由保存校验处理。
            }
        }
        issues.addAll(collectIssues(body, excerpt, slug, deadline, postId, req));
        return issues;
    }

    /**
     * 执行摘要、图片替代文字及站内链接的实际检查。
     *
     * @param body 正文 Markdown
     * @param excerpt 摘要文本
     * @param slug 文章链接标识
     * @param deadline 判断目标是否公开的时间点
     * @param postId 正在编辑的文章主键，可为 null
     * @param req 当前请求
     * @return 检查结果项列表
     */
    private List<Map<String, Object>> collectIssues(
            String body, String excerpt, String slug, Instant deadline, Long postId, HttpServletRequest req) {
        var issues = new ArrayList<Map<String, Object>>();
        if (excerpt.isBlank()) {
            issues.add(issue("excerpt", "补充一段摘要，便于读者在列表中了解内容。"));
        }

        var doc = Jsoup.parseBodyFragment(markdown.render(body).html());
        var references = new LinkedHashMap<Reference, Boolean>();
        for (var element : doc.select("a[href],img[src]")) {
            boolean image = element.normalName().equals("img");
            var target = element.attr(image ? "src" : "href");
            if (!target.isEmpty()) {
                references.merge(
                        new Reference(image, target),
                        !image || !element.attr("alt").isBlank(),
                        (a, b) -> a && b);
            }
        }
        var current = slug;
        if (current.isBlank() && postId != null) {
            var existing = db.optional("EditorialPagesMapper.checkSelectPost", postId);
            if (existing != null) {
                current = string(existing.get("slug"));
            }
        }
        var postPath = "/post/" + (current.isBlank() ? "_preview" : current) + "/";
        var origin = URI.create(settings.origin(req));
        var site = URI.create(settings.get("SITE_URL", origin.toString()));
        // 公网链接与相对路径使用相同的发布时点和分享有效期检查。
        var publicSite = URI.create(publicAddress.origin(req));
        int inspected = 0;
        for (var entry : references.entrySet()) {
            if (inspected++ == 200) {
                break;
            }
            var reference = entry.getKey();
            if (!entry.getValue()) {
                issues.add(issue("body", "补充图片的 Markdown 替代文字。", reference.target()));
            }
            try {
                var url =
                        origin.resolve(BlogContent.path(postPath).replace("%2F", "/"))
                                .resolve(reference.target());
                if (!Set.of("http", "https")
                                .contains(string(url.getScheme()).toLowerCase(Locale.ROOT))
                        || (!string(url.getRawAuthority())
                                        .equalsIgnoreCase(string(origin.getRawAuthority()))
                                && !string(url.getRawAuthority())
                                        .equalsIgnoreCase(string(site.getRawAuthority()))
                                && !string(url.getRawAuthority())
                                        .equalsIgnoreCase(string(publicSite.getRawAuthority())))) {
                    continue;
                }
                var warning = linkWarning(url, reference.image(), postId, postPath, doc, deadline);
                if (warning != null) {
                    issues.add(issue("body", warning + "。请更新地址。", reference.target()));
                }
            } catch (IllegalArgumentException exception) {
                issues.add(issue("body", "修正地址格式。", reference.target()));
            }
        }
        if (references.size() > 200) {
            issues.add(issue("body", "仅检查了正文前 200 个不同的链接和图片。"));
        }
        return issues;
    }

    /**
     * 发布检查中收集到的图片或链接引用。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param image 是否为图片引用
     * @param target 从正文提取的原始目标地址
     * @author Codex
     * @since 1.0.0
     */
    private record Reference(boolean image, String target) {}

    /**
     * 使用表单字段长度限制添加兼容旧接口的错误。
     *
     * @param errors 按字段收集本次发布检查的问题
     * @param name 要标记错误的表单字段名
     * @param value 待检查的字段文本
     * @param maximum 该字段允许的最大长度
     */
    private void checkLength(Map<String, Object> errors, String name, String value, int maximum) {
        int length = value.codePointCount(0, value.length());
        if (length > maximum) {
            errors.put(
                    name,
                    List.of(
                            map(
                                    "message",
                                    "请确认该值最多包含 " + maximum + " 个字符 (当前字符数 " + length + " )。",
                                    "code",
                                    "max_length")));
        }
    }

    /**
     * 解析可选的正整数编号并在越界时记录字段错误。
     *
     * @param req 本次页面或接口请求
     * @param name 包含关联记录主键的表单字段名
     * @param errors 按字段收集本次发布检查的问题
     * @return 编号合法时的长整数，未填写或校验失败时为 {@code null}
     */
    private Long checkId(HttpServletRequest req, String name, Map<String, Object> errors) {
        String raw = param(req, name);
        if (raw.isEmpty()) {
            return null;
        }
        try {
            var value = new java.math.BigInteger(raw.replaceFirst("\\.0+$", ""));
            if (value.signum() < 1) {
                errors.put(name, List.of(map("message", "请确认该值大于或等于 1。", "code", "min_value")));
            } else if (value.bitLength() > 63) {
                errors.put(
                        name,
                        List.of(
                                map(
                                        "message",
                                        "请确认该值小于或等于 9223372036854775807。",
                                        "code",
                                        "max_value")));
            } else {
                return value.longValueExact();
            }
        } catch (NumberFormatException ex) {
            errors.put(name, List.of(map("message", "输入一个整数。", "code", "invalid")));
        }
        return null;
    }

    /**
     * 按目标类型及发布时间说明失效的站内引用。
     *
     * @param link 正文中解析出的站内链接
     * @param image 是否按图片地址检查
     * @param currentId 正在编辑的文章编号
     * @param currentPath 当前文章的站内路径
     * @param doc 待发布正文的渲染结果
     * @param at 判断目标是否公开的检查时刻
     * @return 可直接显示的警告，引用有效时返回 {@code null}
     */
    private String linkWarning(
            URI link,
            boolean image,
            Long currentId,
            String currentPath,
            org.jsoup.nodes.Document doc,
            Instant at) {
        String path = link.getPath(), fragment = link.getFragment();
        if (path.equals(currentPath) && !image) {
            return missingFragment(doc, fragment) ? "本文中没有这个章节" : null;
        }
        if (path.startsWith("/static/")) {
            var relative = path.substring(8);
            return !relative.contains("..")
                            && new org.springframework.core.io.ClassPathResource(
                                            "static/" + relative)
                                    .exists()
                    ? null
                    : "找不到这个静态文件";
        }
        if (!path.endsWith("/") && !path.matches(".*\\.(?:xml|json|txt)$")) {
            path += "/";
        }
        if (path.startsWith("/admin/")) {
            return "这个地址需要登录后台才能打开";
        }
        if (image) {
            return "这个地址未指向站内图片文件";
        }
        if (path.matches("/post/[^/]+/")) {
            var post =
                    db.optional(
                            "EditorialPagesMapper.linkWarningSelectPostslug",
                            path.substring(6, path.length() - 1));
            if (post == null) {
                return "找不到这篇文章";
            }
            if (Objects.equals(post.get("id"), currentId)) {
                return missingFragment(doc, fragment) ? "本文中没有这个章节" : null;
            }
            var publish = instant(post.get("publish_at"));
            if (!Set.of("scheduled", "published").contains(post.get("status"))
                    || publish == null
                    || publish.isAfter(at)) {
                return "这篇文章在检查时点尚未公开";
            }
            return fragmentWarning(post, fragment);
        }
        if (path.matches("/page/[^/]+/")) {
            var page =
                    db.optional(
                            "EditorialPagesMapper.linkWarningSelectPage",
                            path.substring(6, path.length() - 1));
            return page == null ? "找不到公开的页面" : fragmentWarning(page, fragment);
        }
        if (path.matches("/share/[0-9a-f-]{36}/")) {
            return db.optional(
                                    "EditorialPagesMapper.linkWarningSelectDrivefile",
                                    db.uuid(UUID.fromString(path.substring(7, path.length() - 1))),
                                    at)
                            == null
                    ? "下载链接已失效或将在发布前到期"
                    : null;
        }
        if (path.matches("/(?:library|categories|tags)/[^/]+/")) {
            return sitePath(path) ? null : "找不到这个分类、标签或书目";
        }
        if (path.matches("/archive/\\d+/\\d+/")) {
            return sitePath(path) ? null : "归档月份无效";
        }
        return sitePath(path) ? null : "找不到这个站内地址";
    }

    /**
     * 判断请求的锚点是否存在于渲染结果。
     *
     * @param doc 已解析的目标页面
     * @param fragment 链接中的章节标识
     * @return 非空锚点在文档中找不到对应元素时为 {@code true}
     */
    private boolean missingFragment(org.jsoup.nodes.Document doc, String fragment) {
        return fragment != null && !fragment.isEmpty() && doc.getElementById(fragment) == null;
    }

    /**
     * 检查链接指定的章节在目标文章中是否存在。
     *
     * @param row 目标文章或独立页记录
     * @param fragment 待核对的章节标识
     * @return 章节缺失时的提示，未指定锚点或章节存在时为空值
     */
    private String fragmentWarning(Map<String, Object> row, String fragment) {
        if (fragment == null || fragment.isEmpty()) {
            return null;
        }
        return missingFragment(
                        Jsoup.parseBodyFragment(markdown.render(string(row.get("body"))).html()),
                        fragment)
                ? "目标内容中没有这个章节"
                : null;
    }

    /**
     * 将文档导入为草稿，可附加到指定的馆藏书目。
     *
     * @param req 本次页面或接口请求
     * @param file 受支持的正文文件或单篇 Notion 归档
     * @return 文件选择表单、导入失败说明或新草稿编辑页的跳转
     */
    @RequestMapping(
            path = {"/admin/editor/import/", "/admin/editor/library-article/"},
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> markdownImport(
            HttpServletRequest req,
            @RequestParam(name = "file", required = false) MultipartFile file) {
        var account = access.user(req);
        if (!account.can("add_post")) {
            return forbidden();
        }
        boolean library = req.getRequestURI().equals("/admin/editor/library-article/");
        String error = "";
        if (req.getMethod().equals("POST")) {
            try {
                var errors = map();
                var book =
                        library
                                ? editing.relationId(
                                        "librarybook", "book", param(req, "book"), errors)
                                : null;
                if (!errors.isEmpty()) {
                    throw new IllegalArgumentException("请选择有效的书目。");
                }
                var document = ContentImports.read(file, library);
                String name = document.name();
                var parsed = importMarkdown(document.markdown());
                var metadata = new LinkedHashMap<>(document.metadata());
                metadata.putAll(parsed.metadata());
                if (book == null && metadata.get("library_book_slug") instanceof String bookSlug
                        && !bookSlug.isBlank()) {
                    var foundBook = db.optional("EditorialPagesMapper.markdownImportSelectLibrarybook", bookSlug);
                    if (foundBook != null) {
                        book = number(foundBook.get("id"));
                    }
                }
                String source = parsed.source();
                if (source.isBlank()) {
                    throw new IllegalArgumentException("文件没有正文。");
                }
                String title =
                        limit(
                                string(
                                                metadata.getOrDefault(
                                                        "title",
                                                        name.replaceFirst("\\.[^.]+$", "")))
                                        .strip(),
                                140);
                if (title.isBlank()) {
                    title = limit(name.replaceFirst("\\.[^.]+$", "").strip(), 140);
                }
                String requestedSlug = string(metadata.getOrDefault("slug", title)).strip();
                String slug = requestedSlug.matches("(?U)[\\w-]{1,100}")
                        ? requestedSlug
                        : limit(PostEditing.slugify(requestedSlug), 85);
                if (slug.isEmpty()) {
                    slug = "import";
                }
                if (db.optional(
                                "EditorialPagesMapper.markdownImportSelectPost",
                                slug,
                                slug)
                        != null) {
                    throw new IllegalArgumentException(
                            "链接标识“" + slug + "”已存在。为避免重复导入，请修改标识或编辑现有草稿。");
                }
                var topic = string(metadata.get("topic")).strip();
                Long importedCategory = null;
                if (metadata.get("category_slug") instanceof String categorySlug
                        && !categorySlug.isBlank()) {
                    var category = db.optional("EditorialPagesMapper.markdownImportSelectCategory", categorySlug);
                    if (category != null) {
                        importedCategory = number(category.get("id"));
                    }
                }
                Instant publishAt = null;
                if (metadata.get("publish_at") instanceof String scheduledAt
                        && !scheduledAt.isBlank()) {
                    try {
                        publishAt = Instant.parse(scheduledAt);
                    } catch (java.time.DateTimeException ex) {
                        throw new IllegalArgumentException("导入文件中的发布时间无效。");
                    }
                }
                Long selectedBook = book;
                Long categoryId = importedCategory;
                Instant importedPublishAt = publishAt;
                var data =
                        map(
                                "title",
                                title,
                                "slug",
                                slug,
                                "body",
                                source,
                                "excerpt",
                                limit(string(metadata.get("excerpt")), 300),
                                "status",
                                "draft",
                                "kind",
                                library ? "library" : BlogContent.importKind(metadata.get("kind")),
                                "library_book_id",
                                book,
                                "pinned",
                                metadata.getOrDefault("pinned", false),
                                "allow_comments",
                                metadata.getOrDefault("allowComments", true),
                                "tag_ids",
                                List.of(),
                                "publish_at",
                                importedPublishAt);
                long id =
                        db.transaction(
                                () -> {
                                    data.put(
                                            "category_id",
                                            categoryId == null ? findTopic(topic, account) : categoryId);
                                    data.put(
                                            "tag_ids",
                                            metadata.get("tag_slugs") instanceof List<?> slugs
                                                    ? importedTagsBySlugs(
                                                            slugs,
                                                            metadata.get("tags"),
                                                            account)
                                                    : importedTags(metadata.get("tags"), account));
                                    if (library && selectedBook != null) {
                                        data.put("library_book_id", selectedBook);
                                    }
                                    editing.validate(data, errors, 0);
                                    if (!errors.isEmpty()) {
                                        throw new IllegalArgumentException(
                                                errors.values().iterator().next().toString());
                                    }
                                    return editing.save(0, data);
                                });
                return redirect(postPath(id, "change/"));
            } catch (java.io.IOException e) {
                error = "无法读取文件。请确认文本为 UTF-8 编码，或检查压缩文件是否完整。";
            } catch (IllegalArgumentException e) {
                error = e.getMessage();
            }
        }
        List<List<?>> books =
                choices(
                        db.rows("EditorialPagesMapper.markdownImportSelectLibrarybook2"),
                        "title",
                        false);
        return studio.view(
                req,
                "import",
                map(
                        "title",
                        library ? "上传馆藏文章" : "导入文章",
                        "error",
                        error,
                        "upload_form",
                        library,
                        "books",
                        books,
                        "selected_book",
                        param(req, "book")));
    }

    /**
     * 根据栏目和数据库检查发布前链接的目标是否存在。
     *
     * @param path 不含查询参数与锚点的站内路径
     * @return 路径是否对应已知站点入口或存在的栏目记录
     */
    private boolean sitePath(String path) {
        if (Set.of(
                        "/",
                        "/articles/",
                        "/notes/",
                        "/reading/",
                        "/reading-list/",
                        "/series/",
                        "/random/",
                        "/map/",
                        "/moyu/",
                        "/kanju/",
                        "/privacy/",
                        "/offline/",
                        "/library/",
                        "/about/",
                        "/search/",
                        "/tags/",
                        "/categories/",
                        "/archive/",
                        "/links/",
                        "/projects/",
                        "/feed.xml",
                        "/feed.json",
                        "/sitemap.xml",
                        "/robots.txt")
                .contains(path)) {
            return true;
        }
        if (path.matches("/library/[^/]+/read/")) {
            var book = db.optional("CatalogPagesMapper.librarySelectLibrarybook", path.split("/")[2]);
            return book != null && book.get("revision") != null;
        }
        for (var route :
                Map.of(
                                "/library/",
                                "blog_librarybook",
                                "/categories/",
                                "blog_category",
                                "/tags/",
                                "blog_tag",
                                "/page/",
                                "blog_page")
                        .entrySet()) {
            if (path.startsWith(route.getKey()) && path.endsWith("/")) {
                var slug = path.substring(route.getKey().length(), path.length() - 1);
                return db.optional(
                                "EditorialPagesMapper.getSitePath", route.getValue(),
                                slug)
                        != null;
            }
        }
        if (path.matches("/series/[a-z0-9]+(?:-[a-z0-9]+)*/")) {
            var profile = db.optional("EditorialPagesMapper.sitePathSelectHomeProfile");
            if (profile == null) {
                return false;
            }
            Object series = db.jsonMap(profile.get("profile")).get("series");
            String slug = path.substring("/series/".length(), path.length() - 1);
            return series instanceof List<?> items
                    && items.stream()
                            .filter(Map.class::isInstance)
                            .map(Map.class::cast)
                            .anyMatch(item -> slug.equals(item.get("slug")));
        }
        if (path.matches("/offline/entry/[^/]+/")) {
            return true;
        }
        return path.matches("/archive/\\d{1,4}/(?:[1-9]|1[0-2])/")
                || path.matches("/share/[a-fA-F0-9-]{36}/");
    }

    /**
     * 解析导入分类，按权限决定是否允许创建。
     *
     * @param name 元数据中的分类名称
     * @param account 用于判断分类新增权限的导入者
     * @return 已有或新建分类的主键，未指定分类时为 {@code null}
     */
    private Long findTopic(String name, SessionGate.Account account) {
        if (name.isEmpty()) {
            return null;
        }
        if (name.length() > 70) {
            throw new IllegalArgumentException("分类名称不能超过 70 个字符。");
        }
        var existing = db.optional("EditorialPagesMapper.findTopicSelectCategory", name);
        if (existing != null) {
            return number(existing.get("id"));
        }
        if (name.length() > 50 || !account.can("add_category")) {
            throw new IllegalArgumentException("无法创建该分类。请使用现有分类，或填写 50 字以内的名称并确认分类管理权限。");
        }
        var slug = limit(PostEditing.slugify(name), 56);
        if (slug.isBlank()) {
            slug = "category";
        }
        if (db.optional("EditorialPagesMapper.findTopicSelectCategory2", slug) != null) {
            slug += "-" + UUID.randomUUID().toString().substring(0, 8);
        }
        return db.insert("blog_category", map("name", name, "slug", slug));
    }

    /**
     * Markdown 文件解析出的正文和选定的元数据。
     *
     * <p>创建日期 2026-12-17。
     *
     * @param source 原始 Markdown 正文
     * @param metadata 前置数据；无前置数据时为空
     * @author AlexB
     * @since 1.0.0
     */
    public record ImportedMarkdown(String source, Map<String, Object> metadata) {}

    /**
     * 读取站点 JSON 前置数据或 Obsidian YAML 属性，保留正文。
     *
     * @param text 上传文件的 UTF-8 文本
     * @return 解析得到的正文和可用元数据
     */
    public static ImportedMarkdown importMarkdown(String text) {
        if (!text.matches("(?s)^---\\r?\\n(?:\\{|[a-zA-Z_][a-zA-Z0-9_-]*:[ \\t\\r\\n]).*")) {
            return new ImportedMarkdown(text, Map.of());
        }
        int start = text.indexOf('\n') + 1;
        var end = java.util.regex.Pattern.compile("(?m)^---[ \\t]*(?:\\r?\\n|$)(?:\\r?\\n)?").matcher(text);
        if (!end.find(start) || end.start() - start > 16_384) {
            throw new IllegalArgumentException("Markdown 元数据过长或缺少结束标记。");
        }
        var limits = new org.yaml.snakeyaml.LoaderOptions();
        limits.setAllowDuplicateKeys(false);
        limits.setMaxAliasesForCollections(0);
        limits.setNestingDepthLimit(6);
        limits.setCodePointLimit(16_384);
        var yaml = new org.yaml.snakeyaml.Yaml(new org.yaml.snakeyaml.constructor.SafeConstructor(limits));
        Object data;
        try {
            data = yaml.load(text.substring(start, end.start()));
        } catch (org.yaml.snakeyaml.error.YAMLException e) {
            throw new IllegalArgumentException("Markdown 元数据格式有误。");
        }
        if (!(data instanceof Map<?, ?> values)) {
            throw new IllegalArgumentException("Markdown 元数据应为属性列表。");
        }
        var metadata = new LinkedHashMap<String, Object>();
        for (var key : List.of("title", "slug", "excerpt", "kind", "topic", "category")) {
            if (values.containsKey(key)) {
                if (!(values.get(key) instanceof String value)) {
                    throw new IllegalArgumentException("Markdown 元数据 " + key + " 必须是文本。");
                }
                metadata.put(key, value);
            }
        }
        for (var key : List.of("pinned", "allowComments")) {
            if (values.containsKey(key)) {
                if (!(values.get(key) instanceof Boolean value)) {
                    throw new IllegalArgumentException("Markdown 元数据 " + key + " 必须是布尔值。");
                }
                metadata.put(key, value);
            }
        }
        if (values.get("tags") != null) {
            metadata.put("tags", values.get("tags"));
        }
        metadata.putIfAbsent("topic", metadata.getOrDefault("category", ""));
        return new ImportedMarkdown(text.substring(end.end()), metadata);
    }

    /**
     * 在有新增标签权限时补建缺失标签，沿用已有同名标签。
     *
     * @param raw 单标签或标签序列
     * @param account 当前导入人员
     * @return 推荐给文章编辑服务的标签主键
     */
    private List<String> importedTags(Object raw, SessionGate.Account account) {
        var labels = raw instanceof List<?> list ? list : raw == null ? List.of() : List.of(raw);
        if (labels.size() > 30) {
            throw new IllegalArgumentException("一篇导入文档最多可指定 30 个标签。");
        }
        var ids = new java.util.LinkedHashSet<String>();
        for (var value : labels) {
            if (!(value instanceof String text) || text.strip().isBlank() || text.strip().length() > 50) {
                throw new IllegalArgumentException("每个标签须为 1 至 50 字的文本。");
            }
            var title = text.strip();
            var found = db.optional("EditorialPagesMapper.importedTagsSelectTag", title);
            if (found != null) {
                ids.add(string(found.get("id")));
                continue;
            }
            if (!account.can("add_tag")) {
                throw new IllegalArgumentException("文档包含新标签，请先创建标签或确认标签管理权限。");
            }
            var slug = limit(PostEditing.slugify(title), 55);
            if (slug.isBlank()) {
                slug = "tag";
            }
            if (db.optional("EditorialPagesMapper.importedTagsSelectTag2", slug) != null) {
                slug += "-" + UUID.randomUUID().toString().substring(0, 8);
            }
            ids.add(Long.toString(db.insert("blog_tag", map("name", title, "slug", slug))));
        }
        return List.copyOf(ids);
    }

    /**
     * 先按导出标签 slug 找到同一标签，不存在时再按导出名称补建。
     *
     * @param slugs 导出文件中的标签 slug 序列
     * @param names 对应的显示名称
     * @param account 当前导入人员
     * @return 可用于文章与标签关联的主键序列
     */
    private List<String> importedTagsBySlugs(
            List<?> slugs, Object names, SessionGate.Account account) {
        if (slugs.size() > 30) {
            throw new IllegalArgumentException("一篇导入文档最多可指定 30 个标签。");
        }
        var labels = names instanceof List<?> list ? list : List.of();
        var result = new LinkedHashSet<String>();
        for (int index = 0; index < slugs.size(); index++) {
            if (!(slugs.get(index) instanceof String slug) || !slug.matches("(?U)[\\w-]{1,70}")) {
                throw new IllegalArgumentException("导入文件中的标签标识无效。");
            }
            var existing = db.optional("EditorialPagesMapper.importedTagsBySlugsSelectTag", slug);
            if (existing != null) {
                result.add(string(existing.get("id")));
            } else if (index < labels.size()) {
                result.addAll(importedTags(List.of(labels.get(index)), account));
            }
        }
        return List.copyOf(result);
    }

    /**
     * 在指定文章范围内查询版本。
     *
     * @param post 版本必须归属的文章主键
     * @param value 请求中的版本编号文本
     * @return 匹配的版本记录，编号无效或归属不符时返回 {@code null}
     */
    private Map<String, Object> version(long post, String value) {
        try {
            return db.optional(
                    "EditorialPagesMapper.versionSelectVersion",
                    post,
                    Long.parseLong(value));
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * 构造发布检查提示项并兼容前端字段名。
     *
     * @param field 编辑器需要定位的字段名
     * @param text 向作者展示的检查信息
     * @return 没有跳转目标的字段提示
     */
    private Map<String, Object> issue(String field, String text) {
        return issue(field, text, "");
    }

    /**
     * 构造发布检查提示项并兼容前端字段名。
     *
     * @param field 编辑器需要定位的字段名
     * @param text 向作者展示的检查信息
     * @param target 问题链接或图片的原始地址
     * @return 包含字段、消息和目标地址的检查项
     */
    private Map<String, Object> issue(String field, String text, String target) {
        return map("field", field, "message", text, "target", target);
    }

    /**
     * 判断当前会话是否具备文章新增或编辑权限。
     *
     * @param req 本次页面或接口请求
     * @return 当前用户是否拥有新增或修改文章的任一权限
     */
    private boolean canEdit(HttpServletRequest req) {
        var user = access.user(req);
        return user.can("add_post") || user.can("change_post");
    }

    /**
     * 按编辑器接口格式返回 JSON。
     *
     * @param status HTTP 响应状态码
     * @param object 待序列化的检查或预览结果
     * @return 使用指定状态码和 JSON 内容类型的响应
     */
    private ResponseEntity<String> api(int status, Object object) {
        return ResponseEntity.status(status)
                .contentType(MediaType.APPLICATION_JSON)
                .header("Cache-Control", "private, no-store")
                .body(db.json(object));
    }

    /**
     * 拼接文章编辑页面的后台相对路径。
     *
     * @param id 文章主键
     * @param suffix 文章编号之后的操作路径
     * @return 指向指定文章后台操作的路径
     */
    private String postPath(long id, String suffix) {
        return "/admin/blog/post/" + id + "/" + suffix;
    }
}
