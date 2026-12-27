package cn.alexb.blog;

import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.ReaderPages.time;

import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;

/**
 * 保存账号私有的文章工作副本，避免自动保存覆盖正式记录或其他编辑窗口。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Component
class PostDrafts {
    /** 支持恢复的文字字段及各字段最大字符数。 */
    static final Map<String, Integer> FIELD_LENGTHS =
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
        db.execute(
                """
                create table if not exists blog_editor_draft (
                  owner_id bigint not null references auth_user(id) on delete cascade,
                  post_key bigint not null, revision varchar(36) not null,
                  base_updated varchar(40) not null, saved_at varchar(40) not null,
                  fields text not null, primary key (owner_id, post_key))
                """);
    }

    /**
     * 读取一个作者的工作副本。新文章使用每个编辑窗口独立的负编号。
     *
     * @param owner 当前已登录的作者
     * @param postId 正式文章编号或当前新文章窗口的负临时编号
     * @return 包含草稿及其修改基线的接口模型
     */
    Map<String, Object> find(long owner, long postId) {
        var row =
                db.optional(
                        "select revision,base_updated,saved_at,fields from blog_editor_draft where owner_id=? and post_key=?",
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
    String save(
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
                    requireCurrent(postId, baseUpdated);
                    int updated =
                            currentRevision.isEmpty()
                                    ? db.execute(
                                            """
                            insert into blog_editor_draft(owner_id,post_key,revision,base_updated,saved_at,fields)
                            values(?,?,?,?,?,?) on conflict(owner_id,post_key) do nothing
                            """,
                                            owner,
                                            postId,
                                            revision,
                                            baseUpdated,
                                            saved,
                                            snapshot)
                                    : db.execute(
                                            """
                            update blog_editor_draft set revision=?,base_updated=?,saved_at=?,fields=?
                            where owner_id=? and post_key=? and revision=?
                            """,
                                            revision,
                                            baseUpdated,
                                            saved,
                                            snapshot,
                                            owner,
                                            postId,
                                            currentRevision);
                    return updated == 1 ? revision : "";
                });
    }

    /**
     * 核对本次编辑读取的正式文章版本。更新时锁定当前记录。
     *
     * @param postId 正式文章编号或当前新文章窗口的负临时编号
     * @param baseUpdated 编辑开始时的文章更新时间
     */
    void requireCurrent(long postId, String baseUpdated) {
        if (postId <= 0) {
            return;
        }
        var current =
                db.optional(
                        "select updated from blog_post where id=?"
                                + (db.postgres() ? " for update" : ""),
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
    void finish(long owner, long postId, String revision) {
        if (!revision.isEmpty()) {
            db.execute(
                    "delete from blog_editor_draft where owner_id=? and post_key=? and revision=?",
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
    static final class StaleArticle extends RuntimeException {
        /** 保持异常的序列化版本标识稳定。 */
        private static final long serialVersionUID = 1L;

        /** 用于在编辑器定位并发修改提示。 */
        StaleArticle() {
            super("文章已在其他窗口更新，请打开最新版本核对后再保存。");
        }
    }
}
