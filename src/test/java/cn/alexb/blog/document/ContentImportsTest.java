package cn.alexb.blog.document;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 使用隔离文档验证内容迁移及不受信任的压缩包和 XML 限制。
 *
 * <p>样本在测试中生成，便于分别核对内容转换与输入限制。增加导入格式时，为正文和元数据各准备可断言的内容。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
class ContentImportsTest {
    /** 由 JUnit 创建测试实例。 */
    ContentImportsTest() {}

    /**
     * 验证 HTML 的标题、正文、链接和摘要进入 Markdown，脚本不被迁移。
     *
     * @throws IOException 文件内容读取失败
     */
    @Test
    void htmlCapturesDocumentText() throws IOException {
        var document =
                ContentImports.read(
                        new MockMultipartFile(
                                "file",
                                "page.html",
                                "text/html",
                                """
                <title>标签验证</title><meta name="description" content="迁移摘要">
                <article><h2>原有章节</h2><p>站内<a href="/about/">简介</a></p>
                <p><strong>原有加粗</strong></p><script>unused()</script></article>
                """
                                        .getBytes(StandardCharsets.UTF_8)),
                        false);
        assertEquals("标签验证", document.metadata().get("title"));
        assertEquals("迁移摘要", document.metadata().get("excerpt"));
        assertTrue(document.markdown().contains("## 原有章节"));
        assertTrue(document.markdown().contains("[简介](</about/>)"));
        assertTrue(document.markdown().contains("**原有加粗**"));
        assertFalse(document.markdown().contains("unused()"));
    }

    /**
     * 验证 Word 的段落及标题样式，含文档类型声明的 XML 被拒绝。
     *
     * @throws IOException 构造隔离 Word 文件时发生错误
     */
    @Test
    void wordReadsHeadingAndRejectsDocumentType() throws IOException {
        String xml =
                """
                <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                <w:body><w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
                <w:r><w:t>Office 章节</w:t></w:r></w:p><w:p><w:r>
                <w:t>Word 正文</w:t></w:r></w:p></w:body></w:document>
                """;
        var document =
                ContentImports.read(
                        zipped("chapter.docx", Map.of("word/document.xml", xml)), false);
        assertEquals("## Office 章节\n\nWord 正文", document.markdown());
        var withType =
                zipped("chapter.docx", Map.of("word/document.xml", "<!DOCTYPE document>\n" + xml));
        assertThrows(IllegalArgumentException.class, () -> ContentImports.read(withType, false));
    }

    /**
     * 验证 Notion 单篇正文保留前置属性，同时拒绝歧义和超额展开。
     *
     * @throws IOException 构造隔离压缩包时发生错误
     */
    @Test
    void notionSingleEntryAndBoundaries() throws IOException {
        String markdown = "---\ntitle: 单篇导出\ntags: [笔记]\n---\n内容。";
        var document =
                ContentImports.read(
                        zipped(
                                "notion.zip",
                                Map.of(
                                        "Exported/单篇.md",
                                        markdown,
                                        "Exported/images/poster.txt",
                                        "附件说明")),
                        false);
        assertEquals("单篇.md", document.name());
        assertEquals(markdown, document.markdown());
        var collection = zipped("notion.zip", Map.of("one.md", "正文", "two.html", "<p>正文</p>"));
        assertThrows(IllegalArgumentException.class, () -> ContentImports.read(collection, false));
        var large =
                zipped("notion.zip", Map.of("page.md", "正文", "big.dat", "x".repeat(20_001_000)));
        assertThrows(IllegalArgumentException.class, () -> ContentImports.read(large, false));
    }

    /**
     * 在内存中构造可上传的隔离压缩文档。
     *
     * @param name 浏览器提交的文件名
     * @param entries 文档的成员路径及内容
     * @return 可直接交给导入服务的模拟文件
     * @throws IOException 打包内容失败
     */
    private MockMultipartFile zipped(String name, Map<String, String> entries) throws IOException {
        var buffer = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(buffer, StandardCharsets.UTF_8)) {
            for (var entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        }
        return new MockMultipartFile("file", name, "application/zip", buffer.toByteArray());
    }
}
