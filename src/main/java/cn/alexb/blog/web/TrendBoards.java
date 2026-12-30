package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.map;

import cn.alexb.blog.manager.BoardCache;
import cn.alexb.blog.view.Pages;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.annotation.PreDestroy;
import jakarta.servlet.http.HttpServletRequest;

import org.jsoup.Jsoup;
import org.jsoup.nodes.Element;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * 聚合公开热榜。先渲染摸鱼区，再由浏览器分别请求各榜，单个来源异常不阻塞其他平台。
 *
 * <p>每个平台的上游配置、缓存和解析都在服务端管理，{@code moyu.js} 请求本站接口。增加榜单时用固定样本验证成功、短时失败与旧缓存。
 *
 * <p>创建日期 2026-12-16。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
public class TrendBoards {
    /** 单榜最多展示三十条，不改变来源中的先后次序。 */
    private static final int LIMIT = 30;

    /** 正常响应在服务器上共享五分钟，跨用户复用。 */
    private static final long FRESH = Duration.ofMinutes(5).toMillis();

    /** 失败后至少等待一分钟才重新联系该平台。 */
    private static final long RETRY = Duration.ofMinutes(1).toMillis();

    /** 失败时至多使用一天内成功获取的榜单。 */
    private static final long MAX_AGE = Duration.ofDays(1).toMillis();

    /** 固定来源的最大响应字节数，防止异常页面占用过多堆空间。 */
    private static final int MAX_BYTES = 1024 * 1024;

    /** 避免格式异常的单条上游响应占据整个页面。 */
    private static final int MAX_TITLE = 500;

    /** 兼容带编码关键词的搜索链接。 */
    private static final int MAX_URL = 4096;

    /** 建立外部连接的最长等待时间，单位为毫秒。 */
    private static final int CONNECT_MILLIS = 2500;

    /** 单次读取的最长等待时间，单位为毫秒。 */
    private static final int READ_MILLIS = 3500;

    /** 限制同时访问外部平台的任务数。 */
    private static final int PARALLELISM = 8;

    /** 公开聚合接口。仅允许拼入站点内部已登记的类型。 */
    private static final String AGGREGATE = "https://uapis.cn/api/v1/misc/hotboard?type=";

    /** 中关村新闻中心的原始网页与其余 UTF-8 数据源编码不同。 */
    private static final String ZOL_NEWS = "https://news.zol.com.cn/";

    /** 平台标识、显示名称、查看原榜的地址与分类，顺序与页面初始布局一致。 */
    private static final List<Platform> PLATFORMS =
            List.of(
                    new Platform("weibo", "微博", "https://s.weibo.com/top/summary", "综合"),
                    new Platform("baidu", "百度", "https://top.baidu.com/board?tab=realtime", "综合"),
                    new Platform("zhihu", "知乎", "https://www.zhihu.com/hot", "综合"),
                    new Platform("bilibili", "哔哩哔哩", "https://search.bilibili.com/", "视频"),
                    new Platform("douyin", "抖音", "https://www.douyin.com/hot", "视频"),
                    new Platform("toutiao", "今日头条", "https://www.toutiao.com/", "资讯"),
                    new Platform("douban", "豆瓣", "https://www.douban.com/group/explore", "社区"),
                    new Platform("hupu", "虎扑", "https://bbs.hupu.com/all-gambia", "社区"),
                    new Platform("thepaper", "澎湃新闻", "https://www.thepaper.cn/", "资讯"),
                    new Platform("ithome", "IT之家", "https://www.ithome.com/#rank", "科技"),
                    new Platform("csdn", "CSDN", "https://blog.csdn.net/rank/list", "科技"),
                    new Platform("juejin", "稀土掘金", "https://juejin.cn/hot/articles", "科技"),
                    new Platform("ifanr", "爱范儿", "https://www.ifanr.com/", "科技"),
                    new Platform("zol", "中关村在线", ZOL_NEWS + "#list-v-1", "科技"),
                    new Platform("huxiu", "虎嗅", "https://www.huxiu.com/", "资讯"),
                    new Platform("smzdm", "什么值得买", "https://www.smzdm.com/top/", "社区"));

    /** 平台直接提供的热榜，HTML 与 JSON 分别处理。其他平台使用公开聚合数据。 */
    private static final Map<String, String> DIRECT =
            Map.of(
                    "baidu", "https://top.baidu.com/api/board?platform=pc&tab=realtime",
                    "zhihu", "https://api.zhihu.com/topstory/hot-list",
                    "bilibili", "https://api.bilibili.com/x/web-interface/search/square?limit=20",
                    "toutiao", "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc",
                    "thepaper", "https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar",
                    "juejin",
                            "https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot",
                    "hupu", "https://bbs.hupu.com/all-gambia",
                    "douban", "https://www.douban.com/group/explore",
                    "ithome", "https://www.ithome.com/",
                    "zol", ZOL_NEWS);

    /** 前台页面渲染服务。 */
    private final Pages pages;

    /** 不含用户数据的跨实例快照。 */
    private final BoardCache shared;

    /** 只提取榜单中的公开标题、链接和热度。 */
    private final ObjectMapper json;

    /** 每个登记平台最多占用一个缓存位置。 */
    private final Map<String, Slot> slots = new ConcurrentHashMap<>();

    /** 每个榜单只排一个请求，异步等待避免长期占用页面请求线程。 */
    private final ExecutorService workers =
            new ThreadPoolExecutor(
                    PARALLELISM,
                    PARALLELISM,
                    0L,
                    TimeUnit.MILLISECONDS,
                    new ArrayBlockingQueue<>(PLATFORMS.size()),
                    Thread.ofVirtual().name("trend-board-", 0).factory());

    /**
     * 创建按需加载的榜单服务，启动时不访问外部站点。
     *
     * @param pages 站点统一页面服务
     * @param shared 可选的公共榜单缓存
     * @param json 解析公开响应的 JSON 映射器
     */
    TrendBoards(Pages pages, ObjectMapper json, BoardCache shared) {
        this.shared = shared;
        this.pages = pages;
        this.json = json;
    }

    /**
     * 汇总摸鱼榜单已经完成的请求，用于管理员查看最近的读取结果。
     *
     * @return 已成功、缓存回退、失败、等待和未检测平台的数量说明
     */
    public String status() {
        int ready = 0, fallback = 0, failed = 0, pending = 0;
        for (var slot : slots.values()) {
            CompletableFuture<ResponseEntity<?>> task;
            synchronized (slot) {
                task = slot.pending;
            }
            if (task == null) {
                continue;
            }
            if (!task.isDone()) {
                pending++;
                continue;
            }
            if (task.isCompletedExceptionally()) {
                failed++;
                continue;
            }
            var response = task.getNow(null);
            if (response == null || !response.getStatusCode().is2xxSuccessful()) {
                failed++;
            } else if (response.getBody() instanceof Map<?, ?> body
                    && Boolean.TRUE.equals(body.get("stale"))) {
                fallback++;
            } else {
                ready++;
            }
        }
        int unknown = PLATFORMS.size() - ready - fallback - failed - pending;
        if (unknown == PLATFORMS.size()) {
            return "未检测";
        }
        return "最近成功 " + ready + " · 缓存回退 " + fallback + " · 暂不可用 " + failed
                + " · 读取中 " + pending + " · 未检测 " + unknown;
    }

    /** 应用停止时终止等待中的外部请求。 */
    @PreDestroy
    void close() {
        workers.shutdownNow();
    }

    /**
     * 展示公开的摸鱼页，首页和其他阅读页不请求榜单数据。
     *
     * @param request 当前页面请求
     * @return 带平台列表的站点页面
     */
    @GetMapping("/moyu/")
    ResponseEntity<String> home(HttpServletRequest request) {
        return pages.page(request, "blog-moyu", map("title", "摸鱼", "platforms", PLATFORMS));
    }

    /**
     * 合并同一平台同时到达的请求。其他平台即使正在等待，也能直接返回自己的可用缓存。
     *
     * @param id 平台固定标识
     * @return 榜单数据，未登记的平台返回 404，无可用数据时返回 503
     */
    @GetMapping("/moyu/boards/{id}/")
    CompletableFuture<ResponseEntity<?>> board(@PathVariable String id) {
        var platform =
                PLATFORMS.stream().filter(item -> item.id().equals(id)).findFirst().orElse(null);
        if (platform == null) {
            return CompletableFuture.completedFuture(ResponseEntity.notFound().build());
        }
        Slot slot = slots.computeIfAbsent(id, ignored -> new Slot());
        synchronized (slot) {
            if (slot.pending == null || (slot.pending.isDone() && now() >= slot.next)) {
                slot.pending =
                        CompletableFuture.supplyAsync(() -> refresh(platform, slot), workers);
            }
            return slot.pending;
        }
    }

    /**
     * 根据上游结果设定下次允许请求的时刻，失败时沿用上一次成功时间。
     *
     * @param platform 需要加载的已登记平台
     * @param slot 当前平台独占的缓存位置
     * @return 正常榜单、标明过期的上次结果，或暂不可用提示
     */
    private ResponseEntity<?> refresh(Platform platform, Slot slot) {
        boolean stale = false;
        try {
            String cached = shared.get(platform.id());
            if (cached != null) {
                try {
                    var snapshot = json.readValue(cached, Snapshot.class);
                    var data = snapshot == null ? null : snapshot.board();
                    if (data != null && snapshot.expires() > now() && data.items() != null
                            && !data.items().isEmpty() && data.items().size() <= LIMIT
                            && data.items().stream().allMatch(item -> item != null && item.title() != null
                                    && item.url() != null && usable(platform.id(), item))) {
                        slot.last = data;
                        slot.next = Math.min(snapshot.expires(), now() + FRESH);
                    }
                } catch (IOException malformed) {
                    // 老版本或损坏的缓存按未命中处理。
                }
            }
            if (slot.last == null || now() >= slot.next) {
                slot.last = fetch(platform);
                slot.next = now() + FRESH;
                shared.put(platform.id(), json.writeValueAsString(new Snapshot(slot.last, slot.next)),
                        Duration.ofMillis(FRESH));
            }
        } catch (IOException ex) {
            slot.next = now() + RETRY;
            if (slot.last == null || now() - slot.last.updatedAt() > MAX_AGE) {
                slot.last = null;
                return ResponseEntity.status(503)
                        .header(
                                "Retry-After",
                                Long.toString(
                                        Math.max(
                                                0,
                                                TimeUnit.MILLISECONDS.toSeconds(
                                                        slot.next - now()))))
                        .cacheControl(CacheControl.noStore())
                        .body(map("error", "暂时无法获取" + platform.name() + "榜单，请稍后再试。"));
            }
            stale = true;
        }
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(
                        map(
                                "items",
                                slot.last.items(),
                                "updatedAt",
                                slot.last.updatedAt(),
                                "stale",
                                stale));
    }

    /**
     * 读取当前时刻，便于在离线测试中验证缓存过期和重试间隔。
     *
     * @return 自纪元开始的毫秒数
     */
    long now() {
        return System.currentTimeMillis();
    }

    /**
     * 先使用平台的公开榜单，缺失或格式异常时尝试聚合源。不发送读者的身份信息。
     *
     * @param platform 已登记的平台元数据
     * @return 保留原榜顺序的快照
     * @throws IOException 所有来源均不可用时
     */
    private Board fetch(Platform platform) throws IOException {
        String id = platform.id();
        if (DIRECT.containsKey(id)) {
            try {
                return parse(id, load(DIRECT.get(id)), false);
            } catch (IOException failure) {
                // 聚合接口没有中关村在线，直连失败后由外层决定是否显示上次成功的缓存。
                if (id.equals("zol")) {
                    throw failure;
                }
                // 未得到有效条目也应尝试备用源，不能以空榜覆盖最后一次成功的结果。
            }
        }
        String type = id.equals("douban") ? "douban-group" : id;
        String body;
        try {
            body = load(AGGREGATE + type);
        } catch (SocketTimeoutException timeout) {
            // 已尝试平台直连时不再重复等待。只对唯一来源的临时超时补发一次，不重试限流响应。
            if (DIRECT.containsKey(id)) {
                throw timeout;
            }
            body = load(AGGREGATE + type);
        }
        return parse(id, body, true);
    }

    /**
     * 获取固定来源的响应，限制连接、读取时长以及正文大小。
     *
     * @param address 程序登记的 HTTPS 接口地址
     * @return 未解析的 JSON 或 HTML 正文
     * @throws IOException 源站超时、格式不符或体积超限时
     */
    String load(String address) throws IOException {
        var connection = (HttpURLConnection)URI.create(address).toURL().openConnection();
        connection.setRequestProperty("User-Agent", "AlexB-Blog");
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(CONNECT_MILLIS);
        connection.setReadTimeout(READ_MILLIS);
        try {
            if (connection.getResponseCode() != 200
                    || connection.getContentLengthLong() > MAX_BYTES) {
                throw new IOException("热榜来源不可用");
            }
            try (var input = connection.getInputStream()) {
                byte[] bytes = input.readNBytes(MAX_BYTES + 1);
                if (bytes.length > MAX_BYTES) {
                    throw new IOException("热榜内容超出大小限制");
                }
                return decode(address, bytes);
            }
        } finally {
            connection.disconnect();
        }
    }

    /**
     * 按已知源站的字符集解码，避免新闻中心中的中文标题出现乱码。
     *
     * @param address 程序指定的上游地址
     * @param bytes 上游原始响应体
     * @return 使用该站点字符集解码后的文本
     */
    static String decode(String address, byte[] bytes) {
        return new String(bytes, ZOL_NEWS.equals(address) ? Charset.forName("GBK") : StandardCharsets.UTF_8);
    }

    /**
     * 统一不同平台的榜单格式。解析失败时交给上层选择其他来源或缓存。
     *
     * @param id 榜单标识
     * @param body 按源站字符集解码后的正文
     * @param aggregate 是否使用 UAPI 聚合格式
     * @return 本次得到的公开条目及更新时间
     * @throws IOException 无可用条目，或响应不是预期格式时
     */
    Board parse(String id, String body, boolean aggregate) throws IOException {
        List<Item> result = new ArrayList<>();
        long updated = now();
        if (aggregate) {
            var root = json.readTree(body);
            String expected = id.equals("douban") ? "douban-group" : id;
            if (!expected.equals(root.path("type").asText())) {
                throw new IOException("榜单与平台不匹配");
            }
            var rows = root.path("list");
            for (var row : rows) {
                var heat = row.path("hot_value").asText("");
                if ("收藏:0 评论:0".equals(heat)) {
                    heat = "";
                }
                if (heat.isBlank()) {
                    var hint = row.at("/extra/info/0").asText("");
                    if (hint.startsWith("热度:")) {
                        heat = hint.substring("热度:".length()).strip();
                    }
                }
                result.add(
                        new Item(row.path("title").asText(""), row.path("url").asText(""), heat));
            }
            if (root.hasNonNull("update_time")) {
                try {
                    updated =
                            Math.min(
                                    updated,
                                    Instant.parse(root.path("update_time").asText())
                                            .toEpochMilli());
                } catch (DateTimeParseException | ArithmeticException ex) {
                    throw new IOException("无效的榜单时间", ex);
                }
            }
        } else if (List.of("hupu", "douban", "ithome", "zol").contains(id)) {
            extractPage(id, body, result);
        } else {
            extractFeed(id, json.readTree(body), result);
        }
        var seen = new HashSet<String>();
        var items =
                result.stream()
                        .filter(row -> usable(id, row))
                        .filter(row -> seen.add(row.url()))
                        .limit(LIMIT)
                        .toList();
        if (items.isEmpty() || now() - updated > MAX_AGE) {
            throw new IOException("未获得有效榜单");
        }
        return new Board(items, updated);
    }

    /**
     * 从无须身份信息的 HTML 页面读取热帖、讨论精选和日榜，跳过非榜单内容。
     *
     * @param id 平台标识
     * @param body 页面原文
     * @param result 依次加入提取后的公开条目
     */
    private static void extractPage(String id, String body, List<Item> result) {
        var origin = DIRECT.get(id);
        var doc = Jsoup.parse(body, origin);
        switch (id) {
            case "hupu" -> {
                for (var row : doc.select(".list-item-wrap .t-info")) {
                    addLink(
                            result,
                            row.selectFirst("a[href]:has(.t-title)"),
                            row.select(".t-replies").text());
                }
            }
            case "douban" -> {
                for (var row : doc.select(".topics .channel-item")) {
                    addLink(result, row.selectFirst("h3 a[href]"), row.select(".likes").text());
                }
            }
            case "ithome" -> {
                for (var anchor : doc.select("#rank ul.order#d-1 a[href]")) {
                    addLink(result, anchor, "");
                }
            }
            case "zol" -> {
                // 仅取 48 小时最热，排除同一页面相邻的 7 日榜。
                for (var anchor : doc.select("#list-v-1 .news-moudle_item p.con a[title][href]")) {
                    result.add(new Item(anchor.attr("title").strip(), anchor.absUrl("href"), ""));
                }
            }
            default -> throw new IllegalArgumentException("未知网页榜单");
        }
    }

    /**
     * 保留网页上的文本标题，并相对于来源补全站内链接。
     *
     * @param items 待追加的结果
     * @param anchor 网页锚点，广告或缺失条目允许为空
     * @param heat 站点原有的互动量文字
     */
    private static void addLink(List<Item> items, Element anchor, String heat) {
        if (anchor != null) {
            items.add(new Item(anchor.text(), anchor.absUrl("href"), heat));
        }
    }

    /**
     * 将平台自有 JSON 结构转为跳转条目，长编号从文本或原始数字节点读取。
     *
     * @param id 榜单标识
     * @param root 整份公开响应
     * @param result 接收展示字段的结果列表
     */
    private static void extractFeed(String id, JsonNode root, List<Item> result) {
        var rows =
                switch (id) {
                    case "baidu" -> root.at("/data/cards/0/content");
                    case "bilibili" -> root.at("/data/trending/list");
                    case "thepaper" -> root.at("/data/hotNews");
                    default -> root.path("data");
                };
        for (var row : rows) {
            switch (id) {
                case "baidu" -> {
                    if (!row.path("isTop").asBoolean(false)) {
                        result.add(
                                new Item(
                                        row.path("word").asText(""),
                                        row.path("url").asText(""),
                                        row.path("hotScore").asText("")));
                    }
                }
                case "zhihu" -> {
                    var target = row.path("target");
                    if (target.path("type").asText().equals("question")
                            && target.path("id").asText().matches("[0-9]+")) {
                        result.add(
                                new Item(
                                        target.path("title").asText(""),
                                        "https://www.zhihu.com/question/"
                                                + target.path("id").asText(),
                                        row.path("detail_text").asText("").replace("热度", "")));
                    }
                }
                case "bilibili" -> {
                    String term = row.path("keyword").asText("");
                    if (!term.isBlank()) {
                        result.add(
                                new Item(
                                        term,
                                        "https://search.bilibili.com/all?keyword="
                                                + URLEncoder.encode(term, StandardCharsets.UTF_8),
                                        row.path("heat_score").asText("")));
                    }
                }
                case "toutiao" -> {
                    // 头条正文或话题标识在路径里，去掉面向站内埋点的查询参数。
                    String url = row.path("Url").asText("").split("\\?", 2)[0];
                    result.add(
                            new Item(
                                    row.path("Title").asText(""),
                                    url,
                                    row.path("HotValue").asText("")));
                }
                case "thepaper" -> {
                    String content = row.path("contId").asText("");
                    if (content.matches("[0-9]+")) {
                        result.add(
                                new Item(
                                        row.path("name").asText(""),
                                        "https://www.thepaper.cn/newsDetail_forward_" + content,
                                        ""));
                    }
                }
                case "juejin" -> {
                    String content = row.at("/content/content_id").asText("");
                    if (content.matches("[0-9]+")) {
                        result.add(
                                new Item(
                                        row.at("/content/title").asText(""),
                                        "https://juejin.cn/post/" + content,
                                        row.at("/content_counter/hot_rank").asText("")));
                    }
                }
                default -> throw new IllegalArgumentException("未知热榜来源");
            }
        }
    }

    /**
     * 每个榜单仅接受本平台的 HTTPS 链接。榜单内容按纯文本传递，不返回上游的 HTML。
     *
     * @param id 当前榜单标识
     * @param item 解析后的候选条目
     * @return 标题存在且跳转地址属于对应平台时为真
     */
    private static boolean usable(String id, Item item) {
        if (item.title().isBlank() || item.title().length() > MAX_TITLE || item.url().length() > MAX_URL) {
            return false;
        }
        try {
            var url = URI.create(item.url());
            if (!"https".equalsIgnoreCase(url.getScheme())
                    || url.getHost() == null
                    || url.getUserInfo() != null
                    || (url.getPort() != -1 && url.getPort() != 443)) {
                return false;
            }
            String host = url.getHost().toLowerCase(Locale.ROOT);
            return switch (id) {
                case "weibo" -> host.equals("s.weibo.com");
                case "baidu" -> host.equals("www.baidu.com");
                case "zhihu" -> host.equals("www.zhihu.com");
                case "bilibili" ->
                        host.equals("www.bilibili.com") || host.equals("search.bilibili.com");
                case "douyin" -> host.equals("www.douyin.com");
                case "toutiao" -> host.equals("www.toutiao.com");
                case "thepaper" -> host.equals("www.thepaper.cn");
                case "douban" -> host.equals("www.douban.com");
                case "hupu" -> host.equals("bbs.hupu.com");
                case "ithome" -> host.equals("www.ithome.com");
                case "zol" -> host.equals("news.zol.com.cn");
                case "juejin" -> host.equals("juejin.cn");
                case "ifanr" -> host.equals("www.ifanr.com");
                case "smzdm" ->
                        Set.of("www.smzdm.com", "post.smzdm.com", "zhiyou.smzdm.com")
                                .contains(host);
                case "huxiu" -> host.equals("www.huxiu.com");
                case "csdn" -> host.equals("blog.csdn.net");
                default -> false;
            };
        } catch (IllegalArgumentException ignored) {
            return false;
        }
    }

    /**
     * 页面渲染所需的平台元数据。
     *
     * <p>创建日期 2026-12-16。
     *
     * @param id 请求使用的平台键
     * @param name 显示名称
     * @param url 打开原站的地址
     * @param category 页面分类
     * @author AlexB
     * @since 1.0.0
     */
    private record Platform(String id, String name, String url, String category) {}

    /**
     * 单条榜单内容。
     *
     * <p>创建日期 2026-12-16。
     *
     * @param title 原始标题或搜索关键词
     * @param url 原文或平台热搜链接
     * @param heat 平台公开的热度，未提供时为空字符串
     * @author AlexB
     * @since 1.0.0
     */
    record Item(String title, String url, String heat) {}

    /**
     * 上次成功读取的有序榜单。
     *
     * <p>创建日期 2026-12-16。
     *
     * @param items 去重且经过地址校验的条目
     * @param updatedAt 上游更新时间或直接获取时间，单位为毫秒
     * @author AlexB
     * @since 1.0.0
     */
    record Board(List<Item> items, long updatedAt) {}

    /**
     * 共享缓存保留第一次获取时的过期时间，跨实例读取不能延长新鲜期。
     *
     * <p>创建日期 2026-12-30。
     *
     * @param board 已校验的榜单
     * @param expires 快照过期时刻，单位为毫秒
     * @author Codex
     */
    private record Snapshot(Board board, long expires) {}

    /**
     * 按平台独立保存请求和最后成功的内容。只有上一次请求结束后才能替换任务。
     *
     * <p>创建日期 2026-12-16。
     *
     * @author AlexB
     * @since 1.0.0
     */
    private static final class Slot {
        /** 最近成功解析的一份快照。 */
        private Board last;

        /** 下次可发起上游请求的毫秒时间。 */
        private long next;

        /** 并发读者共享的本次或刚完成的请求。 */
        private CompletableFuture<ResponseEntity<?>> pending;

        /** 新平台首次被访问时尚无缓存。 */
        private Slot() {}
    }
}
