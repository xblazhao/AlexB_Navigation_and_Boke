package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import java.time.Instant;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import javax.imageio.*;
import javax.imageio.stream.ImageInputStream;

/**
 * 将媒体和网盘上传内容持久化到数据目录。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Service
class AssetStore {
    /** 记录磁盘清理失败和恢复后的工作项。 */
    private static final Logger LOG = LoggerFactory.getLogger(AssetStore.class);

    /** 图片上传的字节上限，与编辑器的文件选择提示保持一致。 */
    private static final long MAX_IMAGE_BYTES = 5L * 1024 * 1024;

    /** 解码前按宽高检查像素总数，避免小文件展开后占用过多内存。 */
    private static final long MAX_IMAGE_PIXELS = 16_000_000L;

    /** 网盘单文件字节上限，须留出 multipart 请求头的额外空间。 */
    private static final long MAX_DRIVE_BYTES = 50L * 1024 * 1024;

    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /**
     * 绑定上传目录和登记文件元数据的数据库。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param settings 提供站点运行参数和路径的配置对象
     */
    AssetStore(Database db, BlogSettings settings) {
        this.db = db;
        this.settings = settings;
        // SQLite 不支持 ADD COLUMN IF NOT EXISTS，用现有表结构决定是否迁移。
        if (db.postgres()) {
            db.executeDdl(
                    "alter table blog_media add column if not exists alt_text varchar(180) not null default ''");
        } else if (db.optional(
                        "select name from pragma_table_info('blog_media') where name='alt_text'")
                == null) {
            db.executeDdl(
                    "alter table blog_media add column alt_text varchar(180) not null default ''");
        }
    }

    /**
     * 验证图片类型和尺寸，将转码后的 WebP 与媒体登记一起保存。
     *
     * @param upload 表单提交的原始图片
     * @param label 媒体库显示名
     * @param visible 是否允许在公开页面访问图片
     * @return 带媒体主键和访问路径的入库记录
     * @throws IllegalArgumentException 图片缺失、尺寸或格式不合规，或无法完成解码时
     */
    Map<String, Object> addImage(MultipartFile upload, String label, boolean visible) {
        UUID key = UUID.randomUUID();
        String relative = writeImage(upload, key);
        long id;
        try {
            id =
                    db.insert(
                            "blog_media",
                            map(
                                    "key",
                                    db.uuid(key),
                                    "label",
                                    label,
                                    "image",
                                    relative,
                                    "public",
                                    visible,
                                    "created",
                                    Instant.now()));
        } catch (RuntimeException failure) {
            deleteMedia(relative);
            throw failure;
        }
        return BlogContent.media(db.optional("select * from blog_media where id=?", id));
    }

    /**
     * 转码并写入新的随机路径，由调用者提交媒体记录或替换指针。
     *
     * @param upload 新上传的图片
     * @param pathKey 此次写入专用的随机标识
     * @return 保存在媒体库中的相对路径
     * @throws IllegalArgumentException 文件无法解码、超限或无法写入时
     */
    private String writeImage(MultipartFile upload, UUID pathKey) {
        if (upload == null || upload.isEmpty()) {
            throw new IllegalArgumentException("请选择一张图片。");
        }
        if (upload.getSize() > MAX_IMAGE_BYTES) {
            throw new IllegalArgumentException("图片需小于 5 MB。");
        }
        var relative = "images/" + pathKey.toString().replace("-", "") + ".webp";
        var directory = settings.data().resolve("media").resolve("images");
        Path stage = null;
        try {
            BufferedImage image;
            try (var bytes = upload.getInputStream();
                    ImageInputStream input = ImageIO.createImageInputStream(bytes)) {
                if (input == null) {
                    throw new IOException("无法打开图像流。");
                }
                var options = ImageIO.getImageReaders(input);
                if (!options.hasNext()) {
                    throw new IllegalArgumentException("无法识别或解码图片。");
                }
                var reader = options.next();
                try {
                    reader.setInput(input, true, true);
                    int w = reader.getWidth(0), h = reader.getHeight(0);
                    if (!Set.of("jpeg", "jpg", "png", "webp", "gif")
                                    .contains(reader.getFormatName().toLowerCase(Locale.ROOT))
                            || (long) w * h > MAX_IMAGE_PIXELS) {
                        throw new IllegalArgumentException("请使用 JPEG、PNG、WebP 或 GIF，最多 1600 万像素。");
                    }
                    image = reader.read(0);
                } finally {
                    reader.dispose();
                }
            }
            int width = image.getWidth(), height = image.getHeight();
            double ratio = Math.min(1, 2400.0 / Math.max(width, height));
            var resized =
                    new BufferedImage(
                            Math.max(1, (int) Math.round(width * ratio)),
                            Math.max(1, (int) Math.round(height * ratio)),
                            BufferedImage.TYPE_INT_ARGB);
            var graphics = resized.createGraphics();
            try {
                graphics.setRenderingHint(
                        RenderingHints.KEY_INTERPOLATION,
                        RenderingHints.VALUE_INTERPOLATION_BICUBIC);
                graphics.drawImage(image, 0, 0, resized.getWidth(), resized.getHeight(), null);
            } finally {
                graphics.dispose();
            }
            var root = settings.data().resolve("media");
            if (Files.exists(root, LinkOption.NOFOLLOW_LINKS)
                    && !root.toRealPath().equals(settings.data().toRealPath().resolve("media"))) {
                throw new IOException("媒体目录不能指向数据目录外。");
            }
            Files.createDirectories(directory);
            if (!directory.toRealPath().equals(root.toRealPath().resolve("images"))) {
                throw new IOException("图片目录不能指向媒体目录外。");
            }
            stage = Files.createTempFile(directory, "upload-", ".tmp");
            if (!ImageIO.write(resized, "webp", stage.toFile())) {
                throw new IOException("无法转码为 WebP。");
            }
            Files.move(stage, settings.data().resolve("media").resolve(relative));
            return relative;
        } catch (IOException failure) {
            throw new IllegalArgumentException("无法解码或保存图片，请检查文件及数据目录。", failure);
        } finally {
            if (stage != null) {
                discard(stage);
            }
        }
    }

    /**
     * 先写入新的图像，再通过比较更新切换文件，保留媒体主键和公开 URL。
     *
     * @param id 需要替换的媒体主键
     * @param expected 管理页面显示的原相对路径
     * @param upload 替换图片
     * @param alt 新的替代文本
     * @throws IllegalArgumentException 文件异常或记录已经改变时
     */
    void replaceImage(long id, String expected, MultipartFile upload, String alt) {
        var relative = writeImage(upload, UUID.randomUUID());
        try {
            int changed =
                    db.execute(
                            "update blog_media set image=?,alt_text=? where id=? and image=?",
                            relative,
                            alt,
                            id,
                            expected);
            if (changed != 1) {
                throw new IllegalArgumentException("图片已被替换或删除，请刷新后重试。");
            }
        } catch (RuntimeException failure) {
            deleteMedia(relative);
            throw failure;
        }
        deleteMedia(expected);
    }

    /**
     * 保存受大小限制的网盘文件并登记随机存储键。
     *
     * @param upload 网盘表单提交的文件
     * @return 新建网盘记录的主键
     * @throws IllegalArgumentException 上传文件为空、超出网盘大小限制或无法写入时
     */
    long addDrive(MultipartFile upload) {
        if (upload == null || upload.isEmpty()) {
            throw new IllegalArgumentException("请选择文件。");
        }
        if (upload.getSize() > MAX_DRIVE_BYTES) {
            throw new IllegalArgumentException("单个文件最大 50 MB。");
        }
        var blob = UUID.randomUUID().toString().replace("-", "");
        var directory = settings.data().resolve("drive");
        var file = directory.resolve(blob);
        try {
            Files.createDirectories(directory);
            upload.transferTo(file);
            var name = string(upload.getOriginalFilename()).replace('\\', '/');
            name = CatalogPages.limit(name.substring(name.lastIndexOf('/') + 1), 255);
            return db.insert(
                    "blog_drivefile",
                    map(
                            "name",
                            name,
                            "blob",
                            blob,
                            "size",
                            upload.getSize(),
                            "created",
                            Instant.now(),
                            "share_token",
                            null,
                            "share_until",
                            null));
        } catch (IOException failure) {
            discard(file);
            throw new IllegalArgumentException("无法保存文件。", failure);
        } catch (RuntimeException failure) {
            discard(file);
            throw failure;
        }
    }

    /**
     * 按存储键清理网盘文件。
     *
     * @param name 网盘记录中的磁盘文件名
     */
    void deleteDrive(Object name) {
        discard(settings.data().resolve("drive"), name);
    }

    /**
     * 按存储键清理媒体文件。
     *
     * @param name 媒体表中保存的相对路径
     */
    void deleteMedia(Object name) {
        String relative = string(name);
        var root = settings.data().resolve("media");
        try {
            if (db.optional("select id from blog_media where image=? limit 1", relative) != null) {
                return;
            }
            var file = root.resolve(relative).normalize();
            if (file.startsWith(root)
                    && Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)
                    && file.toRealPath()
                            .startsWith(settings.data().toRealPath().resolve("media"))) {
                Files.deleteIfExists(file);
            }
        } catch (IOException | DatabaseException | IllegalArgumentException failure) {
            LOG.warn("无法删除没有登记的媒体文件，磁盘统计会继续显示该文件。", failure);
        }
    }

    /**
     * 先将相对路径限制在存储目录内，再清理无主文件。
     *
     * @param root 媒体或网盘的存储根目录
     * @param name 数据库记录中的相对文件名
     */
    private void discard(Path root, Object name) {
        var parent = root.toAbsolutePath().normalize();
        var path = parent.resolve(string(name)).normalize();
        if (path.startsWith(parent) && Files.isRegularFile(path)) {
            discard(path);
        }
    }

    /**
     * 尝试清除已写入的文件，避免清理异常掩盖上传失败的原因。
     *
     * @param file 本次需要清除的文件路径
     */
    private void discard(Path file) {
        try {
            Files.deleteIfExists(file);
        } catch (IOException ignored) {
            // 清理失败不替代上传或删除操作的原始异常。
        }
    }
}
