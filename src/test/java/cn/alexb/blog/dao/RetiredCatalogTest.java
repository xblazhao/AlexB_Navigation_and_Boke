package cn.alexb.blog.dao;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

/**
 * 核对退役条目的链接清理边界。
 *
 * <p>创建日期 2026-12-31。
 *
 * @author Codex
 */
class RetiredCatalogTest {
    /** 创建独立测试。 */
    RetiredCatalogTest() {}

    /** 代码、脚注、图片、换行及强调原样保留，去掉的地址不能在背后保留定义。 */
    @Test
    void onlyUnwrapsRealLinks() {
        String code = "\r\n\r\n`[代码](https://example.org)`\r\n\r\n```\r\n[z](x)\r\n```";
        String source = "读[**标题**](https://example.org/a(b))与[图片 ![图](/img/x)](/go)" + code;
        assertEquals("读**标题**与图片 ![图](/img/x)" + code, RetiredCatalog.unlink(source));
        assertEquals("正文\n\n", RetiredCatalog.unlink("[正文][ref]\n\n[ref]: https://example.org"));
        assertEquals("作品 ![图][a]\n\n[a]: /photo",
                RetiredCatalog.unlink("[作品][a] ![图][a]\n\n[a]: /photo"));
        assertEquals("| 标题 |\n| --- |\n| 详情 |", RetiredCatalog.unlink("| 标题 |\n| --- |\n| [详情](/post/x/) |"));
        assertEquals("https://example.org", RetiredCatalog.unlink("<https://example.org>"));
        assertEquals("前后\n换行", RetiredCatalog.unlink("前[后\n换行](https://example.org)"));
    }
}
