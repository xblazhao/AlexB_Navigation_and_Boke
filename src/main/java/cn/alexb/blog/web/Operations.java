package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.LoginGuard;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.SiteBackup;
import cn.alexb.blog.service.SitePresentation;
import cn.alexb.blog.service.StaticSiteExport;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Map;

/**
 * 提供站长专用的审计、内容备份与恢复演练界面。
 *
 * <p>后台界面负责权限和表单，便携包的生成与校验委托 {@link SiteBackup}。校验页面的结果用于恢复演练。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Controller
class Operations {

    /** 单页显示的审计记录数。 */
    private static final int PAGE_SIZE = 40;

    /** 审计对象的可读名称。 */
    private static final Map<String, String> SUBJECTS =
            Map.ofEntries(
                    Map.entry("security", "账号安全"),
                    Map.entry("lifecycle", "数据保留"),
                    Map.entry("blog_post", "文章"),
                    Map.entry("blog_page", "独立页面"),
                    Map.entry("blog_project", "项目"),
                    Map.entry("blog_category", "分类"),
                    Map.entry("blog_tag", "标签"),
                    Map.entry("blog_link", "友链"),
                    Map.entry("blog_librarybook", "图书馆书目"),
                    Map.entry("blog_ebook", "电子书"),
                    Map.entry("blog_comment", "评论"),
                    Map.entry("blog_media", "历史媒体"),
                    Map.entry("blog_site", "站点信息"),
                    Map.entry("blog_site_presentation", "公告与搜索展示"),
                    Map.entry("blog_drivefile", "网盘"),
                    Map.entry("blog_public_address", "公网入口"),
                    Map.entry("blog_home_tools", "首页快捷方式"),
                    Map.entry("blog_home_profile", "首页布局"),
                    Map.entry("blog_post_preview", "预览分享"),
                    Map.entry("内容便携包", "站点备份"),
                    Map.entry("公开站点", "静态站点"),
                    Map.entry("恢复演练", "恢复演练"),
                    Map.entry("auth_user", "用户"),
                    Map.entry("auth_group", "角色"),
                    Map.entry("auth_user_user_permissions", "用户直接权限"),
                    Map.entry("auth_group_permissions", "角色权限"),
                    Map.entry("auth_user_groups", "用户角色"));

    /** 审计动作的可读名称。 */
    private static final Map<String, String> ACTIONS =
            Map.ofEntries(
                    Map.entry("insert", "新增"),
                    Map.entry("update", "修改"),
                    Map.entry("delete", "删除"),
                    Map.entry("新增或保存", "新增或保存"),
                    Map.entry("修改", "修改"),
                    Map.entry("删除", "删除"),
                    Map.entry("password_reset", "找回密码"),
                    Map.entry("password_change", "修改密码"),
                    Map.entry("email_verified", "验证邮箱"),
                    Map.entry("device_revoke", "撤销设备"),
                    Map.entry("account_closed", "注销账号"),
                    Map.entry("登录成功", "登录成功"),
                    Map.entry("登录失败", "登录失败"),
                    Map.entry("注册成功", "注册成功"),
                    Map.entry("退出登录", "退出登录"),
                    Map.entry("导出站点备份", "导出站点备份"),
                    Map.entry("导出静态站点", "导出静态站点"),
                    Map.entry("校验站点备份", "校验站点备份"));

    /** 查询审计记录。 */
    private final Database db;

    /** 管理操作需要站长身份。 */
    private final SessionGate access;

    /** 提供后台布局。 */
    private final Studio studio;

    /** 生成和核验便携包。 */
    private final SiteBackup backup;

    /** 生成可部署的公开静态包。 */
    private final StaticSiteExport staticSite;

    /** 维护站点公告和搜索引擎展示。 */
    private final SitePresentation presentation;

    /**
     * 连接运维页面所需的服务。
     *
     * @param db 数据库服务
     * @param access 账号与权限服务
     * @param studio 后台页面服务
     * @param backup 备份服务
     * @param staticSite 公开内容的静态包服务
     * @param presentation 站点元数据及公告服务
     */
    Operations(
            Database db,
            SessionGate access,
            Studio studio,
            SiteBackup backup,
            StaticSiteExport staticSite,
            SitePresentation presentation) {
        this.db = db;
        this.access = access;
        this.studio = studio;
        this.backup = backup;
        this.staticSite = staticSite;
        this.presentation = presentation;
    }

    /**
     * 按对象过滤并分页浏览最新的审计记录。
     *
     * @param request 后台操作请求
     * @param subject 允许过滤的审计对象
     * @param action 允许过滤的审计操作
     * @param page 当前页码
     * @return 审计列表
     */
    @GetMapping("/admin/operations/audit/")
    ResponseEntity<String> audit(
            HttpServletRequest request,
            @RequestParam(defaultValue = "") String subject,
            @RequestParam(defaultValue = "") String action,
            @RequestParam(defaultValue = "1") int page) {
        requireOperator(request);
        String filter = SUBJECTS.containsKey(subject) ? subject : "";
        String actionFilter = ACTIONS.containsKey(action) ? action : "";
        int current = Math.min(10_000, Math.max(1, page));
        var rows =
                db.rows(
                        "OperationsMapper.auditSelectAuditEvent",
                        filter,
                        filter,
                        actionFilter,
                        actionFilter,
                        PAGE_SIZE + 1,
                        (current - 1) * PAGE_SIZE);
        rows.forEach(
                row -> {
                    var source = string(row.get("subject"));
                    var verb = string(row.get("action"));
                    row.put("subject", SUBJECTS.getOrDefault(source, source));
                    row.put("action", ACTIONS.getOrDefault(verb, verb));
                });
        return studio.view(
                request,
                "audit",
                map(
                        "title",
                        "审计日志",
                        "display_title",
                        false,
                        "events",
                        rows.stream().limit(PAGE_SIZE).toList(),
                        "subjects",
                        SUBJECTS,
                        "actions",
                        ACTIONS,
                        "action_filter",
                        actionFilter,
                        "filter",
                        filter,
                        "previous",
                        current > 1 ? auditLink(filter, actionFilter, current - 1) : "",
                        "next",
                        rows.size() > PAGE_SIZE ? auditLink(filter, actionFilter, current + 1) : "",
                        "page_number",
                        current));
    }

    /**
     * 打开备份与恢复演练后台页。
     *
     * @param request 后台操作请求
     * @return 备份导出和上传表单
     */
    @GetMapping("/admin/operations/backup/")
    ResponseEntity<String> backup(HttpServletRequest request) {
        requireOperator(request);
        return backupPage(request, null, "");
    }

    /**
     * 展示站点公告及搜索引擎默认设置。
     *
     * @param request 当前后台请求
     * @return 表单及保存提示
     */
    @GetMapping("/admin/operations/presentation/")
    ResponseEntity<String> presentation(HttpServletRequest request) {
        requireOperator(request);
        return studio.view(
                request,
                "presentation",
                map(
                        "title",
                        "公告与搜索展示",
                        "display_title",
                        false,
                        "presentation",
                        presentation.read(),
                        "error",
                        ""));
    }

    /**
     * 保存公告和站点搜索展示设置。
     *
     * @param request 已校验 CSRF 的后台请求
     * @return 保存后返回设置页，校验失败时保留提交内容
     */
    @PostMapping("/admin/operations/presentation/")
    ResponseEntity<String> savePresentation(HttpServletRequest request) {
        requireOperator(request);
        var template = ReaderPages.param(request, "title_template").strip();
        var description = ReaderPages.param(request, "description").strip();
        var notice = ReaderPages.param(request, "notice").strip();
        boolean maintenance = "on".equals(ReaderPages.param(request, "maintenance"));
        try {
            presentation.save(template, description, notice, maintenance);
            Studio.flash(request, "success", "公告与搜索展示已保存。");
            return ReaderPages.redirect("/admin/operations/presentation/");
        } catch (IllegalArgumentException e) {
            return studio.view(
                    request,
                    "presentation",
                    map(
                            "title",
                            "公告与搜索展示",
                            "display_title",
                            false,
                            "error",
                            e.getMessage(),
                            "presentation",
                            map(
                                    "title_template",
                                    template,
                                    "description",
                                    description,
                                    "notice",
                                    notice,
                                    "maintenance",
                                    maintenance)));
        }
    }

    /**
     * 生成一个需由站长保管的站点便携备份。
     *
     * @param request 带 CSRF 校验的操作请求
     * @return ZIP 附件
     */
    @PostMapping("/admin/operations/backup/export/")
    ResponseEntity<?> export(HttpServletRequest request) {
        var operator = requireOperator(request);
        try {
            byte[] bytes = backup.export();
            LoginGuard.event(db, operator.id(), operator.name(), "导出站点备份", "内容便携包");
            var name = "alexb-content-" + LocalDate.now(ZoneId.of("Asia/Shanghai")) + ".zip";
            return ResponseEntity.ok()
                    .header("Content-Disposition", "attachment; filename=\"" + name + "\"")
                    .cacheControl(CacheControl.noStore().cachePrivate())
                    .contentType(MediaType.parseMediaType("application/zip"))
                    .contentLength(bytes.length)
                    .body(bytes);
        } catch (IllegalArgumentException e) {
            return backupPage(request, null, "站点内容超过便携包上限，请使用数据库备份。");
        }
    }

    /**
     * 下载适合静态服务器或本地打开的公开站点。
     *
     * @param request 已校验 CSRF 的站长请求
     * @return ZIP 文件或可恢复的错误提示
     */
    @PostMapping("/admin/operations/backup/static/")
    ResponseEntity<?> exportStatic(HttpServletRequest request) {
        var operator = requireOperator(request);
        try {
            byte[] bytes = staticSite.archive();
            LoginGuard.event(db, operator.id(), operator.name(), "导出静态站点", "公开站点");
            return ResponseEntity.ok()
                    .header("Content-Disposition", "attachment; filename=\"alexb-public-site.zip\"")
                    .cacheControl(CacheControl.noStore().cachePrivate())
                    .contentType(MediaType.parseMediaType("application/zip"))
                    .contentLength(bytes.length)
                    .body(bytes);
        } catch (IllegalArgumentException | IOException e) {
            return backupPage(request, null, "无法生成静态包，请核对站点体积后重试。");
        }
    }

    /**
     * 在不导入数据的演练环境中验证上传便携包的结构及关联。
     *
     * @param request 带 CSRF 校验的操作请求
     * @param archive 从本站导出的备份 ZIP
     * @return 演练摘要或错误提示
     */
    @PostMapping("/admin/operations/backup/verify/")
    ResponseEntity<String> verify(HttpServletRequest request, @RequestParam MultipartFile archive) {
        var operator = requireOperator(request);
        try {
            if (archive.getSize() > 48L * 1024 * 1024) {
                return backupPage(request, null, "请选择小于 48 MB 的备份 ZIP。");
            }
            var result = backup.verify(archive.getBytes());
            LoginGuard.event(db, operator.id(), operator.name(), "校验站点备份", "恢复演练");
            return backupPage(request, result, "");
        } catch (IOException | IllegalArgumentException e) {
            return backupPage(request, null, "备份校验未通过，请检查文件是否为完整的本站便携包。");
        }
    }

    /**
     * 渲染备份基础入口或当前演练结果。
     *
     * @param request 后台操作请求
     * @param result 成功演练摘要
     * @param error 可显示的错误提示
     * @return 套用后台布局的页面
     */
    private ResponseEntity<String> backupPage(
            HttpServletRequest request, Map<String, Object> result, String error) {
        return studio.view(
                request,
                "backup",
                map(
                        "title",
                        "备份与恢复演练",
                        "display_title",
                        false,
                        "backup_result",
                        result,
                        "backup_error",
                        error));
    }

    /**
     * 验证可读取全站隐私数据的后台操作人。
     *
     * @param request 后台操作请求
     * @return 已登录的站长
     */
    private SessionGate.Account requireOperator(HttpServletRequest request) {
        var operator = access.user(request);
        if (!operator.staff() || !operator.superuser()) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        }
        return operator;
    }

    /**
     * 建立保持对象筛选状态的后台翻页地址。
     *
     * @param subject 固定审计对象之一，或空串
     * @param action 固定审计操作之一，或空串
     * @param page 需要打开的页码
     * @return 站内地址
     */
    private static String auditLink(String subject, String action, int page) {
        return "/admin/operations/audit/?subject="
                + java.net.URLEncoder.encode(subject, java.nio.charset.StandardCharsets.UTF_8)
                + "&action="
                + java.net.URLEncoder.encode(action, java.nio.charset.StandardCharsets.UTF_8)
                + "&page="
                + page;
    }
}
