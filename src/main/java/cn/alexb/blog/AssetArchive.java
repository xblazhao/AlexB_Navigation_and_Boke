package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import com.mongodb.client.MongoCollection;
import com.mongodb.client.model.Filters;

import org.bson.Document;
import org.springframework.stereotype.Service;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.LocalDate;
import java.util.*;
import java.util.regex.Pattern;
import java.util.zip.*;

/**
 * 备份和恢复媒体文件及 MongoDB 日访问量。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Service
class AssetArchive {
    /** 旧版归档使用的访问量清单文件名。 */
    private static final String VISITS = "visits.jsonl";

    /** 只允许归档匹配约定目录和 WebP 文件名的媒体。 */
    private static final Pattern MEDIA =
            Pattern.compile("media/images/[0-9a-f]{32}(?:_[0-9A-Za-z]{7})?\\.webp");

    /** 读取媒体登记表及访问量清单的数据库服务。 */
    private final Database db;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 按文章和日期记录访问量的 MongoDB 集合。 */
    private final MongoCollection<Document> visits;

    /**
     * 将当前站点的媒体目录与统计来源绑定到同一套归档操作。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param analytics 文章访问量的记录与汇总服务
     */
    AssetArchive(Database db, BlogSettings settings, Analytics analytics) {
        this.db = db;
        this.settings = settings;
        visits = analytics.collection();
    }

    /**
     * 将数据库登记的媒体和访问统计写入新 ZIP 文件。
     *
     * @param target 准备新建的归档路径，文件已存在时拒绝覆盖
     * @throws IOException 无法创建归档、读取媒体或写入统计清单时
     */
    void backup(Path target) throws IOException {
        boolean created = false;
        try (OutputStream file =
                        Files.newOutputStream(
                                target, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
                var archive = new ZipOutputStream(file)) {
            created = true;
            for (var entry : members()) {
                var resource =
                        ReaderPages.checked(settings.data().resolve("media"), entry.substring(6));
                if (resource == null) {
                    throw new IOException("媒体文件缺失：" + entry);
                }
                archive.putNextEntry(new ZipEntry(entry));
                try (var image = resource.getInputStream()) {
                    image.transferTo(archive);
                }
                archive.closeEntry();
            }
            archive.putNextEntry(new ZipEntry(VISITS));
            if (visits != null) {
                try (var cursor = visits.find().iterator()) {
                    while (cursor.hasNext()) {
                        archive.write(
                                (db.json(cursor.next()) + "\n").getBytes(StandardCharsets.UTF_8));
                    }
                }
            }
            archive.closeEntry();
        } catch (IOException | RuntimeException e) {

            // 新建失败可能意味着目标已存在，此时不能删除用户先前的归档。
            if (created) {
                try {
                    Files.deleteIfExists(target);
                } catch (IOException cleanup) {
                    e.addSuppressed(cleanup);
                }
            }
            throw e;
        }
        System.out.println("媒体和访问统计已备份。");
    }

    /**
     * 校验清单后恢复到空目标，失败时撤回本次写入的统计。
     *
     * @param source 与已恢复的媒体登记表配套的 ZIP 文件
     * @throws IOException 目标非空、清单与登记不符或恢复文件失败时
     */
    void restore(Path source) throws IOException {
        var root = settings.data().resolve("media");
        if (Files.exists(root)) {
            try (var files = Files.list(root)) {
                if (files.findAny().isPresent()) {
                    throw new IOException("媒体目标目录已有数据。请配置空的恢复目标。");
                }
            }
        }
        if (visits != null && visits.find().first() != null) {
            throw new IOException("MongoDB 目标已有统计数据。请配置空的恢复目标。");
        }
        var expected = members();
        try (var archive = new ZipFile(source.toFile(), StandardCharsets.UTF_8)) {
            var names = new HashSet<String>();
            for (var entries = archive.entries(); entries.hasMoreElements(); ) {
                var entry = entries.nextElement();
                if (entry.isDirectory() || !names.add(entry.getName())) {
                    throw new IOException("备份包含未知或重复条目。");
                }
            }

            // 媒体索引以已恢复的业务数据库为准。先比对完整清单，再写入目标目录。
            if (!names.remove(VISITS) || !names.equals(expected)) {
                throw new IOException("媒体清单与已恢复的数据库不一致。");
            }
            var records = readVisits(archive);
            var stage = Files.createTempDirectory(root.getParent(), "restore-");
            var images = Files.createDirectory(stage.resolve("images"));
            List<String> inserted = new ArrayList<>();
            try {
                for (var entry : names) {
                    try (var original = archive.getInputStream(archive.getEntry(entry))) {
                        Files.copy(
                                original,
                                images.resolve(entry.substring("media/images/".length())));
                    }
                }
                for (var row : records) {
                    visits.insertOne(row);
                    inserted.add(row.getString("_id"));
                }
                Files.deleteIfExists(root);
                Files.move(stage, root);
            } catch (IOException | RuntimeException e) {
                for (String key : inserted) {
                    try {
                        visits.deleteOne(Filters.eq("_id", key));
                    } catch (RuntimeException cleanup) {
                        e.addSuppressed(cleanup);
                    }
                }
                throw e;
            } finally {
                if (Files.isDirectory(images)) {
                    try (var files = Files.list(images)) {
                        for (var file : files.toList()) {
                            Files.deleteIfExists(file);
                        }
                    }
                    Files.deleteIfExists(images);
                    Files.deleteIfExists(stage);
                }
            }
        }
        System.out.println("媒体和访问统计已恢复。");
    }

    /**
     * 从媒体表生成可归档的路径清单并拒绝异常路径。
     *
     * @return 以归档根目录为基准的唯一媒体路径集合
     */
    private Set<String> members() {
        var names = new LinkedHashSet<String>();
        for (var row : db.rows("select image from blog_media order by id")) {
            var name = "media/" + row.get("image");
            if (!MEDIA.matcher(name).matches() || !names.add(name)) {
                throw new IllegalArgumentException("媒体库包含未知或重复的文件路径。");
            }
        }
        return names;
    }

    /**
     * 解析并校验旧版 JSONL 统计记录。
     *
     * @param archive 仍由调用方负责关闭的 ZIP 归档
     * @return 已验证文章编号、日期和访问量的文档列表
     * @throws IOException 统计记录格式无效、缺少目标统计服务或读取失败时
     */
    private List<Document> readVisits(ZipFile archive) throws IOException {
        var records = new ArrayList<Document>();
        var keys = new HashSet<String>();
        try (var reader =
                new BufferedReader(
                        new InputStreamReader(
                                archive.getInputStream(archive.getEntry(VISITS)),
                                StandardCharsets.UTF_8))) {
            for (String line; (line = reader.readLine()) != null; ) {
                var row = db.jsonMap(line);
                if (!row.keySet().equals(Set.of("_id", "post", "day", "count"))
                        || !integral(row.get("post"))
                        || !integral(row.get("count"))) {
                    throw new IOException("统计记录的结构无效。");
                }
                try {
                    var day = LocalDate.parse(string(row.get("day"))).toString();
                    var key = number(row.get("post")) + ":" + day;
                    if (!key.equals(row.get("_id"))
                            || number(row.get("count")) < 1
                            || number(row.get("post")) < 1
                            || !keys.add(key)) {
                        throw new IOException("统计记录的数值无效。");
                    }
                } catch (java.time.DateTimeException e) {
                    throw new IOException("统计记录的日期无效。", e);
                }
                if (visits == null) {
                    throw new IOException("此备份有访问统计。请启用 MongoDB 后恢复。");
                }
                records.add(new Document(row));
            }
        }
        return records;
    }

    /**
     * 辨别统计记录中可无损写入数据库的整数。
     *
     * @param value 从统计 JSON 记录取出的数值
     * @return 仅当值为 Integer 或 Long 时返回 {@code true}
     */
    private boolean integral(Object value) {
        return value instanceof Integer || value instanceof Long;
    }
}
