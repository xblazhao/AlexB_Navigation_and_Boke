package cn.alexb.blog.document;

import static cn.alexb.blog.dao.Database.string;

import cn.alexb.blog.view.Pages;

import org.jsoup.Jsoup;
import org.jsoup.nodes.Element;
import org.jsoup.nodes.Node;
import org.jsoup.nodes.TextNode;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 将同一篇文章生成可下载的 HTML、Word DOCX 或 Markdown ZIP。
 *
 * <p>由 {@link cn.alexb.blog.web.EditorialPages} 选择下载格式。变更导出元数据时，对照 {@link ContentImports} 和现有往返测试验证旧文件仍可读。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
public final class ContentExports {
    /** 供重新导入时识别 HTML 与 DOCX 站点扩展属性。 */
    static final String METADATA_NAME = "AlexB.ArticleMetadata";

    /** 兼容通行 DOCX 阅读器的 WordprocessingML URI。 */
    private static final String WORD_NS =
            "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

    /** 仅封装文件格式转换。 */
    private ContentExports() {}

    /**
     * 生成含标准文档信息和站点扩展信息的 HTML。
     *
     * @param html 通过文章渲染器清理后的正文
     * @param origin 站点对外地址，用于修正正文中的站内地址
     * @param metadata 可迁移的文章属性
     * @param encodedMetadata 与 Markdown 导出相同的元数据 JSON
     * @return 可在浏览器阅读和重新导入的 UTF-8 页面
     */
    public static String html(
            String html, String origin, Map<String, Object> metadata, String encodedMetadata) {
        var body = Jsoup.parseBodyFragment(html, origin + "/").body();
        for (var element : body.select("a[href], img[src]")) {
            String property = element.normalName().equals("a") ? "href" : "src";
            if (element.attr(property).startsWith("/")
                    && !element.attr(property).startsWith("//")) {
                element.attr(property, element.absUrl(property));
            }
        }
        return """
                <!doctype html>
                <html lang="zh-CN"><head><meta charset="utf-8">
                <meta name="viewport" content="width=device-width,initial-scale=1">
                <meta name="description" content="%s">
                <meta name="keywords" content="%s">
                <meta name="%s" content="%s">
                <title>%s</title></head><body><main><header><h1>%s</h1></header>
                <article>%s</article></main></body></html>
                """
                .formatted(
                        Pages.escape(metadata.get("excerpt")),
                        Pages.escape(keywords(metadata)),
                        METADATA_NAME,
                        Pages.escape(encodedMetadata),
                        Pages.escape(metadata.get("title")),
                        Pages.escape(metadata.get("title")),
                        body.html());
    }

    /**
     * 将 Markdown 内容放入 Notion 能够导入的单篇 ZIP 文档。
     *
     * @param fileName 无目录成分的导出文件名
     * @param markdown 含前置属性及正文的 Markdown
     * @return ZIP 文件字节
     * @throws IOException 无法完成归档写入
     */
    public static byte[] notion(String fileName, String markdown) throws IOException {
        return zip(Map.of(fileName + ".md", markdown));
    }

    /**
     * 生成包含正文、标题样式和文档属性的 Office Open XML 封装。
     *
     * @param html 通过文章渲染器清理后的正文
     * @param metadata 可迁移的文章属性
     * @param encodedMetadata 与 Markdown 导出共用的元数据 JSON
     * @return 带标准包关系的 DOCX 文件字节
     * @throws IOException 无法完成归档写入
     */
    public static byte[] word(String html, Map<String, Object> metadata, String encodedMetadata)
            throws IOException {
        var document = new StringBuilder();
        document.append("<w:p><w:pPr><w:pStyle w:val=\"Title\"/></w:pPr>")
                .append(run(string(metadata.get("title")), false, false, false))
                .append("</w:p>");
        for (var block : Jsoup.parseBodyFragment(html).body().childNodes()) {
            wordBlock(block, document, 0);
        }
        return zip(
                Map.of(
                        "[Content_Types].xml",
                                """
                        <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                          <Default Extension="rels"\
                         ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                          <Default Extension="xml" ContentType="application/xml"/>
                          <Override PartName="/word/document.xml"\
                         ContentType="application/vnd.openxmlformats-officedocument.\
                        wordprocessingml.document.main+xml"/>
                          <Override PartName="/word/styles.xml"\
                         ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
                          <Override PartName="/docProps/core.xml"\
                         ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
                          <Override PartName="/docProps/custom.xml"\
                         ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>
                        </Types>
                        """,
                        "_rels/.rels",
                                """
                        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                          <Relationship Id="rDocument"\
                         Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"\
                         Target="word/document.xml"/>
                          <Relationship Id="rCore"\
                         Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties"\
                         Target="docProps/core.xml"/>
                          <Relationship Id="rCustom"\
                         Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties"\
                         Target="docProps/custom.xml"/>
                        </Relationships>
                        """,
                        "word/_rels/document.xml.rels",
                                """
                        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                          <Relationship Id="rStyles"\
                         Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles"\
                         Target="styles.xml"/>
                        </Relationships>
                        """,
                        "word/document.xml",
                                """
                        <w:document xmlns:w="%s"><w:body>%s
                        <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
                        </w:body></w:document>
                        """
                                        .formatted(WORD_NS, document),
                        "word/styles.xml", wordStyles(),
                        "docProps/core.xml",
                                """
                        <cp:coreProperties\
                         xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
                          xmlns:dc="http://purl.org/dc/elements/1.1/">
                          <dc:title>%s</dc:title><dc:subject>%s</dc:subject>
                          <dc:description>%s</dc:description><cp:keywords>%s</cp:keywords>
                        </cp:coreProperties>
                        """
                                        .formatted(
                                                xml(metadata.get("title")),
                                                xml(metadata.get("topic")),
                                                xml(metadata.get("excerpt")),
                                                xml(keywords(metadata))),
                        "docProps/custom.xml",
                                """
                        <Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"
                          xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
                          <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="%s">
                            <vt:lpwstr>%s</vt:lpwstr>
                          </property>
                        </Properties>
                        """
                                        .formatted(METADATA_NAME, xml(encodedMetadata))));
    }

    /**
     * 将文档块转换为 Word 段落和标题。
     *
     * @param node 当前正文块
     * @param output 已生成的 WordprocessingML 内容
     * @param depth 当前 HTML 嵌套深度
     */
    private static void wordBlock(Node node, StringBuilder output, int depth) {
        if (depth > 64) {
            return;
        }
        if (node instanceof TextNode text) {
            if (!text.isBlank()) {
                output.append("<w:p>")
                        .append(run(text.getWholeText(), false, false, false))
                        .append("</w:p>");
            }
            return;
        }
        if (!(node instanceof Element element)) {
            return;
        }
        String tag = element.normalName();
        if (Set.of("div", "section", "article", "blockquote", "table", "thead", "tbody")
                .contains(tag)) {
            element.childNodes().forEach(child -> wordBlock(child, output, depth + 1));
        } else if (tag.equals("ul") || tag.equals("ol")) {
            int index = 0;
            for (var item : element.children()) {
                if (item.normalName().equals("li")) {
                    String prefix = tag.equals("ol") ? ++index + ". " : "• ";
                    paragraph(item, "", prefix, output);
                }
            }
        } else if (tag.equals("pre")) {
            for (String line : element.wholeText().split("\\R", -1)) {
                output.append("<w:p>").append(run(line, false, false, true)).append("</w:p>");
            }
        } else {
            String style = tag.matches("h[1-6]") ? "Heading" + tag.charAt(1) : "";
            paragraph(element, style, "", output);
        }
    }

    /**
     * 写入 Word 段落和其中的文字、换行及可表示的样式。
     *
     * @param node 段落对应的 HTML 元素
     * @param style 可选的段落样式编号
     * @param prefix 用于列表的可见序号
     * @param output 文档正文输出
     */
    private static void paragraph(Element node, String style, String prefix, StringBuilder output) {
        output.append("<w:p>");
        if (!style.isEmpty()) {
            output.append("<w:pPr><w:pStyle w:val=\"").append(style).append("\"/></w:pPr>");
        }
        if (!prefix.isEmpty()) {
            output.append(run(prefix, false, false, false));
        }
        wordInline(node, output, false, false, false, 0);
        output.append("</w:p>");
    }

    /**
     * 转换正文中的行内元素，保留粗体、斜体及代码字形。
     *
     * @param node 当前 HTML 节点
     * @param output 文档正文输出
     * @param bold 上层元素是否要求粗体
     * @param italic 上层元素是否要求斜体
     * @param code 上层元素是否为代码
     * @param depth 当前 HTML 嵌套深度
     */
    private static void wordInline(
            Node node,
            StringBuilder output,
            boolean bold,
            boolean italic,
            boolean code,
            int depth) {
        if (depth > 64) {
            return;
        }
        if (node instanceof TextNode text) {
            output.append(run(text.getWholeText(), bold, italic, code));
        } else if (node instanceof Element element) {
            String tag = element.normalName();
            if (tag.equals("br")) {
                output.append("<w:r><w:br/></w:r>");
            } else if (tag.equals("img")) {
                String alt = element.attr("alt");
                output.append(run(alt.isBlank() ? element.attr("src") : alt, bold, italic, code));
            } else {
                for (var child : node.childNodes()) {
                    wordInline(
                            child,
                            output,
                            bold || tag.equals("strong"),
                            italic || tag.equals("em"),
                            code || tag.equals("code"),
                            depth + 1);
                }
                if (tag.equals("a") && !element.attr("href").startsWith("#")) {
                    output.append(run(" (" + element.attr("href") + ")", false, false, false));
                } else if (tag.equals("td") || tag.equals("th")) {
                    output.append("<w:r><w:tab/></w:r>");
                }
            }
        }
    }

    /**
     * 形成一个保留空白的 Word 文字段。
     *
     * @param value 文本
     * @param bold 是否使用粗体
     * @param italic 是否使用斜体
     * @param code 是否使用等宽字体
     * @return 合法的 WordprocessingML 文字段
     */
    private static String run(String value, boolean bold, boolean italic, boolean code) {
        String properties =
                (bold ? "<w:b/>" : "")
                        + (italic ? "<w:i/>" : "")
                        + (code ? "<w:rFonts w:ascii=\"Consolas\" w:hAnsi=\"Consolas\"/>" : "");
        return "<w:r>"
                + (properties.isEmpty() ? "" : "<w:rPr>" + properties + "</w:rPr>")
                + "<w:t xml:space=\"preserve\">"
                + xml(value)
                + "</w:t></w:r>";
    }

    /**
     * 定义 Word 用于显示和导航的六级标题样式。
     *
     * @return 样式文档中的 WordprocessingML
     */
    private static String wordStyles() {
        var styles = new StringBuilder("<w:styles xmlns:w=\"" + WORD_NS + "\">");
        styles.append(
                "<w:style w:type=\"paragraph\" w:styleId=\"Title\"><w:name w:val=\"Title\"/>"
                        + "<w:rPr><w:b/><w:sz w:val=\"38\"/></w:rPr></w:style>");
        for (int level = 1; level <= 6; level++) {
            styles.append(
                    """
                    <w:style w:type="paragraph" w:styleId="Heading%d"><w:name w:val="heading %d"/>
                    <w:pPr><w:outlineLvl w:val="%d"/></w:pPr><w:rPr><w:b/><w:sz w:val="%d"/></w:rPr></w:style>
                    """
                            .formatted(level, level, level - 1, 34 - level * 2));
        }
        return styles.append("</w:styles>").toString();
    }

    /**
     * 生成 HTML 与 Word 文档标准属性使用的标签串。
     *
     * @param metadata 文章元数据
     * @return 以逗号分隔的标签
     */
    private static String keywords(Map<String, Object> metadata) {
        return metadata.get("tags") instanceof List<?> tags
                ? String.join(", ", tags.stream().map(item -> string(item)).toList())
                : "";
    }

    /**
     * 按 XML 1.0 的字符范围筛选文本，并转义标记。
     *
     * @param value 待写入文档的字段值
     * @return 可安全写入 XML 的文本
     */
    private static String xml(Object value) {
        var valid = new StringBuilder();
        string(value)
                .codePoints()
                .filter(
                        c ->
                                c == 9
                                        || c == 10
                                        || c == 13
                                        || c >= 32 && c <= 0xd7ff
                                        || c >= 0xe000 && c <= 0xfffd
                                        || c >= 0x10000)
                .forEach(valid::appendCodePoint);
        return Pages.escape(valid);
    }

    /**
     * 写出移动到其他站点或桌面软件时使用的内存归档。
     *
     * @param entries 归档中的 UTF-8 文本条目
     * @return 归档文件字节
     * @throws IOException 写入归档失败
     */
    private static byte[] zip(Map<String, String> entries) throws IOException {
        var saved = new ByteArrayOutputStream();
        try (var zip = new ZipOutputStream(saved, StandardCharsets.UTF_8)) {
            for (var entry : entries.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue().getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
        }
        return saved.toByteArray();
    }
}
