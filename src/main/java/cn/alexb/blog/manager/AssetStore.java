package cn.alexb.blog.manager;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.web.CatalogPages;

import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.UUID;

/**
 * 将网盘上传内容持久化到数据目录。
 *
 * <p>后台上传与文件登记由 {@link cn.alexb.blog.web.StudioModels} 协调，公开分享和下载由 {@link cn.alexb.blog.web.ReaderPages} 处理。
 * 调整保存路径时同步检查删除与下载两端。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Service
public class AssetStore {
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
    }

    /**
     * 保存受大小限制的网盘文件并登记随机存储键。
     *
     * @param upload 网盘表单提交的文件
     * @return 新建网盘记录的主键
     * @throws IllegalArgumentException 上传文件为空、超出网盘大小限制或无法写入时
     */
    public long addDrive(MultipartFile upload) {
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
    public void deleteDrive(Object name) {
        discard(settings.data().resolve("drive"), name);
    }

    /**
     * 先将相对路径限制在存储目录内，再清理无主文件。
     *
     * @param root 网盘的存储根目录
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
