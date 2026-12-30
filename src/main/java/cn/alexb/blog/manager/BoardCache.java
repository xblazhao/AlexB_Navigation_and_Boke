package cn.alexb.blog.manager;

import cn.alexb.blog.config.BlogSettings;

import jakarta.annotation.PreDestroy;
import org.apache.commons.pool2.impl.GenericObjectPoolConfig;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import redis.clients.jedis.Connection;
import redis.clients.jedis.JedisPooled;
import redis.clients.jedis.exceptions.JedisException;

import java.net.URI;
import java.time.Duration;

/**
 * 在多个博客实例之间复用公开榜单，Redis 不可用时继续使用本地缓存。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author Codex
 */
@Component
public final class BoardCache {
    /** 故障日志只记录缓存状态，不记录连接参数和榜单内容。 */
    private static final Logger LOG = LoggerFactory.getLogger(BoardCache.class);

    /** Redis 连接或读操作的等待上限，单位为毫秒。 */
    private static final int TIMEOUT_MILLIS = 300;

    /** 按协议版本隔离历史数据。 */
    private static final String PREFIX = "alexb:boards:v1:";

    /** 可选的共享缓存连接池。 */
    private final JedisPooled client;

    /** 暂停访问故障缓存的截止时间，单位为毫秒。 */
    private volatile long retryAt;

    /**
     * 配置独立于业务数据库的短超时缓存连接池。
     *
     * @param settings 提供可选的 BLOG_REDIS_URL
     */
    public BoardCache(BlogSettings settings) {
        String url = settings.get("BLOG_REDIS_URL", "");
        if (url.isBlank()) {
            client = null;
            return;
        }
        var pool = new GenericObjectPoolConfig<Connection>();
        pool.setMaxTotal(8);
        pool.setMaxWait(Duration.ofMillis(TIMEOUT_MILLIS));
        client = new JedisPooled(pool, URI.create(url), TIMEOUT_MILLIS);
    }

    /**
     * 读取指定平台最近的成功快照。
     *
     * @param platform 平台注册表中的固定名称
     * @return 供榜单解析器校验的 JSON，缓存未命中或停用时为空
     */
    public String get(String platform) {
        if (client == null || System.currentTimeMillis() < retryAt) {
            return null;
        }
        try {
            return client.get(PREFIX + platform);
        } catch (JedisException failure) {
            pause();
            return null;
        }
    }

    /**
     * 只写入已验证的上游成功响应，过期后重新从来源获取。
     *
     * @param platform 平台标识
     * @param payload 已清洗的榜单
     * @param lifetime 缓存最长有效期
     */
    public void put(String platform, String payload, Duration lifetime) {
        if (client == null || System.currentTimeMillis() < retryAt) {
            return;
        }
        try {
            client.psetex(PREFIX + platform, lifetime.toMillis(), payload);
        } catch (JedisException failure) {
            pause();
        }
    }

    /** 多个平台同时遇到故障时合并日志与重试等待。 */
    private synchronized void pause() {
        long now = System.currentTimeMillis();
        if (now >= retryAt) {
            retryAt = now + Duration.ofSeconds(30).toMillis();
            LOG.warn("热榜共享缓存暂不可用，30 秒后允许重试。");
        }
    }

    /** 释放本实例的 Redis 连接。 */
    @PreDestroy
    void close() {
        if (client != null) {
            client.close();
        }
    }
}
