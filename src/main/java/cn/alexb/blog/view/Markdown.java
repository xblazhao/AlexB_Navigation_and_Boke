package cn.alexb.blog.view;

import cn.alexb.blog.manager.EquationRenderer;

import org.commonmark.ext.footnotes.FootnotesExtension;
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension;
import org.commonmark.ext.gfm.tables.TablesExtension;
import org.commonmark.ext.task.list.items.TaskListItemsExtension;
import org.commonmark.node.*;
import org.commonmark.parser.Parser;
import org.commonmark.renderer.html.HtmlRenderer;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Element;
import org.jsoup.nodes.Entities;
import org.springframework.stereotype.Component;

import java.util.*;
import java.util.regex.Pattern;

/**
 * 生成可安全放入文章或编辑器预览的 Markdown HTML。
 *
 * <p>正文页和编辑预览共用渲染规则，公式交给 {@link EquationRenderer}。改动锚点或链接提取时，同时检查文章目录与 {@link cn.alexb.blog.web.ReadingMap} 的互链。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Component
public class Markdown {
    /** 按东亚文字阅读速率计数的字符范围。 */
    private static final Pattern EAST_ASIAN = Pattern.compile("[\\u3400-\\u9fff\\u3040-\\u30ff]");

    /** 阅读时间估算中识别的拉丁字母和数字词。 */
    private static final Pattern WORD = Pattern.compile("[A-Za-z0-9]+");

    /** 标记代码关键字、字面量和注释的表达式。 */
    private static final Pattern CODE_TOKEN =
            Pattern.compile(
                    "(?<comment>//[^\\n"
                            + "]*|#[^\\n"
                            + "]*)|(?<string>\"(?:\\\\.|[^\"\\\\])*\"|'(?:\\\\.|[^'\\\\])*')|"
                            + "(?<keyword>\\b(?:abstract|assert|boolean|break|byte|case|catch|"
                            + "char|class|const|continue|def|default|do|double|else|"
                            + "enum|extends|false|final|finally|float|for|if|implements|import|"
                            + "instanceof|int|interface|long|native|new|null|"
                            + "package|private|protected|public|record|return|short|static|"
                            + "super|switch|synchronized|this|throw|throws|true|try|"
                            + "using|var|void|volatile|while|yield)\\b)|(?<number>\\b\\d+(?:\\.\\d+)?\\b)");

    /** 定位代码以外的 Markdown 公式片段。 */
    private static final Pattern MATH_MARKUP =
            Pattern.compile(
                    "(?m)(?<fence>^ {0,3}(?<fenceDelimiter>\\x60{3,}|~{3,})[^\\r\\n]*\\R"
                            + "(?s:.*?)(?:^ {0,3}\\k<fenceDelimiter>[^\\r\\n]*$|\\z))"
                            + "|(?<code>(?<ticks>\\x60+)[^\\r\\n]*?\\k<ticks>)"
                            + "|(?<escape>\\\\[^\\r\\n])"
                            + "|(?<block>^ {0,3}\\$\\$[ \\t]*\\R(?s:.*?)^ {0,3}\\$\\$[ \\t]*$)"
                            + "|(?<inline>\\$(?!\\$)[^$\r\n]{1,3001}(?<!\\\\)\\$)");

    /** 将公式交给 KaTeX 工作进程生成 MathML。 */
    private final EquationRenderer equationRenderer;

    /** 解析 Markdown 文本的 CommonMark 解析器。 */
    private final Parser parser;

    /** 将 CommonMark 语法树转换为 HTML 的渲染器。 */
    private final HtmlRenderer renderer;

    /**
     * 配置 CommonMark 解析和 HTML 输出规则，并接入公式渲染服务。
     *
     * @param equationRenderer 将数学公式转换为 MathML 的渲染器
     */
    Markdown(EquationRenderer equationRenderer) {
        this.equationRenderer = equationRenderer;
        List<org.commonmark.Extension> extensions =
                List.of(
                        TablesExtension.create(),
                        StrikethroughExtension.create(),
                        FootnotesExtension.create(),
                        TaskListItemsExtension.create());
        parser = Parser.builder().extensions(extensions).build();
        renderer =
                HtmlRenderer.builder()
                        .extensions(extensions)
                        .escapeHtml(true)
                        .sanitizeUrls(true)
                        .build();
    }

    /**
     * 正文 HTML 和目录锚点的组合结果。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param html 包含代码、公式和章节标识的正文 HTML
     * @param headings 依次包含锚点、文字和级别的目录项列表
     * @author Codex
     * @since 1.0.0
     */
    public record Result(String html, List<List<String>> headings) {}

    /**
     * 读取实际 Markdown 链接节点，排除代码示例中的链接文本。
     *
     * @param source 需要提取引用关系的 Markdown 正文
     * @return 文档中的链接目标集合，重复地址仅保留一次
     */
    public Set<String> references(String source) {
        var links = new LinkedHashSet<String>();

        // 只遍历链接节点，避免把代码块中的示例地址加入知识图谱。
        parser.parse(source)
                .accept(
                        new AbstractVisitor() {
                            /**
                             * 收集行内链接和引用式链接的目标。
                             *
                             * @param link CommonMark 访问器遇到的链接节点
                             */
                            @Override
                            public void visit(Link link) {
                                links.add(link.getDestination());
                            }
                        });
        return links;
    }

    /**
     * 转换 Markdown、目录、表格、代码及公式。
     *
     * @param source 文章、独立页或编辑器的 Markdown 文本
     * @return 可供页面展示的 HTML 及按正文顺序排列的目录项
     */
    public Result render(String source) {
        Map<String, Equation> equations = new LinkedHashMap<>();
        var matcher = MATH_MARKUP.matcher(source);
        var transformed = new StringBuilder();
        var prefix = "alexbmath" + UUID.randomUUID().toString().replace("-", "") + "n";
        while (matcher.find()) {
            boolean display = matcher.group("block") != null;
            if (!display && matcher.group("inline") == null) {
                continue;
            }
            var original = matcher.group().strip();
            var expression =
                    display
                            ? original.substring(2, original.length() - 2).strip()
                            : original.substring(1, original.length() - 1).strip();
            if (expression.isEmpty()) {
                continue;
            }
            var token = prefix + equations.size() + "z";
            equations.put(token, new Equation(expression, display, matcher.group()));
            matcher.appendReplacement(transformed, token);
        }
        matcher.appendTail(transformed);
        var document =
                Jsoup.parseBodyFragment(renderer.render(parser.parse(transformed.toString())));
        document.outputSettings().prettyPrint(false);
        List<List<String>> outline = new ArrayList<>();
        // 目录链接和正文标题共用同一个锚点。按出现顺序编号，两个同名小节也能分别跳转。
        for (Element heading : document.select("h1,h2,h3,h4,h5,h6")) {
            var anchor = "section-" + (outline.size() + 1);
            heading.attr("id", anchor);
            var headingText = heading.text();
            for (var equation : equations.entrySet()) {
                headingText = headingText.replace(equation.getKey(), equation.getValue().source());
            }
            outline.add(
                    List.of(
                            anchor,
                            headingText.replaceAll("[\u0060*_~]", ""),
                            heading.normalName()));
        }
        // 为表格单独提供横向滚动区域。手机上即使表格很宽，也不需要让整篇正文一起横向滚动。
        for (Element table : document.select("table")) {
            table.wrap("<div class=\"table-scroll\" tabindex=\"0\"></div>");
        }
        for (Element paragraph : document.select("p")) {
            if (paragraph.childrenSize() != 1 || !paragraph.ownText().isBlank()) {
                continue;
            }
            var image = paragraph.child(0);
            if (!image.normalName().equals("img") || image.attr("alt").isBlank()) {
                continue;
            }
            paragraph.tagName("figure").appendElement("figcaption").text(image.attr("alt"));
        }
        for (var code : document.select("pre > code[class^=language-]")) {
            code.html(highlight(code.wholeText()));
        }
        if (!equations.isEmpty()) {
            var placeholders = Pattern.compile(prefix + "\\d+z");
            for (var element : document.body().getAllElements()) {
                for (var attribute : element.attributes()) {
                    if (attribute.getValue().contains(prefix)) {
                        attribute.setValue(
                                placeholders
                                        .matcher(attribute.getValue())
                                        .replaceAll(
                                                match ->
                                                        java.util.regex.Matcher.quoteReplacement(
                                                                equations
                                                                        .get(match.group())
                                                                        .original())));
                    }
                }
                for (var text : element.textNodes()) {
                    if (!text.getWholeText().contains(prefix)) {
                        continue;
                    }
                    var replacements = placeholders.matcher(text.getWholeText());
                    if (element.is("code, pre, a") || element.closest("pre, code") != null) {
                        text.text(
                                replacements.replaceAll(
                                        match ->
                                                java.util.regex.Matcher.quoteReplacement(
                                                        equations.get(match.group()).original())));
                        continue;
                    }
                    int start = 0;
                    while (replacements.find()) {
                        var equation = equations.get(replacements.group());
                        var expression = equation.source();
                        String rendered =
                                expression.length() > 3000
                                        ? Pages.escape(expression)
                                        : equationRenderer.equation(expression, equation.display());
                        if (equation.display()
                                && element.is("p")
                                && element.childNodeSize() == 1
                                && text.getWholeText().equals(replacements.group())) {
                            element.tagName("div")
                                    .attr("class", "math block")
                                    .html("\n" + rendered + "\n");
                            start = -1;
                            break;
                        }
                        text.before(
                                new org.jsoup.nodes.TextNode(
                                        text.getWholeText()
                                                .substring(start, replacements.start())));
                        text.before(
                                new Element("span").attr("class", "math inline").html(rendered));
                        start = replacements.end();
                    }
                    if (start >= 0) {
                        text.text(text.getWholeText().substring(start));
                    }
                }
            }
        }
        return new Result(document.body().html(), outline);
    }

    /**
     * 等待 MathML 转换的公式及其原始 Markdown。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param source 去掉公式定界符的原始表达式
     * @param display 是否独立成块排版
     * @param original 未替换占位符前的完整公式文本
     * @author Codex
     * @since 1.0.0
     */
    private record Equation(String source, boolean display, String original) {}

    /**
     * 为适用的代码关键字与字面量加样式并转义字符。
     *
     * @param source 尚未转义的代码文本
     * @return 保留代码内容并带语法分类标记的 HTML
     */
    private String highlight(String source) {
        var matcher = CODE_TOKEN.matcher(source);
        var html = new StringBuilder();
        int start = 0;
        while (matcher.find()) {
            html.append(Entities.escape(source.substring(start, matcher.start())));
            String kind =
                    matcher.group("comment") != null
                            ? "c1"
                            : matcher.group("string") != null
                                    ? "s"
                                    : matcher.group("keyword") != null ? "k" : "mi";
            html.append("<span class=\"")
                    .append(kind)
                    .append("\">")
                    .append(Entities.escape(matcher.group()))
                    .append("</span>");
            start = matcher.end();
        }
        return html.append(Entities.escape(source.substring(start))).toString();
    }

    /**
     * 依据中日韩字符及英文词数估算阅读分钟数。
     *
     * @param source 用于统计字数的正文
     * @return 按字符和单词数估算的阅读时长，至少一分钟
     */
    public int minutes(String source) {
        return Math.max(
                1,
                (int)Math.rint(
                                EAST_ASIAN.matcher(source).results().count() / 330.0
                                        + WORD.matcher(source).results().count() / 200.0));
    }
}
