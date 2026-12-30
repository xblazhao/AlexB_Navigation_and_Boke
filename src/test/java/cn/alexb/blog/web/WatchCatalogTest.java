package cn.alexb.blog.web;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * 以本地样本覆盖看剧页的日期、片目和上游不可用时的行为。
 *
 * <p>固定日历和片源样本用于验证接口输出。调整日期或缓存规则时，继续使用可控日期覆盖周界。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
class WatchCatalogTest {
    /** 显示集数、未来排期、外部封面及无效作品标识的典型响应。 */
    private static final String CALENDAR =
            """
            {"days":[{"date":"2026-12-17","groups":{"series":{"total":3,"preview":[
              {"id":"av_example","title":"第一部","latest_episode_label":"更新至第2集",
               "poster_url":"https://gimg0.baidu.com/gimg/sample","forecast":{"kind":"actual"}},
              {"variant_id":"av_scheduled","title":"第二部","latest_episode_label":"更新至第2集",
               "poster_url":"https://not-the-source.example/a.png","forecast":{"kind":"weekday"}},
              {"variant_id":"../../elsewhere","title":"失效的片目","forecast":{"kind":"actual"}}
            ]}}}]}
            """;

    /** 测试直接替换来源响应和时钟，避免依赖网络。 */
    private final Fixture catalog = new Fixture();

    /** 初始化一个独立的片目缓存。 */
    WatchCatalogTest() {}

    /** 每个用例结束后释放目录读取线程。 */
    @AfterEach
    void stop() {
        catalog.close();
    }

    /**
     * 榜单只保留有效的作品链接，未来排期不能被写成已经更新。
     *
     * @throws IOException 公开日历的样本解析失败时
     */
    @Test
    void calendarKeepsDatesAndDistinguishesPredictions() throws IOException {
        var days = catalog.parseDays(CALENDAR);
        var date = days.getFirst();
        assertEquals("2026-12-17", date.get("date"));
        assertEquals(4, date.get("weekday"));
        var groups = (List<?>) date.get("groups");
        var group = (Map<?, ?>) groups.getFirst();
        assertEquals("series", group.get("kind"));
        assertEquals(3, group.get("total"));
        var items = (List<?>) group.get("shows");
        assertEquals(2, items.size());
        var first = (Map<?, ?>) items.getFirst();
        assertEquals("https://kanju1.com/player/av_example", first.get("url"));
        assertEquals("更新至第2集", first.get("status"));
        var upcoming = (Map<?, ?>) items.getLast();
        assertEquals("预计更新", upcoming.get("status"));
        assertEquals("", upcoming.get("cover"));
    }

    /** 检查开放短片使用 GitHub 固定版本地址并提供出处。 */
    @Test
    void shortsHaveDirectGithubMediaAndCredits() {
        var data = (Map<?, ?>) catalog.shorts().getBody();
        var films = (List<?>) data.get("items");
        assertEquals(2, films.size());
        for (var item : films) {
            var film = (Map<?, ?>) item;
            var playback = film.get("playback").toString();
            assertTrue(
                    playback.startsWith(
                            "https://raw.githubusercontent.com/andreasbotsikas/DemoVideos/"));
            assertTrue(playback.endsWith(".mp4"));
            assertEquals(playback, film.get("url"));
            assertTrue(film.get("credits").toString().contains("Blender Foundation"));
            assertTrue(film.get("manifest").toString().endsWith(".m3u8"));
        }
    }

    /**
     * 短时间内共享目录请求，上游故障保留当周缓存，进入新的一周清除旧日历。
     *
     * @throws Exception 异步调用超时或无法取到响应时
     */
    @Test
    void cacheIsSharedAndResetOnNewWeek() throws Exception {
        assertEquals("未检测", catalog.status().get("state"));
        assertEquals(
                404, catalog.more(8, "series").get(2, TimeUnit.SECONDS).getStatusCode().value());
        assertEquals(404, catalog.more(1, "bad").get(2, TimeUnit.SECONDS).getStatusCode().value());
        assertEquals(0, catalog.calls);
        var task = catalog.week();
        assertSame(task, catalog.week());
        var result = (Map<?, ?>) task.get(2, TimeUnit.SECONDS).getBody();
        assertEquals("2026-12-17", result.get("today"));
        assertEquals(false, result.get("stale"));
        assertEquals(1, catalog.calls);
        assertEquals("最近读取成功", catalog.status().get("state"));
        catalog.timestamp += Duration.ofMinutes(16).toMillis();
        catalog.payload = "null";
        var stale = (Map<?, ?>) catalog.week().get(2, TimeUnit.SECONDS).getBody();
        assertEquals(true, stale.get("stale"));
        assertEquals(result.get("items"), stale.get("items"));
        assertEquals("使用上次缓存", catalog.status().get("state"));
        catalog.timestamp += Duration.ofDays(5).toMillis();
        assertEquals(503, catalog.week().get(2, TimeUnit.SECONDS).getStatusCode().value());
        assertEquals("暂不可用", catalog.status().get("state"));
    }

    /**
     * 可控制的上游片目响应和当前时间。
     *
     * <p>创建日期 2026-12-17。
     *
     * @author AlexB
     * @since 1.0.0
     */
    private static final class Fixture extends WatchCatalog {
        /** 将开始时间固定在安装版本所在一周，按需向前推进。 */
        private long timestamp = Instant.parse("2026-12-17T12:00:00Z").toEpochMilli();

        /** 下一次请求收到的内容。 */
        private String payload = CALENDAR;

        /** 仅读取实际产生的上游请求次数。 */
        private int calls;

        /** 片目接口的测试无需渲染页面。 */
        private Fixture() {
            super(null, new ObjectMapper());
        }

        /**
         * 提供手动控制的测试时间。
         *
         * @return 测试用毫秒时间戳
         */
        @Override
        long now() {
            return timestamp;
        }

        /**
         * 返回本地样本并累计请求次数。
         *
         * @param address 经过校验的上游地址
         * @return 测试指定的响应内容
         */
        @Override
        String load(String address) {
            calls++;
            return payload;
        }
    }
}
