package cn.alexb.blog.service;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.dao.Database;
import cn.alexb.blog.dao.DatabaseSetup;
import cn.alexb.blog.util.ExternalUrls;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.springframework.stereotype.Service;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * 维护首页导航、搜索范围和布局。在同一事务中保存旧版兼容设置和新版扩展配置。
 *
 * <p>本类连接公共首页与后台首页工具表单。新增模块或专栏字段时，检查旧配置读取、{@link cn.alexb.blog.web.HomeToolsPages} 保存以及两端的前端模型。
 *
 * <p>创建日期 2026-12-11。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Service
public class HomeTools {
    /** 用于首页设置表单和后台跳转的站内路径。 */
    public static final String SETTINGS_PATH = "/admin/blog/site/home-tools/";

    /** 包含公开与登录专用入口的导航总数上限。 */
    public static final int MAX_LINKS = 30;

    /** 单个按钮名称长度上限。 */
    public static final int MAX_LABEL = 40;

    /** 链接地址长度上限。 */
    public static final int MAX_URL = 2048;

    /** 网页搜索最多允许的 Unicode 字符数。 */
    public static final int MAX_QUERY = 200;

    /** 首页可用模块键及未保存个性配置时的默认排列顺序。 */
    public static final List<String> MODULES =
            List.of(
                    "news",
                    "resume",
                    "review",
                    "notes",
                    "projects",
                    "systems",
                    "recent",
                    "explore");

    /**
     * 首页搜索引擎的固定目标。浏览器只提交引擎标识和关键词。
     *
     * <p>创建日期 2026-12-11。
     *
     * @author AlexB
     * @since 1.0.0
     */
    public enum Engine {
        /** 将网页查询交给百度，使用其关键词参数。 */
        BAIDU("百度", "https://www.baidu.com/s?wd="),
        /** 将网页查询交给 Google 搜索。 */
        GOOGLE("Google", "https://www.google.com/search?q="),
        /** 将网页查询交给必应搜索。 */
        BING("必应", "https://www.bing.com/search?q="),
        /** 在 GitHub 搜索公开项目及相关内容。 */
        GITHUB("GitHub", "https://github.com/search?q="),
        /** 保留查询词并跳转到本站内容检索页。 */
        SITE("站内", "/search/?q=");

        /** 下拉框文字。 */
        public final String label;

        /** 已编码查询词前的固定地址。 */
        public final String searchUrl;

        /**
         * 定义引擎的显示名称与目标地址。
         *
         * @param label 搜索引擎在下拉框中的名称
         * @param url 附加编码查询词前的地址前缀
         */
        Engine(String label, String url) {
            this.label = label;
            searchUrl = url;
        }

        /**
         * 存储时统一使用小写标识。
         *
         * @return 对应引擎的小写配置键
         */
        public String key() {
            return name().toLowerCase(Locale.ROOT);
        }

        /**
         * 从表单键查找已登记的搜索引擎。
         *
         * @param key 前台提交的引擎标识
         * @return 匹配的引擎，未知键返回 {@code null}
         */
        public static Engine from(String key) {
            return Arrays.stream(values())
                    .filter(e -> e.key().equals(key))
                    .findFirst()
                    .orElse(null);
        }
    }

    /**
     * 限制首页可选择的搜索引擎，同时保留单引擎、双引擎和关闭搜索的历史配置。
     *
     * <p>创建日期 2026-12-11。
     *
     * @author AlexB
     * @since 1.0.0
     */
    public enum Mode {
        /** 提供所有已登记引擎，包括站内搜索。 */
        ALL("全部搜索引擎", List.of(Engine.values())),
        /** 沿用旧版双引擎设置，提供 Google 和百度。 */
        BOTH("Google 和百度", List.of(Engine.GOOGLE, Engine.BAIDU)),
        /** 只允许通过首页搜索框访问 Google。 */
        GOOGLE("仅 Google", List.of(Engine.GOOGLE)),
        /** 只允许通过首页搜索框访问百度。 */
        BAIDU("仅百度", List.of(Engine.BAIDU)),
        /** 隐藏网页搜索框，禁止从该入口跳转到外部搜索引擎。 */
        OFF("隐藏搜索栏", List.of());

        /** 对应的后台选项。 */
        public final String label;

        /** 当前模式下可跳转的引擎。 */
        public final List<Engine> engines;

        /**
         * 维护后台选项与公开引擎列表的一致性。
         *
         * @param label 后台下拉框中的模式名称
         * @param engines 按默认回退顺序排列的可用引擎
         */
        Mode(String label, List<Engine> engines) {
            this.label = label;
            this.engines = engines;
        }

        /**
         * 将模式写入表单和配置。
         *
         * @return 当前模式的小写配置键
         */
        public String key() {
            return name().toLowerCase(Locale.ROOT);
        }

        /**
         * 解析提交的模式，不接受未知值。
         *
         * @param key 来自表单或数据库的模式键
         * @return 对应的搜索模式，未知键返回 {@code null}
         */
        public static Mode from(String key) {
            return Arrays.stream(values())
                    .filter(m -> m.key().equals(key))
                    .findFirst()
                    .orElse(null);
        }
    }

    /**
     * 首页快捷入口。服务端按登录状态过滤受限入口及其附属字段。
     *
     * <p>创建日期 2026-12-11。
     *
     * @param label 快捷入口显示名称
     * @param url 点击后访问的完整地址
     * @param group 导航分组名称
     * @param members 是否仅对已登录工作人员显示
     * @param health 可选的状态检查地址
     * @author AlexB
     * @since 1.0.0
     */
    public record Link(String label, String url, String group, boolean members, String health) {}

    /**
     * 专栏按稳定的文章主键维护顺序，改别名后仍能找到章节。
     *
     * <p>创建日期 2026-12-11。
     *
     * @param name 专栏显示名称
     * @param posts 按阅读顺序排列的文章主键
     * @param slug 专栏地址的短标识
     * @param intro 专栏简介
     * @author AlexB
     * @since 1.0.0
     */
    @JsonIgnoreProperties("cover")
    public record Series(String name, List<Long> posts, String slug, String intro) {
        /**
         * 兼容旧配置中缺少地址或简介的专栏。
         *
         * @param name 专栏名称
         * @param posts 按章节顺序排列的文章主键
         * @param slug 可为空的地址标识
         * @param intro 可为空的简介
         */
        public Series {
            slug = string(slug);
            intro = string(intro);
        }
    }

    /**
     * 可独立于快捷入口保存的首页布局、模块及阅读专栏设置。
     *
     * <p>创建日期 2026-12-11。
     *
     * @param layout 站点默认布局标识 A、B 或 C
     * @param modules 启用的首页模块及其显示顺序
     * @param rotation 手动、每日或每次访问的背景切换策略
     * @param series 管理员配置的有序专栏列表
     * @author AlexB
     * @since 1.0.0
     */
    @JsonIgnoreProperties("wallpaper")
    public record Profile(String layout, List<String> modules, String rotation, List<Series> series) {
        /**
         * 根据旧专栏名称生成地址，同名旧专栏按原顺序分配独立地址。
         *
         * @param layout 首页默认布局
         * @param modules 启用的首页模块及顺序
         * @param rotation 壁纸切换策略
         * @param series 原有的有序专栏配置
         */
        public Profile {
            // 导入旧版配置时只跳过已退役的模块，保留自定义排序和其他字段校验。
            if (modules != null) {
                modules = modules.stream().filter(key -> !"learning".equals(key)).toList();
            }
            if (series != null) {
                var used = new HashSet<String>();
                series.stream()
                        .filter(Objects::nonNull)
                        .map(Series::slug)
                        .filter(slug -> !slug.isBlank())
                        .forEach(used::add);
                var updated = new ArrayList<Series>(series.size());
                for (var column : series) {
                    if (column == null || !column.slug().isBlank()) {
                        updated.add(column);
                        continue;
                    }
                    String name = string(column.name());
                    String root =
                            "series-"
                                    + UUID.nameUUIDFromBytes(name.getBytes(StandardCharsets.UTF_8));
                    String slug = root;
                    for (int repeat = 2; !used.add(slug); repeat++) {
                        slug = root + "-" + repeat;
                    }
                    updated.add(
                            new Series(
                                    column.name(), column.posts(), slug, column.intro()));
                }
                series = updated;
            }
        }

        /**
         * 缺少布局配置时使用云起山水和手动轮换。
         *
         * @return 包含全部默认模块且没有自定义壁纸或专栏的配置
         */
        static Profile defaults() {
            return new Profile("B", MODULES, "manual", List.of());
        }

        /**
         * 校验配置导入和手工编辑使用的同一份表单。
         *
         * @return 布局、模块、轮换和专栏是否均满足保存条件
         */
        boolean valid() {
            if (layout == null
                    || !List.of("A", "B", "C").contains(layout)
                    || rotation == null
                    || !List.of("manual", "daily", "visit").contains(rotation)
                    || modules == null
                    || !MODULES.containsAll(modules)
                    || modules.stream().distinct().count() != modules.size()
                    || series == null
                    || series.size() > 100) {
                return false;
            }
            for (var column : series) {
                if (column == null
                        || column.name() == null
                        || column.name().isBlank()
                        || column.name().length() > 60
                        || !column.slug().matches("[a-z0-9]+(?:-[a-z0-9]+)*")
                        || column.slug().length() > 64
                        || column.intro().codePointCount(0, column.intro().length()) > 1000
                        || column.posts() == null
                        || column.posts().size() > 500
                        || column.posts().stream().anyMatch(id -> id == null || id <= 0)
                        || column.posts().stream().distinct().count() != column.posts().size()) {
                    return false;
                }
            }
            return series.stream().map(Series::slug).distinct().count() == series.size();
        }
    }

    /**
     * 聚合保存同一版本的链接、搜索模式及展示选项。
     *
     * <p>创建日期 2026-12-11。
     *
     * @param links 按配置顺序展示的快捷入口
     * @param mode 决定可用引擎集合的搜索模式
     * @param preferred 浏览器未选择引擎时的默认值
     * @param profile 布局、模块、背景切换策略和专栏配置
     * @author AlexB
     * @since 1.0.0
     */
    public record Settings(List<Link> links, Mode mode, Engine preferred, Profile profile) {
        /**
         * 按模式进行降级，关闭搜索时不产生外部重定向。
         *
         * @param choice 当前浏览器请求使用的引擎标识
         * @return 可用的用户选择、默认引擎或首个可用引擎，关闭搜索时返回 {@code null}
         */
        public Engine engine(String choice) {
            var allowed = mode.engines;
            if (allowed.isEmpty()) {
                return null;
            }
            var selected = Engine.from(choice);
            if (selected != null && allowed.contains(selected)) {
                return selected;
            }
            return allowed.contains(preferred) ? preferred : allowed.getFirst();
        }
    }

    /** 保证首页基础设置和扩展配置在同一事务中保存的数据库服务。 */
    private final Database db;

    /** 读取带类型的配置及专栏章节。 */
    private final ObjectMapper json;

    /**
     * 补齐首页设置表，将旧版默认站名更新为当前名称，并保留自行修改过的简介和页脚。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param json 解析首页布局与快捷入口的 Jackson 映射器
     */
    HomeTools(Database db, ObjectMapper json) {
        this.db = db;
        this.json = json;
        db.execute("HomeToolsMapper.initializeCreateHomeTools");
        db.execute("HomeToolsMapper.initializeCreateHomeProfile");
        migrateOldSiteDefaultsOnce();
    }

    /** 只迁移签名与旧站默认值完全一致的记录，后续启动不再根据名称改写站点资料。 */
    private void migrateOldSiteDefaultsOnce() {
        db.transaction(
                () -> {
                    db.execute("HomeToolsMapper.migrateOldSiteDefaultsOnceCreateAppMigration");
                    int firstRun =
                            db.execute(
                                    "HomeToolsMapper.migrateOldSiteDefaultsOnceInsertAppMigration",
                                    "home-tools-site-defaults-v2");
                    if (firstRun > 0) {
                        db.execute("HomeToolsMapper.migrateOldSiteDefaultsOnceUpdateSite");
                    }
                    if (db.execute("HomeToolsMapper.migrateOldSiteDefaultsOnceInsertAppMigration",
                            "editable-navigation-v3") > 0) {
                        migrateNavigation();
                    }
                    return null;
                });
    }

    /** 一次性保存旧版实际显示的站内菜单，移除旧版整套默认快捷网址，保留站长自定义配置。 */
    private void migrateNavigation() {
        var site = db.optional("DatabaseSetupMapper.retireLearningRouteSelectSite");
        var navigation = new ArrayList<>(db.jsonList(site.get("navigation")));
        var defaults = DatabaseSetup.defaultNavigation();
        boolean changed = navigation.removeIf(link -> link != null
                && string(link.get("url")).strip().matches("/knowledge/?(?:[?#].*)?"));
        if (navigation.isEmpty() || navigation.equals(defaults.subList(0, 6))) {
            db.update("blog_site", 1, map("navigation", db.json(defaults)));
        } else if (changed) {
            db.update("blog_site", 1, map("navigation", db.json(navigation)));
        }
        var row = db.optional("DatabaseSetupMapper.removeMediaSelectHomeTools");
        if (row != null) {
            var links = db.jsonList(row.get("links"));
            var hosts = Map.of("百度", "www.baidu.com", "B站", "www.bilibili.com", "知乎", "www.zhihu.com",
                    "淘宝", "www.taobao.com", "京东", "www.jd.com", "微博", "weibo.com", "网易云", "music.163.com");
            if (links.size() == hosts.size() && links.stream().allMatch(link -> link != null
                    && !flag(link.get("members")) && string(link.get("health")).isBlank()
                    && "常用".equals(link.getOrDefault("group", "常用"))
                    && ("https://" + hosts.get(string(link.get("label"))) + "/").equals(link.get("url")))) {
                db.update("blog_home_tools", 1, map("links", "[]"));
            }
        }
    }

    /**
     * 配置格式有误时拒绝保存，避免意外清空专栏。
     *
     * @param data 序列化后的布局、模块、背景切换策略和专栏配置
     * @return 校验通过的首页布局，格式或内容不合法时拒绝保存
     * @throws IllegalArgumentException 布局、背景切换策略、模块或专栏定义不合法时
     */
    public Profile parse(String data) {
        try {
            var profile = json.readValue(data, Profile.class);
            if (profile != null && profile.valid()) {
                return profile;
            }
        } catch (com.fasterxml.jackson.core.JsonProcessingException
                | NullPointerException ignored) {
            // 表单统一展示中文错误。
        }
        throw new IllegalArgumentException("布局、模块或专栏配置无效，请核对后重新保存。");
    }

    /**
     * 单次关联查询读取设置，旧链接缺少分组时归入常用。
     *
     * @return 合并兼容表与扩展表的设置，尚未保存时使用站点默认值
     */
    public Settings read() {
        var row =
                db.optional("HomeToolsMapper.readSelectHomeTools");
        if (row == null) {
            return new Settings(List.of(), Mode.ALL, Engine.BAIDU, Profile.defaults());
        }
        var links =
                db.jsonList(row.get("links")).stream()
                        .map(
                                item ->
                                        new Link(
                                                string(item.get("label")),
                                                string(item.get("url")),
                                                string(item.getOrDefault("group", "常用")),
                                                flag(item.get("members")),
                                                string(item.get("health"))))
                        .toList();
        boolean legacy = row.get("profile") == null;
        return new Settings(
                links,
                Mode.from(string(row.get(legacy ? "search_mode" : "mode_key"))),
                Engine.from(string(row.get(legacy ? "default_engine" : "engine_key"))),
                legacy ? Profile.defaults() : parse(string(row.get("profile"))));
    }

    /**
     * 新旧设置使用同一事务，历史检查约束只写入兼容值。
     *
     * @param settings 校验后的全部首页设置
     */
    public void save(Settings settings) {
        db.transaction(
                () -> {
                    db.execute(
                            "HomeToolsMapper.saveInsertHomeTools",
                            db.json(settings.links),
                            settings.mode == Mode.ALL ? "both" : settings.mode.key(),
                            settings.preferred == Engine.GOOGLE ? "google" : "baidu");
                    db.execute(
                            "HomeToolsMapper.saveInsertHomeProfile",
                            db.json(settings.profile),
                            settings.mode.key(),
                            settings.preferred.key());
                    return null;
                });
    }

    /**
     * 表单选项和前台引擎共用相同格式。
     *
     * @param key 提交和保存使用的标识
     * @param label 界面显示名称
     * @return 包含配置键和显示名称的模板选项
     */
    public static Map<String, Object> option(String key, String label) {
        return map("key", key, "label", label);
    }

    /**
     * 只允许完整的 HTTP(S) 地址，禁止携带用户凭据。
     *
     * @param value 管理员输入的站点或状态查询地址
     * @return 链接是否具有允许的协议、主机和长度
     */
    public static boolean validUrl(String value) {
        return value != null && value.length() <= MAX_URL && !value.contains("\\")
                && !ExternalUrls.normalize(value).isEmpty();
    }
}
