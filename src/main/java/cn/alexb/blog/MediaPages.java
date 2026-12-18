package cn.alexb.blog;

import static cn.alexb.blog.Database.*;
import static cn.alexb.blog.ReaderPages.redirect;
import static cn.alexb.blog.Studio.*;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;

/**
 * 提供媒体检查、替换、替代文本和确认清理的后台页面。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author Codex
 * @since 1.0.0
 */
@RestController
class MediaPages {
    /** 媒体列表中链接到的治理页面。 */
    static final String ROOT = "/admin/blog/media/governance/";

    /** 每页显示并允许选择的媒体数量。 */
    private static final int PAGE_SIZE = 25;

    /** 核对会话和媒体权限。 */
    private final SessionGate access;

    /** 负责渲染后台页面和提交反馈。 */
    private final Studio studio;

    /** 提供记录可见性和缺失页面。 */
    private final Pages pages;

    /** 检查引用与实际磁盘占用。 */
    private final MediaGovernance media;

    /** 上传新文件与替换现有图片。 */
    private final AssetStore store;

    /** 更新媒体的替代文本。 */
    private final Database db;

    /**
     * 注册遵循现有媒体查看、修改和删除权限的管理入口。
     *
     * @param access 账号及权限入口
     * @param studio 后台页面服务
     * @param pages 通用页面服务
     * @param media 媒体引用检查和批量清理服务
     * @param store 图片上传和替换服务
     * @param db 媒体记录所在数据库
     */
    MediaPages(
            SessionGate access,
            Studio studio,
            Pages pages,
            MediaGovernance media,
            AssetStore store,
            Database db) {
        this.access = access;
        this.studio = studio;
        this.pages = pages;
        this.media = media;
        this.store = store;
        this.db = db;
    }

    /**
     * 查看实际磁盘占用和没有站内引用的候选媒体。
     *
     * @param request 当前后台请求
     * @param page 展示的页码，从 1 开始
     * @param unused 是否只展示清理候选
     * @return 媒体检查页面或权限拒绝响应
     */
    @GetMapping(ROOT)
    ResponseEntity<String> listing(
            HttpServletRequest request,
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "false") boolean unused) {
        var user = access.user(request);
        if (!user.view("media")) {
            return forbidden();
        }
        var data = media.inspection();
        @SuppressWarnings("unchecked")
        var rows = (List<Map<String, Object>>) data.remove("rows");
        if (unused) {
            rows = rows.stream().filter(row -> flag(row.get("unused"))).toList();
        }
        int pageCount = Math.max(1, (rows.size() + PAGE_SIZE - 1) / PAGE_SIZE);
        int current = Math.clamp(page, 1, pageCount);
        int from = (current - 1) * PAGE_SIZE;
        data.putAll(
                map(
                        "title",
                        "媒体治理",
                        "crumb_model",
                        "媒体库",
                        "crumb_url",
                        "/admin/blog/media/",
                        "body_class",
                        "media-governance",
                        "rows",
                        rows.subList(from, Math.min(rows.size(), from + PAGE_SIZE)),
                        "can_change",
                        user.can("change_media"),
                        "can_delete",
                        user.can("delete_media"),
                        "unused_only",
                        unused,
                        "current",
                        current,
                        "page_count",
                        pageCount));
        return studio.view(request, "media_governance", data);
    }

    /**
     * 明确确认后清理当前选择的媒体。后台始终重新检查引用。
     *
     * @param request 该次表单请求
     * @param selected 确认选中的媒体记录主键
     * @param confirm 复选框提交的确认值
     * @return 带结果提示的治理页跳转或权限拒绝响应
     */
    @PostMapping(ROOT)
    ResponseEntity<String> cleanup(
            HttpServletRequest request,
            @RequestParam(name = "selected", required = false) List<Long> selected,
            @RequestParam(defaultValue = "") String confirm) {
        var user = access.user(request);
        if (!user.view("media") || !user.can("delete_media")) {
            return forbidden();
        }
        if (!confirm.equals("yes")
                || selected == null
                || selected.isEmpty()
                || selected.size() > PAGE_SIZE) {
            flash(request, "error", "请先选择当前页的媒体，再勾选清理确认。");
            return redirect(ROOT + "?unused=true");
        }
        try {
            int count = media.deleteUnused(new LinkedHashSet<>(selected));
            flash(request, "success", "已清理 " + count + " 个无站内引用的媒体。");
        } catch (IllegalArgumentException e) {
            flash(request, "error", e.getMessage());
        } catch (DatabaseException e) {
            flash(request, "error", "媒体或引用同时发生变化，清理未完成。请刷新列表后重试。");
        }
        return redirect(ROOT + "?unused=true");
    }

    /**
     * 编辑媒体替代文本或选择替换图片。
     *
     * @param request 当前查看请求
     * @param id 媒体记录主键
     * @return 媒体详情、权限拒绝或缺失页面
     */
    @GetMapping(ROOT + "{id}/")
    ResponseEntity<String> edit(HttpServletRequest request, @PathVariable long id) {
        var user = access.user(request);
        if (!user.view("media")) {
            return forbidden();
        }
        var row = media.details(id);
        if (row == null) {
            return pages.missing(request);
        }
        return studio.view(
                request,
                "media_edit",
                map(
                        "title",
                        "维护图片",
                        "crumb_model",
                        "媒体治理",
                        "crumb_url",
                        ROOT,
                        "body_class",
                        "media-governance",
                        "item",
                        row,
                        "can_change",
                        user.can("change_media")));
    }

    /**
     * 写入替代文本或在原公开地址下交换图片。
     *
     * @param request 当前提交请求
     * @param id 媒体记录主键
     * @param alt 图片所需的替代文本
     * @param original 编辑时观察到的文件路径
     * @param image 用户选传的替换图片
     * @return 处理结果和详情页跳转
     */
    @PostMapping(ROOT + "{id}/")
    ResponseEntity<String> save(
            HttpServletRequest request,
            @PathVariable long id,
            @RequestParam String alt,
            @RequestParam String original,
            @RequestParam(required = false) MultipartFile image) {
        if (!access.user(request).can("change_media")) {
            return forbidden();
        }
        String description = alt.strip();
        try {
            if (description.codePointCount(0, description.length()) > MediaGovernance.ALT_LIMIT) {
                throw new IllegalArgumentException("替代文本最多 " + MediaGovernance.ALT_LIMIT + " 个字符。");
            }
            if (image != null && !image.isEmpty()) {
                store.replaceImage(id, original, image, description);
                flash(request, "success", "图片已替换，原有地址继续有效。");
            } else if (db.execute(
                            "update blog_media set alt_text=? where id=? and image=?",
                            description,
                            id,
                            original)
                    == 1) {
                flash(request, "success", "替代文本已保存。");
            } else {
                throw new IllegalArgumentException("媒体已被替换或删除，请刷新后重试。");
            }
        } catch (IllegalArgumentException e) {
            flash(request, "error", e.getMessage());
        } catch (DatabaseException e) {
            flash(request, "error", "保存未完成，请刷新图片详情后重试。");
        }
        return redirect(ROOT + id + "/");
    }
}
