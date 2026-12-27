package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import com.mongodb.ConnectionString;
import com.mongodb.MongoClientSettings;
import com.mongodb.client.*;
import com.mongodb.client.model.*;

import jakarta.annotation.PreDestroy;

import org.bson.Document;
import org.springframework.stereotype.Service;

import java.time.*;
import java.util.*;
import java.util.concurrent.TimeUnit;

/**
 * 记录文章日访问量并汇总作者工作台统计。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Service
class Analytics {
    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 仅在启用 MongoDB 统计时创建的客户端，由 Spring 关闭时释放。 */
    private final MongoClient client;

    /** 按文章和日期记录访问量的 MongoDB 集合。 */
    private final MongoCollection<Document> visits;

    /** 关闭后停止累加阅读次数，已保存计数仍可备份。 */
    private final boolean recording;

    /** 从业务页面已经完成的热榜请求读取状态。 */
    private final TrendBoards trends;

    /** 从现有周历请求记录读取状态。 */
    private final WatchCatalog watch;

    /** 查看站点正在使用的 Node 渲染进程。 */
    private final VueRenderer renderer;

    /**
     * 按站点开关建立 MongoDB 统计连接，未启用时沿用关系库中的日访问量。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param trends 显示各热榜最近读取状态
     * @param watch 提供追剧周历最近读取状态
     * @param renderer 提供 Node 渲染进程状态
     */
    Analytics(
            Database db,
            BlogSettings settings,
            TrendBoards trends,
            WatchCatalog watch,
            VueRenderer renderer) {
        this.db = db;
        this.settings = settings;
        this.trends = trends;
        this.watch = watch;
        this.renderer = renderer;
        recording = !"0".equals(settings.get("BLOG_ANALYTICS", "1"));
        client =
                settings.mongo()
                        ? MongoClients.create(
                                MongoClientSettings.builder()
                                        .applyConnectionString(
                                                new ConnectionString(settings.get("MONGO_URI", "")))
                                        .applyToClusterSettings(
                                                b ->
                                                        b.serverSelectionTimeout(
                                                                800, TimeUnit.MILLISECONDS))
                                        .applyToSocketSettings(
                                                b -> b.readTimeout(1200, TimeUnit.MILLISECONDS))
                                        .build())
                        : null;
        visits =
                client == null
                        ? null
                        : client.getDatabase(settings.get("MONGO_DB", "baiyu"))
                                .getCollection("daily_post_visits");
    }

    /** 随 Spring 服务停止关闭 MongoDB 客户端。 */
    @PreDestroy
    void close() {
        if (client != null) {
            client.close();
        }
    }

    /**
     * 提供资产归档使用的 MongoDB 集合。
     *
     * @return 用于备份和恢复的日访问量集合，未启用 MongoDB 时为 {@code null}
     */
    MongoCollection<Document> collection() {
        return visits;
    }

    /**
     * 按文章和站点日期累加浏览量，统计服务短暂不可用时仍允许阅读。
     *
     * @param pk 被访问文章的主键
     */
    void record(long pk) {
        if (!recording) {
            return;
        }
        String day = LocalDate.now(settings.zone()).toString();
        if (visits == null) {
            db.execute(
                    "insert into blog_visit(day,count,post_id) values(?,1,?) on"
                            + " conflict(post_id,day) do update set count=blog_visit.count+1",
                    day,
                    pk);
            return;
        }
        try {
            visits.updateOne(
                    Filters.eq("_id", pk + ":" + day),
                    Updates.combine(
                            Updates.inc("count", 1),
                            Updates.setOnInsert("post", pk),
                            Updates.setOnInsert("day", day)),
                    new UpdateOptions().upsert(true));
        } catch (com.mongodb.MongoWriteException e) {

            // 并发首次写入可能同时尝试插入当天的记录。发生主键冲突时只需补计一次。
            if (e.getError().getCode() == 11000) {
                try {
                    visits.updateOne(Filters.eq("_id", pk + ":" + day), Updates.inc("count", 1));
                } catch (com.mongodb.MongoException ignored) {
                    // 重试只影响计数，不能让统计故障中断正文响应。
                }
            }
        } catch (com.mongodb.MongoException ignored) {
            // 访问统计是可选能力，数据库暂不可用时仍继续展示文章。
        }
    }

    /**
     * 生成两周趋势及浏览量最高的文章。
     *
     * @return 总浏览量、近十四天趋势和热门文章，查询失败时仅包含统计状态提示
     */
    Map<String, Object> dashboard() {
        if (!recording) {
            return map("analytics_state", "已关闭访问统计。");
        }
        var start = LocalDate.now(settings.zone()).minusDays(13);
        var counts = new HashMap<String, Long>();
        var popular = new ArrayList<List<?>>();
        long total;
        if (visits == null) {
            for (var row :
                    db.rows(
                            "select day,sum(count) as total from blog_visit where day>=? group by"
                                    + " day",
                            start.toString())) {
                counts.put(string(row.get("day")), number(row.get("total")));
            }
            for (var row :
                    db.rows(
                            "select p.title,p.slug,sum(v.count) as total from blog_visit v join blog_post"
                                    + " p on p.id=v.post_id where p.status in ('published','scheduled')"
                                    + " and p.publish_at<=? group by p.id,p.title,p.slug order by total desc,p.id limit 5",
                            Instant.now())) {
                popular.add(
                        List.of(
                                row.get("title"),
                                row.get("total"),
                                "/post/" + BlogContent.path(row.get("slug")) + "/"));
            }
            total =
                    number(
                            db.optional("select coalesce(sum(count),0) as total from blog_visit")
                                    .get("total"));
        } else {
            try {
                var totals = new HashMap<Long, Long>();
                total = 0;
                for (var entry : visits.find()) {
                    long number = number(entry.get("count"));
                    total += number;
                    totals.merge(number(entry.get("post")), number, Long::sum);
                    if (string(entry.get("day")).compareTo(start.toString()) >= 0) {
                        counts.merge(string(entry.get("day")), number, Long::sum);
                    }
                }
                var publicPosts = new HashMap<Long, Map<String, Object>>();
                for (var post :
                        db.rows(
                                "select id,title,slug from blog_post where " + BlogContent.PUBLIC,
                                Instant.now())) {
                    publicPosts.put(number(post.get("id")), post);
                }
                for (var entry :
                        totals.entrySet().stream()
                                .filter(entry -> publicPosts.containsKey(entry.getKey()))
                                .sorted(Map.Entry.<Long, Long>comparingByValue().reversed())
                                .limit(5)
                                .toList()) {
                    var post = publicPosts.get(entry.getKey());
                    popular.add(
                            List.of(
                                    post.get("title"),
                                    entry.getValue(),
                                    "/post/" + BlogContent.path(post.get("slug")) + "/"));
                }
            } catch (com.mongodb.MongoException exception) {
                return map("analytics_state", "访问统计暂不可用，请检查 MongoDB 连接。");
            }
        }
        long maximum =
                Math.max(1, counts.values().stream().mapToLong(Long::longValue).max().orElse(1));
        var trend = new ArrayList<List<?>>();
        for (int i = 0; i < 14; i++) {
            var day = start.plusDays(i);
            var count = counts.getOrDefault(day.toString(), 0L);
            trend.add(
                    List.of(
                            day.toString(),
                            count,
                            Math.max(2, (int) Math.rint(100.0 * count / maximum))));
        }
        return map("views_total", total, "trend", trend, "popular", popular);
    }

    /**
     * 从现有本地状态和数据库记录汇总超级管理员使用的运维信息。
     *
     * @return 依赖状态、最近的外部数据读取结果和备份时间
     */
    Map<String, Object> operations() {
        var github =
                db.optional("select max(synced) as time from blog_project where repository<>''");
        var backup =
                db.optional(
                        "select max(occurred_at) as time from blog_audit_event where action in (?,?)",
                        "导出站点备份",
                        "导出静态站点");
        String mongo = client == null ? "未启用" : "未检测";
        if (client != null) {
            var descriptions = client.getClusterDescription().getServerDescriptions();
            if (descriptions.stream().anyMatch(description -> description.isOk())) {
                mongo = "监测已连接";
            } else if (descriptions.stream()
                    .anyMatch(description -> description.getException() != null)) {
                mongo = "连接异常";
            }
        }
        return map(
                "node", renderer.running() ? "渲染进程运行中" : "渲染进程未运行",
                "database", db.postgres() ? "PostgreSQL · 可读" : "SQLite · 可读",
                "mongo", mongo,
                "trends", trends.status(),
                "watch", watch.status(),
                "github", github.get("time"),
                "backup", backup.get("time"));
    }
}
