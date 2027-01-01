package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.map;

import cn.alexb.blog.view.Pages;

import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.annotation.PreDestroy;
import jakarta.servlet.http.HttpServletRequest;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/**
 * 按需读取看剧AI公开日历，并为有开放许可的短片提供 GitHub 播放地址。
 *
 * <p>{@code kanju.js} 消费日历和片源接口，{@code watch-player.js} 负责播放。调整片目字段时，检查上映日期、来源跳转和备用播放地址。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
public class WatchCatalog {
    /** 来源故障只在缓存重试时记录，便于排查公开片目变更。 */
    private static final Logger LOG = LoggerFactory.getLogger(WatchCatalog.class);

    /** 本周日历的固定地址，不接受客户端提供的上游 URL。 */
    private static final String CALENDAR = "https://kanju1.com/v1/watch-calendar?";

    /** 固定到已核验的 GitHub 目录版本，避免仓库更新时自动引入未经核验的文件。 */
    private static final String OPEN_FILM_MEDIA =
            "https://raw.githubusercontent.com/andreasbotsikas/DemoVideos/bf5d196e085a245328c0e272acb936a4aa9dea35/";

    /** GitHub 汇集了来源方开放发布的 HLS 片源和播放入口。 */
    private static final String STREAM_CREDITS =
            "https://github.com/stupwark995/public-hls-m3u8-test-streams";

    /** 先从公开日历找新片，再提供本站可播放的 GitHub 短片。 */
    private static final List<Map<String, Object>> OPEN_FILMS =
            List.of(
                    openFilm(
                            "大雄兔 · Big Buck Bunny",
                            "big_buck_bunny",
                            "jpg",
                            "2008",
                            "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8"),
                    openFilm(
                            "钢铁之泪 · Tears of Steel",
                            "tears_of_steel",
                            "png",
                            "2012",
                            "https://demo.unified-streaming.com/k8s/features/stable/video/"
                                    + "tears-of-steel/tears-of-steel.ism/.m3u8"));

    /** 排列次序与页面各栏一致。 */
    private static final List<String> KINDS = List.of("series", "anime", "variety", "movie");

    /** 看剧站公开作品在播放器页面路径中使用的标识。 */
    private static final Pattern SHOW_ID = Pattern.compile("av_[A-Za-z0-9_-]{1,180}");

    /** 上游日历按北京时间分日，与部署机器时区无关。 */
    private static final ZoneId DISPLAY_ZONE = ZoneId.of("Asia/Shanghai");

    /** 站点内复用最新片目，减少短时间内的上游访问。 */
    private static final long CACHE_MILLIS = Duration.ofMinutes(15).toMillis();

    /** 上游不可用时稍后再试，避免每次进入页面都反复请求。 */
    private static final long RETRY_MILLIS = Duration.ofMinutes(1).toMillis();

    /** 超过一天的旧数据不再作为正常目录展示。 */
    private static final long MAX_AGE = Duration.ofDays(1).toMillis();

    /** 单次读取的最大数据量，单位为字节。 */
    private static final int MAX_BYTES = 2 * 1024 * 1024;

    /** 单次连接和读取超时，单位为毫秒。 */
    private static final int CONNECT_TIMEOUT = 3000;

    /** 单次读取的等待时间，单位为毫秒。 */
    private static final int READ_TIMEOUT = 6000;

    /** 页面使用精简的片名和更新信息。 */
    private static final int MAX_LABEL_LENGTH = 180;

    /** 一份周历及七天四类的展开列表。 */
    private static final int MAX_KEYS = 1 + 7 * KINDS.size();

    /** 统一布局和页面渲染。 */
    private final Pages pages;

    /** 解析日历数据。 */
    private final ObjectMapper json;

    /** 只以固定来源和通过校验的日期分类组合分配缓存。 */
    private final Map<String, Entry> requests = new ConcurrentHashMap<>();

    /** 保存最近完成的周历加载结果，管理员查看时无需请求上游。 */
    private volatile Map<String, Object> calendarStatus = map("state", "未检测", "time", null);

    /** 将外部请求与渲染线程隔离，避免单个慢来源拖慢整个站点。 */
    private final ExecutorService workers =
            new ThreadPoolExecutor(
                    4,
                    4,
                    0L,
                    TimeUnit.MILLISECONDS,
                    new ArrayBlockingQueue<>(MAX_KEYS),
                    Thread.ofVirtual().name("watch-list-", 0).factory());

    /**
     * 注入渲染和数据转换服务，应用启动时不取片目。
     *
     * @param pages 公共页面渲染服务
     * @param json 解析上游 JSON 的映射器
     */
    WatchCatalog(Pages pages, ObjectMapper json) {
        this.pages = pages;
        this.json = json;
    }

    /**
     * 读取现有追剧周历缓存的状态。
     *
     * @return 最近的结果及尝试时间，未加载时标为未检测
     */
    public Map<String, Object> status() {
        return calendarStatus;
    }

    /** 随应用停止目录请求线程。 */
    @PreDestroy
    void close() {
        workers.shutdownNow();
    }

    /**
     * 展示无需登录的公共看剧页面。用户自己的片单及访问记录在浏览器端读取。
     *
     * @param request 看剧页面请求
     * @return 看剧页的标题和简介，周历与短片由浏览器另行请求
     */
    @GetMapping("/kanju/")
    ResponseEntity<String> home(HttpServletRequest request) {
        return pages.page(
                request, "blog-kanju", map("title", "看剧", "description", "本周追剧日历、热播影视、短剧与我的片单"));
    }

    /**
     * 获取当前周各分类的每日统计和预览。
     *
     * @return 带来源日期和缓存状态的日历
     */
    @GetMapping("/kanju/calendar/")
    CompletableFuture<ResponseEntity<?>> week() {
        return cached(CALENDAR + "week=current&kind=all&limit=20");
    }

    /**
     * 由用户点击分类时再拉取该日榜单，避免一次加载整周所有分类。
     *
     * @param day 周一至周日的序号，取值为 1 到 7
     * @param kind 服务器登记的影视分类
     * @return 该分类当日前二十部作品，未登记的分类或日期返回 404
     */
    @GetMapping("/kanju/calendar/{day}/{kind}/")
    CompletableFuture<ResponseEntity<?>> more(@PathVariable int day, @PathVariable String kind) {
        if (day < 1 || day > 7 || !KINDS.contains(kind)) {
            return CompletableFuture.completedFuture(ResponseEntity.notFound().build());
        }
        return cached(
                CALENDAR
                        + "view=weekly&week=current&sort=heat&kind="
                        + kind
                        + "&weekday="
                        + day
                        + "&limit=20");
    }

    /**
     * 返回标注作者的开放短片。视频由浏览器直接从 GitHub 读取。
     *
     * @return 已核验的短片及播放地址
     */
    @GetMapping("/kanju/shorts/")
    ResponseEntity<?> shorts() {
        return ResponseEntity.ok(map("items", OPEN_FILMS));
    }

    /**
     * 生成一条开放短片，封面文件和完整影片来自同一个公开版本。
     *
     * @param title 片名，包含中文和原名
     * @param filename 媒体文件基础名
     * @param coverFormat 封面文件后缀
     * @param year 首次发行年份
     * @param manifest 从 GitHub 公开清单取得并验证可播放的 HLS 地址
     * @return 包含播放路径与作者出处的片目信息
     */
    private static Map<String, Object> openFilm(
            String title, String filename, String coverFormat, String year, String manifest) {
        String video = OPEN_FILM_MEDIA + filename + ".mp4";
        return map(
                "title",
                title,
                "url",
                video,
                "playback",
                video,
                "manifest",
                manifest,
                "cover",
                OPEN_FILM_MEDIA + filename + "." + coverFormat,
                "kind",
                "short",
                "year",
                year,
                "status",
                "GitHub 开放短片",
                "source",
                STREAM_CREDITS,
                "credits",
                "Blender Foundation · CC BY 3.0",
                "heat",
                0);
    }

    /**
     * 始终只保留一份进行中的请求，跨周时强制刷新日历。
     *
     * @param address 已由服务端选择的固定地址
     * @return 可以在同一时间窗口内共享的异步结果
     */
    private CompletableFuture<ResponseEntity<?>> cached(String address) {
        var today = displayDate();
        var monday = today.minusDays(today.getDayOfWeek().getValue() - 1L);
        var entry = requests.computeIfAbsent(address + "|" + monday, ignored -> new Entry());
        synchronized (entry) {
            if (entry.task == null || entry.task.isDone() && now() >= entry.expires) {
                entry.week = monday;
                entry.task = CompletableFuture.supplyAsync(() -> refresh(address, entry), workers);
            }
            return entry.task;
        }
    }

    /**
     * 解析成功才替换缓存。暂时的来源故障不会清空当天仍可使用的片目。
     *
     * @param address 公开日历或单日分类的固定地址
     * @param entry 当前请求专属的缓存槽
     * @return 片目和上次成功获取时间，无可用缓存时返回 503
     */
    private ResponseEntity<?> refresh(String address, Entry entry) {
        boolean stale = false;
        try {
            String body;
            try {
                body = load(address);
            } catch (SocketTimeoutException interrupted) {
                body = load(address);
            }
            entry.items = parseDays(body);
            entry.updated = now();
            entry.expires = entry.updated + CACHE_MILLIS;
        } catch (IOException | DateTimeParseException ex) {
            entry.expires = now() + RETRY_MILLIS;
            LOG.warn("看剧片目读取失败（{}）", URI.create(address).getHost(), ex);
            if (entry.items == null || now() - entry.updated > MAX_AGE) {
                entry.items = null;
                rememberCalendar(address, "暂不可用");
                return ResponseEntity.status(503)
                        .cacheControl(CacheControl.noStore())
                        .header(
                                "Retry-After",
                                Long.toString(
                                        Math.max(
                                                0,
                                                TimeUnit.MILLISECONDS.toSeconds(
                                                        entry.expires - now()))))
                        .body(map("error", "片目暂时不可用，请稍后再试。"));
            }
            stale = true;
        }
        rememberCalendar(address, stale ? "使用上次缓存" : "最近读取成功");
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(
                        map(
                                "items",
                                entry.items,
                                "updatedAt",
                                entry.updated,
                                "stale",
                                stale,
                                "today",
                                displayDate().toString()));
    }

    /**
     * 追剧周历状态以固定的周历入口为准，单日分类查询保留独立缓存。
     *
     * @param address 本次片目请求使用的上游地址
     * @param state 完成请求后的显示状态
     */
    private void rememberCalendar(String address, String state) {
        if (address.startsWith(CALENDAR + "week=")) {
            calendarStatus = map("state", state, "time", Instant.ofEpochMilli(now()).toString());
        }
    }

    /**
     * 获取缓存时钟，测试可用固定值验证过期和降级。
     *
     * @return 当前时间的毫秒数
     */
    long now() {
        return System.currentTimeMillis();
    }

    /**
     * 由同一个时钟确定北京时间日期及周缓存边界。
     *
     * @return 当前北京时间日期
     */
    private LocalDate displayDate() {
        return Instant.ofEpochMilli(now()).atZone(DISPLAY_ZONE).toLocalDate();
    }

    /**
     * 仅读取公开元数据，不传递用户身份，不跟随上游重定向。
     *
     * @param address 站点固定的片目地址
     * @return UTF-8 编码的 JSON 或 HTML 文本
     * @throws IOException 上游不可用或数据超过限制时
     */
    String load(String address) throws IOException {
        var connection = (HttpURLConnection) URI.create(address).toURL().openConnection();
        connection.setConnectTimeout(CONNECT_TIMEOUT);
        connection.setReadTimeout(READ_TIMEOUT);
        connection.setRequestProperty("User-Agent", "AlexB-Blog");
        connection.setRequestProperty("Connection", "close");
        connection.setInstanceFollowRedirects(false);
        try {
            if (connection.getResponseCode() != 200
                    || connection.getContentLengthLong() > MAX_BYTES) {
                throw new IOException("无法读取片目");
            }
            try (var stream = connection.getInputStream()) {
                var bytes = stream.readNBytes(MAX_BYTES + 1);
                if (bytes.length > MAX_BYTES) {
                    throw new IOException("片目过大");
                }
                return new String(bytes, StandardCharsets.UTF_8);
            }
        } finally {
            connection.disconnect();
        }
    }

    /**
     * 只取展示需要的字段。周预览与单日展开复用相同的日期、类型和条目结构。
     *
     * @param body 追剧日历 JSON
     * @return 按来源次序排列的每日分类及条目
     * @throws IOException 日历无法解析或没有可展示的日期时
     */
    List<Map<String, Object>> parseDays(String body) throws IOException {
        var days = new ArrayList<Map<String, Object>>();
        var root = json.readTree(body);
        if (root == null || !root.path("days").isArray()) {
            throw new IOException("缺少追剧日历");
        }
        var seenDays = new HashSet<LocalDate>();
        for (var day : root.path("days")) {
            String date = day.path("date").asText("");
            var parsed = LocalDate.parse(date);
            if (days.size() == 7 || !seenDays.add(parsed)) {
                continue;
            }
            var groups = new ArrayList<Map<String, Object>>();
            for (var kind : KINDS) {
                var data = day.path("groups").path(kind);
                if (!data.isObject()) {
                    continue;
                }
                var shows = new ArrayList<Map<String, Object>>();
                var seen = new HashSet<String>();
                for (var item : data.path("preview")) {
                    String id = item.path("variant_id").asText(item.path("id").asText(""));
                    String title = item.path("title").asText("").strip();
                    if (!SHOW_ID.matcher(id).matches()
                            || title.isEmpty()
                            || title.length() > MAX_LABEL_LENGTH
                            || !seen.add(id)) {
                        continue;
                    }
                    String poster =
                            externalLink(item.path("poster_url").asText(""), "gimg0.baidu.com");
                    String status = item.path("latest_episode_label").asText("").strip();
                    if (status.length() > MAX_LABEL_LENGTH) {
                        status = "";
                    }
                    if (!"actual".equals(item.path("forecast").path("kind").asText(""))) {
                        status = "预计更新";
                    }
                    shows.add(
                            map(
                                    "title",
                                    title,
                                    "cover",
                                    poster,
                                    "url",
                                    "https://kanju1.com/player/" + id,
                                    "year",
                                    item.path("year").asText(""),
                                    "kind",
                                    kind,
                                    "status",
                                    status,
                                    "heat",
                                    item.path("heat_score").asDouble(0)));
                }
                groups.add(
                        map(
                                "kind",
                                kind,
                                "total",
                                Math.max(data.path("total").asInt(), shows.size()),
                                "shows",
                                shows));
            }
            if (!groups.isEmpty()) {
                days.add(
                        map(
                                "date",
                                date,
                                "weekday",
                                parsed.getDayOfWeek().getValue(),
                                "groups",
                                groups));
            }
        }
        if (days.isEmpty()) {
            throw new IOException("缺少追剧日历");
        }
        return days;
    }

    /**
     * 按来源校验图片和作品的域名，将兼容的旧链接统一为 HTTPS。
     *
     * @param raw 原始网页或图片地址
     * @param hosts 可用的精确主机名或以点开头的子域名后缀
     * @return 可供浏览器加载的链接，不匹配时为空字符串
     */
    private static String externalLink(String raw, String... hosts) {
        try {
            var uri = URI.create(raw.replaceFirst("^http://", "https://"));
            if (!"https".equals(uri.getScheme())
                    || uri.getHost() == null
                    || uri.getRawUserInfo() != null
                    || (uri.getPort() != -1 && uri.getPort() != 443)) {
                return "";
            }
            for (String host : hosts) {
                if (host.startsWith(".")
                        ? uri.getHost().endsWith(host)
                        : uri.getHost().equals(host)) {
                    return uri.toString();
                }
            }
        } catch (IllegalArgumentException ignored) {
            // 海报地址无效时前端继续展示文字版。
        }
        return "";
    }

    /**
     * 独立缓存一个日历范围，任务完成后再读取其更新状态。
     *
     * <p>创建日期 2026-12-17。
     *
     * @author AlexB
     * @since 1.0.0
     */
    private static final class Entry {
        /** 当前日期所属周，防止跨周复用旧目录。 */
        private LocalDate week;

        /** 最近一次获取成功的条目。 */
        private List<Map<String, Object>> items;

        /** 上次成功获取的时间戳。 */
        private long updated;

        /** 下次允许刷新的时刻。 */
        private long expires;

        /** 当前请求或已完成的响应。 */
        private CompletableFuture<ResponseEntity<?>> task;

        /** 为首次访问建立空缓存。 */
        private Entry() {}
    }
}
