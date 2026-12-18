package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * 检查媒体引用、磁盘文件和安全删除条件。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author Codex
 * @since 1.0.0
 */
@Service
class MediaGovernance {
    /** 提取媒体 URL 中的标识，也接受历史配置里的无连字符 UUID。 */
    private static final Pattern MEDIA_ID =
            Pattern.compile(
                    "(?i)(?<![0-9a-f])[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}(?![0-9a-f])");

    /** 写入数据库的替代文本长度，按 Unicode 码点计算。 */
    static final int ALT_LIMIT = 180;

    /** 读取作品、导航和网站资料的数据库。 */
    private final Database db;

    /** 同步删除已经无登记的文件。 */
    private final AssetStore store;

    /** 数据目录的运行配置。 */
    private final BlogSettings settings;

    /**
     * 媒体引用同时来自数据库外键与文本内容。
     *
     * @param db 当前博客的数据库
     * @param store 上传与磁盘文件管理服务
     * @param settings 提供媒体与网盘目录的配置
     */
    MediaGovernance(Database db, AssetStore store, BlogSettings settings) {
        this.db = db;
        this.store = store;
        this.settings = settings;
    }

    /**
     * 生成后台媒体检查列表和真实磁盘占用。
     *
     * @return 包含媒体项、引用、未引用项数量与文件占用的模板对象
     */
    Map<String, Object> inspection() {
        var media = db.rows("select * from blog_media order by id desc");
        var refs = references(media);
        var rows = new ArrayList<Map<String, Object>>();
        int candidates = 0;
        for (var source : media) {
            var row = BlogContent.media(source);
            var uses = refs.getOrDefault(number(row.get("id")), Map.of());
            var file = mediaFile(row.get("image"));
            row.put("uses", descriptions(uses));
            row.put("size", file == null ? "" : bytes(file));
            row.put("missing", file == null);
            row.put("unused", uses.isEmpty());
            if (uses.isEmpty()) {
                candidates++;
            }
            rows.add(row);
        }
        return map(
                "rows", rows,
                "total", rows.size(),
                "unused_total", candidates,
                "media_usage", usage(settings.data().resolve("media")),
                "drive_usage", usage(settings.data().resolve("drive")));
    }

    /**
     * 展示单个媒体当前关联及替代文本。
     *
     * @param id 当前媒体主键
     * @return 媒体详情，记录不存在时为空
     */
    Map<String, Object> details(long id) {
        var row = BlogContent.media(db.optional("select * from blog_media where id=?", id));
        if (row != null) {
            var refs = references(List.of(row));
            row.put("uses", descriptions(refs.getOrDefault(id, Map.of())));
            row.put("missing", mediaFile(row.get("image")) == null);
        }
        return row;
    }

    /**
     * 在写事务中复查全部选中记录，有引用或过期的整批拒绝。
     *
     * @param ids 操作者确认的媒体主键
     * @return 已删除的已登记媒体数量
     * @throws IllegalArgumentException 有未选择、已消失或仍被引用的媒体时
     */
    int deleteUnused(Set<Long> ids) {
        if (ids.isEmpty()) {
            throw new IllegalArgumentException("请选择要清理的媒体。");
        }
        var deleted =
                db.transaction(
                        () -> {
                            // PostgreSQL 将已知引用的数据表与写入隔离。SQLite 在读写升级冲突时会拒绝本次事务。
                            if (db.postgres()) {
                                db.executeDdl(
                                        """
                        lock table blog_comment, blog_editor_draft, blog_home_profile, blog_home_tools, blog_link,
                            blog_media, blog_page, blog_post, blog_post_preview, blog_project, blog_site,
                            blog_site_presentation, blog_user_navigation, blog_version
                        in share row exclusive mode
                        """);
                            }
                            var selected =
                                    db.rows("select * from blog_media").stream()
                                            .filter(row -> ids.contains(number(row.get("id"))))
                                            .toList();
                            if (selected.size() != ids.size()) {
                                throw new IllegalArgumentException("部分媒体已发生变化，请刷新列表后重试。");
                            }
                            var refs = references(selected);
                            for (var row : selected) {
                                var used = refs.get(number(row.get("id")));
                                if (used != null && !used.isEmpty()) {
                                    throw new IllegalArgumentException(
                                            "媒体「"
                                                    + row.get("label")
                                                    + "」仍被引用，请先处理"
                                                    + descriptions(used)
                                                    + "。整批操作已取消。");
                                }
                            }
                            for (long id : ids) {
                                if (db.execute("delete from blog_media where id=?", id) != 1) {
                                    throw new IllegalArgumentException("媒体已发生变化，请刷新列表后重试。");
                                }
                            }
                            return selected;
                        });
        // 先提交数据库变更，再处理无登记的文件，避免事务回滚后原图片丢失。
        deleted.forEach(row -> store.deleteMedia(row.get("image")));
        return deleted.size();
    }

    /**
     * 对已知的内容、封面、导航图标、壁纸和历史快照建立引用计数。
     *
     * @param media 当前待查的媒体记录
     * @return 以媒体主键为索引的引用类别与次数
     */
    private Map<Long, Map<String, Integer>> references(List<Map<String, Object>> media) {
        var keys = new HashMap<String, Long>();
        for (var row : media) {
            keys.put(uuidKey(string(row.get("key"))), number(row.get("id")));
        }
        var index = new HashMap<Long, Map<String, Integer>>();
        var ids = new HashSet<>(keys.values());
        if (ids.isEmpty()) {
            return index;
        }
        for (var post : db.rows("select cover_id,body from blog_post")) {
            addReference(index, ids, post.get("cover_id"), "文章封面");
            scan(index, keys, post.get("body"), "文章正文");
        }
        for (var site :
                db.rows(
                        "select avatar_id, introduction, navigation, social, footer from blog_site")) {
            addReference(index, ids, site.get("avatar_id"), "站点头像");
            scan(index, keys, site.values(), "站点信息");
        }
        for (var version : db.rows("select snapshot from blog_version")) {
            var snapshot = db.jsonMap(version.get("snapshot"));
            addReference(index, ids, snapshot.get("cover_id"), "历史版本封面");
            scan(index, keys, version.get("snapshot"), "文章历史版本");
        }
        for (var draft : db.rows("select fields from blog_editor_draft")) {
            var fields = db.jsonMap(draft.get("fields"));
            addReference(index, ids, fields.get("cover_id"), "写作草稿封面");
            scan(index, keys, fields.get("body"), "写作草稿");
        }
        for (var preview :
                db.rows(
                        "select snapshot from blog_post_preview where expires>?",
                        Instant.now().getEpochSecond())) {
            var snapshot = db.jsonMap(preview.get("snapshot"));
            addReference(index, ids, snapshot.get("cover_id"), "有效预览封面");
            scan(index, keys, preview.get("snapshot"), "有效预览内容");
        }
        recordText(index, keys, "select body from blog_page", "独立页面");
        recordText(index, keys, "select profile from blog_home_profile", "首页外观");
        recordText(index, keys, "select links from blog_home_tools", "首页导航");
        recordText(index, keys, "select image_path from blog_site_presentation", "站点分享默认图");
        recordText(index, keys, "select preferences from blog_user_navigation", "个人导航");
        recordText(index, keys, "select body from blog_comment", "评论");
        recordText(index, keys, "select demo_url,description,github from blog_project", "项目");
        recordText(index, keys, "select url,description from blog_link", "友链");
        return index;
    }

    /**
     * 扫描一组可能包含媒体链接的业务记录。
     *
     * @param index 引用结果
     * @param keys 媒体标识到记录主键的映射
     * @param query 程序内定义的固定查询
     * @param label 引用类别在后台的显示名称
     */
    private void recordText(
            Map<Long, Map<String, Integer>> index,
            Map<String, Long> keys,
            String query,
            String label) {
        for (var row : db.rows(query)) {
            scan(index, keys, row.values(), label);
        }
    }

    /**
     * 同一记录多次出现同一媒体时只计一次。
     *
     * @param index 引用结果
     * @param keys 媒体标识到记录主键的映射
     * @param value 要检查的正文或一条记录的文本字段
     * @param label 引用类别
     */
    private static void scan(
            Map<Long, Map<String, Integer>> index,
            Map<String, Long> keys,
            Object value,
            String label) {
        var matcher = MEDIA_ID.matcher(string(value));
        var found = new HashSet<Long>();
        while (matcher.find()) {
            Long id = keys.get(uuidKey(matcher.group()));
            if (id != null && found.add(id)) {
                index.computeIfAbsent(id, ignored -> new LinkedHashMap<>())
                        .merge(label, 1, Integer::sum);
            }
        }
    }

    /**
     * 用数据行中的数字主键登记封面与头像引用。
     *
     * @param index 引用结果
     * @param ids 待检查的媒体主键
     * @param value 外键列的值
     * @param label 引用类别
     */
    private static void addReference(
            Map<Long, Map<String, Integer>> index, Set<Long> ids, Object value, String label) {
        if (value instanceof Number || value instanceof String) {
            try {
                long id = number(value);
                if (ids.contains(id)) {
                    index.computeIfAbsent(id, ignored -> new LinkedHashMap<>())
                            .merge(label, 1, Integer::sum);
                }
            } catch (NumberFormatException ignored) {
                // 旧快照可能保存空文本，这类值没有指向媒体主键。
            }
        }
    }

    /**
     * 把历史格式的媒体标识统一为小写无连字符。
     *
     * @param value 媒体标识
     * @return 统一后的媒体标识
     */
    private static String uuidKey(String value) {
        return value.replace("-", "").toLowerCase(Locale.ROOT);
    }

    /**
     * 只显示引用类别和次数，媒体权限不会额外暴露草稿或评论标题。
     *
     * @param uses 各类别的引用次数
     * @return 后台可显示的引用摘要
     */
    private static String descriptions(Map<String, Integer> uses) {
        return uses.entrySet().stream()
                .map(entry -> entry.getKey() + " " + entry.getValue() + " 条")
                .collect(Collectors.joining("、"));
    }

    /**
     * 确认登记的媒体文件仍在本站数据目录内并可以访问。
     *
     * @param value 数据库中的相对路径
     * @return 可读取的实际路径，缺失或非法时为空
     */
    private Path mediaFile(Object value) {
        var root = settings.data().resolve("media");
        try {
            var file = root.resolve(string(value)).normalize();
            if (file.startsWith(root)
                    && Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)
                    && file.toRealPath()
                            .startsWith(settings.data().toRealPath().resolve("media"))) {
                return file;
            }
        } catch (IOException | IllegalArgumentException ex) {
            return null;
        }
        return null;
    }

    /**
     * 统计目录实际存放的普通文件，包含还未登记的磁盘文件。
     *
     * @param root 待统计的媒体或网盘目录
     * @return 显示大小，无法读取时返回明确提示
     */
    private static String usage(Path root) {
        if (Files.notExists(root, LinkOption.NOFOLLOW_LINKS)) {
            return bytes(0);
        }
        if (!Files.isDirectory(root, LinkOption.NOFOLLOW_LINKS)) {
            return "无法读取";
        }
        try (var files = Files.walk(root)) {
            long total =
                    files.filter(file -> Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS))
                            .mapToLong(
                                    file -> {
                                        try {
                                            return Files.size(file);
                                        } catch (IOException e) {
                                            throw new UncheckedIOException(e);
                                        }
                                    })
                            .sum();
            return bytes(total);
        } catch (IOException | UncheckedIOException e) {
            return "无法读取";
        }
    }

    /**
     * 格式化单个媒体文件的真实大小。
     *
     * @param file 已校验的文件
     * @return 适合后台显示的大小
     */
    private static String bytes(Path file) {
        try {
            return bytes(Files.size(file));
        } catch (IOException e) {
            return "无法读取";
        }
    }

    /**
     * 将字节数换为常见的二进制单位。
     *
     * @param count 字节数量
     * @return 含单位的可读数值
     */
    private static String bytes(long count) {
        if (count < 1024) {
            return count + " B";
        }
        if (count < 1024L * 1024) {
            return String.format(Locale.ROOT, "%.1f KiB", count / 1024.0);
        }
        if (count < 1024L * 1024 * 1024) {
            return String.format(Locale.ROOT, "%.1f MiB", count / (1024.0 * 1024));
        }
        return String.format(Locale.ROOT, "%.2f GiB", count / (1024.0 * 1024 * 1024));
    }
}
