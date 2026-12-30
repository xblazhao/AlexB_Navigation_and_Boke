package cn.alexb.blog.web;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.time.Duration;
import java.time.Instant;
import java.util.List;

/**
 * 用固定样本和可控时钟验证百度联想词，不访问外部站点。
 *
 * <p>上游响应替身与时钟共同控制缓存状态，适合覆盖联想词解析、缓存命中和再次请求。
 *
 * <p>创建日期 2026-12-20。
 *
 * @author AlexB
 * @since 1.0.0
 */
class SearchSuggestionsTest {
    /** 每条测试拥有独立的缓存、请求配额和网络替身。 */
    private final Fixture hints = new Fixture();

    /** 由 JUnit 为每个用例创建独立实例。 */
    SearchSuggestionsTest() {}

    /**
     * 只保留非空文本并去掉重复与超长条目，同一关键词在缓存期内只访问一次上游。
     *
     * @throws IOException 测试样本无法解析时
     */
    @Test
    void keepsUsableTextAndSharesCachedSuggestions() throws IOException {
        String longText = "长".repeat(101);
        assertEquals(
                List.of("中国地图"),
                SearchSuggestions.parse(
                        new ObjectMapper()
                                .readTree(
                                        "[\"中国\",[\"中国地图\",\" 中国地图 \",\"\",42,\""
                                                + longText
                                                + "\"]]")));
        assertEquals(List.of(), SearchSuggestions.parse(null));
        assertEquals(List.of("中国地图"), hints.baidu("中国"));
        assertEquals(List.of("中国地图"), hints.baidu("中国"));
        assertEquals(1, hints.calls);
        hints.time += Duration.ofMinutes(11).toMillis();
        assertEquals(List.of("中国地图"), hints.baidu("中国"));
        assertEquals(2, hints.calls);
    }

    /**
     * 上游没有结果时短暂返回空列表，每个时间窗口内也不会无限访问上游。
     */
    @Test
    void backsOffAfterFailuresAndCapsUpstreamRequests() {
        hints.payload = null;
        assertEquals(List.of(), hints.baidu("没有结果"));
        assertEquals(List.of(), hints.baidu("没有结果"));
        assertEquals(1, hints.calls);
        hints.payload = "[\"关键词\",[\"关键词\"]]";
        for (int index = 0; index < 59; index++) {
            assertEquals(List.of("关键词"), hints.baidu("词条" + index));
        }
        assertEquals(60, hints.calls);
        assertEquals(List.of(), hints.baidu("超出配额"));
        assertEquals(60, hints.calls);
        hints.time += Duration.ofSeconds(11).toMillis();
        assertEquals(List.of("关键词"), hints.baidu("新的窗口"));
        assertEquals(61, hints.calls);
    }

    /**
     * 测试时只覆盖时间与网络读取，其余解析、缓存和配额均使用生产逻辑。
     *
     * <p>创建日期 2026-12-20。
     *
     * @author AlexB
     * @since 1.0.0
     */
    private static final class Fixture extends SearchSuggestions {
        /** 可直接推进的模拟时间。 */
        private long time = Instant.parse("2026-12-20T08:00:00Z").toEpochMilli();

        /** 模拟的上游正文，空值表示来源不可用。 */
        private String payload = "[\"中国\",[\"中国地图\"]]";

        /** 外部读取调用次数。 */
        private int calls;

        /** 接口用例无需首页配置，也不启动服务器。 */
        private Fixture() {
            super(null, new ObjectMapper());
        }

        /**
         * 用例手动推进时间，避免依赖睡眠。
         *
         * @return 测试使用的毫秒时刻
         */
        @Override
        long now() {
            return time;
        }

        /**
         * 使用固定样本代替网络请求。
         *
         * @param address 业务逻辑选择的上游地址
         * @return 本次请求的测试样本
         * @throws IOException 模拟来源不可用时
         */
        @Override
        String load(String address) throws IOException {
            calls++;
            if (payload == null) {
                throw new IOException("测试数据源不可用");
            }
            return payload;
        }
    }
}
