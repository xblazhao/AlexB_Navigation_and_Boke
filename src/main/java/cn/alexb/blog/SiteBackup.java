package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.springframework.stereotype.Service;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * 导出站点内容，并在内存中校验独立的恢复演练包。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Service
class SiteBackup {

    /** 版本清单入口。 */
    private static final String MANIFEST = "manifest.json";

    /** 导出和解压允许处理的原始数据总量。 */
    private static final int MAX_BYTES = 48 * 1024 * 1024;

    /** 单次演练的文件数上限。 */
    private static final int MAX_ENTRIES = 12_000;

    /** JSON 入口的固定名称。 */
    private static final List<String> INDEXES =
            List.of("site.json", "articles.json", "comments.json", "assets.json");

    /** 固定站点配置与分类目录。 */
    private static final List<String> CONFIG_TABLES =
            List.of(
                    "blog_site",
                    "blog_site_presentation",
                    "blog_home_tools",
                    "blog_home_profile",
                    "blog_public_address",
                    "blog_category",
                    "blog_tag",
                    "blog_page",
                    "blog_link",
                    "blog_librarybook",
                    "blog_project");

    /** 数据库访问服务。 */
    private final Database db;

    /** 整理文章关联与标签。 */
    private final BlogContent content;

    /** 复用现有 Markdown 导入格式。 */
    private final PostEditing editing;

    /** 读写清单和便携索引。 */
    private final ObjectMapper json;

    /**
     * 连接导出流程使用的数据服务。
     *
     * @param db 站点数据库
     * @param content 文章与标签服务
     * @param editing Markdown 导出服务
     * @param json JSON 映射器
     */
    SiteBackup(Database db, BlogContent content, PostEditing editing, ObjectMapper json) {
        this.db = db;
        this.content = content;
        this.editing = editing;
        this.json = json;
    }

    /**
     * 从一致快照导出配置、全部文章、评论和网盘清单。
     *
     * @return ZIP 字节
     */
    byte[] export() {
        return db.transaction(
                () -> {
                    if (db.postgres()) {
                        db.execute("set transaction isolation level repeatable read read only");
                    }
                    var files = new LinkedHashMap<String, byte[]>();
                    var site = new LinkedHashMap<String, Object>();
                    for (var table : CONFIG_TABLES) {
                        site.put(table, db.rows("select * from " + table + " order by id"));
                    }
                    int size = put(files, "site.json", jsonBytes(site), 0);
                    var articles = new ArrayList<Map<String, Object>>();
                    for (var post : content.posts("1=1")) {
                        var row = new LinkedHashMap<>(post);
                        var name = "articles/" + number(post.get("id")) + ".md";
                        size =
                                put(
                                        files,
                                        name,
                                        editing.export(post).getBytes(StandardCharsets.UTF_8),
                                        size);
                        row.remove("body");
                        row.put("markdown", name);
                        articles.add(row);
                    }
                    size =
                            put(
                                    files,
                                    "articles.json",
                                    jsonBytes(
                                            map(
                                                    "articles",
                                                    articles,
                                                    "previous_slugs",
                                                    db.rows(
                                                            "select * from blog_postslug order by"
                                                                    + " slug"))),
                                    size);
                    size =
                            put(
                                    files,
                                    "comments.json",
                                    jsonBytes(
                                            db.rows(
                                                    "select"
                                                        + " id,post_id,parent_id,name,body,status,created"
                                                        + " from blog_comment order by id")),
                                    size);
                    size =
                            put(
                                    files,
                                    "assets.json",
                                    jsonBytes(
                                            map(
                                                    "drive",
                                                            db.rows(
                                                                    "select"
                                                                        + " id,name,blob,size,created"
                                                                        + " from blog_drivefile"
                                                                        + " order by id"))),
                                    size);
                    var entries = new LinkedHashMap<String, Object>();
                    files.forEach(
                            (name, data) ->
                                    entries.put(
                                            name,
                                            map("bytes", data.length, "sha256", sha256(data))));
                    put(
                            files,
                            MANIFEST,
                            jsonBytes(
                                    map(
                                            "version",
                                            1,
                                            "created",
                                            Instant.now().toString(),
                                            "entries",
                                            entries)),
                            size);

                    var output = new ByteArrayOutputStream();
                    try (var zip = new ZipOutputStream(output, StandardCharsets.UTF_8)) {
                        for (var file : files.entrySet()) {
                            zip.putNextEntry(new ZipEntry(file.getKey()));
                            zip.write(file.getValue());
                            zip.closeEntry();
                        }
                    } catch (IOException e) {
                        throw new IllegalStateException("无法生成备份。", e);
                    }
                    return output.toByteArray();
                });
    }

    /**
     * 限制备份占用并保存一个按路径寻址的内容条目。
     *
     * @param files 已生成的条目
     * @param path 固定的安全路径
     * @param data 条目的原始内容
     * @param previousBytes 加入此文件前的原始字节数
     * @return 加入此文件后的原始字节数
     */
    private static int put(Map<String, byte[]> files, String path, byte[] data, int previousBytes) {
        if (files.size() >= MAX_ENTRIES || data.length > MAX_BYTES - previousBytes) {
            throw new IllegalArgumentException("站点内容超过便携包上限，请使用数据库备份。");
        }
        files.put(path, data);
        return previousBytes + data.length;
    }

    /**
     * 序列化一个可通过备份清单验证的结构化条目。
     *
     * @param body 站点对象或列表
     * @return UTF-8 JSON
     */
    private byte[] jsonBytes(Object body) {
        return db.json(body).getBytes(StandardCharsets.UTF_8);
    }

    /**
     * 校验条目路径、SHA-256、数量、文章和评论关系，不解压写入磁盘。
     *
     * @param upload 待演练的便携包
     * @return 可在后台展示的演练摘要
     * @throws IOException 压缩包或 JSON 不合规范时
     */
    Map<String, Object> verify(byte[] upload) throws IOException {
        var files = read(upload);
        var manifest = readJson(files.remove(MANIFEST));
        if (manifest.path("version").asInt() != 1
                || !manifest.path("entries").isObject()
                || manifest.path("entries").size() != files.size()) {
            throw new IOException("备份清单版本或条目数有误。");
        }
        for (var item : files.entrySet()) {
            var entry = manifest.path("entries").path(item.getKey());
            if (entry.path("bytes").asLong(-1) != item.getValue().length
                    || !entry.path("sha256").asText().equals(sha256(item.getValue()))) {
                throw new IOException("条目大小或校验和有误。");
            }
        }
        var configs = readJson(files.get("site.json"));
        var articles = readJson(files.get("articles.json")).path("articles");
        var comments = readJson(files.get("comments.json"));
        var assets = readJson(files.get("assets.json"));
        if (!configs.isObject()
                || CONFIG_TABLES.stream().anyMatch(table -> !configs.path(table).isArray())
                || !articles.isArray()
                || !comments.isArray()
                || !assets.path("drive").isArray()) {
            throw new IOException("站点索引的格式有误。");
        }
        for (var link : configs.path("blog_link")) {
            String name = link.path("name").asText("").strip();
            String url = link.path("url").asText("");
            String description = link.path("description").asText("");
            if (!link.path("name").isTextual()
                    || !link.path("url").isTextual()
                    || !link.path("description").isTextual()
                    || name.isEmpty()
                    || name.codePointCount(0, name.length()) > 70
                    || description.codePointCount(0, description.length()) > 180
                    || ExternalUrls.normalize(url).isEmpty()
                    || !link.path("order").isIntegralNumber()
                    || link.path("order").asLong(-1) < 0) {
                throw new IOException("友链字段无效，请检查名称、网址、简介和排序值。");
            }
        }
        var posts = new HashSet<Long>();
        for (var article : articles) {
            long id = article.path("id").asLong(-1);
            var path = article.path("markdown").asText();
            var data = files.get(path);
            if (id <= 0
                    || !posts.add(id)
                    || !path.equals("articles/" + id + ".md")
                    || data == null
                    || !new String(data, StandardCharsets.UTF_8).startsWith("---\n")) {
                throw new IOException("文章索引与 Markdown 不一致。");
            }
        }
        if (files.size() != INDEXES.size() + articles.size()) {
            throw new IOException("存在未被文章索引引用的文件。");
        }
        var commentsByPost = new LinkedHashMap<Long, Long>();
        for (var comment : comments) {
            long id = comment.path("id").asLong(-1);
            long post = comment.path("post_id").asLong(-1);
            if (id <= 0 || !posts.contains(post) || commentsByPost.putIfAbsent(id, post) != null) {
                throw new IOException("评论引用的文章不存在或评论编号重复。");
            }
        }
        for (var comment : comments) {
            JsonNode parent = comment.path("parent_id");
            if (!parent.isNull()
                    && !Long.valueOf(comment.path("post_id").asLong())
                            .equals(commentsByPost.get(parent.asLong()))) {
                throw new IOException("评论的回复关系有误。");
            }
        }
        return map(
                "created",
                manifest.path("created").asText(),
                "articles",
                articles.size(),
                "comments",
                comments.size(),
                "drive",
                assets.path("drive").size());
    }

    /**
     * 确保演练的结构化条目是单个完整 JSON 文档。
     *
     * @param bytes 已经校验过摘要的条目内容
     * @return 已解析的 JSON 节点
     * @throws IOException 文档缺失、为空或具有多余内容时
     */
    private JsonNode readJson(byte[] bytes) throws IOException {
        JsonNode node =
                json.reader()
                        .with(
                                com.fasterxml.jackson.databind.DeserializationFeature
                                        .FAIL_ON_TRAILING_TOKENS)
                        .readTree(bytes);
        if (node == null || node.isNull() || node.isMissingNode()) {
            throw new IOException("归档 JSON 条目为空。");
        }
        return node;
    }

    /**
     * 仅接受本格式的固定路径，并按累计实际解压字节限制输入。
     *
     * @param upload 待检查的 ZIP
     * @return 文件名和字节映射
     * @throws IOException 无法读取 ZIP 或条目不合规范时
     */
    private static Map<String, byte[]> read(byte[] upload) throws IOException {
        if (upload.length == 0 || upload.length > MAX_BYTES) {
            throw new IOException("请选择小于 48 MB 的备份 ZIP。");
        }
        Set<String> fixed = new HashSet<>(INDEXES);
        fixed.add(MANIFEST);
        var files = new LinkedHashMap<String, byte[]>();
        int remaining = MAX_BYTES;
        try (var zip =
                new ZipInputStream(new ByteArrayInputStream(upload), StandardCharsets.UTF_8)) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                var name = entry.getName();
                if (entry.isDirectory()
                        || (!fixed.contains(name)
                                && !name.matches("articles/[1-9][0-9]{0,18}\\.md"))
                        || files.size() >= MAX_ENTRIES
                        || files.containsKey(name)) {
                    throw new IOException("压缩包含有无效路径或重复条目。");
                }
                byte[] data = zip.readNBytes(remaining + 1);
                if (data.length > remaining) {
                    throw new IOException("备份解压后超过 48 MB。");
                }
                remaining -= data.length;
                files.put(name, data);
            }
        }
        if (!files.keySet().containsAll(fixed)) {
            throw new IOException("压缩包缺少清单或站点索引。");
        }
        return files;
    }

    /**
     * 生成跨平台统一的十六进制校验值。
     *
     * @param bytes 原始条目
     * @return SHA-256 的小写十六进制值
     */
    private static String sha256(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("运行环境缺少 SHA-256。", e);
        }
    }
}
