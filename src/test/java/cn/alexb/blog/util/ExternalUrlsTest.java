package cn.alexb.blog.util;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/**
 * 外部 HTTP 地址校验与规范化测试。
 *
 * <p>断言输出用于公开页面的规范地址及拒绝结果。新增允许规则时，按协议、域名和路径分开检查。
 *
 * <p>创建日期 2026-12-27。
 *
 * @author Codex
 * @since 1.0.0
 */
class ExternalUrlsTest {
    /** Unicode 主机名与协议大小写都规范化为稳定输出。 */
    @Test
    void canonicalizesProtocolAndInternationalHost() {
        assertEquals(
                "https://xn--fsqu00a.xn--0zwm56d/path",
                ExternalUrls.normalize(" HTTPS://例子.测试/path "));
    }

    /** 凭据和浏览器脚本协议不能通过外链校验。 */
    @Test
    void refusesCredentialsAndNonHttpSchemes() {
        assertTrue(ExternalUrls.normalize("https://trusted@evil.example/").isEmpty());
        assertTrue(ExternalUrls.normalize("javascript:alert(1)").isEmpty());
    }

    /** 非默认端口、查询和片段应保留在规范化地址中。 */
    @Test
    void preservesPortQueryAndFragment() {
        assertEquals(
                "http://example.com:8080/path?q=1#section",
                ExternalUrls.normalize("HTTP://EXAMPLE.COM:8080/path?q=1#section"));
        assertEquals("https://[::1]/", ExternalUrls.normalize("https://[::1]/"));
    }
}
