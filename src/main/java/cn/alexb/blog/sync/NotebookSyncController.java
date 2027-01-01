package cn.alexb.blog.sync;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.document.ContentExports;
import cn.alexb.blog.manager.AssetStore;
import cn.alexb.blog.security.AccountDevices;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.security.SessionGate.Account;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.PostEditing;
import cn.alexb.blog.service.Projects;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.view.Markdown;
import cn.alexb.blog.web.CommentThreads;
import cn.alexb.blog.web.EditorialPages;
import cn.alexb.blog.web.SharedPostPreview;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.core.io.InputStreamResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.*;

/**
 * 提供本地笔记本客户端的同步接口、在线工具动作、网盘文件传输和文章导出。
 *
 * <p>Spring 路径前缀为 /notebook-sync/v1，外部经 Node 网关以 /api/notebook-sync/v1 访问。
 * 全部接口支持 Bearer 令牌或 staff 会话认证。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author AlexB
 */
@RestController
@RequestMapping("/notebook-sync/v1")
public class NotebookSyncController {
    /** Mapper 命名空间前缀。 */
    private static final String M = "NotebookSyncMapper.";

    /** 后台身份与权限服务。 */
    private final SessionGate access;

    /** 同步查询、游标与设备状态服务。 */
    private final NotebookSyncService service;

    /** 权威同步实体读取器。 */
    private final NotebookSyncStore store;

    /** 批量变更执行器。 */
    private final NotebookSyncMutations mutations;

    /** SSE 广播器。 */
    private final NotebookSyncEvents events;

    /** 数据库访问对象。 */
    private final Database db;

    /** Markdown 渲染器。 */
    private final Markdown markdown;

    /** 文章编辑导出元数据服务。 */
    private final PostEditing editing;

    /** 站点内容与文章组装服务。 */
    private final BlogContent content;

    /** 公网地址服务。 */
    private final PublicAddress publicAddress;

    /** GitHub 项目同步服务。 */
    private final Projects projects;

    /** 限时预览管理服务。 */
    private final SharedPostPreview previews;

    /** 评论规则服务。 */
    private final CommentThreads comments;

    /** 网盘文件存储服务。 */
    private final AssetStore assets;

    /** 站点运行配置。 */
    private final BlogSettings settings;

    /** 发布前检查复用入口。 */
    private final EditorialPages editorial;

    /**
     * 注入客户端接口所需服务。
     *
     * @param access 后台身份与权限服务
     * @param service 同步会话与游标服务
     * @param store 权威实体读取器
     * @param mutations 批量变更执行器
     * @param events SSE 广播器
     * @param db 数据库访问对象
     * @param markdown Markdown 渲染器
     * @param editing 文章编辑服务
     * @param content 站点内容服务
     * @param publicAddress 公网地址服务
     * @param projects 项目同步服务
     * @param previews 限时预览服务
     * @param comments 评论规则服务
     * @param assets 网盘存储服务
     * @param settings 运行配置
     * @param editorial 发布前检查服务
     */
    public NotebookSyncController(
            SessionGate access,
            NotebookSyncService service,
            NotebookSyncStore store,
            NotebookSyncMutations mutations,
            NotebookSyncEvents events,
            Database db,
            Markdown markdown,
            PostEditing editing,
            BlogContent content,
            PublicAddress publicAddress,
            Projects projects,
            SharedPostPreview previews,
            CommentThreads comments,
            AssetStore assets,
            BlogSettings settings,
            EditorialPages editorial) {
        this.access = access;
        this.service = service;
        this.store = store;
        this.mutations = mutations;
        this.events = events;
        this.db = db;
        this.markdown = markdown;
        this.editing = editing;
        this.content = content;
        this.publicAddress = publicAddress;
        this.projects = projects;
        this.previews = previews;
        this.comments = comments;
        this.assets = assets;
        this.settings = settings;
        this.editorial = editorial;
    }

    /**
     * 读取当前账号同步能力、权限集合与游标高水位。
     *
     * @param req 当前请求
     * @return session 响应
     */
    @GetMapping({"/session", "/session/"})
    public ResponseEntity<?> session(HttpServletRequest req) {
        var session = service.session(actor(req));
        session.put("deviceId", req.getAttribute("alexb.sync.device"));
        return ok(session);
    }

    /**
     * 按实体状态 keyset 分页拉取初始快照及墓碑。
     *
     * @param afterType 起始类型游标
     * @param afterId 起始键游标
     * @param limit 页大小
     * @param highWater 可选高水位字符串
     * @param req 当前请求
     * @return snapshot 响应
     */
    @GetMapping({"/snapshot", "/snapshot/"})
    public ResponseEntity<?> snapshot(
            @RequestParam(name = "afterType", defaultValue = "") String afterType,
            @RequestParam(name = "afterId", defaultValue = "") String afterId,
            @RequestParam(name = "limit", defaultValue = "200") int limit,
            @RequestParam(name = "highWater", required = false) String highWater,
            HttpServletRequest req) {
        return ok(service.snapshot(afterType, afterId, limit, highWater, actor(req)));
    }

    /**
     * 按 xid 重叠窗口拉取增量变更。
     *
     * @param after 纯数字水位或续页游标
     * @param pageToken 可选显式续页参数
     * @param limit 实体组页大小
     * @param req 当前请求
     * @return changes 响应
     */
    @GetMapping({"/changes", "/changes/"})
    public ResponseEntity<?> changes(
            @RequestParam(name = "after", defaultValue = "0") String after,
            @RequestParam(name = "pageToken", required = false) String pageToken,
            @RequestParam(name = "limit", defaultValue = "200") int limit,
            HttpServletRequest req) {
        return ok(service.changes(after, pageToken, limit, actor(req)));
    }

    /**
     * 批量执行最多 50 项本地变更，单项独立事务。
     *
     * @param body 批次请求体
     * @param req 当前请求
     * @return results 数组响应
     */
    @PostMapping({"/mutations", "/mutations/"})
    public ResponseEntity<?> mutate(@RequestBody Map<String, Object> body, HttpServletRequest req) {
        Object originAttr = req.getAttribute("alexb.sync.origin");
        String fallback = originAttr instanceof String text ? text : "server";
        return ok(mutations.applyBatch(actor(req), body, fallback));
    }

    /**
     * 执行 Markdown 预览、发布预检、引用搜索、限时预览、项目同步、网盘分享与评论动作。
     *
     * @param body 动作及参数
     * @param req 当前请求
     * @return 动作结果 JSON
     */
    @PostMapping({"/actions", "/actions/"})
    public ResponseEntity<?> action(@RequestBody Map<String, Object> body, HttpServletRequest req) {
        Account user = actor(req);
        String action = string(body.get("action"));
        return switch (action) {
            case "markdown" -> ok(markdownAction(body, user));
            case "precheck" -> {
                require(user.can("add_post") || user.can("change_post"), "没有执行发布预检的权限。");
                yield ok(map("issues", editorial.precheckIssues(body, req)));
            }
            case "references" -> ok(referencesAction(body, user));
            case "sharePreviewList" -> {
                require(user.can("change_post"), "没有查看限时预览的权限。");
                long postId = positiveLong(body.get("postId"), "postId");
                yield ok(map("items", previews.listShares(postId)));
            }
            case "sharePreviewCreate" -> {
                require(user.can("change_post"), "没有创建限时预览的权限。");
                long postId = positiveLong(body.get("postId"), "postId");
                long duration = body.get("duration") instanceof Number n ? n.longValue()
                        : parseLongDefault(body.get("duration"), 0L);
                yield ok(previews.createShare(req, postId, user.id(), duration));
            }
            case "sharePreviewRevoke" -> {
                require(user.can("change_post"), "没有撤销限时预览的权限。");
                long postId = positiveLong(body.get("postId"), "postId");
                previews.revokeShare(postId, string(body.get("id")));
                yield ok(map("ok", true));
            }
            case "projectSync" -> {
                require(user.can("change_project"), "没有同步项目的权限。");
                long id = positiveLong(body.get("id"), "id");
                var row = db.optional(M + "rowById", "blog_project", id);
                if (row == null) {
                    throw new NotebookSyncService.NotFoundException("项目不存在。");
                }
                projects.sync(row);
                yield ok(map("item", store.loadCurrent("project", Long.toString(id), user)));
            }
            case "driveShare" -> ok(driveShareAction(body, req, user));
            case "commentReply" -> ok(commentReplyAction(body, user));
            case "commentWithdraw" -> {
                long postId = positiveLong(body.get("postId"), "postId");
                long commentId = positiveLong(body.get("commentId"), "commentId");
                if (!comments.withdraw(postId, commentId, user.id())) {
                    throw new NotebookSyncService.ForbiddenException("只能撤回本人尚未撤回的评论。");
                }
                yield ok(map("ok", true));
            }
            default -> throw new IllegalArgumentException("不支持的在线动作：" + action);
        };
    }

    /**
     * 建立带 Bearer 或 staff 会话认证的客户端 SSE 连接。
     *
     * @param deviceId 可选设备标识
     * @param label 可选设备显示名
     * @param req 当前请求
     * @return 带 SSE 响应头的流式连接
     */
    @GetMapping({"/events", "/events/"})
    public ResponseEntity<SseEmitter> events(
            @RequestParam(name = "deviceId", required = false) String deviceId,
            @RequestParam(name = "label", required = false) String label,
            HttpServletRequest req) {
        Account account = actor(req);
        String reportingDevice = deviceId == null ? "" : deviceId.strip();
        Object tokenId = req.getAttribute("alexb.sync.token");
        service.touchDeviceOnConnect(account, reportingDevice, label, tokenId);
        return sse(events.subscribe(account.id(), reportingDevice, tokenId));
    }

    /**
     * 接收本地客户端心跳与同步进度上报。
     *
     * @param body 心跳字段
     * @param req 当前请求
     * @return 心跳确认
     */
    @PostMapping({"/heartbeat", "/heartbeat/"})
    public ResponseEntity<?> heartbeat(@RequestBody Map<String, Object> body, HttpServletRequest req) {
        Account account = actor(req);
        return ok(service.heartbeat(account, body, req.getAttribute("alexb.sync.token")));
    }

    /**
     * 上传网盘文件并返回规范网盘 SyncItem。
     *
     * @param file multipart 字段 file
     * @param req 当前请求
     * @return 包含 item 的响应
     */
    @PostMapping(path = {"/drive", "/drive/"}, consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<?> uploadDrive(
            @RequestParam("file") MultipartFile file, HttpServletRequest req) {
        Account user = actor(req);
        require(user.can("add_drivefile"), "没有上传网盘文件的权限。");
        long id = assets.addDrive(file);
        return ok(map("item", store.loadCurrent("drive_file", Long.toString(id), user)));
    }

    /**
     * 流式下载网盘文件，严格校验路径不越出 drive 目录且非符号链接逃逸。
     *
     * @param id 网盘文件主键
     * @param req 当前请求
     * @return 文件流响应
     * @throws IOException 读取文件大小或真实路径失败时
     */
    @GetMapping({"/drive/{id}/content", "/drive/{id}/content/"})
    public ResponseEntity<?> downloadDrive(@PathVariable long id, HttpServletRequest req)
            throws IOException {
        Account user = actor(req);
        require(user.view("drivefile"), "没有查看网盘文件的权限。");
        var row = db.optional(M + "rowById", "blog_drivefile", id);
        if (row == null) {
            throw new NotebookSyncService.NotFoundException("网盘文件不存在。");
        }
        String blob = string(row.get("blob"));
        if (!blob.matches("[A-Za-z0-9_-]{1,100}")) {
            throw new IllegalArgumentException("网盘存储键格式无效。");
        }
        Path root = settings.data().resolve("drive").toAbsolutePath().normalize();
        Path candidate = root.resolve(blob).normalize();
        if (!candidate.startsWith(root) || Files.isSymbolicLink(candidate)) {
            throw new IllegalArgumentException("文件路径不合法。");
        }
        Path realRoot = root.toRealPath();
        Path realPath = candidate.toRealPath();
        if (!realPath.startsWith(realRoot) || !Files.isRegularFile(realPath)) {
            throw new NotebookSyncService.NotFoundException("磁盘上的网盘文件不存在。");
        }
        String contentType;
        try {
            contentType = Files.probeContentType(realPath);
        } catch (IOException ignored) {
            contentType = null;
        }
        MediaType type = contentType == null
                ? MediaType.APPLICATION_OCTET_STREAM
                : MediaType.parseMediaType(contentType);
        String name = string(row.get("name")).isEmpty() ? blob : string(row.get("name"));
        String etag = "\"" + id + "-" + Files.getLastModifiedTime(realPath).toMillis() + "\"";
        return ResponseEntity.ok()
                .contentType(type)
                .contentLength(Files.size(realPath))
                .header(HttpHeaders.CONTENT_DISPOSITION, rfc5987Attachment(name))
                .header(HttpHeaders.ETAG, etag)
                .header(HttpHeaders.CACHE_CONTROL, "private, no-store")
                .body(new InputStreamResource(Files.newInputStream(realPath)));
    }

    /**
     * 导出单篇 Markdown、HTML、Word 或 Notion ZIP。
     *
     * @param id 文章主键
     * @param format 导出格式 markdown、html、docx 或 notion
     * @param req 当前请求
     * @return 导出文件字节响应
     * @throws IOException 压缩格式生成失败时
     */
    @GetMapping({"/export/post/{id}/{format}", "/export/post/{id}/{format}/"})
    public ResponseEntity<?> exportPost(
            @PathVariable long id, @PathVariable String format, HttpServletRequest req)
            throws IOException {
        Account user = actor(req);
        require(user.view("post"), "没有导出文章的权限。");
        var post = content.post(id);
        if (post == null) {
            throw new NotebookSyncService.NotFoundException("文章不存在。");
        }
        String root = PostEditing.slugify(string(post.get("title")));
        if (root.length() > 70) {
            root = root.substring(0, 70);
        }
        String baseName = root.isBlank() ? "post-" + id : root + "-" + id;
        byte[] bytes;
        MediaType type;
        String extension;
        switch (format) {
            case "markdown" -> {
                bytes = editing.export(post).getBytes(StandardCharsets.UTF_8);
                type = new MediaType("text", "markdown", StandardCharsets.UTF_8);
                extension = "md";
            }
            case "html" -> {
                var metadata = editing.exportMetadata(post);
                String rendered = markdown.render(string(post.get("body"))).html();
                bytes = ContentExports.html(
                                rendered, publicAddress.origin(req), metadata, db.json(metadata))
                        .getBytes(StandardCharsets.UTF_8);
                type = new MediaType("text", "html", StandardCharsets.UTF_8);
                extension = "html";
            }
            case "docx" -> {
                var metadata = editing.exportMetadata(post);
                String rendered = markdown.render(string(post.get("body"))).html();
                bytes = ContentExports.word(rendered, metadata, db.json(metadata));
                type = MediaType.parseMediaType(
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
                extension = "docx";
            }
            case "notion" -> {
                bytes = ContentExports.notion(baseName, editing.export(post));
                type = MediaType.parseMediaType("application/zip");
                extension = "zip";
            }
            default -> throw new IllegalArgumentException("导出格式须为 markdown、html、docx 或 notion。");
        }
        return ResponseEntity.ok()
                .contentType(type)
                .header(HttpHeaders.CONTENT_DISPOSITION, rfc5987Attachment(baseName + "." + extension))
                .header(HttpHeaders.CACHE_CONTROL, "private, no-store")
                .body(bytes);
    }

    /**
     * 组装服务端精确 Markdown 预览结果。
     *
     * @param body 参数对象
     * @param user 当前账号
     * @return html 与 headings 字段
     */
    private Map<String, Object> markdownAction(Map<String, Object> body, Account user) {
        require(
                user.can("add_post") || user.can("change_post") || user.view("site"),
                "没有 Markdown 预览权限。");
        String text = string(body.get("body"));
        if (text.length() > 200_000) {
            throw new IllegalArgumentException("正文超出长度限制。");
        }
        var rendered = markdown.render(text);
        return map("html", rendered.html(), "headings", rendered.headings());
    }

    /**
     * 复用博客引用搜索规则返回标题与地址。
     *
     * @param body 参数对象
     * @param user 当前账号
     * @return items 列表响应
     */
    private Map<String, Object> referencesAction(Map<String, Object> body, Account user) {
        require(user.can("add_post") || user.can("change_post"), "没有搜索引用文章的权限。");
        String q = string(body.get("q")).strip();
        if (q.length() > 140) {
            q = q.substring(0, 140);
        }
        String keyword = "%" + q.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
        long current = parseLongDefault(body.get("current"), 0L);
        var rows = db.rows(M + "referenceSearch", Instant.now(), current, keyword);
        var items =
                rows.stream()
                        .map(
                                row ->
                                        map(
                                                "id", number(row.get("id")),
                                                "title", row.get("title"),
                                                "slug", row.get("slug"),
                                                "url", "/post/" + BlogContent.path(row.get("slug")) + "/"))
                        .toList();
        return map("items", items);
    }

    /**
     * 生成或撤销七天网盘分享链接。
     *
     * @param body 参数对象
     * @param req 当前请求
     * @param user 当前账号
     * @return 最新网盘 item 与可选 shareUrl
     */
    private Map<String, Object> driveShareAction(
            Map<String, Object> body, HttpServletRequest req, Account user) {
        require(user.can("change_drivefile"), "没有管理网盘分享的权限。");
        long id = positiveLong(body.get("id"), "id");
        var row = db.optional(M + "rowById", "blog_drivefile", id);
        if (row == null) {
            throw new NotebookSyncService.NotFoundException("网盘文件不存在。");
        }
        boolean revoke = flag(body.get("revoke"));
        String shareUrl = null;
        if (revoke) {
            db.update("blog_drivefile", id, map("share_token", null, "share_until", null));
        } else {
            String token = UUID.randomUUID().toString();
            db.update(
                    "blog_drivefile",
                    id,
                    map("share_token", token, "share_until", Instant.now().plusSeconds(7 * 86_400L)));
            shareUrl = publicAddress.origin(req) + "/share/" + token + "/";
        }
        var result = map("item", store.loadCurrent("drive_file", Long.toString(id), user));
        if (shareUrl != null) {
            result.put("shareUrl", shareUrl);
        }
        return result;
    }

    /**
     * 按 CommentThreads 规则回复已审核顶级评论并返回新评论 SyncItem。
     *
     * @param body 参数对象
     * @param user 当前账号
     * @return 包含 item 的响应
     */
    private Map<String, Object> commentReplyAction(Map<String, Object> body, Account user) {
        require(user.can("add_comment") && user.view("comment"), "没有回复评论的权限。");
        long commentId = positiveLong(body.get("commentId"), "commentId");
        String text = string(body.get("body")).strip();
        if (text.isEmpty() || text.codePointCount(0, text.length()) > CommentThreads.MAX_BODY) {
            throw new IllegalArgumentException("回复正文长度须为 1～1500 字。");
        }
        String requestId = string(body.get("requestId")).strip();
        if (!requestId.isEmpty() && !requestId.matches("[A-Za-z0-9_-]{1,64}")) {
            throw new IllegalArgumentException("回复请求编号格式无效。");
        }
        long replyId = db.transaction(() -> publishCommentReply(user, commentId, text, requestId));
        return map("item", store.loadCurrent("comment", Long.toString(replyId), user));
    }

    /**
     * 将回复发布与请求回执写入同一个事务，网络超时重试时复用已发布的回复。
     *
     * @param user 当前账号
     * @param commentId 被回复评论主键
     * @param text 已校验的回复正文
     * @param requestId 可选客户端重试编号
     * @return 已发布的回复主键
     */
    private long publishCommentReply(Account user, long commentId, String text, String requestId) {
        if (!requestId.isEmpty()) {
            String fingerprint = AccountDevices.digest(db.json(map("commentId", commentId, "body", text)));
            if (db.execute(M + "claimReply", user.id(), requestId, fingerprint) == 0) {
                var previous = db.optional(M + "replyReceipt", user.id(), requestId);
                if (!fingerprint.equals(previous.get("payload_fingerprint"))) {
                    throw new NotebookSyncService.ConflictException("这个请求编号已经用于另一条回复。");
                }
                return number(previous.get("comment_id"));
            }
        }
        var target = comments.replyTarget(user, commentId);
        if (target == null) {
            throw new NotebookSyncService.NotFoundException("目标评论不可回复或不存在。");
        }
        if (!comments.publishReply(number(target.get("post_id")), commentId, user, text)) {
            throw new IllegalArgumentException("评论状态已变更，请刷新后重试。");
        }
        var created = db.optional(M + "latestReply", commentId, user.id());
        if (created == null) {
            throw new IllegalStateException("回复未能保存。");
        }
        long replyId = number(created.get("id"));
        if (!requestId.isEmpty()) {
            db.execute(M + "finishReply", user.id(), requestId, replyId);
        }
        return replyId;
    }

    /**
     * 校验当前请求工作人员身份。
     *
     * @param req 当前请求
     * @return 工作人员身份
     */
    private Account actor(HttpServletRequest req) {
        Account account = access.user(req);
        if (!account.staff()) {
            throw new NotebookSyncService.ForbiddenException("笔记本同步仅对工作人员开放。");
        }
        return account;
    }

    /**
     * 包装成功 JSON 响应并禁止缓存。
     *
     * @param value 响应体对象
     * @return JSON 响应实体
     */
    private static ResponseEntity<Object> ok(Object value) {
        return ResponseEntity.ok().header(HttpHeaders.CACHE_CONTROL, "no-store").body(value);
    }

    /**
     * 包装带禁止缓冲响应头的 SSE 发射器。
     *
     * @param emitter SSE 发射器
     * @return 响应实体
     */
    static ResponseEntity<SseEmitter> sse(SseEmitter emitter) {
        return ResponseEntity.ok()
                .header(HttpHeaders.CACHE_CONTROL, "no-cache")
                .header("X-Accel-Buffering", "no")
                .contentType(MediaType.TEXT_EVENT_STREAM)
                .body(emitter);
    }

    /**
     * 权限检查辅助方法。
     *
     * @param allowed 是否有权限
     * @param message 拒绝原因
     */
    private static void require(boolean allowed, String message) {
        if (!allowed) {
            throw new NotebookSyncService.ForbiddenException(message);
        }
    }

    /**
     * 解析必填正整数参数。
     *
     * @param raw 原始值
     * @param name 参数名
     * @return 正长整数
     */
    private static long positiveLong(Object raw, String name) {
        long value = parseLongDefault(raw, 0L);
        if (value <= 0) {
            throw new IllegalArgumentException(name + " 必须是正整数。");
        }
        return value;
    }

    /**
     * 解析长整数或返回默认值。
     *
     * @param raw 原始值
     * @param fallback 默认值
     * @return 长整数值
     */
    private static long parseLongDefault(Object raw, long fallback) {
        if (raw == null || string(raw).isBlank()) {
            return fallback;
        }
        try {
            return raw instanceof Number n ? n.longValue() : Long.parseLong(string(raw).strip());
        } catch (NumberFormatException failure) {
            return fallback;
        }
    }

    /**
     * 按 RFC5987 构造 UTF-8 filename 下载头。
     *
     * @param filename 文件名
     * @return Content-Disposition 值
     */
    private static String rfc5987Attachment(String filename) {
        String clean = filename.replace("\\", "").replace("/", "").replace("\r", "").replace("\n", "");
        String encoded = URLEncoder.encode(clean, StandardCharsets.UTF_8).replace("+", "%20");
        return "attachment; filename*=UTF-8''" + encoded;
    }
}
