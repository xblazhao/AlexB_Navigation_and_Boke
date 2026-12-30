package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.string;

import cn.alexb.blog.dao.Database;

import org.springframework.core.io.ClassPathResource;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

import java.awt.Color;
import java.awt.Font;
import java.awt.GradientPaint;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.font.LineBreakMeasurer;
import java.awt.font.TextAttribute;
import java.awt.font.TextLayout;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.text.AttributedString;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

import javax.imageio.ImageIO;

/**
 * 为已公开的文章生成可下载的水墨分享卡片。
 *
 * <p>{@link cn.alexb.blog.view.Pages} 使用这里生成的资源地址填充文章分享元数据。文章是否可公开展示沿用 {@link cn.alexb.blog.service.BlogContent} 的发布条件。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
public final class ArticleShare {
    /** 分享卡片采用宽屏社交平台常用比例，保持在小屏幕上可见。 */
    private static final int WIDTH = 1200;

    /** 卡片像素高度。 */
    private static final int HEIGHT = 630;

    /** 保留两侧山水的标题绘制宽度。 */
    private static final int TITLE_WIDTH = 730;

    /** 卡片的宣纸背景色。 */
    private static final Color PAPER = new Color(249, 248, 240);

    /** 沿用首页主文字的墨色。 */
    private static final Color INK = new Color(35, 65, 58);

    /** 印章使用的暗红色。 */
    private static final Color SEAL = new Color(155, 59, 44);

    /** 公开文章以外的普通页面使用的站点分享图。 */
    public static final String SITE_IMAGE = "/static/blog/yunqi/social.jpg";

    /** 查询文章发布状态及站点名称。 */
    private final Database db;

    /** 不带文字的既有首页水墨素材。 */
    private final BufferedImage landscape;

    /**
     * 读取可复用的山水资源，缺少资源时仍可使用纸色生成分享卡。
     *
     * @param db 当前博客数据库
     */
    ArticleShare(Database db) {
        this.db = db;
        this.landscape = loadLandscape();
    }

    /**
     * 重新核对公开状态才出图，防止旧链接读取撤回、草稿和定时发布内容。
     *
     * @param slug 文章当前路径中的标识
     * @return 可公开预览或下载的 PNG，文章未公开时返回 404
     * @throws IOException 编码 PNG 出现输入输出错误
     */
    @GetMapping("/post/{slug}/share-card.png")
    ResponseEntity<byte[]> image(@PathVariable String slug) throws IOException {
        var entry =
                db.optional(
                        "ArticleShareMapper.imageSelectPost",
                        slug,
                        Instant.now());
        if (entry == null) {
            return ResponseEntity.notFound().cacheControl(CacheControl.noStore()).build();
        }
        var site = db.optional("ArticleShareMapper.imageSelectSite");
        String name = site == null ? "" : string(site.get("name"));
        byte[] png = draw(string(entry.get("title")), name);
        return ResponseEntity.ok()
                .contentType(MediaType.IMAGE_PNG)
                .header("X-Content-Type-Options", "nosniff")
                .cacheControl(CacheControl.noStore())
                .body(png);
    }

    /**
     * 从博客地址派生同源的分享图路径。
     *
     * @param article 文章的规范站内路径
     * @return 同一篇文章的预览和下载路径
     */
    public static String path(String article) {
        return article + "share-card.png";
    }

    /**
     * 读取一张既有首页山水素材。
     *
     * @return 成功读取的背景，缺少编码器或文件时为空
     */
    private static BufferedImage loadLandscape() {
        try (var stream =
                new ClassPathResource("static/blog/yunqi/lake-1600.webp").getInputStream()) {
            return ImageIO.read(stream);
        } catch (IOException ex) {
            return null;
        }
    }

    /**
     * 以宣纸、山水及宋体排印生成可分享的图。
     *
     * @param title 文章标题
     * @param site 站名
     * @return 编码为 PNG 的图片内容
     * @throws IOException 写入图片失败
     */
    private byte[] draw(String title, String site) throws IOException {
        var canvas = new BufferedImage(WIDTH, HEIGHT, BufferedImage.TYPE_INT_RGB);
        var graphics = canvas.createGraphics();
        try {
            graphics.setRenderingHint(
                    RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
            graphics.setRenderingHint(
                    RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
            graphics.setRenderingHint(
                    RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
            graphics.setColor(PAPER);
            graphics.fillRect(0, 0, WIDTH, HEIGHT);
            if (landscape != null) {
                graphics.drawImage(landscape, 0, 0, WIDTH, HEIGHT, null);
            }
            graphics.setPaint(
                    new GradientPaint(0, 108, PAPER, 0, 590, new Color(249, 248, 240, 55)));
            graphics.fillRect(0, 0, WIDTH, HEIGHT);
            graphics.setColor(INK);
            drawLines(graphics, title, 260, 54, 3, TITLE_WIDTH);
            graphics.setColor(SEAL);
            graphics.fillRect((WIDTH - 54) / 2, 469, 54, 3);
            graphics.setColor(INK);
            drawLines(graphics, site, 515, 24, 1, TITLE_WIDTH);
        } finally {
            graphics.dispose();
        }
        try (var bytes = new ByteArrayOutputStream()) {
            ImageIO.write(canvas, "png", bytes);
            return bytes.toByteArray();
        } finally {
            canvas.flush();
        }
    }

    /**
     * 依据字体度量居中排版；长标题缩小字号，超出卡片时以省略号结尾。
     *
     * @param graphics 画布的文字及形状绘制入口
     * @param text 待排版的文字
     * @param center 文本块预期的垂直中心
     * @param size 标题首选字号
     * @param maxLines 允许的最大行数
     * @param width 每行最大像素宽度
     */
    private static void drawLines(
            Graphics2D graphics, String text, int center, int size, int maxLines, int width) {
        if (text.isBlank()) {
            return;
        }
        String lineText = text.replaceAll("\\s+", " ").strip();
        List<TextLayout> lines = List.of();
        while (size >= 22) {
            var layouts = layout(graphics, lineText, size, width);
            if (layouts.size() <= maxLines) {
                lines = layouts;
                break;
            }
            if (size <= 26) {
                var cut = lineText.substring(0, lineText.offsetByCodePoints(0, 1));
                for (int end = lineText.length();
                        end > cut.length();
                        end = lineText.offsetByCodePoints(end, -1)) {
                    layouts = layout(graphics, lineText.substring(0, end) + "…", size, width);
                    if (layouts.size() <= maxLines) {
                        lines = layouts;
                        break;
                    }
                }
                break;
            }
            size -= 4;
        }
        float base = center - (lines.size() - 1) * size * .63f + size * .27f;
        for (var line : lines) {
            line.draw(graphics, (WIDTH - line.getAdvance()) / 2, base);
            base += size * 1.26f;
        }
    }

    /**
     * 通过字形宽度换行，保留中文和西文的自然断行。
     *
     * @param graphics 提供字形度量信息
     * @param text 用于排版的标题或站名
     * @param size 使用的字体大小
     * @param width 单行占用的最大像素宽度
     * @return 自然换行后的字形行
     */
    private static List<TextLayout> layout(Graphics2D graphics, String text, int size, int width) {
        var attributed = new AttributedString(text);
        attributed.addAttribute(TextAttribute.FONT, new Font(Font.SERIF, Font.PLAIN, size));
        var measurer =
                new LineBreakMeasurer(attributed.getIterator(), graphics.getFontRenderContext());
        var lines = new ArrayList<TextLayout>();
        while (measurer.getPosition() < text.length()) {
            lines.add(measurer.nextLayout(width));
        }
        return lines;
    }
}
