package cn.alexb.blog.dao;

import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.web.Studio;

import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import org.apache.ibatis.session.SqlSession;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * 将后台内容写入和审计记录放在同一数据库连接，不保存表单、口令或会话令牌。
 *
 * <p>{@link Database} 在受审计写操作中复用当前连接。添加需要跟踪的模型时，同时核对写操作识别与 {@link cn.alexb.blog.web.Operations} 的审计列表。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
public final class AuditTrail {
    /** 仅提取程序自己的 SQL 操作和目标表，不保存 SQL 原文。 */
    private static final Pattern MUTATION =
            Pattern.compile("(?is)^\\s*(insert\\s+into|update|delete\\s+from)\\s+\"?([a-z_]+)\\b");

    /** 需要追溯的内容、站点和账号表。 */
    private static final Set<String> SUBJECTS =
            Set.of(
                    "blog_post",
                    "blog_page",
                    "blog_project",
                    "blog_category",
                    "blog_tag",
                    "blog_link",
                    "blog_librarybook",
                    "blog_ebook",
                    "blog_comment",
                    "blog_site",
                    "blog_site_presentation",
                    "blog_drivefile",
                    "blog_public_address",
                    "blog_home_tools",
                    "blog_home_profile",
                    "blog_post_preview",
                    "auth_user",
                    "auth_group",
                    "auth_user_user_permissions",
                    "auth_group_permissions",
                    "auth_user_groups");

    /** 建表由 Database 初始化。 */
    private AuditTrail() {}

    /**
     * 判断需要同时提交业务变更和审计的请求。
     *
     * @param sql 站点内部执行的 SQL
     * @return 当前属于需要审计的业务写入
     */
    static boolean watches(String sql) {
        if (!(RequestContextHolder.getRequestAttributes()
                instanceof ServletRequestAttributes servlet)) {
            return false;
        }
        var request = servlet.getRequest();
        var path = request.getRequestURI();
        if (!"POST".equals(request.getMethod())
                || path.equals("/admin/login/")
                || path.equals("/account/login/")
                || !(path.startsWith("/admin/")
                        || path.startsWith("/account/")
                        || path.startsWith("/post/"))) {
            return false;
        }
        var match = MUTATION.matcher(sql);
        return match.find() && SUBJECTS.contains(match.group(2));
    }

    /**
     * 对实际生效的业务写入追加审计，在事务回滚时一并撤销。
     *
     * @param session 执行业务写入的 MyBatis 会话
     * @param sql 用于识别动作和表的内部 SQL
     * @param affected 受影响的记录数
     * @param createdId 返回的主键，未知时为空
     */
    static void mutation(SqlSession session, String sql, int affected, Object createdId) {
        if (affected == 0
                || !watches(sql)
                || !(RequestContextHolder.getRequestAttributes()
                        instanceof ServletRequestAttributes servlet)) {
            return;
        }
        var request = servlet.getRequest();
        var path = request.getRequestURI();
        var match = MUTATION.matcher(sql);
        if (!match.find()) {
            return;
        }
        var actor =
                request.getAttribute("alexb.account") instanceof SessionGate.Account account
                        ? account
                        : null;
        var action =
                switch (match.group(1).toLowerCase(java.util.Locale.ROOT).split("\\s+")[0]) {
                    case "insert" -> "新增或保存";
                    case "update" -> "修改";
                    default -> "删除";
                };
        // 路径提供业务对象线索，排除参数及含令牌的找回密码路径。
        var route = path.matches("/[a-zA-Z0-9_/-]{1,170}") && !path.contains("/reset/") ? path : "";
        Object[] event = {
            UUID.randomUUID().toString(), Instant.now().toString(),
            actor == null ? 0L : actor.id(),
            actor == null || actor.id() <= 0 ? "访客" : actor.name(),
            action, match.group(2), detail(route, affected, createdId)
        };
        session.insert("AuditTrailMapper.insertEvent", Map.of("args", event));
    }

    /**
     * 保存和查找对象历史时共用相同的记录格式，兼容已有审计事件。
     *
     * @param route 去掉参数和敏感凭证的站内路径
     * @param affected 实际写入条数
     * @param createdId 插入语句返回的主键
     * @return 可在审计日志中展示的摘要
     */
    private static String detail(String route, int affected, Object createdId) {
        return route
                + " · "
                + affected
                + " 条"
                + (createdId instanceof Number ? " · #" + createdId : "");
    }

    /**
     * 将可唯一定位此记录的新建和修改事件补充到旧版管理历史中。
     *
     * @param db 站点业务数据库
     * @param model 经权限校验的目标模型
     * @param id 已确认可见的记录编号
     * @param history 当前对象原有的管理历史
     */
    public static void appendHistory(
            Database db, Studio.Model model, long id, List<Map<String, Object>> history) {
        history.addAll(
                db.rows(
                        "AuditTrailMapper.appendHistorySelectAuditEvent",
                        model.table(),
                        detail(model.change(id), 1, null),
                        detail(model.add(), 1, id)));
        history.sort(
                Comparator.comparing(
                                (Map<String, Object> entry) ->
                                        Database.instant(entry.get("action_time")))
                        .reversed());
    }
}
