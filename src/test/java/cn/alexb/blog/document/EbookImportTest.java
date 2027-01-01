package cn.alexb.blog.document;

import static java.nio.charset.StandardCharsets.*;
import static org.junit.jupiter.api.Assertions.*;

import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.jsoup.Jsoup;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.Charset;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 核对中文小说的编码、目录、插图、损坏格式和资源边界。
 *
 * <p>创建日期 2026-12-31。
 *
 * @author Codex
 */
class EbookImportTest {
    /** 各例只使用即时生成的合成文件。 */
    EbookImportTest() {}

    /**
     * 构建上传对象，刻意不依赖浏览器提供的 MIME。
     *
     * @param name 文件名
     * @param data 原始文件内容
     * @return 上传对象
     */
    private static MockMultipartFile file(String name, byte[] data) {
        return new MockMultipartFile("file", name, "application/octet-stream", data);
    }

    /** 支持 UTF-16、GBK 和带 BOM 的 UTF-8。多字节字符恰好跨过切分位置时也不丢字。 */
    @Test
    void decodesTextAndSplitsLongNovels() {
        String novel = "第一章 清晨\r\n小说正文 <em>按文本显示</em>\r\n第二回 夜色\r\n又一天。";
        for (var charset : List.of(UTF_8, UTF_16, Charset.forName("GBK"), Charset.forName("GB18030"))) {
            var book = EbookImport.read(file("C:\\书\\样本.TXT", novel.getBytes(charset)));
            assertEquals("样本", book.title());
            assertEquals(2, book.chapters().size());
            assertEquals("第二回 夜色", book.chapters().getLast().title());
            assertFalse(book.chapters().getFirst().html());
            assertTrue(book.chapters().getFirst().body().contains("<em>按文本显示</em>"));
        }
        String longLine = "字".repeat(27999) + "🌙" + "尾".repeat(70000);
        var book = EbookImport.read(file("长文.txt", ("\uFEFF" + longLine).getBytes(UTF_8)));
        assertEquals(4, book.chapters().size());
        assertEquals(longLine, book.chapters().stream()
                .map(c -> new String(c.body().getBytes(UTF_8), UTF_8)).reduce("", String::concat));
    }

    /**
     * 生成内存中的 EPUB。
     *
     * @param entries 包内资源
     * @return 压缩包
     * @throws IOException 写入临时压缩流失败
     */
    private static byte[] archive(Map<String, String> entries) throws IOException {
        var out = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(out)) {
            for (var item : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(item.getKey()));
                zip.write(item.getValue().getBytes(UTF_8));
                zip.closeEntry();
            }
        }
        return out.toByteArray();
    }

    /**
     * 目录顺序由 spine 决定，外部资源、事件和自带样式不进入章节。
     *
     * @throws IOException 生成样书失败
     */
    @Test
    void readsEpubInSpineOrderAndRetainsOnlyLocalImages() throws IOException {
        var bytes = archive(Map.of(
                "mimetype", "application/epub+zip",
                "META-INF/container.xml", "<container><rootfile full-path='OPS/book.opf'/></container>",
                "OPS/book.opf", """
                        <package xmlns:dc="http://purl.org/dc/elements/1.1/">
                        <metadata><dc:title>古渡</dc:title><dc:creator>小林</dc:creator></metadata>
                        <manifest><item id="first" href="chapters/z.xhtml"/>
                        <item id="last" href="chapters/a.xhtml"/>
                        <item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>
                        <spine><itemref idref="first"/><itemref idref="last"/></spine></package>
                        """,
                "OPS/toc.ncx", "<ncx><navPoint><navLabel><text>前言</text></navLabel>"
                        + "<content src='chapters/z.xhtml#start'/></navPoint></ncx>",
                "OPS/chapters/z.xhtml", """
                        <body><p class="intro" style="color:red">渡船 <strong>到了</strong></p>
                        <script>ignored</script><a href="https://example.org">链接文字</a>
                        <img src="../cover%20photo.gif" alt="插图" onload="ignored"/>
                        <img src="https://example.org/remove.png"/></body>
                        """,
                "OPS/chapters/a.xhtml", "<body><h2>尾声</h2>山中。</body>",
                "OPS/cover photo.gif", "GIF89a12345678"));
        var book = EbookImport.read(file("test.epub", bytes));
        assertEquals("古渡", book.title());
        assertEquals("小林", book.author());
        assertEquals("前言", book.chapters().getFirst().title());
        assertEquals("尾声", book.chapters().getLast().title());
        var html = Jsoup.parseBodyFragment(book.chapters().getFirst().body());
        assertEquals("到了", html.select("strong").text());
        assertTrue(html.text().contains("链接文字"));
        assertTrue(html.select("script,a,iframe,[src],[onload],[style]").isEmpty());
        assertEquals(1, html.select("img").size());
        assertEquals("1", html.select("img").attr("data-illustration"));
        assertEquals(1, book.images().size());
    }

    /**
     * 拒绝非书籍内容、损坏归档、受保护的章节及越界成员。
     *
     * @throws IOException 生成测试归档失败
     */
    @Test
    void rejectsInvalidFiles() throws IOException {
        for (var name : List.of("a.txt", "a.pdf", "a.exe", "a.epub", "a.docx", "a.mobi", "a.azw3", "a.fb2")) {
            assertThrows(IllegalArgumentException.class, () -> EbookImport.read(file(name, new byte[12])));
        }
        for (var data : List.of(archive(Map.of("../outside", "x")),
                archive(Map.of("mimetype", "application/zip")),
                archive(Map.of("META-INF/encryption.xml", "<encryption Algorithm='protected'/>")))) {
            assertThrows(IllegalArgumentException.class, () -> EbookImport.read(file("test.epub", data)));
        }
    }

    /**
     * 解析完整 PDF 的标题、实际页数并保留原文件。
     *
     * @throws IOException 创建测试 PDF 失败
     */
    @Test
    void validatesPdfPages() throws IOException {
        var out = new ByteArrayOutputStream();
        try (var pdf = new PDDocument()) {
            pdf.getDocumentInformation().setTitle("山色");
            pdf.addPage(new PDPage());
            pdf.addPage(new PDPage());
            pdf.save(out);
        }
        var book = EbookImport.read(file("文档.pdf", out.toByteArray()));
        assertEquals("山色", book.title());
        assertEquals(2, book.pages());
        assertArrayEquals(out.toByteArray(), book.source());
    }
}
