package cn.alexb.blog.sync;

import org.postgresql.util.PSQLException;
import org.postgresql.util.ServerErrorMessage;

import java.sql.SQLException;
import java.util.Locale;

/**
 * 从包装异常链中提取 PostgreSQL 约束错误并生成可读的中文说明。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author AlexB
 */
final class NotebookSyncSqlErrors {
    /** 工具类不允许实例化。 */
    private NotebookSyncSqlErrors() {}

    /**
     * 遍历异常原因链查找底层 PostgreSQL 异常。
     *
     * @param failure 捕获的运行时异常
     * @return 底层 PSQLException 或 null
     */
    static PSQLException pgException(Throwable failure) {
        Throwable current = failure;
        for (int depth = 0; current != null && depth < 20; depth++) {
            if (current instanceof PSQLException pg) {
                return pg;
            }
            Throwable next = current.getCause();
            if (next == current) {
                break;
            }
            current = next;
        }
        return null;
    }

    /**
     * 提取 SQLState，优先取 PostgreSQL 服务端返回的状态码。
     *
     * @param failure 捕获的异常
     * @return SQLState 字符串或 null
     */
    static String sqlState(Throwable failure) {
        PSQLException pg = pgException(failure);
        if (pg != null && pg.getSQLState() != null) {
            return pg.getSQLState();
        }
        Throwable current = failure;
        for (int depth = 0; current != null && depth < 20; depth++) {
            if (current instanceof SQLException sql && sql.getSQLState() != null) {
                return sql.getSQLState();
            }
            Throwable next = current.getCause();
            if (next == current) {
                break;
            }
            current = next;
        }
        return null;
    }

    /**
     * 是否为客户端可修正的唯一、外键、检查或非空约束冲突。
     *
     * @param failure 捕获的异常
     * @return 属于四类数据完整性约束冲突时为 true
     */
    static boolean isConstraintViolation(Throwable failure) {
        String state = sqlState(failure);
        return "23505".equals(state)
                || "23503".equals(state)
                || "23514".equals(state)
                || "23502".equals(state);
    }

    /**
     * 生成约束冲突的中文可读说明，非约束冲突时返回 null。
     *
     * @param failure 捕获的异常
     * @return 中文校验说明或 null
     */
    static String validationMessage(Throwable failure) {
        String state = sqlState(failure);
        if (state == null) {
            return null;
        }
        PSQLException pg = pgException(failure);
        ServerErrorMessage server = pg == null ? null : pg.getServerErrorMessage();
        String constraint = server != null ? clean(server.getConstraint(), 90) : "";
        String detail = server != null ? clean(server.getDetail(), 140) : "";
        String column = server != null ? clean(server.getColumn(), 60) : "";
        String lower = (constraint + " " + detail).toLowerCase(Locale.ROOT);
        switch (state) {
            case "23505" -> {
                if (lower.contains("post") && lower.contains("slug")) {
                    return withDetail("链接已被另一篇文章使用，请更换链接标识（slug）。", detail, constraint);
                }
                if (lower.contains("slug")) {
                    return withDetail("链接标识（slug）已被其他记录占用，请更换后重试。", detail, constraint);
                }
                if (lower.contains("name") || lower.contains("名称")) {
                    return withDetail("名称已被占用，请修改名称后重试。", detail, constraint);
                }
                return withDetail("唯一字段的值已被占用，请修改后重试。", detail, constraint);
            }
            case "23503" -> {
                return withDetail("关联的内容不存在，或该内容仍被其它记录引用无法移除。", detail, constraint);
            }
            case "23514" -> {
                return withDetail("字段取值不符合数据格式或取值范围约束，请检查后重试。", detail, constraint);
            }
            case "23502" -> {
                return "必填字段不能为空（" + (column.isEmpty() ? "未知字段" : column) + "）。";
            }
            default -> {
                return null;
            }
        }
    }

    /**
     * 拼接约束名或 PostgreSQL detail 便于定位冲突对象。
     *
     * @param base 中文主说明
     * @param detail 服务端 detail 文本
     * @param constraint 约束名称
     * @return 完整中文说明
     */
    private static String withDetail(String base, String detail, String constraint) {
        if (!detail.isEmpty()) {
            return base + "（" + detail + "）";
        }
        return constraint.isEmpty() ? base : base + "（约束：" + constraint + "）";
    }

    /**
     * 压平换行并截取限定长度。
     *
     * @param raw 原始文本
     * @param max 最大长度
     * @return 清理后的单行文本
     */
    private static String clean(String raw, int max) {
        if (raw == null) {
            return "";
        }
        String flat = raw.replace('\n', ' ').replace('\r', ' ').replace('\t', ' ').strip();
        return flat.length() <= max ? flat : flat.substring(0, max);
    }
}
