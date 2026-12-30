package cn.alexb.blog.document;

import cn.alexb.blog.web.EditorialPages;

import org.jsoup.Jsoup;
import org.jsoup.nodes.Element;
import org.jsoup.nodes.Node;
import org.jsoup.nodes.TextNode;
import org.springframework.web.multipart.MultipartFile;
import org.w3c.dom.Document;
import org.xml.sax.SAXException;
import org.xml.sax.helpers.DefaultHandler;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipInputStream;

import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.parsers.ParserConfigurationException;

/**
 * 将可迁移的文档转换成站内 Markdown 草稿，导入过程不解包到磁盘。
 *
 * <p>{@link EditorialPages} 将解析结果交给文章编辑页面。扩展文档格式时，保留输入限额，并检查标题、摘要和正文能否通过预填表单继续编辑。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
public final class ContentImports {
    /** 与现有 Markdown 上传入口一致的文本限制。 */
    private static final int TEXT_LIMIT = 750_000;

    /** 压缩包允许包含的小型媒体资源和文档的总体积限制。 */
    private static final int ARCHIVE_LIMIT = 8_000_000;

    /** 控制读取归档成员时累计产生的数据量。 */
    private static final int EXPANDED_LIMIT = 20_000_000;

    /** 避免遍历包含大量小文件的归档。 */
    private static final int ENTRY_LIMIT = 200;

    /** Word 主文档在 DOCX 中使用的固定位置。 */
    private static final String WORD_DOCUMENT = "word/document.xml";

    /** Word 中存放站点扩展属性的成员路径。 */
    private static final String WORD_CUSTOM = "docProps/custom.xml";

    /** 不参与迁移的 HTML 文档区块。 */
    private static final Set<String> IGNORE_HTML =
            Set.of("script", "style", "noscript", "iframe", "object", "embed", "svg", "form");

    /** 工具类只提供文件导入操作。 */
    private ContentImports() {}

    /**
     * 导入中间结果包含可保存的正文与选出的文档属性。
     *
     * <p>创建日期 2026-12-17。
     *
     * @param name 文档名，归档导入时为正文成员文件名
     * @param markdown 原始或转换后的 Markdown 正文
     * @param metadata 从文档标题和摘要读取的属性
     * @author AlexB
     * @since 1.0.0
     */
    public record Imported(String name, String markdown, Map<String, Object> metadata) {}

    /**
     * 按文件类型读取用户提交的文档。
     *
     * @param file 用户选择的上传文件
     * @param library 是否沿用只支持文本的馆藏上传入口
     * @return Markdown 正文、文件名及可用元数据
     * @throws IOException 文件无法读取或压缩包损坏
     */
    public static Imported read(MultipartFile file, boolean library) throws IOException {
        if (file == null || file.isEmpty()) {
            throw new IllegalArgumentException("请选择要导入的文档。");
        }
        String name = leaf(file.getOriginalFilename());
        String extension = extension(name);
        boolean archive = Set.of("docx", "zip").contains(extension);
        if (library && !Set.of("md", "markdown", "txt").contains(extension)) {
            throw new IllegalArgumentException("请上传 UTF-8 编码的 .md、.markdown 或 .txt 文件。");
        }
        if (file.getSize() > (archive ? ARCHIVE_LIMIT : TEXT_LIMIT)) {
            throw new IllegalArgumentException(archive ? "压缩文件最大为 8 MB。" : "文本文件最大为 750 KB。");
        }
        byte[] data = file.getBytes();
        return archive ? archive(name, data, extension.equals("docx")) : text(name, data);
    }

    /**
     * 读取 UTF-8 Markdown、纯文本或 HTML 文件。
     *
     * @param name 正文的文件名
     * @param data 文件字节
     * @return 统一的正文及可用元数据
     * @throws IOException 文本包含无效的 UTF-8 序列
     */
    private static Imported text(String name, byte[] data) throws IOException {
        String value =
                StandardCharsets.UTF_8
                        .newDecoder()
                        .decode(ByteBuffer.wrap(data))
                        .toString()
                        .replaceFirst("^\\uFEFF", "");
        return switch (extension(name)) {
            case "md", "markdown", "txt" -> new Imported(name, value, Map.of());
            case "htm", "html" -> html(name, value);
            default ->
                    throw new IllegalArgumentException(
                            "请选择 Markdown、HTML、Word DOCX 或 Notion ZIP 文件。");
        };
    }

    /**
     * 归档只读取一个正文成员，在顺序读取时检查全部成员的展开体积。
     *
     * @param name 上传压缩文件名
     * @param data 尚未展开的归档字节
     * @param word 是否使用 Word 文档固定的正文位置
     * @return 选中文档的 Markdown 内容
     * @throws IOException 归档格式错误或读取失败
     */
    private static Imported archive(String name, byte[] data, boolean word) throws IOException {
        byte[] selected = null;
        byte[] properties = null;
        String selectedName = null;
        int count = 0;
        long expanded = 0;
        try (var zip = new ZipInputStream(new ByteArrayInputStream(data), StandardCharsets.UTF_8)) {
            var buffer = new byte[8192];
            for (var entry = zip.getNextEntry(); entry != null; entry = zip.getNextEntry()) {
                String path = entry.getName().replace('\\', '/');
                if (++count > ENTRY_LIMIT
                        || path.startsWith("/")
                        || path.contains(":")
                        || Arrays.asList(path.split("/")).contains("..")) {
                    throw new IllegalArgumentException("压缩包含过多文件或无效路径。");
                }
                boolean document =
                        !entry.isDirectory()
                                && (word
                                        ? path.equals(WORD_DOCUMENT)
                                        : !path.startsWith("__MACOSX/")
                                                && Set.of("md", "markdown", "html", "htm")
                                                        .contains(extension(path)));
                if (document && selected != null) {
                    throw new IllegalArgumentException("归档中包含多个正文，请只上传一篇文档。");
                }
                boolean metadata = word && path.equals(WORD_CUSTOM);
                var output = document || metadata ? new ByteArrayOutputStream() : null;
                for (int copied; (copied = zip.read(buffer)) != -1; ) {
                    expanded += copied;
                    if (expanded > EXPANDED_LIMIT
                            || document && output.size() + copied > (word ? 2_000_000 : TEXT_LIMIT)
                            || metadata && output.size() + copied > 64_000) {
                        throw new IllegalArgumentException("压缩包或正文超过解压大小限制。");
                    }
                    if (output != null) {
                        output.write(buffer, 0, copied);
                    }
                }
                if (document) {
                    selected = output.toByteArray();
                    selectedName = leaf(path);
                } else if (metadata) {
                    properties = output.toByteArray();
                }
            }
        }
        if (selected == null) {
            throw new IllegalArgumentException(
                    word ? "DOCX 缺少主文档。" : "ZIP 中没有 Markdown 或 HTML 正文。");
        }
        return word ? word(name, selected, properties) : text(selectedName, selected);
    }

    /**
     * 保留 HTML 导出中的正文、标题及摘要，不获取网页或媒体资源。
     *
     * @param name HTML 文档名
     * @param html 已读取的 HTML 文本
     * @return Markdown 文档及标题与摘要
     */
    private static Imported html(String name, String html) {
        var document = Jsoup.parse(html);
        var article = document.selectFirst("article");
        var body = article == null ? document.body() : article;
        var metadata = new LinkedHashMap<String, Object>();
        String title = document.title();
        var heading = body.selectFirst("h1");
        if (title.isBlank() && heading != null) {
            title = heading.text();
        }
        if (!title.isBlank()) {
            metadata.put("title", title);
        }
        var description = document.selectFirst("meta[name=description]");
        if (description != null) {
            metadata.put("excerpt", description.attr("content"));
        }
        var custom = document.selectFirst("meta[name='" + ContentExports.METADATA_NAME + "']");
        if (custom != null) {
            metadata.putAll(migrationMetadata(custom.attr("content")));
        }
        return new Imported(name, children(body, 0).strip(), metadata);
    }

    /**
     * 按原顺序转换节点的子内容。
     *
     * @param node 拥有子节点的容器
     * @param depth 当前转换深度
     * @return 子节点转换后的 Markdown
     */
    private static String children(Node node, int depth) {
        var markdown = new StringBuilder();
        for (var child : node.childNodes()) {
            markdown.append(node(child, depth + 1));
        }
        return markdown.toString();
    }

    /**
     * 将常用 HTML 元素转换为可编辑的 Markdown。
     *
     * @param node 当前 HTML 节点
     * @param depth 当前转换深度
     * @return 转换后的文字或区块
     */
    private static String node(Node node, int depth) {
        if (depth > 64) {
            throw new IllegalArgumentException("HTML 文档嵌套层数过多。");
        }
        if (node instanceof TextNode text) {
            return escaped(text.getWholeText().replaceAll("\\s+", " "));
        }
        if (!(node instanceof Element element) || IGNORE_HTML.contains(element.normalName())) {
            return "";
        }
        String tag = element.normalName();
        if (tag.equals("pre")) {
            String content = element.wholeText();
            String fence = delimiter(content, 3);
            return "\n\n" + fence + "\n" + content.stripTrailing() + "\n" + fence + "\n\n";
        }
        if (Set.of("ul", "ol").contains(tag)) {
            return list(element, depth, tag.equals("ol"));
        }
        String contents = children(element, depth);
        if (tag.matches("h[1-6]")) {
            return "\n\n" + "#".repeat(tag.charAt(1) - '0') + " " + contents.strip() + "\n\n";
        }
        return switch (tag) {
            case "p", "section", "div", "article", "figure", "figcaption" ->
                    "\n\n" + contents.strip() + "\n\n";
            case "strong", "b" -> "**" + contents.strip() + "**";
            case "em", "i" -> "*" + contents.strip() + "*";
            case "del", "s" -> "~~" + contents.strip() + "~~";
            case "code" -> {
                String value = element.wholeText();
                String fence = delimiter(value, 1);
                yield fence + " " + value + " " + fence;
            }
            case "br" -> "  \n";
            case "hr" -> "\n\n---\n\n";
            case "a" -> link(contents, element.attr("href"), false);
            case "img" -> link(escaped(element.attr("alt")), element.attr("src"), true);
            case "blockquote" -> "\n\n> " + contents.strip().replace("\n", "\n> ") + "\n\n";
            case "tr" -> "\n" + contents.strip() + "\n";
            case "td", "th" -> contents.strip() + " · ";
            default -> contents;
        };
    }

    /**
     * 将 HTML 列表转换为保留顺序及缩进的 Markdown 区块。
     *
     * @param element 列表容器
     * @param depth 当前转换深度
     * @param ordered 是否为有序列表
     * @return 包含列表项的 Markdown 区块
     */
    private static String list(Element element, int depth, boolean ordered) {
        var items = new StringBuilder("\n\n");
        int index = 1;
        for (var child : element.children()) {
            if (child.normalName().equals("li")) {
                String bullet = ordered ? index++ + ". " : "- ";
                items.append(bullet)
                        .append(
                                children(child, depth)
                                        .strip()
                                        .replace("\n", "\n" + " ".repeat(bullet.length())))
                        .append('\n');
            }
        }
        return items.append('\n').toString();
    }

    /**
     * 保留允许的链接或图片目标；识别不了的目标回退成普通文字。
     *
     * @param label 已转义的文字或替代说明
     * @param target 原始链接目标
     * @param image 是否为图片
     * @return 不含不安全 URI 的 Markdown
     */
    private static String link(String label, String target, boolean image) {
        try {
            var address = URI.create(target.strip().replace(" ", "%20"));
            var scheme = address.getScheme();
            if (address.toString().isEmpty()
                    || address.getRawAuthority() != null && scheme == null
                    || scheme != null
                            && !Set.of("http", "https").contains(scheme.toLowerCase(Locale.ROOT))
                            && (image || !scheme.equalsIgnoreCase("mailto"))) {
                return label;
            }
            return (image ? "!" : "") + "[" + label + "](<" + address.toASCIIString() + ">)";
        } catch (IllegalArgumentException invalid) {
            return label;
        }
    }

    /**
     * 禁用外部实体及文档类型后读取 Word 正文，保留段落、常见标题和文本样式。
     *
     * @param name 源文档名
     * @param xml 从 DOCX 中读取的主文档字节
     * @param properties 可选的 Office 自定义属性
     * @return 转换后的正文及文档属性
     */
    private static Imported word(String name, byte[] xml, byte[] properties) {
        try {
            var document = xmlDocument(xml);
            var metadata = wordMetadata(properties);
            var paragraphs = document.getElementsByTagNameNS("*", "p");
            var body = new ArrayList<String>();
            for (int index = 0; index < paragraphs.getLength(); index++) {
                var paragraph = (org.w3c.dom.Element) paragraphs.item(index);
                if (index == 0
                        && !metadata.isEmpty()
                        && paragraphStyle(paragraph).equals("title")) {
                    continue;
                }
                String text = wordParagraph(paragraph);
                if (!text.isBlank()) {
                    body.add(text);
                }
            }
            return new Imported(name, String.join("\n\n", body), metadata);
        } catch (ParserConfigurationException | SAXException | IOException invalid) {
            throw new IllegalArgumentException("无法解析 DOCX 正文，请检查文件是否完整。");
        }
    }

    /**
     * 使用统一的安全设置读取 Office XML 中的正文和扩展属性。
     *
     * @param xml DOCX 中一个组成部分的字节
     * @return 解析后的 XML 文档
     * @throws ParserConfigurationException 运行环境无法启用所需防护
     * @throws SAXException XML 无效或含不允许的声明
     * @throws IOException XML 读取失败
     */
    private static Document xmlDocument(byte[] xml)
            throws ParserConfigurationException, SAXException, IOException {
        var factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
        factory.setXIncludeAware(false);
        factory.setExpandEntityReferences(false);
        var builder = factory.newDocumentBuilder();
        builder.setErrorHandler(new DefaultHandler());
        return builder.parse(new ByteArrayInputStream(xml));
    }

    /**
     * 读取 Word 文件中的站点扩展属性。
     *
     * @param xml Office 自定义属性组成部分，缺失时为空
     * @return 验证后可迁移的属性
     * @throws ParserConfigurationException 运行环境无法启用所需防护
     * @throws SAXException XML 无效或含不允许的声明
     * @throws IOException XML 读取失败
     */
    private static Map<String, Object> wordMetadata(byte[] xml)
            throws ParserConfigurationException, SAXException, IOException {
        if (xml != null) {
            var entries =
                    xmlDocument(xml)
                            .getElementsByTagNameNS(
                                    "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties",
                                    "property");
            for (int index = 0; index < entries.getLength(); index++) {
                var entry = (org.w3c.dom.Element) entries.item(index);
                if (ContentExports.METADATA_NAME.equals(entry.getAttribute("name"))) {
                    return migrationMetadata(entry.getTextContent().strip());
                }
            }
        }
        return Map.of();
    }

    /**
     * 复用现有元数据白名单和校验读取导出时附加的站点属性。
     *
     * @param encoded 文档中的 JSON 属性字符串
     * @return 允许用于站点导入的属性
     */
    private static Map<String, Object> migrationMetadata(String encoded) {
        return EditorialPages.importMarkdown("---\n" + encoded + "\n---\n").metadata();
    }

    /**
     * 组合 Word 段落中的文字片段及标题层级。
     *
     * @param paragraph 主文档中的段落节点
     * @return 普通段落、标题或列表项
     */
    private static String wordParagraph(org.w3c.dom.Element paragraph) {
        var runs = paragraph.getElementsByTagNameNS("*", "r");
        var content = new StringBuilder();
        for (int index = 0; index < runs.getLength(); index++) {
            var run = (org.w3c.dom.Element) runs.item(index);
            var plain = new StringBuilder();
            for (var child = run.getFirstChild(); child != null; child = child.getNextSibling()) {
                String type = child.getLocalName();
                if ("t".equals(type)) {
                    plain.append(escaped(child.getTextContent()));
                } else if ("br".equals(type) || "tab".equals(type)) {
                    plain.append("br".equals(type) ? "  \n" : " ");
                }
            }
            String text = plain.toString();
            if (!text.isBlank() && run.getElementsByTagNameNS("*", "i").getLength() > 0) {
                text = "*" + text + "*";
            }
            if (!text.isBlank() && run.getElementsByTagNameNS("*", "b").getLength() > 0) {
                text = "**" + text + "**";
            }
            content.append(text);
        }
        String title = content.toString().strip();
        String style = paragraphStyle(paragraph);
        if (!title.isBlank() && style.matches("(heading|标题)[1-6]")) {
            return "#".repeat(style.charAt(style.length() - 1) - '0') + " " + title;
        }
        return !title.isBlank() && paragraph.getElementsByTagNameNS("*", "numPr").getLength() > 0
                ? "- " + title
                : title;
    }

    /**
     * 从 Word 段落属性中读取样式编号。
     *
     * @param paragraph Word 段落节点
     * @return 归一化后的样式编号，缺失时为空字符串
     */
    private static String paragraphStyle(org.w3c.dom.Element paragraph) {
        var properties = paragraph.getElementsByTagNameNS("*", "pStyle");
        if (properties.getLength() == 0) {
            return "";
        }
        var style = (org.w3c.dom.Element) properties.item(0);
        return style.getAttributeNS(style.getNamespaceURI(), "val").toLowerCase(Locale.ROOT);
    }

    /**
     * 将源文档的 Markdown 符号保留为文字。
     *
     * @param value 源文档普通文本
     * @return 转义后的 Markdown 文字
     */
    private static String escaped(String value) {
        return value.replace("\\", "\\\\")
                .replace("[", "\\[")
                .replace("]", "\\]")
                .replace("*", "\\*")
                .replace("_", "\\_")
                .replace("`", "\\`")
                .replace("<", "&lt;")
                .replace(">", "&gt;");
    }

    /**
     * 为代码选择正文中不存在的反引号分隔符。
     *
     * @param value 待保留为代码的原文
     * @param minimum 围栏允许的最少字符数
     * @return 可包围正文的分隔符
     */
    private static String delimiter(String value, int minimum) {
        int longest = minimum - 1;
        int run = 0;
        for (int index = 0; index < value.length(); index++) {
            run = value.charAt(index) == '`' ? run + 1 : 0;
            longest = Math.max(longest, run);
        }
        return "`".repeat(longest + 1);
    }

    /**
     * 从浏览器或归档提供的路径中取显示用文件名。
     *
     * @param path 上传文件名或归档成员名
     * @return 不含路径的文件名
     */
    private static String leaf(String path) {
        String name = path == null ? "" : path.replace('\\', '/');
        return name.substring(name.lastIndexOf('/') + 1);
    }

    /**
     * 读取小写文件扩展名。
     *
     * @param name 文件名或归档成员路径
     * @return 最后一个点后的扩展名
     */
    private static String extension(String name) {
        int dot = name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }
}
