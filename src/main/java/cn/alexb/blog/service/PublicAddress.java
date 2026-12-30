package cn.alexb.blog.service;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.stereotype.Service;

import java.net.URI;
import java.util.Locale;

/**
 * 管理本站发布给读者的根地址。登录来源、监听网卡和站内跳转仍由原有入口决定。
 *
 * <p>供 {@link cn.alexb.blog.view.Pages}、{@link cn.alexb.blog.web.ReaderPages} 和邮件等生成对外绝对地址。
 * 新增读者可复制的链接时，区分需要在站外打开的绝对地址和站内相对路径。
 *
 * <p>创建日期 2026-12-14。
 *
 * @author Codex
 * @since 1.0.0
 */
@Service
public class PublicAddress {
    /** 站点设置和网盘共用的公开网址管理路径。 */
    public static final String PATH = "/admin/blog/site/public-url/";

    /** 后台允许输入的公开站点根地址最大长度。 */
    public static final int MAX_LENGTH = 320;

    /** 持久化站点公开根地址的数据库访问服务。 */
    private final Database db;

    /** 提供部署时指定的默认入口以及请求所在的本地入口。 */
    private final BlogSettings settings;

    /** 在当前服务内共享已提交的地址，避免渲染网盘列表时逐行查库。 */
    private volatile String override;

    /**
     * 为现有 PostgreSQL 站点补充独立配置表并恢复上次设置。
     *
     * @param db 保存公开网址配置的站点数据库
     * @param settings 提供站点运行参数和路径的配置对象
     */
    public PublicAddress(Database db, BlogSettings settings) {
        this.db = db;
        this.settings = settings;
        db.execute("PublicAddressMapper.initializeCreatePublicAddress");
        // 表中没有记录时沿用部署配置，旧库不需要补写站点数据。
        var saved = db.optional("PublicAddressMapper.initializeSelectPublicAddress");
        override = saved == null ? "" : Database.string(saved.get("origin"));
    }

    /**
     * 读取管理员在后台保存的公开网址。
     *
     * @return 手工设置的根地址，空字符串表示由系统选择
     */
    public String override() {
        return override;
    }

    /**
     * 按后台设置、转发地址和站点配置的优先级选择公开入口。
     *
     * @return 配置中可用的根地址，无可用配置时返回空字符串
     */
    public String configured() {
        // 一次读取保证并发保存时不会混用新旧地址。
        String current = override;
        if (!current.isEmpty()) {
            return current;
        }
        if (settings.multipleListeners() && !settings.tunnelUrl().isBlank()) {
            return settings.tunnelUrl();
        }
        // 独立部署兼容历史配置文件和 Spring 环境变量。
        String site = settings.property("blog.site-url").strip();
        return (site.isBlank() ? settings.get("SITE_URL", "") : site).replaceAll("/+$", "");
    }

    /**
     * 生成对外链接使用的根地址，未设置时保留本机访问能力。
     *
     * @param request 携带来源信息并缓存本次计算结果的页面请求
     * @return 不带末尾斜线的根地址，同一请求内复用首次计算结果
     */
    public String origin(HttpServletRequest request) {
        // 让同一次访问的分享列表、页面元数据使用同一个版本的配置。
        if (request.getAttribute("alexb.publicOrigin") instanceof String cached) {
            return cached;
        }
        String address = configured();
        if (address.isBlank()) {
            address = settings.origin(request);
        }
        request.setAttribute("alexb.publicOrigin", address);
        return address;
    }

    /**
     * 仅在转发入口接受已保存的公网 Host，直连入口沿用部署配置。
     *
     * @param request 需要核对转发主机名的请求
     * @return 当前请求是否到达转发端口且主机与公开地址一致
     */
    public boolean matchesForwardedHost(HttpServletRequest request) {
        // 转发后端口是本机端口，不能用浏览器的公网端口做判断。
        String current = override;
        return settings.multipleListeners()
                && request.getLocalPort() == BlogSettings.FORWARD_API_PORT
                && !current.isBlank()
                && request.getServerName().equalsIgnoreCase(URI.create(current).getHost());
    }

    /**
     * 保存或清除后台设置。数据库写入失败时继续使用原地址。
     *
     * @param input 管理员提交的站点根地址，留空时恢复自动选择
     * @throws IllegalArgumentException 地址格式不符合本站公开根地址要求时
     */
    public synchronized void save(String input) {
        // 在写入之前统一大小写和末尾斜线，防止拼接出两个路径分隔符。
        String address = normalize(input);
        db.execute(
                "PublicAddressMapper.saveInsertPublicAddress",
                address);
        override = address;
    }

    /**
     * 仅接受 HTTP 或 HTTPS 根地址，拒绝把用户信息、查询参数、页面路径拼入所有分享链接。 本地解析格式，不向用户输入的地址发请求。
     *
     * @param input 待校验的公开网址文本
     * @return 规范化后的协议和主机地址，空输入对应空字符串
     * @throws IllegalArgumentException 输入包含不支持的协议、主机、端口或路径时
     */
    public static String normalize(String input) {
        // 跳过复制时带入的两端空白。
        String text = input.strip();
        if (text.isEmpty()) {
            return "";
        }
        if (text.length() > MAX_LENGTH) {
            throw new IllegalArgumentException("公网地址过长。");
        }
        // 使用 URI 组件逐项判断，避免把账号或路径误作域名。
        URI url;
        try {
            url = URI.create(text);
        } catch (IllegalArgumentException invalid) {
            throw new IllegalArgumentException("地址格式有误，请填写完整的 HTTP 或 HTTPS 根地址。");
        }
        if (!("http".equalsIgnoreCase(url.getScheme()) || "https".equalsIgnoreCase(url.getScheme()))
                || url.getHost() == null
                || url.getRawUserInfo() != null
                || url.getRawAuthority().endsWith(":")
                || url.getPort() == 0
                || url.getPort() > 65535
                || url.getRawQuery() != null
                || url.getRawFragment() != null
                || !url.getRawPath().matches("/*")) {
            throw new IllegalArgumentException(
                    "请填写网站根地址，例如 https://blog.example.com，可带端口，不含账号、路径或参数。");
        }
        // 回环地址在收件人的设备上会指向其自身，不能作为本站公网入口。
        String host = url.getHost().toLowerCase(Locale.ROOT).replaceFirst("\\.$", "");
        if (host.equals("localhost")
                || host.endsWith(".localhost")
                || host.matches("127(?:\\.\\d+){0,3}")
                || host.equals("0.0.0.0")
                || host.equals("[::1]")
                || host.equals("[::]")) {
            throw new IllegalArgumentException("本机地址不能用于公网分享。请填写公网域名或 IP，或留空恢复默认。");
        }
        return url.getScheme().toLowerCase(Locale.ROOT)
                + "://"
                + url.getRawAuthority().toLowerCase(Locale.ROOT);
    }
}
