package cn.alexb.blog.document;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import cn.alexb.blog.web.EditorialPages;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipInputStream;

/**
 * 验证迁移下载使用合法的封装并保留可回读的正文与属性。
 *
 * <p>从实际输出的文档或压缩包检查内容和元数据。扩展格式时至少保持既有格式的往返回读行为。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
class ContentExportsTest {
    /** 用于验证迁移的含特殊字符正文。 */
    private static final String BODY = "<h2>迁移章节</h2><p><strong>正文</strong> &amp; 示例</p>";

    /** HTML、Word 和 Notion ZIP 共用的文档属性。 */
    private static final Map<String, Object> ATTRIBUTES =
            Map.of(
                    "title",
                    "中文标题 & 归档",
                    "excerpt",
                    "迁移摘要",
                    "topic",
                    "开发",
                    "tags",
                    List.of("Java"),
                    "slug",
                    "old-slug",
                    "pinned",
                    true);

    /** 文章属性在已导出的 Markdown 中的编码形式。 */
    private static final String METADATA =
            """
            {"title":"中文标题 & 归档","excerpt":"迁移摘要","topic":"开发","tags":["Java"],
            "slug":"old-slug","pinned":true}""";

    /** 由 JUnit 创建测试实例。 */
    ContentExportsTest() {}

    /**
     * 验证 HTML 标题、图片地址以及站点属性可被再次读取。
     *
     * @throws IOException 读取导出的 HTML 文件失败
     */
    @Test
    void htmlPreservesTitleAndMetadata() throws IOException {
        var html =
                ContentExports.html(
                        BODY + "<img src=\"/static/blog/diagram.png\" alt=\"图\">",
                        "https://example.test",
                        ATTRIBUTES,
                        METADATA);
        assertTrue(html.contains("<h1>中文标题 &amp; 归档</h1>"));
        assertTrue(html.contains("https://example.test/static/blog/diagram.png"));
        var article =
                ContentImports.read(file("归档.html", html.getBytes(StandardCharsets.UTF_8)), false);
        assertTrue(article.markdown().contains("## 迁移章节"));
        assertEquals(ATTRIBUTES, article.metadata());
    }

    /**
     * 核对 Office 部件、文档属性和可再次导入的文字与样式。
     *
     * @throws IOException 写入或读取测试文档失败
     */
    @Test
    void officeDocumentKeepsPartsAndMetadata() throws IOException {
        byte[] word = ContentExports.word(BODY, ATTRIBUTES, METADATA);
        var parts = entries(word);
        assertTrue(parts.get("[Content_Types].xml").contains("/word/document.xml"));
        assertTrue(parts.get("_rels/.rels").contains("word/document.xml"));
        assertTrue(parts.get("word/_rels/document.xml.rels").contains("styles.xml"));
        assertTrue(parts.get("docProps/core.xml").contains("<dc:title>中文标题 &amp; 归档</dc:title>"));
        assertTrue(parts.get("word/document.xml").contains("w:val=\"Heading2\""));
        var article = ContentImports.read(file("归档.docx", word), false);
        assertEquals("## 迁移章节\n\n**正文** & 示例", article.markdown());
        assertEquals(ATTRIBUTES, article.metadata());
    }

    /**
     * 确认 Markdown ZIP 使用 UTF-8 文件名，解包后可恢复原文和元数据。
     *
     * @throws IOException 写入或读取测试归档失败
     */
    @Test
    void notionArchiveContainsPortableMarkdown() throws IOException {
        var content = "---\n" + METADATA + "\n---\n\n原始 Markdown";
        var archive = ContentExports.notion("迁移-1", content);
        assertEquals(Map.of("迁移-1.md", content), entries(archive));
        var article = ContentImports.read(file("归档.zip", archive), false);
        var parsed = EditorialPages.importMarkdown(article.markdown());
        assertEquals(ATTRIBUTES, parsed.metadata());
        assertEquals("原始 Markdown", parsed.source());
    }

    /**
     * 将内存中的输出视为要再次导入的文件。
     *
     * @param name 迁移文件名
     * @param bytes 已生成的附件字节
     * @return 下游上传对象
     */
    private MockMultipartFile file(String name, byte[] bytes) {
        return new MockMultipartFile("file", name, "application/octet-stream", bytes);
    }

    /**
     * 以独立的 ZIP 读取器列出归档成员。
     *
     * @param bytes 已生成的归档字节
     * @return UTF-8 文件名及内容
     * @throws IOException 压缩内容读取失败
     */
    private Map<String, String> entries(byte[] bytes) throws IOException {
        var text = new LinkedHashMap<String, String>();
        try (var zip =
                new ZipInputStream(new ByteArrayInputStream(bytes), StandardCharsets.UTF_8)) {
            for (var entry = zip.getNextEntry(); entry != null; entry = zip.getNextEntry()) {
                text.put(entry.getName(), new String(zip.readAllBytes(), StandardCharsets.UTF_8));
            }
        }
        return text;
    }
}
