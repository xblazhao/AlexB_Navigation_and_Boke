package cn.alexb.blog.service;

import static cn.alexb.blog.dao.Database.map;
import static cn.alexb.blog.web.ReaderPages.time;

import cn.alexb.blog.dao.Database;

import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;

/**
 * 保存账号私有的文章工作副本，避免自动保存覆盖正式记录或其他编辑窗口。
 *
 * <p>浏览器编辑器使用工作副本键和修订号保存进度。提交后服务器按修订号清理工作副本，{@code main.js} 清理本次提交对应的本机草稿。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Component
public class PostDrafts {
    /** 支持恢复的文字字段及各字段最大字符数。 */
    public static final Map<String, Integer> FIELD_LENGTHS =
            Map.of("title", 140, "slug", 100, "excerpt", 300, "body", 200_000);

    /** 保留账号工作副本和正式文章版本的数据服务。 */
    private final Database db;

    /**
     * 建立与现有文章及历史快照独立的工作副本表。
     *
     * @param db 博客数据库
     */
    PostDrafts(Database db) {
        this.db = db;
        db.execute("PostDraftsMapper.initializeCreateEditorDraft");
    }

    /**
     * 读取一个作者的工作副本。新文章使用每个编辑窗口独立的负编号。
     *
     * @param owner 当前已登录的作者
     * @param postId 正式文章编号或当前新文章窗口的负临时编号
     * @return 含修订号和修改基线的工作副本，当前作者没有副本时返回空映射
     */
    public Map<String, Object> find(long owner, long postId) {
        var row =
                db.optional(
                        "PostDraftsMapper.findSelectEditorDraft",
                        owner,
                        postId);
        return row == null
                ? map()
                : map(
                        "revision",
                        row.get("revision"),
                        "baseUpdated",
                        row.get("base_updated"),
                        "savedAt",
                        row.get("saved_at"),
                        "fields",
                        db.jsonMap(row.get("fields")));
    }

    /**
     * 按工作副本和正式文章的基线更新当前作者的草稿。
     *
     * @param owner 当前已登录的作者
     * @param postId 正式文章编号或当前新文章窗口的负临时编号
     * @param currentRevision 来自页面读取或上次保存的草稿版本
     * @param baseUpdated 开始编辑时的正式文章版本
     * @param fields 可以跨设备恢复的内容字段
     * @return 保存成功时返回新版本，其他窗口已修改时返回空串
     */
    public String save(
            long owner,
            long postId,
            String currentRevision,
            String baseUpdated,
            Map<String, Object> fields) {
        String revision = UUID.randomUUID().toString();
        String saved = Instant.now().toString();
        String snapshot = db.json(fields);
        return db.transaction(
                () -> {
                    // 先比对正式文章的修改时间，再比对自动保存副本的版本。两次检查分别防止覆盖已发表内容和另一窗口的新输入。
                    requireCurrent(postId, baseUpdated);
                    int updated =
                            currentRevision.isEmpty()
                                    ? db.execute(
                                            "PostDraftsMapper.saveInsertEditorDraft",
                                            owner,
                                            postId,
                                            revision,
                                            baseUpdated,
                                            saved,
                                            snapshot)
                                    : db.execute(
                                            "PostDraftsMapper.saveUpdateEditorDraft",
                                            revision,
                                            baseUpdated,
                                            saved,
                                            snapshot,
                                            owner,
                                            postId,
                                            currentRevision);
                    // 更新影响零行时，客户端手里的旧版本已不能用于保存。空字符串表示没有取得新版本。
                    return updated == 1 ? revision : "";
                });
    }

    /**
     * 核对本次编辑读取的正式文章版本。更新时锁定当前记录。
     *
     * @param postId 正式文章编号或当前新文章窗口的负临时编号
     * @param baseUpdated 编辑开始时的文章更新时间
     */
    public void requireCurrent(long postId, String baseUpdated) {
        if (postId <= 0) {
            return;
        }
        var current =
                db.optional(
                        "PostDraftsMapper.requireCurrentSelectPost",
                        postId);
        if (current == null || !time(current.get("updated")).equals(baseUpdated)) {
            throw new StaleArticle();
        }
    }

    /**
     * 正式保存后清理刚刚提交的工作副本，保留其他窗口稍后保存的版本。
     *
     * @param owner 当前已登录的作者
     * @param postId 正式文章编号或当前新文章窗口的负临时编号
     * @param revision 随正式表单提交的草稿版本
     */
    public void finish(long owner, long postId, String revision) {
        if (!revision.isEmpty()) {
            db.execute(
                    "PostDraftsMapper.finishDeleteEditorDraft",
                    owner,
                    postId,
                    revision);
        }
    }

    /**
     * 表示文章被其他请求更新、移入回收站或删除，调用方应保留作者输入。
     *
     * <p>创建日期 2026-12-17。
     *
     * @author AlexB
     * @since 1.0.0
     */
    public static final class StaleArticle extends RuntimeException {
        /** 保持异常的序列化版本标识稳定。 */
        private static final long serialVersionUID = 1L;

        /** 用于在编辑器定位并发修改提示。 */
        StaleArticle() {
            super("文章已在其他窗口更新，请打开最新版本核对后再保存。");
        }
    }
}
