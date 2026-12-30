package cn.alexb.blog.manager;

import org.springframework.web.multipart.MultipartFile;

import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Base64;
import java.util.Locale;
import java.util.Set;

import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;

/**
 * 解码用户头像并重新编码为有限尺寸的 PNG。
 *
 * <p>头像上传入口见 {@link cn.alexb.blog.web.AccountCenter}。尺寸与格式限制在此集中处理，调用方持久化的是重新编码后的字节。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
public final class AccountAvatar {
    /** 单个头像文件的上传上限。 */
    private static final long MAX_INPUT = 2_097_152;

    /** 原图最多允许八百万像素。 */
    private static final long MAX_PIXELS = 8_000_000;

    /** 头像存储边长。 */
    private static final int SIZE = 256;

    /** 使用 ImageIO 中允许的静态像素格式。 */
    private static final Set<String> FORMATS = Set.of("png", "jpeg", "jpg", "gif", "webp");

    /** 只需要静态入口。 */
    private AccountAvatar() {}

    /**
     * 先检查编码和像素尺寸，再裁剪生成正方形头像，避免接受原始 HTML、SVG 或元数据。
     *
     * @param upload 用户选择的头像文件
     * @return 重新编码的 PNG，以 Base64 保存使其适用于 PostgreSQL
     * @throws IOException 图片无法解码或编码
     */
    public static String encode(MultipartFile upload) throws IOException {
        if (upload.isEmpty() || upload.getSize() > MAX_INPUT) {
            throw new IOException("请选择不超过 2 MB 的头像图片。");
        }
        try (var stream = upload.getInputStream();
                var input = new MemoryCacheImageInputStream(stream)) {
            var readers = ImageIO.getImageReaders(input);
            if (!readers.hasNext()) {
                throw new IOException("无法识别图片格式。");
            }
            var reader = readers.next();
            try {
                reader.setInput(input, true, true);
                int width = reader.getWidth(0), height = reader.getHeight(0);
                if (!FORMATS.contains(reader.getFormatName().toLowerCase(Locale.ROOT))
                        || width < 1
                        || height < 1
                        || (long) width * height > MAX_PIXELS) {
                    throw new IOException("头像须使用常见位图格式，且不超过 800 万像素。");
                }
                BufferedImage source = reader.read(0);
                if (source == null) {
                    throw new IOException("无法解码图片。");
                }
                try {
                    return resize(source);
                } finally {
                    source.flush();
                }
            } finally {
                reader.dispose();
            }
        } catch (RuntimeException ex) {
            throw new IOException("无法解码图片。", ex);
        }
    }

    /**
     * 无视原图方向或元数据，取绘制区域中心并转码。
     *
     * @param source 已检查的像素数据
     * @return PNG 的 Base64 文本
     * @throws IOException PNG 写入失败
     */
    private static String resize(BufferedImage source) throws IOException {
        int side = Math.min(source.getWidth(), source.getHeight());
        int x = (source.getWidth() - side) / 2;
        int y = (source.getHeight() - side) / 2;
        var avatar = new BufferedImage(SIZE, SIZE, BufferedImage.TYPE_INT_ARGB);
        var graphics = avatar.createGraphics();
        try {
            graphics.setRenderingHint(
                    RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
            graphics.drawImage(source, 0, 0, SIZE, SIZE, x, y, x + side, y + side, null);
        } finally {
            graphics.dispose();
        }
        try (var bytes = new ByteArrayOutputStream()) {
            if (!ImageIO.write(avatar, "png", bytes)) {
                throw new IOException("无法生成头像。");
            }
            return Base64.getEncoder().encodeToString(bytes.toByteArray());
        } finally {
            avatar.flush();
        }
    }
}
