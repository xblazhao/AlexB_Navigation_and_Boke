package cn.alexb.blog.dao;

import static cn.alexb.blog.dao.Database.*;

import org.commonmark.ext.footnotes.FootnotesExtension;
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension;
import org.commonmark.ext.gfm.tables.TablesExtension;
import org.commonmark.node.*;
import org.commonmark.parser.IncludeSourceSpans;
import org.commonmark.parser.Parser;

import java.util.*;

/**
 * 将旧知识条目原地转为文章，保留原主键、别名、标签、发布时间和编辑历史。
 *
 * <p>创建日期 2026-12-31。
 *
 * @author Codex
 */
final class RetiredCatalog {
    /** 仅由显式升级命令调用。 */
    private RetiredCatalog() {}

    /** 按正文语法定位超链接，跳过图片、代码示例和普通文本。 */
    private static final Parser PARSER =
            Parser.builder()
                    .includeSourceSpans(IncludeSourceSpans.BLOCKS_AND_INLINES)
                    .extensions(List.of(TablesExtension.create(), StrikethroughExtension.create(),
                            FootnotesExtension.create()))
                    .build();

    /**
     * 在原有升级事务中迁移旧内容，重复执行时不会影响新添加的链接。
     *
     * @param db 正在升级的数据库
     */
    static void migrate(Database db) {
        var site = db.optional("DatabaseSetupMapper.retireLearningRouteSelectSite");
        var navigation = new ArrayList<>(db.jsonList(site.get("navigation")));
        if (navigation.removeIf(item -> item != null
                && string(item.get("url")).strip().matches("/knowledge/?(?:[?#].*)?"))) {
            db.update("blog_site", 1, map("navigation", db.json(navigation)));
        }
        if (DatabaseSetup.hasTable(db, "blog_editor_draft")) {
            for (var draft : db.rows("DatabaseSetupMapper.catalogDrafts")) {
                var fields = db.jsonMap(draft.get("fields"));
                if (fields != null) {
                    convert(fields);
                    db.execute("DatabaseSetupMapper.updateMediaSnapshot", "blog_editor_draft", "fields",
                            db.json(fields), map("owner_id", draft.get("owner_id"), "post_key", draft.get("post_key")));
                }
            }
        }
        for (var row : db.rows("DatabaseSetupMapper.catalogPosts")) {
            long id = number(row.remove("id"));
            convert(row);
            db.update("blog_post", id, row);
        }
    }

    /**
     * 只调整旧类型的历史快照。恢复版本或查看分享预览时也使用文章栏目。
     *
     * @param snapshot 版本或分享预览的正文快照
     * @return 是否修改过快照
     */
    static boolean snapshot(Map<String, Object> snapshot) {
        if (!"reference".equals(snapshot.get("kind"))) {
            return false;
        }
        convert(snapshot);
        return true;
    }

    /**
     * 只改写已有字段，编辑器工作副本可能只包含正文和摘要。
     *
     * @param row 旧条目、工作副本或历史快照
     */
    private static void convert(Map<String, Object> row) {
        row.replace("kind", "article");
        row.replace("get_kind_display", "文章");
        for (var field : List.of("body", "excerpt")) {
            if (row.get(field) instanceof String text) {
                row.put(field, unlink(text));
            }
        }
    }

    /**
     * 从后往前替换链接的源区间，保持其他 Markdown 字节、换行和标签内的强调或图片。
     *
     * @param source 迁移前的 Markdown 正文
     * @return 链接改为普通文字后的正文
     */
    static String unlink(String source) {
        var images = new HashSet<String>();
        var nodes = new ArrayList<Node>();
        PARSER.parse(source).accept(new AbstractVisitor() {
            /**
             * 收集超链接并识别其中嵌套的图片。
             * @param link 实际的 Markdown 链接
             */
            @Override
            public void visit(Link link) {
                nodes.add(link);
                visitChildren(link);
            }

            /**
             * 保留引用式图片共用的定义。
             * @param image 图片节点
             */
            @Override
            public void visit(Image image) {
                images.add(image.getDestination());
            }

            /**
             * 清理独立的链接定义。
             * @param definition 引用式链接定义
             */
            @Override
            public void visit(LinkReferenceDefinition definition) {
                nodes.add(definition);
            }
        });
        var result = new StringBuilder(source);
        for (var node : nodes.reversed()) {
            if (node instanceof LinkReferenceDefinition def && images.contains(def.getDestination())) {
                continue;
            }
            var spans = node.getSourceSpans();
            if (spans.isEmpty()) {
                continue;
            }
            int start = spans.getFirst().getInputIndex();
            int end = spans.getLast().getInputIndex() + spans.getLast().getLength();
            String label = "";
            if (node instanceof Link && node.getFirstChild() != null) {
                var first = node.getFirstChild().getSourceSpans();
                var last = node.getLastChild().getSourceSpans();
                if (first.isEmpty() || last.isEmpty()) {
                    // 自动链接的显示内容由解析器生成，不带独立的源位置。
                    label = node.getFirstChild() instanceof Text text ? text.getLiteral() : "";
                } else {
                    var tail = last.getLast();
                    label = source.substring(first.getFirst().getInputIndex(), tail.getInputIndex() + tail.getLength());
                }
            }
            result.replace(start, end, label);
        }
        return result.toString();
    }
}
