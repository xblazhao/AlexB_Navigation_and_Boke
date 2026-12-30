package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.map;

import cn.alexb.blog.service.HomeTools;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 为首页搜索框提供百度联想词。服务端读取公开建议接口，只向浏览器返回纯文本列表。
 *
 * <p>与 {@code portal.js} 的输入联想配套。调整返回结构时，同步检查清空、慢响应与键盘选择，以及使用离线样本的接口测试。
 *
 * <p>创建日期 2026-12-20。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
class SearchSuggestions {
    /** 固定的百度公开联想接口，只在其后追加编码后的关键词。 */
    private static final String SUGGEST =
            "https://suggestion.baidu.com/su?action=opensearch&ie=utf-8&wd=";

    /** 单个联想词保留的最大 Unicode 字符数。 */
    private static final int MAX_TEXT = 100;

    /** 一次返回给候选栏的联想词数量上限。 */
    private static final int LIMIT = 10;

    /** 上游响应的字节上限，异常页面不进入解析。 */
    private static final int MAX_BYTES = 64 * 1024;

    /** 内存中最多保存的关键词数量，超出后整体清空。 */
    private static final int MAX_ENTRIES = 500;

    /** 成功结果在服务端共享复用的时长，单位为毫秒。 */
    private static final long FRESH = Duration.ofMinutes(10).toMillis();

    /** 上游没有结果或暂时不可用时的短暂等待，单位为毫秒。 */
    private static final long RETRY = Duration.ofSeconds(30).toMillis();

    /** 统计上游请求的时间窗口长度，单位为毫秒。 */
    private static final long WINDOW = Duration.ofSeconds(10).toMillis();

    /** 每个时间窗口内允许访问上游的次数，避免公开入口反复消耗联想来源。 */
    private static final int WINDOW_LIMIT = 60;

    /** 判断站长是否启用了百度搜索。 */
    private final HomeTools homeTools;

    /** 解析联想接口返回的 JSON 数组。 */
    private final ObjectMapper json;

    /** 按关键词共享的联想词及其过期时刻。 */
    private final Map<String, Entry> cache = new ConcurrentHashMap<>();

    /** 当前统计窗口内已经访问上游的次数，与窗口编号一起由同步方法维护。 */
    private int visits;

    /** 当前统计窗口的起始毫秒数。 */
    private long window;

    /**
     * 绑定首页搜索配置和 JSON 解析器。
     *
     * @param homeTools 提供当前允许使用的搜索引擎
     * @param json 解析联想接口响应的 Jackson 映射器
     */
    SearchSuggestions(HomeTools homeTools, ObjectMapper json) {
        this.homeTools = homeTools;
        this.json = json;
    }

    /**
     * 按关键词返回百度联想词。未启用百度搜索、关键词无效或来源不可用时返回空列表。
     *
     * @param engine 当前选中的搜索引擎标识
     * @param q 搜索框中的关键词
     * @return 含纯文本联想词的 JSON 响应
     */
    @GetMapping("/web-search/suggest/")
    ResponseEntity<Map<String, Object>> suggest(
            @RequestParam(name = "engine", defaultValue = "") String engine,
            @RequestParam(name = "q", defaultValue = "") String q) {
        String text = q.strip();
        boolean allowed =
                HomeTools.Engine.BAIDU.key().equals(engine)
                        && !text.isEmpty()
                        && text.codePointCount(0, text.length()) <= MAX_TEXT
                        && homeTools.read().engine(engine) == HomeTools.Engine.BAIDU;
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(map("items", allowed ? baidu(text) : List.of()));
    }

    /**
     * 先读取同一关键词的缓存，过期后才访问上游，并限制单位时间内的请求次数。
     *
     * @param text 已去除首尾空白的关键词
     * @return 去重并截断后的联想词
     */
    List<String> baidu(String text) {
        var now = now();
        var cached = cache.get(text);
        if (cached != null && now < cached.expires()) {
            return cached.items();
        }
        var items = List.<String>of();
        if (reserve()) {
            try {
                var address = SUGGEST + URLEncoder.encode(text, StandardCharsets.UTF_8);
                items = parse(json.readTree(load(address)));
            } catch (IOException ignored) {
                // 来源暂时不可用时返回空列表，并在短暂缓存期内不再重复请求。
            }
        }
        if (cache.size() >= MAX_ENTRIES) {
            cache.clear();
        }
        cache.put(text, new Entry(items, now + (items.isEmpty() ? RETRY : FRESH)));
        return items;
    }

    /**
     * 在当前时间窗口内预留一次上游请求。
     *
     * @return 本窗口的请求次数尚未超过上限时为真
     */
    private synchronized boolean reserve() {
        long current = now() / WINDOW;
        if (current != window) {
            window = current;
            visits = 0;
        }
        return ++visits <= WINDOW_LIMIT;
    }

    /**
     * 只保留 OpenSearch 响应第二项中的非空文本，去重并限制长度与数量。
     *
     * @param root 联想接口返回的 JSON 数组
     * @return 按上游顺序排列的联想词
     */
    static List<String> parse(JsonNode root) {
        var items = new ArrayList<String>();
        var values = root != null && root.isArray() && root.size() > 1 ? root.get(1) : null;
        if (values != null && values.isArray()) {
            for (var value : values) {
                String text = value.isTextual() ? value.textValue().strip() : "";
                if (!text.isEmpty()
                        && text.codePointCount(0, text.length()) <= MAX_TEXT
                        && !items.contains(text)
                        && items.size() < LIMIT) {
                    items.add(text);
                }
            }
        }
        return List.copyOf(items);
    }

    /**
     * 获取联想接口的响应正文，限制连接与读取时长以及正文大小。
     *
     * @param address 程序内部拼接的百度联想地址
     * @return UTF-8 编码的 JSON 文本
     * @throws IOException 来源超时、返回非成功状态或内容超出限制时
     */
    String load(String address) throws IOException {
        var connection = (HttpURLConnection) URI.create(address).toURL().openConnection();
        connection.setConnectTimeout(2000);
        connection.setReadTimeout(3000);
        connection.setRequestProperty("User-Agent", "AlexB-Blog");
        connection.setInstanceFollowRedirects(false);
        try {
            if (connection.getResponseCode() != 200
                    || connection.getContentLengthLong() > MAX_BYTES) {
                throw new IOException("联想词来源不可用");
            }
            try (var input = connection.getInputStream()) {
                var bytes = input.readNBytes(MAX_BYTES + 1);
                if (bytes.length > MAX_BYTES) {
                    throw new IOException("联想词响应超出大小限制");
                }
                return new String(bytes, StandardCharsets.UTF_8);
            }
        } finally {
            connection.disconnect();
        }
    }

    /**
     * 提供缓存过期和请求配额共用的时钟，测试可用固定值验证。
     *
     * @return 自纪元开始的毫秒数
     */
    long now() {
        return System.currentTimeMillis();
    }

    /**
     * 一个关键词的联想词及其可复用的截止时刻。
     *
     * <p>创建日期 2026-12-20。
     *
     * @param items 去重后的纯文本联想词
     * @param expires 缓存失效的毫秒时间戳
     * @author AlexB
     * @since 1.0.0
     */
    private record Entry(List<String> items, long expires) {}
}
