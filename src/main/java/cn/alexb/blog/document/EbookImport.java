package cn.alexb.blog.document;

import static java.nio.charset.StandardCharsets.*;

import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.encryption.InvalidPasswordException;
import org.commonmark.parser.Parser;
import org.commonmark.renderer.html.HtmlRenderer;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Element;
import org.jsoup.safety.Safelist;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.util.*;
import java.util.regex.Pattern;

/**
 * 电子书上传时解析一次。纯文本按章拆分，排版文档仅保留阅读所需的静态标记。
 *
 * <p>创建日期 2026-12-31。
 *
 * @author Codex
 */
public final class EbookImport {
    /** 上传表单、客户端提示与服务端校验共用的格式和大小限制，单位为 MiB。 */
    public static final Map<String, Integer> LIMITS = Map.ofEntries(
            Map.entry("txt", 24), Map.entry("epub", 48), Map.entry("pdf", 96),
            Map.entry("mobi", 48), Map.entry("azw3", 48), Map.entry("fb2", 8),
            Map.entry("md", 8), Map.entry("markdown", 8), Map.entry("docx", 8),
            Map.entry("htm", 8), Map.entry("html", 8));

    /** 中文章回、英文 Chapter 及 Markdown 标题。 */
    private static final Pattern HEADING = Pattern.compile(
            "(?iu)^(?:第[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟\\d０-９\\s]{1,24}[章节回卷部篇集幕话]"
                    + "|(?:chapter|part|book|volume)\\s+[\\divxlcdm]+\\b"
                    + "|(?:楔子|序章|序言|前言|序幕|引子|尾声|终章|后记|番外)(?:\\s|$|[：:·一二三四五六七八九十\\d])"
                    + "|#{1,3}\\s+).*");

    /** 一次只下载一个阅读片段。无换行的长文本也需拆分。 */
    private static final int SECTION_SIZE = 28_000;

    /** 单本书的目录大小上限。 */
    static final int MAX_SECTIONS = 12_000;

    /** 清理后只允许书籍正文结构，原始脚本、样式、链接和来源网址均不带入站点。 */
    private static final Safelist TAGS = new Safelist().addTags(
            "p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "div", "section", "article", "em", "i",
            "b", "strong", "s", "u", "sub", "sup", "blockquote", "ol", "ul", "li", "hr", "code", "pre",
            "figure", "figcaption", "ruby", "rt", "rp", "table", "thead", "tbody", "tr", "th", "td",
            "img").addAttributes("img", "alt", "data-illustration");

    /** 由上传入口调用静态方法。 */
    private EbookImport() {}

    /**
     * 已解析的章节，纯文本原样保存，排版章节使用清理后的 HTML。
     *
     * <p>创建日期 2026-12-31。
     *
     * @param title 目录名
     * @param body 该节正文
     * @param html 是否包含清理后的排版标记
     * @author Codex
     */
    public record Chapter(String title, String body, boolean html) {}

    /**
     * EPUB 中实际被章节引用的栅格图片。
     *
     * <p>创建日期 2026-12-31。
     *
     * @param type 校验过的图片媒体类型
     * @param bytes 图片字节
     * @author Codex
     */
    public record Illustration(String type, byte[] bytes) {}

    /**
     * 通过格式和体积校验的上传结果。PDF 和 Kindle 格式由前端按原文件阅读。
     *
     * <p>创建日期 2026-12-31。
     *
     * @param filename 上传原名，不含路径
     * @param format 统一的小写格式
     * @param source 原始文件
     * @param title 建议书名
     * @param author 建议作者
     * @param pages PDF 页数
     * @param chapters 目录和正文
     * @param images EPUB 内部插图
     * @author Codex
     */
    public record Book(String filename, String format, byte[] source, String title, String author,
            int pages, List<Chapter> chapters, List<Illustration> images) {}

    /**
     * 解析并校验上传文件，失败时尚未修改数据库。
     *
     * @param file 有效的上传文件
     * @return 书籍内容及建议的元数据
     */
    public static Book read(MultipartFile file) {
        if (file == null || file.isEmpty()) {
            throw new IllegalArgumentException("请上传非空的电子书文件。");
        }
        String name = Objects.toString(file.getOriginalFilename(), "").replace('\\', '/');
        name = name.substring(name.lastIndexOf('/') + 1).replaceAll("\\p{Cc}", "").strip();
        int dot = name.lastIndexOf('.');
        String format = name.substring(dot + 1).toLowerCase(Locale.ROOT);
        if (dot < 1 || name.length() > 255 || !LIMITS.containsKey(format)) {
            throw new IllegalArgumentException("请使用支持的电子书格式，并检查文件名。");
        }
        int mb = LIMITS.get(format);
        if (file.getSize() > mb * 1024L * 1024L) {
            throw new IllegalArgumentException(format.toUpperCase(Locale.ROOT) + " 文件不能超过 " + mb + " MB。");
        }
        try {
            var source = file.getBytes();
            var title = fallback(name.substring(0, dot), "未命名书目");
            // EPUB 在服务端拆分成章节和插图。PDF 和 Kindle 保留原文件结构，前端阅读器再按格式处理。
            if (format.equals("epub")) {
                return EpubImport.read(name, source, title);
            }
            if (format.equals("pdf")) {
                return pdf(name, source, title);
            }
            if (Set.of("mobi", "azw3").contains(format)) {
                // 此处只验证容器。目录由浏览器里的 kindle-worker.js 解析，因此这里返回的章节列表为空。
                validateKindle(source);
                return new Book(name, format, source, title, "", 0, List.of(), List.of());
            }
            List<Chapter> chapters;
            if (format.equals("txt")) {
                chapters = split(decode(source), false);
            } else if (format.equals("fb2")) {
                var xml = Jsoup.parse(decode(source), "", org.jsoup.parser.Parser.xmlParser());
                if (xml.selectFirst("FictionBook > body") == null) {
                    throw new IllegalArgumentException("无法识别 FB2 正文。");
                }
                title = fallback(xml.select("title-info > book-title").text(), title);
                var text = new StringBuilder();
                for (var p : xml.select("FictionBook > body p, FictionBook > body subtitle")) {
                    text.append(p.text()).append('\n');
                }
                chapters = split(text.toString(), false);
            } else if (format.equals("html") || format.equals("htm")) {
                var doc = Jsoup.parse(decode(source));
                title = fallback(doc.title(), title);
                doc.select("img,script,style,iframe,object,form,svg,template,noscript").remove();
                if (doc.body().text().isBlank()) {
                    throw new IllegalArgumentException("HTML 没有可阅读的正文。");
                }
                var outline = new ArrayList<Chapter>();
                var part = new Element("div");
                String label = "正文";
                for (var node : doc.body().childNodesCopy()) {
                    if (node instanceof Element heading && heading.is("h1,h2,h3") && !heading.text().isBlank()) {
                        if (!part.text().isBlank()) {
                            outline.add(new Chapter(label, clean(part), true));
                            part = new Element("div");
                        }
                        label = heading.text();
                    }
                    part.appendChild(node);
                    if (outline.size() > MAX_SECTIONS) {
                        throw new IllegalArgumentException("章节过多，请分卷上传。");
                    }
                }
                if (!part.text().isBlank()) {
                    outline.add(new Chapter(label, clean(part), true));
                }
                chapters = outline;
            } else {
                String text = format.equals("docx") ? ContentImports.read(file, false).markdown() : decode(source);
                chapters = split(text, true);
            }
            return new Book(name, format, source, title, "", 0, chapters, List.of());
        } catch (InvalidPasswordException ex) {
            throw new IllegalArgumentException("PDF 需要密码，请上传可直接阅读的文件。");
        } catch (IOException ex) {
            throw new IllegalArgumentException("文件无法解析，请检查格式、编码和文件完整性。", ex);
        }
    }

    /**
     * 有建议值时优先使用，缺失时采用文件名。
     *
     * @param value 文档提供的值
     * @param fallback 文件名
     * @return 去除控制字符的文本
     */
    static String fallback(String value, String fallback) {
        String text = Objects.toString(value, "").replaceAll("\\p{Cc}", "").strip();
        return text.isEmpty() ? fallback : text;
    }

    /**
     * PDFBox 校验目录和页数，拒绝加密或空文档。
     *
     * @param name 上传文件名
     * @param data 原文件
     * @param title 文件名推导的书名
     * @return 带页数的 PDF
     * @throws IOException 无法读取 PDF 结构
     */
    private static Book pdf(String name, byte[] data, String title) throws IOException {
        if (!new String(data, 0, Math.min(1024, data.length), ISO_8859_1).contains("%PDF-")) {
            throw new IllegalArgumentException("文件内容不是 PDF。");
        }
        try (var pdf = Loader.loadPDF(data)) {
            if (pdf.isEncrypted() || pdf.getNumberOfPages() < 1) {
                throw new IllegalArgumentException("请上传未加密且有正文的 PDF。");
            }
            var info = pdf.getDocumentInformation();
            return new Book(name, "pdf", data, fallback(info.getTitle(), title),
                    fallback(info.getAuthor(), ""), pdf.getNumberOfPages(), List.of(), List.of());
        }
    }

    /**
     * 核对 Palm 容器、首条记录和 MOBI 文档头，拒绝加密、截断和空书。
     *
     * @param data 上传的 MOBI 或 AZW3
     */
    private static void validateKindle(byte[] data) {
        var buffer = ByteBuffer.wrap(data);
        boolean valid = data.length > 110 && new String(data, 60, 8, ISO_8859_1).equals("BOOKMOBI");
        int count = valid ? Short.toUnsignedInt(buffer.getShort(76)) : 0;
        int first = valid ? buffer.getInt(78) : 0;
        if (count < 2 || first < 78 + count * 8 || first > data.length - 248
                || buffer.getInt(86) < first + 248 || buffer.getInt(86) >= data.length
                || Short.toUnsignedInt(buffer.getShort(first + 8)) >= count || buffer.getShort(first + 8) == 0
                || !new String(data, first + 16, 4, ISO_8859_1).equals("MOBI")
                || buffer.getShort(first + 12) != 0 || buffer.getInt(first + 4) <= 0
                || buffer.getInt(first + 4) > 128 * 1024 * 1024
                || !Set.of(1, 2, 17480).contains(Short.toUnsignedInt(buffer.getShort(first)))) {
            throw new IllegalArgumentException("请上传完整、无 DRM 保护的 MOBI 或 AZW3。");
        }
        int previous = first;
        for (int i = 1; i < count; i++) {
            int offset = buffer.getInt(78 + i * 8);
            if (offset < previous || offset > data.length) {
                throw new IllegalArgumentException("Kindle 文件记录不完整。");
            }
            previous = offset;
        }
    }

    /**
     * 严格解码 UTF-8、带 BOM 的 UTF-16，兼容旧版中文小说常用的 GBK 和 GB18030。
     *
     * @param data 文本字节
     * @return 统一换行的 Unicode 正文
     * @throws CharacterCodingException 所有候选编码均无法正确解码
     */
    static String decode(byte[] data) throws CharacterCodingException {
        boolean unicode = data.length >= 2 && (data[0] == -1 && data[1] == -2 || data[0] == -2 && data[1] == -1);
        String text;
        try {
            text = (unicode ? UTF_16 : UTF_8).newDecoder().decode(ByteBuffer.wrap(data)).toString();
        } catch (CharacterCodingException ex) {
            if (unicode) {
                throw ex;
            }
            text = Charset.forName("GB18030").newDecoder().decode(ByteBuffer.wrap(data)).toString();
        }
        if (text.chars().anyMatch(c -> c < 32 && c != 9 && c != 10 && c != 12 && c != 13)) {
            throw new IllegalArgumentException("文本中含有二进制内容，请检查文件类型。");
        }
        return text.replaceFirst("^\uFEFF", "").replace("\r\n", "\n").replace('\r', '\n').replace('\f', '\n');
    }

    /**
     * 提取章节并在长段落处安全分页，保留无章节小说及序言。
     *
     * @param text 已解码的正文
     * @param markdown 是否将各节转换为受限的 Markdown 排版
     * @return 顺序章节
     */
    private static List<Chapter> split(String text, boolean markdown) {
        if (text.isBlank()) {
            throw new IllegalArgumentException("电子书没有可阅读的正文。");
        }
        var chapters = new ArrayList<Chapter>();
        var parser = markdown ? Parser.builder().build() : null;
        var renderer = markdown ? HtmlRenderer.builder().escapeHtml(true).sanitizeUrls(true).build() : null;
        int start = 0;
        String title = "";
        for (int i = 0; i < text.length();) {
            int end = text.indexOf('\n', i);
            end = end < 0 ? text.length() : end + 1;
            String line = end - i <= 120 ? text.substring(i, end).strip() : "";
            boolean heading = HEADING.matcher(line).matches();
            if ((heading || end - start > SECTION_SIZE) && i > start) {
                add(chapters, title, text.substring(start, i), parser, renderer);
                start = i;
            }
            if (heading) {
                title = line.replaceFirst("^#+\\s+", "");
            }
            while (end - start > SECTION_SIZE) {
                int cut = start + SECTION_SIZE;
                if (Character.isHighSurrogate(text.charAt(cut - 1))) {
                    cut--;
                }
                add(chapters, title, text.substring(start, cut), parser, renderer);
                start = cut;
            }
            i = end;
        }
        add(chapters, title, text.substring(start), parser, renderer);
        return chapters;
    }

    /**
     * 只收录有内容的片段并生成缺省目录名。
     *
     * @param chapters 已处理的章节
     * @param heading 所属章节标题
     * @param body 当前片段
     * @param parser 可选的 Markdown 解析器
     * @param renderer 可选的 HTML 渲染器
     */
    private static void add(List<Chapter> chapters, String heading, String body, Parser parser, HtmlRenderer renderer) {
        if (body.isBlank()) {
            return;
        }
        if (chapters.size() >= MAX_SECTIONS) {
            throw new IllegalArgumentException("章节过多，请分卷上传。");
        }
        String title = heading.isEmpty() ? "正文 " + (chapters.size() + 1) : heading;
        if (parser != null) {
            Element content = Jsoup.parseBodyFragment(renderer.render(parser.parse(body))).body();
            content.select("img").remove();
            body = clean(content);
        }
        chapters.add(new Chapter(title, body, parser != null));
    }

    /**
     * 只保留静态排版。图片位置由导入器分配编号，客户端按本站相同版本的资源地址读取。
     *
     * @param body 经预处理的文档主体
     * @return 仅包含许可标签与插图编号的正文
     */
    static String clean(Element body) {
        return Jsoup.clean(body.html(), "", TAGS, new org.jsoup.nodes.Document.OutputSettings().prettyPrint(false));
    }
}
