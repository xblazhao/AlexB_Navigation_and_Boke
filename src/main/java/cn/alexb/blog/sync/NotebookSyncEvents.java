package cn.alexb.blog.sync;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationContext;
import org.springframework.stereotype.Component;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import jakarta.annotation.PreDestroy;

import java.io.IOException;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 通过轻量单线程轮询向浏览器和本地客户端广播同步唤醒 SSE 信号，并周期清理过期变更日志。
 *
 * <p>SSE 仅作为唤醒信号，实体内容始终以 snapshot 和 changes 拉取结果为准。非 Web 维护命令模式不启动定时任务。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author AlexB
 */
@Component
public class NotebookSyncEvents {
    /** 日志记录器。 */
    private static final Logger LOG = LoggerFactory.getLogger(NotebookSyncEvents.class);

    /** SSE 连接超时 30 分钟。 */
    private static final long EMITTER_TIMEOUT_MS = 30L * 60L * 1000L;

    /** 数据库访问对象。 */
    private final Database db;

    /** 信号与游标查询服务。 */
    private final NotebookSyncService service;

    /** 按账号及设备限定的 SSE 订阅，断开时自动移除。 */
    private final Map<SseEmitter, Subscription> subscriptions = new ConcurrentHashMap<>();

    /** 本地单调递增的 SSE 事件编号。 */
    private final AtomicLong eventIds = new AtomicLong();

    /** 是否允许启动后台轮询定时任务。 */
    private final boolean active;

    /** 单线程守护调度器，非 Web 模式下为 null。 */
    private final ScheduledExecutorService scheduler;

    /** 上次已广播的最大变更 seq，-1 表示尚未建立基线。 */
    private volatile long lastMaxSeq = -1L;

    /** 上次已广播的信号序号。 */
    private volatile long lastSignalSeq = -1L;

    /** 已执行轮询次数，用于心跳与定期清理。 */
    private long ticks;

    /**
     * 一条 SSE 连接可见的请求范围。
     *
     * <p>创建日期 2026-12-31。
     *
     * @param ownerId 工作人员账号
     * @param deviceId 设备标识，网页连接传空字符串
     * @param tokenId 客户端连接认证令牌标识，网页连接为 null
     * @param delivered 已发送给此连接的信号序号
     * @author AlexB
     */
    private record Subscription(long ownerId, String deviceId, Object tokenId, AtomicLong delivered) {}

    /**
     * 创建广播器，仅在 Web 服务且非维护命令模式时启动一秒轮询。
     *
     * @param db PostgreSQL 数据访问对象
     * @param service 同步查询服务
     * @param context Spring 应用上下文，用于判断是否 Web 容器
     * @param settings 运行配置
     */
    public NotebookSyncEvents(
            Database db,
            NotebookSyncService service,
            ApplicationContext context,
            BlogSettings settings) {
        this.db = db;
        this.service = service;
        this.active =
                context instanceof WebApplicationContext
                        && settings.property("blog.command").isBlank();
        if (active) {
            scheduler =
                    Executors.newSingleThreadScheduledExecutor(
                            runnable -> {
                                Thread thread = new Thread(runnable, "notebook-sync-events");
                                thread.setDaemon(true);
                                return thread;
                            });
            scheduler.scheduleWithFixedDelay(this::pollSafely, 1L, 1L, TimeUnit.SECONDS);
        } else {
            scheduler = null;
        }
    }

    /**
     * 建立 SSE 连接并立即发送 hello 事件，促使客户端尽快完成一轮同步。
     *
     * @param ownerId 工作人员账号
     * @param deviceId 设备标识，网页连接传空字符串
     * @param tokenId 客户端连接认证令牌标识
     * @return 已注册的 SseEmitter
     */
    public SseEmitter subscribe(long ownerId, String deviceId, Object tokenId) {
        SseEmitter emitter = new SseEmitter(EMITTER_TIMEOUT_MS);
        var subscription = new Subscription(ownerId, deviceId, tokenId, new AtomicLong());
        subscriptions.put(emitter, subscription);
        emitter.onCompletion(() -> subscriptions.remove(emitter));
        emitter.onTimeout(() -> subscriptions.remove(emitter));
        emitter.onError(failure -> subscriptions.remove(emitter));
        long signalSeq;
        try {
            signalSeq = service.currentSignalSeq(ownerId, deviceId);
        } catch (RuntimeException failure) {
            signalSeq = 0L;
        }
        subscription.delivered().accumulateAndGet(signalSeq, Math::max);
        try {
            emitter.send(
                    SseEmitter.event()
                            .id(Long.toString(eventIds.incrementAndGet()))
                            .name("hello")
                            .data(Map.of("serverTime", Instant.now().toString(),
                                    "signalSeq", subscription.delivered().get())));
        } catch (IOException failure) {
            subscriptions.remove(emitter);
            emitter.completeWithError(failure);
        }
        return emitter;
    }

    /**
     * 调度器安全入口，吞掉单轮数据库异常防止定时任务被永久取消。
     */
    private void pollSafely() {
        try {
            var status = service.signalStatus();
            long maxSeq = status.get("maxSeq") instanceof Number n ? n.longValue() : 0L;
            long signalSeq = status.get("signalSeq") instanceof Number n ? n.longValue() : 0L;
            ticks++;
            boolean dataChanged = lastMaxSeq >= 0L && maxSeq != lastMaxSeq;
            boolean requestChanged = signalSeq != lastSignalSeq;
            if (dataChanged || requestChanged) {
                broadcastChange(maxSeq, dataChanged, requestChanged);
            }
            lastMaxSeq = maxSeq;
            lastSignalSeq = signalSeq;
            if (ticks % 15L == 0L) {
                sendPing();
            }
            if (ticks == 1L || ticks % 1800L == 0L) {
                pruneChanges();
            }
        } catch (RuntimeException failure) {
            LOG.debug("笔记本同步 SSE 轮询本轮跳过：{}", failure.toString());
        }
    }

    /**
     * 唤醒可接收本次请求的连接，同步数据有变化时通知全部连接。
     *
     * @param maxSeq 当前变更最大序号
     * @param dataChanged 是否有博客数据变更
     * @param requestChanged 是否有新的手动同步请求
     */
    private void broadcastChange(long maxSeq, boolean dataChanged, boolean requestChanged) {
        String id = Long.toString(eventIds.incrementAndGet());
        for (var row : subscriptions.entrySet()) {
            var emitter = row.getKey();
            var subscription = row.getValue();
            long last = subscription.delivered().get();
            long seq = requestChanged
                    ? service.currentSignalSeq(subscription.ownerId(), subscription.deviceId()) : last;
            if (!dataChanged && seq == last) {
                continue;
            }
            Map<String, Object> payload = Map.of("maxSeq", maxSeq, "signalSeq", seq);
            try {
                emitter.send(SseEmitter.event().id(id).name("change").data(payload));
                subscription.delivered().accumulateAndGet(seq, Math::max);
            } catch (IOException | IllegalStateException failure) {
                subscriptions.remove(emitter);
            }
        }
    }

    /**
     * 每 15 秒发送 SSE 注释心跳保活代理连接。
     */
    private void sendPing() {
        for (SseEmitter emitter : subscriptions.keySet()) {
            try {
                emitter.send(SseEmitter.event().comment("ping"));
            } catch (IOException | IllegalStateException failure) {
                subscriptions.remove(emitter);
            }
        }
    }

    /**
     * 清理 180 天前的变更日志，并把可保留起点之前的水位写入 pruned_before_xid。
     */
    private void pruneChanges() {
        db.transaction(
                () -> {
                    var before = db.optional("NotebookSyncMapper.pruneMaxXid");
                    long maxPruned = before == null ? 0L : Long.parseLong(String.valueOf(before.get("xid")));
                    db.execute("NotebookSyncMapper.pruneChanges");
                    db.execute("NotebookSyncMapper.pruneRequests");
                    if (maxPruned > 0L) {
                        var current = db.optional("NotebookSyncMapper.metaGet", "pruned_before_xid");
                        long existing =
                                current == null
                                        ? 0L
                                        : Long.parseLong(String.valueOf(current.get("value")));
                        db.execute(
                                "NotebookSyncMapper.metaPut",
                                "pruned_before_xid",
                                Long.toString(Math.max(existing, maxPruned)));
                    }
                    return null;
                });
    }

    /**
     * 令牌撤销后结束已建立的同步连接。
     *
     * @param tokenId 已撤销的令牌标识
     */
    public void disconnectToken(String tokenId) {
        subscriptions.forEach((emitter, subscription) -> {
            if (tokenId.equals(subscription.tokenId())) {
                subscriptions.remove(emitter);
                try {
                    emitter.complete();
                } catch (IllegalStateException ignored) {
                    // 连接已从容器侧关闭。
                }
            }
        });
    }

    /**
     * 关闭调度器并完成所有未结束 SSE 连接。
     */
    @PreDestroy
    public void close() {
        if (scheduler != null) {
            scheduler.shutdownNow();
        }
        for (SseEmitter emitter : subscriptions.keySet()) {
            try {
                emitter.complete();
            } catch (IllegalStateException ignored) {
                // 已完成的连接无需重复关闭。
            }
        }
        subscriptions.clear();
    }
}
