package cn.alexb.blog.util;

import java.net.IDN;
import java.net.URI;
import java.util.Locale;
import java.util.Set;

/**
 * 校验并规范化可公开输出的外部 HTTP 链接。
 *
 * <p>公开外链会进入导航、项目等页面模型。增加调用时，应按消费场景验证返回值，并在输出位置保留对应的 HTML 或 JSON 转义。
 *
 * <p>创建日期 2026-12-27。
 *
 * @author Codex
 * @since 1.0.0
 */
public final class ExternalUrls {
    /** 静态 URL 校验器不创建实例。 */
    private ExternalUrls() {}

    /**
     * 只接受无用户信息的 HTTP(S) 绝对地址，并将协议、主机和国际化域名规范化。
     *
     * @param input 用户录入或历史数据中的原始地址
     * @return 安全且规范化的地址，输入不合法时返回空字符串
     */
    public static String normalize(String input) {
        if (input == null || input.isBlank()) {
            return "";
        }
        try {
            String value = input.strip();
            URI uri = URI.create(value);
            String scheme = uri.getScheme();
            if (scheme == null || !Set.of("http", "https").contains(scheme.toLowerCase(Locale.ROOT))
                    || uri.getRawAuthority() == null || uri.getUserInfo() != null) {
                return "";
            }
            String authority = uri.getRawAuthority();
            String host = uri.getHost();
            int port = uri.getPort();
            if (host == null) {
                int colon;
                if (authority.startsWith("[")) {
                    int close = authority.indexOf(']');
                    if (close < 0) {
                        return "";
                    }
                    host = authority.substring(1, close);
                    String suffix = authority.substring(close + 1);
                    if (!suffix.isEmpty()) {
                        if (!suffix.startsWith(":")) {
                            return "";
                        }
                        port = Integer.parseInt(suffix.substring(1));
                    }
                    host = "[" + host.toLowerCase(Locale.ROOT) + "]";
                } else {
                    colon = authority.lastIndexOf(':');
                    String hostPart = authority;
                    if (colon >= 0) {
                        if (authority.indexOf(':') != colon) {
                            return "";
                        }
                        hostPart = authority.substring(0, colon);
                        port = Integer.parseInt(authority.substring(colon + 1));
                    }
                    host = IDN.toASCII(hostPart, IDN.USE_STD3_ASCII_RULES).toLowerCase(Locale.ROOT);
                }
            } else if (host.contains(":")) {
                host = host.startsWith("[") && host.endsWith("]")
                        ? host.toLowerCase(Locale.ROOT)
                        : "[" + host.toLowerCase(Locale.ROOT) + "]";
            } else {
                host = IDN.toASCII(host, IDN.USE_STD3_ASCII_RULES).toLowerCase(Locale.ROOT);
            }
            if (host.isBlank() || port < -1 || port > 65535) {
                return "";
            }
            StringBuilder normalized = new StringBuilder(scheme.toLowerCase(Locale.ROOT))
                    .append("://").append(host);
            if (port >= 0) {
                normalized.append(':').append(port);
            }
            if (uri.getRawPath() != null) {
                normalized.append(uri.getRawPath());
            }
            if (uri.getRawQuery() != null) {
                normalized.append('?').append(uri.getRawQuery());
            }
            if (uri.getRawFragment() != null) {
                normalized.append('#').append(uri.getRawFragment());
            }
            return URI.create(normalized.toString()).toASCIIString();
        } catch (IllegalArgumentException ex) {
            return "";
        }
    }
}
