package cn.alexb.blog.service;

import static cn.alexb.blog.dao.Database.number;
import static cn.alexb.blog.dao.Database.string;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.manager.AccountMail;
import cn.alexb.blog.security.AccountDevices;
import cn.alexb.blog.web.ReaderSubscriptions;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.concurrent.TimeUnit;

/**
 * 只有部署者明确启用时才为验证且订阅的收件人投递新文章邮件。
 *
 * <p>定时任务查询已经公开的文章，收件配置与退订见 {@link ReaderSubscriptions}。队列字段调整时，核对投递前的订阅状态与失败重试。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Service
public class NewsletterDelivery {
    /** 日志仅包含运行状态，不输出收件地址或邮件。 */
    private static final Logger LOG = LoggerFactory.getLogger(NewsletterDelivery.class);

    /** 每次扫描新候选工作的最大条数。 */
    private static final int ENQUEUE_LIMIT = 100;

    /** 每轮从邮件网关出站的最大尝试次数。 */
    private static final int DISPATCH_LIMIT = 20;

    /** 同一封邮件的最大尝试次数。 */
    private static final int MAX_ATTEMPTS = 4;

    /** 外部中转失败后等待至少一小时，避免反复请求。 */
    private static final long RETRY_SECONDS = 3600;

    /** 只补发最近七天的公开文章，避免重新启用后推送大量历史内容。 */
    private static final long CATCHUP_SECONDS = 604_800;

    /** 待投递队列和最终收件资格由关系库保存。 */
    private final Database db;

    /** 仅当站点启用部署开关时允许发送。 */
    private final BlogSettings settings;

    /** 发往应用配置的邮件中转。 */
    private final AccountMail mail;

    /**
     * 使用订阅服务创建的持久化队列发送邮件并记录重试状态。
     *
     * @param db 站点数据库
     * @param settings 部署配置
     * @param mail 运行环境中配置的邮件网关
     */
    public NewsletterDelivery(Database db, BlogSettings settings, AccountMail mail) {
        this.db = db;
        this.settings = settings;
        this.mail = mail;
    }

    /** 常驻服务每五分钟检查到期公开文章和待重试邮件。 */
    @Scheduled(initialDelay = 5, fixedDelay = 5, timeUnit = TimeUnit.MINUTES)
    void scheduled() {
        if (!settings.property("blog.command").isBlank()) {
            return;
        }
        try {
            dispatch(Instant.now());
        } catch (Database.DatabaseException ex) {
            LOG.warn("新文章邮件队列暂时无法处理，将在下轮重试。");
        }
    }

    /**
     * 入队并发送仍为公开状态的文章摘要。
     *
     * @param now 本轮开始时的时间
     * @return 邮件中转已接受的投递数
     */
    public int dispatch(Instant now) {
        if (!"1".equals(settings.get("BLOG_NEWSLETTER_DELIVERY", "0")) || !mail.enabled()) {
            return 0;
        }
        enqueue(now);
        int delivered = 0;
        for (var row :
                db.rows(
                        "NewsletterDeliveryMapper.dispatchSelectNewsletterOutbox",
                        MAX_ATTEMPTS,
                        now.getEpochSecond(),
                        DISPATCH_LIMIT)) {
            if (deliver(number(row.get("owner_id")), number(row.get("post_id")), now)) {
                delivered++;
            }
        }
        return delivered;
    }

    /**
     * 仅收件地址与当前已验证地址匹配时入队，且公开时间不早于订阅开始时间。
     *
     * @param now 本轮开始时的时间
     */
    private void enqueue(Instant now) {
        db.execute(
                "NewsletterDeliveryMapper.enqueueInsertNewsletterOutbox",
                now.getEpochSecond(),
                now.minusSeconds(CATCHUP_SECONDS),
                now,
                ENQUEUE_LIMIT);
    }

    /**
     * 使用条件更新认领单项工作。中转请求前复核账号、邮箱、退订及公开状态。
     *
     * @param owner 订阅账号主键
     * @param post 文章主键
     * @param now 本轮开始时的时间
     * @return 本次成功交给中转服务时为 true
     */
    private boolean deliver(long owner, long post, Instant now) {
        int claimed =
                db.execute(
                        "NewsletterDeliveryMapper.deliverUpdateNewsletterOutbox",
                        now.getEpochSecond() + RETRY_SECONDS,
                        owner,
                        post,
                        MAX_ATTEMPTS,
                        now.getEpochSecond());
        if (claimed != 1) {
            return false;
        }
        var row =
                db.optional(
                        "NewsletterDeliveryMapper.deliverSelectNewsletterSubscription",
                        post,
                        owner,
                        Instant.now());
        if (row == null) {
            return false;
        }
        String key = string(row.get("opt_out_key"));
        String origin = mail.origin();
        boolean sent =
                !origin.isEmpty()
                        && mail.sendNewsletter(
                                string(row.get("address")),
                                string(row.get("title")),
                                origin + "/post/" + BlogContent.path(row.get("slug")) + "/",
                                origin + ReaderSubscriptions.PATH + "unsubscribe/?key=" + key,
                        "alexb-newsletter-" + AccountDevices.digest(key + "-" + post));
        if (sent) {
            db.execute(
                    "NewsletterDeliveryMapper.deliverUpdateNewsletterOutbox2",
                    owner,
                    post,
                    owner,
                    key);
        }
        return sent;
    }
}
