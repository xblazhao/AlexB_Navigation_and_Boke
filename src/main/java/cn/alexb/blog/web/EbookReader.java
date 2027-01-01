package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.*;
import static java.nio.charset.StandardCharsets.UTF_8;

import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.view.Pages;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

import java.io.IOException;
import java.util.Map;

/**
 * 公开馆藏阅读与账号进度。目录随页面加载，正文和图片按需获取，PDF 支持字节范围。
 *
 * <p>创建日期 2026-12-31。
 *
 * @author Codex
 */
@RestController
class EbookReader {
    /** 读取电子书与书目信息。 */
    private final Database db;

    /** 博客页面模型与错误页。 */
    private final Pages pages;

    /** 校验原件下载权限与进度所属账号。 */
    private final SessionGate access;

    /**
     * 接入同站数据库、权限和站点模板。
     *
     * @param db 数据访问入口
     * @param pages 公共视图
     * @param access 当前账号
     */
    EbookReader(Database db, Pages pages, SessionGate access) {
        this.db = db;
        this.pages = pages;
        this.access = access;
    }

    /**
     * 读取当前书目对应版本，旧地址沿用书目重定向。
     *
     * @param request 阅读页面请求
     * @param slug 书目别名
     * @return 阅读页或未找到页面
     */
    @GetMapping("/library/{slug}/read/")
    ResponseEntity<String> read(HttpServletRequest request, @PathVariable String slug) {
        var book = BlogContent.book(db.optional("CatalogPagesMapper.librarySelectLibrarybook", slug));
        if (book == null) {
            var old = db.optional("CatalogPagesMapper.oldSlugSelectSlugRedirect", "librarybook", slug);
            String target = old == null ? "" : string(old.get("target"));
            if (target.matches("(?U)/library/[\\w-]+/")) {
                return ReaderPages.redirect("/library/" + BlogContent.path(target.split("/")[2]) + "/read/");
            }
        }
        // 只有书目也能出现在图书馆。进入阅读页则必须有上传文件，revision 用来标识这一版文件。
        if (book == null || book.get("revision") == null) {
            return pages.missing(request);
        }
        var revision = book.get("revision");
        long owner = access.guestView(request) ? 0 : access.user(request).id();
        // 首次打开只传书籍信息、目录和当前读者的位置。翻页请求由前端 EbookReader.vue 根据文件类型发起。
        return pages.page(request, "blog-ebook", map(
                "title", book.get("title"), "book", book, "route_name", "library_book",
                "chapters", db.rows("EbookMapper.directory", revision),
                "book_owner", Long.toString(owner), "book_progress",
                owner > 0 ? db.optional("EbookMapper.progress", owner, revision) : null,
                "noindex", true), 200, Map.of("Cache-Control", "private, no-store"));
    }

    /**
     * 只向当前登录读者写入对应版本的进度，换号或文件替换时拒绝旧页面。
     *
     * @param request 带有 CSRF 和账号会话的阅读请求
     * @param owner 页面打开时的账号
     * @param revision 文件版本
     * @param chapter 页码或章节号，从一开始
     * @param fraction 当前页的相对位置，万分比
     * @param changed 浏览器上次阅读时刻
     * @return 成功、会话已变化或输入有误
     */
    @PostMapping("/account/ebook-progress/")
    ResponseEntity<Void> progress(HttpServletRequest request, @RequestParam long owner, @RequestParam String revision,
            @RequestParam int chapter, @RequestParam int fraction, @RequestParam long changed) {
        // 读者可能在另一个标签页切换了账号。保存前比对本页原来的读者，避免把进度写到新账号下。
        if (owner <= 0 || access.user(request).id() != owner || access.guestView(request)) {
            return ResponseEntity.status(403).build();
        }
        long now = System.currentTimeMillis();
        // chapter 从 1 开始，PDF 对应页码，文本对应章节号。fraction 为节内滚动位置，5000 代表一半。
        if (chapter < 1 || chapter > 1_000_000 || fraction < 0 || fraction > 10_000
                || changed < 1 || changed > now + 300_000 || revision.length() != 36) {
            return ResponseEntity.badRequest().build();
        }
        int saved = db.execute("EbookMapper.saveProgress", owner, revision, chapter, fraction, changed);
        return saved > 0 ? ResponseEntity.noContent().build() : ResponseEntity.status(409).build();
    }

    /**
     * 按目录序号返回一节。正文以 JSON 包装，不作为独立的网页执行。
     *
     * @param revision 书籍版本
     * @param index 章节序号
     * @return 标明正文格式的 JSON，版本或章节不存在时返回 404
     */
    @GetMapping("/library/files/{revision}/chapter/{index}/")
    ResponseEntity<?> chapter(@PathVariable String revision, @PathVariable int index) {
        var row = db.optional("EbookMapper.part", revision, "chapter", index);
        if (row == null) {
            return ResponseEntity.notFound().build();
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(map(
                "html", "text/html".equals(row.get("mime")), "body", new String((byte[]) row.get("content"), UTF_8)));
    }

    /**
     * 只返回经导入器识别的位图，不根据 URL 猜测文件路径和类型。
     *
     * @param revision 书籍版本
     * @param index 插图序号
     * @return 图片或不存在
     */
    @GetMapping("/library/files/{revision}/image/{index}/")
    ResponseEntity<byte[]> image(@PathVariable String revision, @PathVariable int index) {
        var row = db.optional("EbookMapper.part", revision, "image", index);
        if (row == null) {
            return ResponseEntity.notFound().build();
        }
        return ResponseEntity.ok().contentType(MediaType.parseMediaType(string(row.get("mime"))))
                .header("X-Content-Type-Options", "nosniff").cacheControl(CacheControl.noCache())
                .body((byte[]) row.get("content"));
    }

    /**
     * 前台只读取需要本地解析的 PDF、MOBI 和 AZW3，不暴露 EPUB 原始 HTML 等其他文档。
     *
     * @param req 浏览器请求
     * @param revision 文件版本
     * @return 完整字节或一个有效的字节区间
     */
    @GetMapping("/library/files/{revision}/source/")
    ResponseEntity<StreamingResponseBody> source(HttpServletRequest req, @PathVariable String revision) {
        var row = db.optional("EbookMapper.binaryInfo", revision);
        if (row == null) {
            return ResponseEntity.notFound().build();
        }
        return stream(req, revision, row, false);
    }

    /**
     * 管理员从书目页取回原件。
     *
     * @param req 当前管理请求
     * @param id 书目主键
     * @return 原文件，拒绝未授权人员读取
     */
    @GetMapping("/admin/blog/librarybook/{id}/original/")
    ResponseEntity<StreamingResponseBody> original(HttpServletRequest req, @PathVariable long id) {
        if (!access.user(req).view("librarybook")) {
            return ResponseEntity.status(403).build();
        }
        var row = db.optional("EbookMapper.info", id);
        if (row == null) {
            return ResponseEntity.notFound().build();
        }
        return stream(req, string(row.get("revision")), row, true);
    }

    /**
     * 分块读取原件，单个慢连接无需长时间持有数据库连接。
     *
     * @param req 原始请求及范围头
     * @param revision 已核实的版本号
     * @param row 不包含原件数据的文件信息
     * @param download 是否为后台下载
     * @return 附带范围、长度和媒体类型的响应
     */
    private ResponseEntity<StreamingResponseBody> stream(HttpServletRequest req, String revision,
            Map<String, Object> row, boolean download) {
        long size = number(row.get("size"));
        String range = req.getHeader(HttpHeaders.RANGE);
        long start = 0;
        long end = size - 1;
        if (range != null) {
            try {
                var ranges = HttpRange.parseRanges(range);
                if (ranges.size() != 1) {
                    throw new IllegalArgumentException();
                }
                start = ranges.getFirst().getRangeStart(size);
                end = ranges.getFirst().getRangeEnd(size);
                if (start < 0 || start > end || end >= size) {
                    throw new IllegalArgumentException();
                }
            } catch (IllegalArgumentException e) {
                return ResponseEntity.status(416).header(HttpHeaders.CONTENT_RANGE, "bytes */" + size).build();
            }
        }
        var response = ResponseEntity.status(range == null ? 200 : 206).header(HttpHeaders.ACCEPT_RANGES, "bytes")
                .header("X-Content-Type-Options", "nosniff").header("Content-Security-Policy", "default-src 'none'")
                .contentType(!download && "pdf".equals(row.get("format"))
                        ? MediaType.APPLICATION_PDF : MediaType.APPLICATION_OCTET_STREAM)
                .cacheControl(CacheControl.noStore()).contentLength(end - start + 1);
        if (download) {
            response.header(HttpHeaders.CONTENT_DISPOSITION,
                    ContentDisposition.attachment().filename(string(row.get("filename")), UTF_8).build().toString());
        }
        if (range != null) {
            response.header(HttpHeaders.CONTENT_RANGE, "bytes " + start + "-" + end + "/" + size);
        }
        if (req.getMethod().equals("HEAD")) {
            return response.build();
        }
        int first = (int) start;
        int last = (int) end;
        return response.body(out -> {
            for (int offset = first; offset <= last;) {
                int length = Math.min(1024 * 1024, last - offset + 1);
                var data = db.optional("EbookMapper.sourceRange", revision, offset + 1, length);
                if (data == null || ((byte[]) data.get("content")).length != length) {
                    throw new IOException("电子书文件已更换或移除。");
                }
                out.write((byte[]) data.get("content"));
                offset += length;
            }
        });
    }
}
