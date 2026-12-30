package cn.alexb.blog.config;

import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.Reader;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.ZoneId;
import java.util.Collections;
import java.util.Properties;

/**
 * 维护服务配置、私网地址以及站点对外来源。
 *
 * <p>配置值可能来自 Spring 环境或旧版配置文件。
 * 发布给读者的访问地址由 {@link cn.alexb.blog.service.PublicAddress} 统一解析，监听入口由 {@link cn.alexb.blog.BlogApplication} 配置。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Component
public class BlogSettings {
    /** 桌面多入口模式下，本机和局域网共用的站点端口。 */
    public static final int SITE_PORT = 8198;

    /** 桌面模式下供 FRP 转发首页、账号及后台请求的回环端口。 */
    public static final int FORWARD_PORT = 8197;

    /** FRP 前端代理专用的回环 API 端口，沿用公网入口的写入限制。 */
    public static final int FORWARD_API_PORT = 8196;

    /** Spring Boot 启动选项和进程环境变量的来源。 */
    private final Environment environment;

    /** 从兼容配置文件读取的后备配置。 */
    private final Properties disk = new Properties();

    /** 站点配置选定的绝对数据目录，供媒体和网盘共用。 */
    private final Path data;

    /** 当前启动选取的局域网监听地址。 */
    private final Lan lan;

    /**
     * 加载站点配置并解析数据目录，仅在多入口模式下选择局域网地址。
     *
     * @param environment 提供命令行参数和环境变量的 Spring 环境
     * @throws IOException 无法读取站点配置或解析本机网络接口时
     */
    public BlogSettings(Environment environment) throws IOException {
        this.environment = environment;
        // 本机迁移生成的独立配置优先于历史默认文件，显式路径优先级最高。
        String local = ".alexb-runtime/postgresql/blog.env";
        String fallback = Files.isRegularFile(Path.of(local)) ? local : ".env.django";
        Path config = Path.of(environment.getProperty("blog.config", fallback));
        if (Files.isRegularFile(config)) {
            try (Reader input = Files.newBufferedReader(config)) {
                disk.load(input);
            }
        }
        data =
                Path.of(
                                environment.getProperty(
                                        "blog.data", get("ALEXB_DATA_DIR", ".alexb-runtime/data")))
                        .toAbsolutePath()
                        .normalize();
        lan = multipleListeners() ? findLan() : null;
    }

    /**
     * 先读 Spring 环境，再查本地配置。文件值允许成对的单引号或双引号。
     *
     * @param name 配置项名称
     * @param fallback 配置缺失时的后备字符串
     * @return 优先采用 Spring 环境值，其次使用文件值，均未设置时使用默认值
     */
    public String get(String name, String fallback) {
        var value = environment.getProperty(name);
        if (value != null) {
            return value.strip();
        }
        value = disk.getProperty(name, fallback).strip();
        if (value.length() > 1
                && (value.startsWith("'") && value.endsWith("'")
                        || value.startsWith("\"") && value.endsWith("\""))) {
            return value.substring(1, value.length() - 1);
        }
        return value;
    }

    /**
     * 判断是否启用桌面、局域网和公网三入口。
     *
     * @return 是否为同一实例配置多个监听入口
     */
    public boolean multipleListeners() {
        return environment.getProperty("blog.multiple-listeners", Boolean.class, false);
    }

    /**
     * 读取 Spring 启动选项。
     *
     * @param name 只从 Spring 环境读取的属性名
     * @return 对应属性值，未配置时返回空字符串
     */
    public String property(String name) {
        return environment.getProperty(name, "");
    }

    /**
     * 提供历史数据库和上传文件所在目录。
     *
     * @return 规范化后的站点数据目录绝对路径
     */
    public Path data() {
        return data;
    }

    /**
     * 提供发布和访问统计统一使用的站点时区。
     *
     * @return 网站配置的时区，默认使用 Asia/Shanghai
     */
    public ZoneId zone() {
        return ZoneId.of(get("BLOG_TIME_ZONE", "Asia/Shanghai"));
    }

    /**
     * 取得去掉尾斜线的 FRP 外部站点地址。
     *
     * @return 已配置的外部转发根地址，未配置时为空字符串
     */
    public String tunnelUrl() {
        return get("DJANGO_TUNNEL_URL", "").replaceAll("/+$", "");
    }

    /**
     * 取得启动时选中的局域网网卡地址。
     *
     * @return 启动时解析的地址与前缀，单入口或无可用网卡时为 {@code null}
     */
    public Lan lan() {
        return lan;
    }

    /**
     * 校验请求主机是否在配置允许的地址中。
     *
     * @param request 提供主机名的入站请求
     * @return 主机名符合本站允许范围时为 {@code true}
     */
    public boolean allowedHost(jakarta.servlet.http.HttpServletRequest request) {
        var host = request.getServerName().toLowerCase(java.util.Locale.ROOT);
        if (host.endsWith(".")) {
            host = host.substring(0, host.length() - 1);
        }
        if (java.util.Set.of("localhost", "127.0.0.1", "[::1]", "::1").contains(host)) {
            return true;
        }
        if (lan != null && lan.address().equals(host)) {
            return true;
        }
        for (String address :
                java.util.List.of(
                        tunnelUrl(),
                        environment.getProperty("blog.site-url", ""),
                        get("SITE_URL", ""))) {
            if (!address.isBlank()
                    && host.equalsIgnoreCase(
                            java.util.Objects.toString(URI.create(address).getHost(), ""))) {
                return true;
            }
        }
        for (String rule : get("ALLOWED_HOSTS", "").toLowerCase(java.util.Locale.ROOT).split(",")) {
            rule = rule.strip();
            if (rule.equals("*")
                    || rule.equals(host)
                    || rule.startsWith(".")
                            && (host.endsWith(rule) || host.equals(rule.substring(1)))) {
                return true;
            }
        }
        return false;
    }

    /**
     * 按照当前入口确定生成绝对链接时的来源。
     *
     * @param request 提供协议、主机和本机端口的请求
     * @return 不含页面路径的站点根地址
     */
    public String origin(jakarta.servlet.http.HttpServletRequest request) {
        if (multipleListeners()
                && request.getLocalPort() == FORWARD_API_PORT
                && !tunnelUrl().isBlank()) {
            return tunnelUrl();
        }
        // 浏览器从 localhost 打开本机后台时，表单来源也是 localhost，不能改为公网域名或数字 IP。
        if (multipleListeners()
                && request.getLocalPort() == BlogSettings.SITE_PORT
                && request.getLocalAddr().startsWith("127.")
                && "localhost".equalsIgnoreCase(request.getServerName())) {
            return "http://localhost:" + SITE_PORT;
        }
        var configured = environment.getProperty("blog.site-url", "");
        if (!configured.isBlank()) {
            return configured.replaceAll("/+$", "");
        }
        return request.getScheme()
                + "://"
                + request.getServerName()
                + (request.getServerPort() == 80 || request.getServerPort() == 443
                        ? ""
                        : ":" + request.getServerPort());
    }

    /**
     * 判断是否启用 MongoDB 统计。
     *
     * @return 同时配置连接地址且未关闭 MongoDB 时为 {@code true}
     */
    public boolean mongo() {
        return !get("MONGO_URI", "").isBlank() && "1".equals(get("MONGO_ENABLED", "1"));
    }

    /**
     * 表示局域网地址及其 IPv4 前缀。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param address 局域网入口绑定的 IPv4 地址
     * @param prefix 该地址所属子网的前缀位数
     * @author Codex
     * @since 1.0.0
     */
    public record Lan(String address, int prefix) {
        /**
         * 判断连接来源是否属于允许访问后台的同一地址段。
         *
         * @param candidate 需要与局域网配置比较的来源地址
         * @return 地址解析成功且网络前缀一致时为 {@code true}
         */
        public boolean contains(String candidate) {
            try {
                byte[] actual = InetAddress.getByName(candidate).getAddress();
                byte[] expected = InetAddress.getByName(address).getAddress();
                if (actual.length != 4 || expected.length != 4) {
                    return false;
                }
                for (int bit = 0; bit < prefix; bit++) {
                    int mask = 128 >> bit % 8;
                    if ((actual[bit / 8] & mask) != (expected[bit / 8] & mask)) {
                        return false;
                    }
                }
                return true;
            } catch (IOException ignored) {
                return false;
            }
        }
    }

    /**
     * 优先取得指定或无线网卡上的可用 IPv4 地址。
     *
     * @return 显式指定或自动选取的局域网信息，无合适地址时为 {@code null}
     * @throws IOException 无法读取网卡信息或解析指定地址时
     */
    private Lan findLan() throws IOException {
        String override = get("ALEXB_LAN_IPV4", "");
        if (!override.isBlank()) {
            var parts = override.split("/");
            if (parts.length != 2 || !parts[0].matches("\\d{1,3}(?:\\.\\d{1,3}){3}")) {
                throw new IllegalArgumentException("ALEXB_LAN_IPV4 需要包括网段。");
            }
            int prefix = Integer.parseInt(parts[1]);
            if (prefix < 8
                    || prefix > 32
                    || !InetAddress.getByName(parts[0]).isSiteLocalAddress()) {
                throw new IllegalArgumentException("ALEXB_LAN_IPV4 必须是局域网 IPv4 地址。");
            }
            return new Lan(parts[0], prefix);
        }
        Lan fallback = null;
        for (var network : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            if (!network.isUp() || network.isLoopback() || network.isVirtual()) {
                continue;
            }
            for (var entry : network.getInterfaceAddresses()) {
                var ip = entry.getAddress();
                if (ip.getAddress().length != 4
                        || !ip.isSiteLocalAddress()
                        || entry.getNetworkPrefixLength() < 8) {
                    continue;
                }
                var match = new Lan(ip.getHostAddress(), entry.getNetworkPrefixLength());
                if (network.getDisplayName()
                        .toLowerCase(java.util.Locale.ROOT)
                        .matches(".*(?:wifi|wi-fi|wlan|wireless).*")) {
                    return match;
                }
                if (fallback == null) {
                    fallback = match;
                }
            }
        }
        return fallback;
    }
}
