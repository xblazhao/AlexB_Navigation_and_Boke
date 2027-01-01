package cn.alexb.blog.document;

import static cn.alexb.blog.document.EbookImport.*;
import static java.nio.charset.StandardCharsets.*;

import org.jsoup.Jsoup;
import org.jsoup.nodes.Element;
import org.jsoup.parser.Parser;

import java.io.*;
import java.net.URLDecoder;
import java.util.*;
import java.util.zip.ZipInputStream;

/**
 * 读取 EPUB 2/3 的包文档、阅读顺序和本地插图。压缩内容仅在内存中解析。
 *
 * <p>创建日期 2026-12-31。
 *
 * @author Codex
 */
final class EpubImport {
    /** 解压后的整书和单项上限，防止少量压缩数据耗尽内存。 */
    private static final int EXPANDED = 128 * 1024 * 1024;

    /** 包文档与 XHTML 的单项字节数上限。 */
    private static final int DOCUMENT = 4 * 1024 * 1024;

    /** EPUB 容器声明入口。 */
    private static final String CONTAINER = "META-INF/container.xml";

    /** 仅读取单本书的工具类。 */
    private EpubImport() {}

    /**
     * 按 OPF 的 spine 顺序提取排版内容，不能用 ZIP 条目名排序。
     *
     * @param name 原文件名
     * @param source EPUB 原始字节
     * @param filenameTitle 文件名提供的后备书名
     * @return 清理过的章节和图片
     * @throws IOException 读取损坏的压缩包或文本失败
     */
    static Book read(String name, byte[] source, String filenameTitle) throws IOException {
        var files = unpack(source);
        var container = xml(files, CONTAINER);
        var root = container.selectFirst("rootfile[full-path]");
        if (root == null) {
            throw new IllegalArgumentException("EPUB 缺少书籍目录入口。");
        }
        String opf = resolve("", root.attr("full-path"));
        var book = xml(files, opf);
        String title = fallback(book.select("metadata > dc|title, metadata > title").first() == null
                ? "" : book.select("metadata > dc|title, metadata > title").first().text(), filenameTitle);
        String author = book.select("metadata > dc|creator, metadata > creator").text();
        var items = new HashMap<String, String>();
        var labels = new HashMap<String, String>();
        for (Element item : book.select("manifest > item[id][href]")) {
            var path = resolve(opf, item.attr("href"));
            items.put(item.id(), path);
            if (files.containsKey(path) && (item.attr("properties").contains("nav")
                    || item.attr("media-type").equals("application/x-dtbncx+xml"))) {
                var nav = xml(files, path);
                for (var link : nav.select("nav a[href], navPoint > content[src]")) {
                    String target = resolve(path, link.hasAttr("href") ? link.attr("href") : link.attr("src"));
                    String label = link.hasAttr("href") ? link.text() : link.parent().select("navLabel").text();
                    if (!label.isBlank()) {
                        labels.putIfAbsent(target, label);
                    }
                }
            }
        }
        var images = new ArrayList<Illustration>();
        var ids = new HashMap<String, Integer>();
        var chapters = new ArrayList<Chapter>();
        var used = new HashSet<String>();
        int total = 0;
        var spine = book.select("spine > itemref[idref]");
        if (spine.size() > MAX_SECTIONS) {
            throw new IllegalArgumentException("EPUB 章节过多，请分卷上传。");
        }
        for (Element ref : spine) {
            String path = items.get(ref.attr("idref"));
            if (path == null || !files.containsKey(path)) {
                if ("no".equals(ref.attr("linear"))) {
                    continue;
                }
                throw new IllegalArgumentException("EPUB 目录引用了缺失的章节。");
            }
            if (!used.add(path)) {
                continue;
            }
            var doc = Jsoup.parse(text(files, path));
            var body = doc.body();
            body.select("script,style,iframe,object,embed,form,template,noscript,audio,video").remove();
            for (var img : body.select("img, image")) {
                String href = img.hasAttr("src") ? img.attr("src")
                        : img.hasAttr("href") ? img.attr("href") : img.attr("xlink:href");
                String src = resolve(path, href);
                byte[] data = files.get(src);
                String type = imageType(data);
                if (type.isEmpty()) {
                    img.remove();
                    continue;
                }
                int index = ids.computeIfAbsent(src, key -> {
                    images.add(new Illustration(type, data));
                    return images.size();
                });
                String alt = img.attr("alt");
                var local = new Element("img").attr("alt", alt).attr("data-illustration", String.valueOf(index));
                var svg = img.closest("svg");
                if (svg == null) {
                    img.replaceWith(local);
                } else {
                    svg.replaceWith(local);
                }
            }
            body.select("svg,math").remove();
            if (body.text().isBlank() && body.selectFirst("img") == null) {
                continue;
            }
            var heading = body.selectFirst("h1,h2,h3,h4");
            String label = fallback(labels.get(path), heading == null ? "" : heading.text());
            if (label.isBlank()) {
                label = fallback(doc.title(), "第 " + (chapters.size() + 1) + " 节");
            }
            String content = clean(body);
            total += content.length();
            if (total > 32_000_000) {
                throw new IllegalArgumentException("EPUB 正文过长，请分卷上传。");
            }
            chapters.add(new Chapter(label.substring(0, label.offsetByCodePoints(0,
                    Math.min(160, label.codePointCount(0, label.length())))), content, true));
        }
        if (chapters.isEmpty()) {
            throw new IllegalArgumentException("未找到可阅读的 EPUB 章节，请确认文件完整且未加密。");
        }
        return new Book(name, "epub", source, title, author, 0, chapters, images);
    }

    /**
     * 按实际解压字节计算体积，拒绝重复、越界路径和受保护章节。
     *
     * @param data 上传的 EPUB
     * @return 以包内相对路径为键的内容
     * @throws IOException 无法读取完整的归档
     */
    private static Map<String, byte[]> unpack(byte[] data) throws IOException {
        var files = new HashMap<String, byte[]>();
        try (var zip = new ZipInputStream(new ByteArrayInputStream(data))) {
            int total = 0;
            int count = 0;
            byte[] buffer = new byte[16384];
            for (var entry = zip.getNextEntry(); entry != null; entry = zip.getNextEntry()) {
                var path = entry.getName();
                if (++count > 20_000 || path.startsWith("/") || path.contains("\\") || path.contains(":")
                        || path.length() > 1024 || Arrays.asList(path.split("/")).contains("..")
                        || files.containsKey(path)) {
                    throw new IllegalArgumentException("EPUB 内部路径不合法或文件过多。");
                }
                var out = new ByteArrayOutputStream();
                for (int n; (n = zip.read(buffer)) >= 0;) {
                    total += n;
                    if (total > EXPANDED || out.size() + n > 16 * 1024 * 1024) {
                        throw new IllegalArgumentException("EPUB 解压后过大，请压缩插图或分卷上传。");
                    }
                    out.write(buffer, 0, n);
                }
                if (!entry.isDirectory()) {
                    files.put(path, out.toByteArray());
                }
            }
        }
        if (files.containsKey("mimetype")
                && !"application/epub+zip".equals(new String(files.get("mimetype"), US_ASCII).strip())) {
            throw new IllegalArgumentException("文件内容不是 EPUB。");
        }
        String encryption = "META-INF/encryption.xml";
        if (files.containsKey(encryption)) {
            // EPUB 字体混淆不影响正文。只接收明文可读的内容。
            var methods = xml(files, encryption).select("[Algorithm]");
            if (methods.isEmpty() || methods.stream().anyMatch(method ->
                    !Set.of("http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC")
                            .contains(method.attr("Algorithm")))) {
                throw new IllegalArgumentException("不支持受 DRM 保护的 EPUB，请上传可直接阅读的版本。");
            }
        }
        return files;
    }

    /**
     * XML 仅做包内结构解析，Jsoup 不读取外部实体。
     *
     * @param files 归档文件索引
     * @param path 归档中的文档路径
     * @return XML 树
     * @throws IOException 文本无法读取
     */
    private static Element xml(Map<String, byte[]> files, String path) throws IOException {
        return Jsoup.parse(text(files, path), "", Parser.xmlParser());
    }

    /**
     * 对单个结构文档限制大小。
     *
     * @param files 归档文件索引
     * @param path 归档中的文档路径
     * @return 解码后的文档
     * @throws IOException 文本无法读取
     */
    private static String text(Map<String, byte[]> files, String path) throws IOException {
        byte[] content = files.get(path);
        if (content == null || content.length > DOCUMENT) {
            throw new IllegalArgumentException("EPUB 缺少必要文档或单章超过 4 MB。");
        }
        return decode(content);
    }

    /**
     * 解析包内相对地址与百分号编码，越过包根或指向外部的资源不予加载。
     *
     * @param base 章节或包文档路径
     * @param link 文件中的引用
     * @return 路径无效时为空字符串
     */
    private static String resolve(String base, String link) {
        String href;
        try {
            href = URLDecoder.decode(link.split("[?#]", 2)[0].replace("+", "%2B"), UTF_8);
        } catch (IllegalArgumentException ex) {
            return "";
        }
        if (href.isBlank() || href.startsWith("/") || href.contains(":") || href.contains("\\")) {
            return "";
        }
        var stack = new ArrayList<String>();
        String path = base.substring(0, base.lastIndexOf('/') + 1) + href;
        for (String part : path.split("/")) {
            if (part.equals("..")) {
                if (stack.isEmpty()) {
                    return "";
                }
                stack.removeLast();
            } else if (!part.isBlank() && !part.equals(".")) {
                stack.add(part);
            }
        }
        return String.join("/", stack);
    }

    /**
     * 插图只接受带相应文件头的常用位图格式。
     *
     * @param data 可能缺失的资源
     * @return 图片类型或空串
     */
    private static String imageType(byte[] data) {
        if (data == null || data.length < 12) {
            return "";
        }
        String header = new String(data, 0, 12, ISO_8859_1);
        if (header.startsWith("\u0089PNG\r\n\u001a\n")) {
            return "image/png";
        }
        if (header.startsWith("\u00ff\u00d8\u00ff")) {
            return "image/jpeg";
        }
        if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) {
            return "image/gif";
        }
        return header.startsWith("RIFF") && header.endsWith("WEBP") ? "image/webp" : "";
    }
}
