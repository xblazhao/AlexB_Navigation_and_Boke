package cn.alexb.blog.service;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.AccountDevices;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ConcurrentModificationException;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * 清理已经失效的临时凭据，并按部署设置保留回收站内容和审计日志。
 *
 * <p>通过 {@link cn.alexb.blog.command.Maintenance} 接入清理命令，回收站永久删除使用 {@link PostDeletion}。增加清理目标时，按保留期限和并发写入场景验证。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Service
public class LifecycleCleanup {
    /** 不记录凭据、评论内容或账号资料，只输出本轮数量和失败类型。 */
    private static final Logger LOG = LoggerFactory.getLogger(LifecycleCleanup.class);

    /** 存储临时记录和应用审计日志。 */
    private final Database db;

    /** 提供回收站及审计日志的保留天数。 */
    private final BlogSettings settings;

    /** 永久删除文章及附属数据的共享服务。 */
    private final PostDeletion posts;

    /**
     * 建立可由定时流程和维护命令共用的清理服务。
     *
     * @param db 当前应用数据库
     * @param settings 读取部署配置
     * @param posts 事务化删除并重试外部统计清理
     */
    LifecycleCleanup(Database db, BlogSettings settings, PostDeletion posts) {
        this.db = db;
        this.settings = settings;
        this.posts = posts;
    }

    /**
     * 汇总本轮清理及外部统计队列的状态。
     *
     * <p>创建日期 2026-12-17。
     *
     * @param rateRecords 清理的频控桶和失败计数数量
     * @param expiredTokens 清理的邮箱令牌、预览链接、登录设备数量
     * @param trashCount 永久删除的回收站文章数
     * @param auditCount 删除的过期应用审计日志数
     * @param externalReady 外部统计是否已清理或未启用
     * @author AlexB
     * @since 1.0.0
     */
    public record Result(
            int rateRecords,
            int expiredTokens,
            long trashCount,
            int auditCount,
            boolean externalReady) {
        /**
         * 生成常驻应用日志和手工维护命令使用的摘要。
         *
         * @return 本轮的清理数量与外部统计重试状态
         */
        public String description() {
            return "已清理 %d 条过期计数、%d 条过期凭据或会话、%d 篇回收站内容、%d 条审计日志。"
                            .formatted(rateRecords, expiredTokens, trashCount, auditCount)
                    + (externalReady ? "" : "外部访问统计未能清理，将在后续维护中重试。");
        }
    }

    /** 在常驻服务中自启动满一小时后执行，完成后间隔一小时再执行。 */
    @Scheduled(initialDelay = 1, fixedDelay = 1, timeUnit = TimeUnit.HOURS)
    void scheduled() {
        if (!settings.property("blog.command").isBlank()) {
            return;
        }
        try {
            var result = prune(Instant.now());
            if (!result.externalReady()) {
                LOG.warn(result.description());
            } else if (result.rateRecords()
                            + result.expiredTokens()
                            + result.trashCount()
                            + result.auditCount()
                    > 0) {
                LOG.info(result.description());
            }
        } catch (ConcurrentModificationException ex) {
            LOG.info("回收站内容在清理时被其他操作修改，本批将于下轮重新检查。");
        } catch (IllegalArgumentException ex) {
            LOG.warn("生命周期清理配置错误。{}", ex.getMessage());
        } catch (Database.DatabaseException ex) {
            LOG.warn("生命周期清理遇到数据库写入错误，将在下轮重试。");
        }
    }

    /** 将到期文章迁移为普通已发布状态，统一后台状态与公开查询结果。 */
    @Scheduled(initialDelay = 1, fixedDelay = 1, timeUnit = TimeUnit.MINUTES)
    void publishDuePosts() {
        if (!settings.property("blog.command").isBlank()) {
            return;
        }
        Instant now = Instant.now();
        try {
            db.execute(
                    "LifecycleCleanupMapper.publishDuePostsUpdatePost",
                    now,
                    now);
        } catch (Database.DatabaseException ex) {
            LOG.warn("定时发布状态迁移失败，将在下一分钟重试。");
        }
    }

    /**
     * 清理已过期的计数和凭据。只有明确配置保留天数才处理回收站和应用审计日志。
     *
     * @param now 用于统一判断是否过期的当前时间
     * @return 本轮实际清理的数量
     */
    public Result prune(Instant now) {
        int trashDays = retentionDays("BLOG_TRASH_RETENTION_DAYS");
        int auditDays = retentionDays("BLOG_AUDIT_RETENTION_DAYS");
        int rate =
                db.execute("LifecycleCleanupMapper.pruneDeleteRatebucket", now)
                        + db.execute(
                                "LifecycleCleanupMapper.pruneDeleteLoginFailure",
                                now.getEpochSecond());
        int tokens =
                db.execute("LifecycleCleanupMapper.pruneDeleteAccountToken", now)
                        + db.execute(
                                "LifecycleCleanupMapper.pruneDeletePostPreview",
                                now.getEpochSecond())
                        + AccountDevices.removeExpired(db, now);
        int audit = auditDays == 0 ? 0 : deleteOldAudit(now.minus(auditDays, ChronoUnit.DAYS));
        long trash = trashDays == 0 ? 0 : posts.purgeTrash(now.minus(trashDays, ChronoUnit.DAYS));
        boolean externalReady = posts.retryExternalCleanup();
        var result = new Result(rate, tokens, trash, audit, externalReady);
        if (trash > 0 || audit > 0) {
            db.execute(
                    "LifecycleCleanupMapper.pruneInsertAuditEvent",
                    UUID.randomUUID().toString(),
                    now.toString(),
                    result.description());
        }
        return result;
    }

    /**
     * 删除保留期之外的应用审计日志，以 UTC 整秒边界匹配不同长度的小数秒表示。
     *
     * @param cutoff 早于该边界的事件可清理
     * @return 被清理的日志条数
     */
    private int deleteOldAudit(Instant cutoff) {
        String prefix = cutoff.truncatedTo(ChronoUnit.SECONDS).toString();
        return db.execute(
                "LifecycleCleanupMapper.deleteOldAuditDeleteAuditEvent",
                prefix.substring(0, prefix.length() - 1));
    }

    /**
     * 读取非负保留天数，未设置或零时禁用对应的永久清理。
     *
     * @param key 部署配置中的保留天数选项
     * @return 配置值，零表示禁用
     * @throws IllegalArgumentException 配置值不是非负整数
     */
    private int retentionDays(String key) {
        String value = settings.get(key, "");
        if (value.isEmpty()) {
            return 0;
        }
        try {
            int days = Integer.parseInt(value);
            if (days >= 0) {
                return days;
            }
        } catch (NumberFormatException ignored) {
            // 保留天数格式错误时拒绝执行永久清理。
        }
        throw new IllegalArgumentException(key + " 请填写非负整数，0 表示关闭。");
    }
}
