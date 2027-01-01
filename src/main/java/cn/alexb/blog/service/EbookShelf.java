package cn.alexb.blog.service;

import static cn.alexb.blog.dao.Database.*;
import static java.nio.charset.StandardCharsets.UTF_8;

import cn.alexb.blog.dao.Database;
import cn.alexb.blog.document.EbookImport.Book;

import org.springframework.stereotype.Service;

import java.util.Map;
import java.util.UUID;

/**
 * 书目和电子书分开存储，目录、插图、原件及书目在同一数据库事务内生效。
 *
 * <p>创建日期 2026-12-31。
 *
 * @author Codex
 */
@Service
public class EbookShelf {
    /** 博客关系数据库。 */
    private final Database db;

    /**
     * 使用与书目表单相同的事务连接。
     *
     * @param db 博客数据访问入口
     */
    EbookShelf(Database db) {
        this.db = db;
    }

    /**
     * 补全书名、作者和地址。保留作者输入，兼容只上传文件的操作。
     *
     * @param fields 表单字段
     * @param id 现有书目编号，新建时为空
     * @param upload 可为空的电子书
     * @param old 原始书目
     * @param errors 按表单字段存放错误
     */
    public void fill(Map<String, Object> fields, Long id, Book upload, Map<String, Object> old,
            Map<String, Object> errors) {
        if (string(fields.get("title")).isBlank()) {
            if (upload == null) {
                errors.put("title", "请填写书名或上传电子书。");
                return;
            }
            fields.put("title", limit(upload.title(), 140));
        }
        if (id == null && upload != null && string(fields.get("author")).isBlank()) {
            fields.put("author", limit(upload.author(), 100));
        }
        if (string(fields.get("slug")).isBlank()) {
            String slug = id == null ? limit(PostEditing.slugify(string(fields.get("title"))), 80)
                    : string(old.get("slug"));
            if (slug.isEmpty()) {
                slug = "book";
            }
            if (id == null && db.optional("EbookMapper.findSlug", slug) != null) {
                slug += "-" + UUID.randomUUID().toString().substring(0, 8);
            }
            fields.put("slug", slug);
        }
    }

    /**
     * 插入或更新一版文件。先锁定书目，避免两个打开的旧表单意外覆盖新版本。
     *
     * @param id 已存在的书目编号
     * @param expected 打开表单时的电子书版本，空串代表原先无文件
     * @param upload 新文件，为空表示只删除当前文件
     */
    public void replace(long id, String expected, Book upload) {
        db.transaction(() -> {
            if (db.optional("EbookMapper.lockBook", id) == null) {
                throw new IllegalArgumentException("书目已删除，请返回列表刷新。");
            }
            var current = db.optional("EbookMapper.info", id);
            // expected 来自打开编辑页时的隐藏字段。另一窗口已经换书时，应先刷新，不能把刚上传的新书删掉。
            if (!expected.equals(current == null ? "" : current.get("revision"))) {
                throw new IllegalArgumentException("电子书已经更新，请刷新后重新选择文件。");
            }
            // 删除旧原件时外键会一并清理旧章节、插图和阅读进度。若后续写入失败，事务会恢复这些数据。
            db.execute("EbookMapper.remove", id);
            if (upload == null) {
                return null;
            }
            String revision = UUID.randomUUID().toString();
            db.execute("EbookMapper.save", id, revision, upload.filename(), upload.format(), upload.source().length,
                    Math.max(upload.pages(), upload.chapters().size()), upload.source());
            // 章节和插图分别从 1 编号。读取时还要指定类型，第一章和第一张插图才不会混淆。
            int section = 0;
            for (var chapter : upload.chapters()) {
                db.execute("EbookMapper.savePart", revision, "chapter", ++section, chapter.title(),
                        chapter.html() ? "text/html" : "text/plain", chapter.body().getBytes(UTF_8));
            }
            int image = 0;
            for (var illustration : upload.images()) {
                db.execute("EbookMapper.savePart", revision, "image", ++image, "",
                        illustration.type(), illustration.bytes());
            }
            return null;
        });
    }

    /**
     * 截断过长的文件元数据，不拆分代理对。
     *
     * @param text 文档原值
     * @param max 字段字符上限
     * @return 可存储的值
     */
    private static String limit(String text, int max) {
        return text.substring(0, text.offsetByCodePoints(0, Math.min(max, text.codePointCount(0, text.length()))));
    }
}
