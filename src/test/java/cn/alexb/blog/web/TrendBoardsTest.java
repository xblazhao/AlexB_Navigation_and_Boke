package cn.alexb.blog.web;

import static org.junit.jupiter.api.Assertions.*;

import cn.alexb.blog.manager.BoardCache;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.SocketTimeoutException;
import java.nio.charset.Charset;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * 通过可控的上游响应和时钟验证热榜，不访问外部站点，也不依赖本机业务数据。
 *
 * <p>上游结果和当前时间由用例控制。新增榜单可沿用响应替身触发解析失败、缓存复用与恢复。
 *
 * <p>创建日期 2026-12-16。
 *
 * @author AlexB
 * @since 1.0.0
 */
class TrendBoardsTest {
    /** 用于验证缓存版本与热度的单条公开榜单响应。 */
    private static final String WEIBO =
            """
            {"type":"weibo","update_time":"2026-12-15T12:00:00Z","list":[
                {"title":"词条","url":"https://s.weibo.com/weibo?q=sample","hot_value":"4321"}]}
            """;

    /** 隔离 Redis，允许两个实例在同一单元测试里共享快照。 */
    private final BoardCache cache = org.mockito.Mockito.mock(BoardCache.class);

    /** 每条测试拥有独立的缓存和网络替身。 */
    private final Fixture boards = new Fixture(cache);

    /** 由 JUnit 为每个热榜用例创建独立实例。 */
    TrendBoardsTest() {}

    /** 确保工作线程在用例完成后退出。 */
    @AfterEach
    void close() {
        boards.close();
    }

    /**
     * 未登记的平台不会发出请求，同时到达的有效查询共享缓存结果。
     *
     * @throws Exception 异步榜单请求未能按时完成时
     */
    @Test
    void unknownPlatformsAreRejectedAndIdenticalRequestsShareOneFetch() throws Exception {
        assertEquals("未检测", boards.status());
        assertEquals(404, boards.board("other").get().getStatusCode().value());
        assertEquals(0, boards.calls);
        var first = boards.board("weibo");
        assertSame(first, boards.board("weibo"));
        var response = first.get(3, TimeUnit.SECONDS);
        assertEquals(200, response.getStatusCode().value());
        var body = (Map<?, ?>)response.getBody();
        assertEquals(false, body.get("stale"));
        assertEquals(Instant.parse("2026-12-15T12:00:00Z").toEpochMilli(), body.get("updatedAt"));
        assertEquals(1, boards.calls);
        assertTrue(boards.status().contains("最近成功 1"));
        boards.time += Duration.ofMinutes(4).toMillis();
        assertSame(first, boards.board("weibo"));
        assertEquals(1, boards.calls);
    }

    /**
     * 第二台服务器读取共享快照时沿用首台的过期时间，损坏的快照回退到上游。
     *
     * @throws Exception 等待异步请求失败时
     */
    @Test
    void sharesOnlyValidBoardSnapshots() throws Exception {
        boards.board("weibo").get(3, TimeUnit.SECONDS);
        var saved = org.mockito.ArgumentCaptor.forClass(String.class);
        org.mockito.Mockito.verify(cache).put(org.mockito.Mockito.eq("weibo"), saved.capture(),
                org.mockito.Mockito.eq(Duration.ofMinutes(5)));
        org.mockito.Mockito.when(cache.get("weibo")).thenReturn(saved.getValue(), "null");
        var second = new Fixture(cache);
        try {
            second.time += Duration.ofMinutes(4).toMillis();
            assertEquals(200, second.board("weibo").get(3, TimeUnit.SECONDS).getStatusCode().value());
            assertEquals(0, second.calls);
            second.time += Duration.ofMinutes(2).toMillis();
            second.board("weibo").get(3, TimeUnit.SECONDS);
            assertEquals(1, second.calls);
        } finally {
            second.close();
        }
    }

    /**
     * 对失败请求设置短暂退避并保留原时间，超过保留期不得将旧榜冒充实时榜。
     *
     * @throws Exception 异步请求失败时
     */
    @Test
    void retainsLastSuccessOnlyUntilItsExpiry() throws Exception {
        boards.board("weibo").get(3, TimeUnit.SECONDS);
        boards.time += Duration.ofMinutes(6).toMillis();
        boards.payload = null;
        var failed = boards.board("weibo");
        var stale = (Map<?, ?>)failed.get(3, TimeUnit.SECONDS).getBody();
        assertEquals(true, stale.get("stale"));
        assertEquals(1, ((List<?>) stale.get("items")).size());
        assertEquals(Instant.parse("2026-12-15T12:00:00Z").toEpochMilli(), stale.get("updatedAt"));
        assertSame(failed, boards.board("weibo"));
        assertEquals(2, boards.calls);
        assertTrue(boards.status().contains("缓存回退 1"));
        boards.time += Duration.ofDays(1).toMillis();
        var unavailable = boards.board("weibo").get(3, TimeUnit.SECONDS);
        assertEquals(503, unavailable.getStatusCode().value());
        assertTrue(boards.status().contains("暂不可用 1"));
        assertTrue(((Map<?, ?>)unavailable.getBody()).containsKey("error"));
        assertEquals("60", unavailable.getHeaders().getFirst("Retry-After"));
    }

    /**
     * 唯一来源超时可重试一次，平台直连结构失效时按相同平台选择聚合源。
     *
     * @throws Exception 调用异步测试替身失败时
     */
    @Test
    void retriesTimeoutAndFallsBackToSamePlatform() throws Exception {
        boards.timeoutOnce = true;
        assertEquals(200, boards.board("weibo").get(3, TimeUnit.SECONDS).getStatusCode().value());
        assertEquals(2, boards.calls);
        boards.payload =
                """
                {"type":"baidu","list":[{"title":"热搜","url":"https://www.baidu.com/s?wd=example"}]}
                """;
        assertEquals(200, boards.board("baidu").get(3, TimeUnit.SECONDS).getStatusCode().value());
        assertEquals(4, boards.calls);
        assertEquals(503, boards.board("douyin").get(3, TimeUnit.SECONDS).getStatusCode().value());
    }

    /**
     * 解析长整型问题编号与含符号的搜索词，防止丢失精度或误拼查询参数。
     *
     * @throws IOException 解析示例 JSON 失败时
     */
    @Test
    void preservesArticleIdsAndEncodesSearchTerms() throws IOException {
        var zhihu =
                boards.parse(
                                "zhihu",
                                """
                                {"data":[{"target":{"id":2116436456860395057,"title":"一个问题","type":"question"},
                                    "detail_text":"32 万热度"}]}
                                """,
                                false)
                        .items()
                        .getFirst();
        assertEquals("https://www.zhihu.com/question/2116436456860395057", zhihu.url());
        assertEquals("32 万", zhihu.heat());
        var bili =
                boards.parse(
                                "bilibili",
                                """
                                {"data":{"trending":{"list":[{"keyword":"A & B","heat_score":10788}]}}}
                                """,
                                false)
                        .items()
                        .getFirst();
        assertEquals("https://search.bilibili.com/all?keyword=A+%26+B", bili.url());
        assertEquals("10788", bili.heat());
    }

    /**
     * 以 GBK 中文样例检查中关村在线的标题、协议补全和两个相邻榜单的取舍。
     *
     * @throws IOException 解析示例 HTML 失败时
     */
    @Test
    void readsZolGbkTitlesAndOnlyTheFortyEightHourChart() throws IOException {
        var entry = """
                <div id="list-v-1"><li class="news-moudle_item"><p class="con">
                <a href="//news.zol.com.cn/123/456.html" title="电脑新机发布">电脑新机…</a></p></li></div>
                """;
        var week = entry.replace("list-v-1", "list-v-2").replace("456.html", "789.html");
        var bytes = (entry + week).getBytes(Charset.forName("GBK"));
        var html = TrendBoards.decode("https://news.zol.com.cn/", bytes);
        var items = boards.parse("zol", html, false).items();
        assertEquals(1, items.size());
        assertEquals("电脑新机发布", items.getFirst().title());
        assertEquals("https://news.zol.com.cn/123/456.html", items.getFirst().url());
    }

    /**
     * 网页条目保留标题、链接及先后顺序，重复项、缺失标题和非本平台链接不展示。
     *
     * @throws IOException 解析示例 HTML 失败时
     */
    @Test
    void extractsOnlyPlatformLinksAndKeepsRanking() throws IOException {
        var html =
                """
                <div class="list-item-wrap"><div class="t-info">
                <a href="/123.html"><span class="t-title">第一条</span></a><span class="t-replies">18回复</span>
                </div></div>
                """;
        var more = html.replace("/123.html", "/456.html").replace("第一条", "第二条");
        var items =
                boards.parse(
                                "hupu",
                                html
                                        + html
                                        + html.replace("/123.html", "https://example.org/post")
                                        + more,
                                false)
                        .items();
        assertEquals(2, items.size());
        assertEquals("https://bbs.hupu.com/123.html", items.getFirst().url());
        assertEquals("18回复", items.getFirst().heat());
        assertEquals("第二条", items.getLast().title());
        assertThrows(
                IOException.class,
                () -> boards.parse("weibo", WEIBO.replace("s.weibo.com", "example.org"), true));
        assertThrows(
                IOException.class, () -> boards.parse("weibo", WEIBO.replace("词条", " "), true));
        assertThrows(
                IOException.class,
                () -> boards.parse("weibo", WEIBO.replace("2026-12", "2026-10"), true));
        assertThrows(IOException.class, () -> boards.parse("zhihu", "{}", false));
    }

    /**
     * 测试时仅覆盖时间与网络读入，其余解析、缓存、并发和响应均使用生产逻辑。
     *
     * <p>创建日期 2026-12-16。
     *
     * @author AlexB
     * @since 1.0.0
     */
    private static final class Fixture extends TrendBoards {
        /** 可直接推进的模拟时间。 */
        private long time = Instant.parse("2026-12-15T12:01:00Z").toEpochMilli();

        /** 模拟响应，空值表示来源不可用。 */
        private String payload = WEIBO;

        /** 外部读取调用次数。 */
        private int calls;

        /** 仅下一次请求模拟超时。 */
        private boolean timeoutOnce;

        /**
         * 使用可控的共享缓存和本地上游样本。
         *
         * @param cache 测试范围内的缓存替身
         */
        private Fixture(BoardCache cache) {
            super(null, new ObjectMapper(), cache);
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
         * @param address 实际业务逻辑选择的上游地址
         * @return 本次请求的测试样本
         * @throws IOException 模拟超时或来源不可用时
         */
        @Override
        String load(String address) throws IOException {
            calls++;
            if (timeoutOnce) {
                timeoutOnce = false;
                throw new SocketTimeoutException();
            }
            if (payload == null) {
                throw new IOException("测试数据源不可用");
            }
            return payload;
        }
    }
}
