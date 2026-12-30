package cn.alexb.blog.manager;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.dao.Database;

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
 * 备份和恢复可选的 MongoDB 日访问量。关系库和网盘文件独立备份。
 *
 * <p>此归档处理可选的 MongoDB 访问统计。关系库内容包见 {@link cn.alexb.blog.service.SiteBackup}，网盘文件的落盘路径见 {@link AssetStore}。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Service
public class AssetArchive {
    /** 新旧归档通用的访问量清单文件名。 */
    private static final String VISITS = "visits.jsonl";

    /** 识别旧版归档中可跳过的退役媒体条目，不读取或解压它们。 */
    private static final Pattern LEGACY_MEDIA =
            Pattern.compile("media/images/[0-9a-f]{32}(?:_[0-9A-Za-z]{7})?\\.webp");

    /** 访问量清单的 JSON 编解码。 */
    private final Database db;

    /** 按文章和日期记录访问量的 MongoDB 集合。 */
    private final MongoCollection<Document> visits;

    /**
     * 连接访问量归档需要的统计来源和 JSON 工具。
     *
     * @param db 提供站点共用的 JSON 转换
     * @param analytics 文章访问量的记录与汇总服务
     */
    AssetArchive(Database db, Analytics analytics) {
        this.db = db;
        visits = analytics.collection();
    }

    /**
     * 将访问统计写入新 ZIP 文件。
     *
     * @param target 准备新建的归档路径，文件已存在时拒绝覆盖
     * @throws IOException 无法创建归档或写入统计清单时
     */
    public void backup(Path target) throws IOException {
        boolean created = false;
        try (OutputStream file =
                        Files.newOutputStream(
                                target, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
                var archive = new ZipOutputStream(file)) {
            created = true;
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
        System.out.println("MongoDB 访问统计已备份。");
    }

    /**
     * 校验清单后恢复到空目标，失败时撤回本次写入的统计。
     *
     * @param source 本站新旧格式的访问统计 ZIP 文件
     * @throws IOException 目标非空、清单无效或读取失败时
     */
    public void restore(Path source) throws IOException {
        if (visits != null && visits.find().first() != null) {
            throw new IOException("MongoDB 目标已有统计数据。请配置空的恢复目标。");
        }
        List<Document> records;
        try (var archive = new ZipFile(source.toFile(), StandardCharsets.UTF_8)) {
            var names = new HashSet<String>();
            for (var entries = archive.entries(); entries.hasMoreElements(); ) {
                var entry = entries.nextElement();
                var name = entry.getName();
                if (entry.isDirectory()
                        || !names.add(name)
                        || (!VISITS.equals(name) && !LEGACY_MEDIA.matcher(name).matches())) {
                    throw new IOException("备份包含未知或重复条目。");
                }
            }
            if (!names.contains(VISITS)) {
                throw new IOException("备份缺少访问统计清单。");
            }
            records = readVisits(archive);
        }
        List<String> inserted = new ArrayList<>();
        try {
            for (var row : records) {
                visits.insertOne(row);
                inserted.add(row.getString("_id"));
            }
        } catch (RuntimeException e) {
            for (String key : inserted) {
                try {
                    visits.deleteOne(Filters.eq("_id", key));
                } catch (RuntimeException cleanup) {
                    e.addSuppressed(cleanup);
                }
            }
            throw e;
        }
        System.out.println("MongoDB 访问统计已恢复。");
    }

    /**
     * 解析并校验 JSONL 统计记录。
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
