package cn.alexb.blog;

import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.Database.number;
import static cn.alexb.blog.Database.string;
import static cn.alexb.blog.ReaderPages.param;
import static cn.alexb.blog.ReaderPages.redirect;
import static cn.alexb.blog.Studio.flash;
import static cn.alexb.blog.Studio.listReturn;

import com.mongodb.MongoException;
import com.mongodb.client.model.Filters;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.ConcurrentModificationException;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;

/**
 * 处理单篇与批量文章的永久删除。回收站操作仍然只修改发布状态。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Service
class PostDeletion {
    /** 同一后台会话只保留最近一次删除确认，避免长期积累待删清单。 */
    private static final String PENDING = "studio.pendingPostDeletion";

    /** 单个事务或外部请求处理的最大文章数。 */
    private static final int MAINTENANCE_BATCH_SIZE = 100;

    /** 文章及关联记录使用同一数据库事务。 */
    private final Database db;

    /** 使用原有的后台页面外壳显示删除清单。 */
    private final Studio studio;

    /** 外部访问量在文章事务提交成功后独立清理。 */
    private final Analytics analytics;

    /**
     * 提供面向写作后台的删除确认和清理操作。
     *
     * @param db 保存文章和关联记录的数据库
     * @param studio 生成确认页与后台通知的服务
     * @param analytics 可选的访问量存储服务
     */
    PostDeletion(Database db, Studio studio, Analytics analytics) {
        this.db = db;
        this.studio = studio;
        this.analytics = analytics;
        db.execute(
                """
                create table if not exists blog_post_visit_cleanup (post_id bigint primary key)
                """);
    }

    /**
     * 绑定当前确认页与当时看见的文章集合，防止筛选范围或文章内容改变后仍被删除。
     *
     * <p>创建日期 2026-12-17。
     *
     * @param token 本次确认页的唯一标识
     * @param versions 按主键排序的文章最后更新时间
     * @author AlexB
     * @since 1.0.0
     */
    private record Confirmation(String token, Map<Long, String> versions) {}

    /**
     * 由已经核对删除权限的单篇入口和批量动作调用。确认时重新核对清单及更新时间。
     *
     * @param req 当前工作人员的请求
     * @param model 已注册的文章模型
     * @param rows 当前操作可选中的文章，按确认页展示顺序排列
     * @param batch 是否由批量动作发起
     * @return 明确列出不可恢复内容的确认页，或附带操作结果的列表跳转
     */
    ResponseEntity<String> handle(
            HttpServletRequest req,
            Studio.Model model,
            List<Map<String, Object>> rows,
            boolean batch) {
        var session = req.getSession();
        var versions = new TreeMap<Long, String>();
        for (var row : rows) {
            versions.put(number(row.get("id")), string(row.get("updated")));
        }
        if (!"POST".equals(req.getMethod()) || !"yes".equals(param(req, "post"))) {
            var pending = new Confirmation(UUID.randomUUID().toString(), versions);
            session.setAttribute(PENDING, pending);
            return studio.view(
                    req,
                    "confirm",
                    map(
                            "title",
                            "永久删除 " + rows.size() + " 篇内容",
                            "message",
                            "删除后无法从回收站恢复。评论、历史版本、旧链接、访问统计和账号阅读记录也将删除。分类、标签、书目和网盘文件不受影响。",
                            "objects",
                            rows.stream().map(PostDeletion::description).toList(),
                            "selected",
                            batch
                                    ? versions.keySet().stream().map(String::valueOf).toList()
                                    : List.of(),
                            "action",
                            batch ? "delete_selected" : "",
                            "post_token",
                            pending.token(),
                            "cancel",
                            listReturn(req, model),
                            "confirm_label",
                            "确认永久删除"));
        }
        if (!(session.getAttribute(PENDING) instanceof Confirmation pending)
                || !pending.token().equals(param(req, "post_token"))
                || !pending.versions().equals(versions)) {
            flash(req, "warning", "确认页已失效或文章有变化，未删除任何内容。请重新核对。");
            return redirect(listReturn(req, model));
        }
        session.removeAttribute(PENDING);
        try {
            deletePermanently(versions, false);
        } catch (ConcurrentModificationException ex) {
            flash(req, "warning", "文章或专栏已更新，未删除任何内容。请重新核对。");
            return redirect(listReturn(req, model));
        } catch (Database.DatabaseException ex) {
            flash(req, "error", "永久删除失败，本次操作已回滚。请检查文章关联数据。");
            return redirect(listReturn(req, model));
        }
        String success = "已永久删除 " + versions.size() + " 篇内容。";
        if (!clearExternalVisits(versions.keySet())) {
            flash(req, "warning", success + "外部访问统计将在维护任务中重试。");
            return redirect(listReturn(req, model));
        }
        flash(req, "success", success);
        return redirect(listReturn(req, model));
    }

    /**
     * 按回收站更新时间逐批清除过期文章，恢复或编辑后的文章不能被旧清单删除。
     *
     * @param cutoff 回收站内容保留截止时间
     * @return 本轮永久删除的回收站文章数量
     */
    long purgeTrash(Instant cutoff) {
        long deleted = 0;
        while (true) {
            var versions = new TreeMap<Long, String>();
            for (var row :
                    db.rows(
                            """
                    select id,updated from blog_post where status='trash' and updated<? order by id limit ?
                    """,
                            cutoff,
                            MAINTENANCE_BATCH_SIZE)) {
                versions.put(number(row.get("id")), string(row.get("updated")));
            }
            if (versions.isEmpty()) {
                return deleted;
            }
            deletePermanently(versions, true);
            deleted += versions.size();
        }
    }

    /**
     * 重试已经提交关系库变更的外部统计清理。
     *
     * @return 已完成或未启用外部统计时为 true，外部服务仍不可用时为 false
     */
    boolean retryExternalCleanup() {
        if (analytics.collection() == null) {
            return true;
        }
        while (true) {
            var ids =
                    db
                            .rows(
                                    "select post_id from blog_post_visit_cleanup order by post_id limit ?",
                                    MAINTENANCE_BATCH_SIZE)
                            .stream()
                            .map(row -> number(row.get("post_id")))
                            .collect(java.util.stream.Collectors.toSet());
            if (ids.isEmpty() || !clearExternalVisits(ids)) {
                return ids.isEmpty();
            }
        }
    }

    /**
     * 原子删除已确认的一批文章和本地关联信息，提交后才可清理外部访问统计。
     *
     * @param versions 按固定主键顺序排列的文章更新时间
     * @param trashOnly 是否仅允许删除仍处在回收站中的文章
     * @throws ConcurrentModificationException 文章或专栏已变化，整批事务撤销
     */
    void deletePermanently(Map<Long, String> versions, boolean trashOnly) {
        db.transaction(
                () -> {
                    for (var entry : versions.entrySet()) {
                        remove(entry.getKey(), entry.getValue(), trashOnly);
                        if (analytics.collection() != null) {
                            db.execute(
                                    "insert into blog_post_visit_cleanup(post_id) values(?) on conflict do nothing",
                                    entry.getKey());
                        }
                    }
                    removeChapters(versions.keySet());
                    return null;
                });
    }

    /**
     * 清理外部统计，成功后移除相应的待重试记录。
     *
     * @param ids 已经从关系库永久删除的文章主键
     * @return 没有待清理记录或清理成功时为 true
     */
    private boolean clearExternalVisits(Set<Long> ids) {
        var visits = analytics.collection();
        if (visits == null || ids.isEmpty()) {
            return true;
        }
        try {
            visits.deleteMany(Filters.in("post", ids));
        } catch (MongoException ex) {
            return false;
        }
        db.transaction(
                () -> {
                    for (long id : ids) {
                        db.execute("delete from blog_post_visit_cleanup where post_id=?", id);
                    }
                    return null;
                });
        return true;
    }

    /**
     * 一并显示标题、状态和链接，便于确认同名文章或批量选择的回收站内容。
     *
     * @param row 本次会话有权删除的文章记录
     * @return 供确认页转义并展示的文章说明
     */
    private static String description(Map<String, Object> row) {
        String status = string(row.get("status"));
        return "《%s》 · %s · /post/%s/"
                .formatted(
                        row.get("title"),
                        BlogContent.STATUS.getOrDefault(status, status),
                        row.get("slug"));
    }

    /**
     * 连同文章移除对应的收藏、最近阅读、稍后读、工作副本和历史链接。
     *
     * @param id 已确认的文章主键
     * @param updated 确认时文章的更新时间
     * @param trashOnly 是否复核文章仍处于回收站
     * @throws ConcurrentModificationException 删除前文章被其他人修改或移除时
     */
    private void remove(long id, String updated, boolean trashOnly) {
        db.execute(
                "delete from blog_reader_progress where item in (?, ?, ?)",
                "star:" + id, "read:" + id, "later:" + id);
        db.execute("delete from blog_comment where post_id=?", id);
        db.execute("delete from blog_editor_draft where post_key=?", id);
        db.execute("delete from blog_version where post_id=?", id);
        db.execute("delete from blog_post_tags where post_id=?", id);
        db.execute("delete from blog_visit where post_id=?", id);
        db.execute("delete from blog_postslug where post_id=?", id);
        if (db.execute(
                        "delete from blog_post where id=? and updated=?"
                                + (trashOnly ? " and status='trash'" : ""),
                        id,
                        updated)
                != 1) {
            throw new ConcurrentModificationException();
        }
    }

    /**
     * 从首页配置中移除失效章节，保留空专栏、其他章节顺序和所有无关设置。
     *
     * @param ids 这一批永久删除的文章主键
     * @throws ConcurrentModificationException 同时有其他工作人员保存了首页配置时
     */
    private void removeChapters(Set<Long> ids) {
        var row = db.optional("select profile from blog_home_profile where id=1");
        if (row == null) {
            return;
        }
        String original = string(row.get("profile"));
        var profile = db.jsonMap(original);
        if (!(profile.get("series") instanceof List<?> series)) {
            return;
        }
        boolean changed = false;
        for (var column : series) {
            if (column instanceof Map<?, ?> fields
                    && fields.get("posts") instanceof List<?> posts) {
                changed |=
                        posts.removeIf(
                                value ->
                                        value instanceof Number item
                                                && ids.contains(item.longValue()));
            }
        }
        if (changed
                && db.execute(
                                "update blog_home_profile set profile=? where id=1 and profile=?",
                                db.json(profile),
                                original)
                        != 1) {
            throw new ConcurrentModificationException();
        }
    }
}
