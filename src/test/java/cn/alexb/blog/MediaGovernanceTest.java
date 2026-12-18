package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.mock.web.MockMultipartFile;

import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Set;

import javax.imageio.ImageIO;

/**
 * 核对已登记媒体的引用保护、替换行为和实际磁盘统计。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author Codex
 * @since 1.0.0
 */
class MediaGovernanceTest {
    /** 创建相互隔离的媒体测试。 */
    MediaGovernanceTest() {}

    /** 每个用例独占的数据目录。 */
    @TempDir Path data;

    /** 测试专用 SQLite 数据库。 */
    private Database db;

    /** 写入临时图片的服务。 */
    private AssetStore files;

    /** 读取引用、统计占用和清理媒体的服务。 */
    private MediaGovernance media;

    /**
     * 用现行老表结构初始化 SQLite，再通过运行时迁移增加替代文本列。
     *
     * @throws IOException 无法读取临时配置时
     */
    @BeforeEach
    void initialize() throws IOException {
        var settings =
                new BlogSettings(
                        new MockEnvironment()
                                .withProperty(
                                        "blog.config", data.resolve("test.properties").toString())
                                .withProperty("blog.data", data.toString())
                                .withProperty("blog.command", "init_db")
                                .withProperty("POSTGRES_HOST", ""));
        db = new Database(settings, new ObjectMapper());
        files = new AssetStore(db, settings);
        new HomeTools(db, new ObjectMapper());
        new PostDrafts(db);
        new SharedPostPreview(db, null, null, null, null, null, null);
        db.executeDdl(
                """
                create table blog_user_navigation (
                    owner_id bigint primary key,
                    revision bigint not null,
                    preferences text not null)
                """);
        media = new MediaGovernance(db, files, settings);
    }

    /**
     * 站点外键、文章历史和旧格式链接都会阻止整批清理。
     *
     * @throws IOException 无法构造或读取测试图片时
     */
    @Test
    void protectsReferencedMediaAndDeletesOnlyConfirmedUnusedRows() throws IOException {
        var used = files.addImage(image(4), "引用图", true);
        var unused = files.addImage(image(6), "待选图", true);
        long usedId = number(used.get("id"));
        long unusedId = number(unused.get("id"));
        String legacyKey = string(used.get("key")).replace("-", "").toUpperCase(Locale.ROOT);

        db.update("blog_site", 1, map("avatar_id", usedId));
        long pageId =
                db.insert(
                        "blog_page",
                        map(
                                "title",
                                "说明",
                                "slug",
                                "help",
                                "description",
                                "",
                                "public",
                                false,
                                "body",
                                "![示意](/media/" + legacyKey + "/)",
                                "updated",
                                Instant.now()));
        long postId =
                db.insert(
                        "blog_post",
                        map(
                                "title",
                                "草稿",
                                "slug",
                                "draft",
                                "excerpt",
                                "",
                                "kind",
                                "post",
                                "status",
                                "draft",
                                "pinned",
                                false,
                                "allow_comments",
                                true,
                                "body",
                                "![图](" + used.get("get_absolute_url") + ")",
                                "updated",
                                Instant.now()));
        long versionId =
                db.insert(
                        "blog_version",
                        map(
                                "created",
                                Instant.now(),
                                "post_id",
                                postId,
                                "snapshot",
                                db.json(map("cover_id", Long.toString(usedId)))));
        db.execute(
                "insert into blog_user_navigation values(1,1,?)",
                db.json(List.of(map("label", "图片", "url", used.get("get_absolute_url")))));
        long author =
                db.insert(
                        "auth_user",
                        map(
                                "username",
                                "media-writer",
                                "password",
                                "!",
                                "email",
                                "",
                                "first_name",
                                "",
                                "last_name",
                                "",
                                "is_active",
                                true,
                                "is_superuser",
                                false,
                                "is_staff",
                                true,
                                "date_joined",
                                Instant.now()));
        db.execute(
                "insert into blog_editor_draft(owner_id,post_key,revision,base_updated,saved_at,fields)"
                        + " values(?,0,'draft','',?,?)",
                author,
                Instant.now().toString(),
                db.json(map("body", "![草稿图](" + used.get("get_absolute_url") + ")")));
        db.execute(
                "insert into blog_post_preview(id,digest,post_id,owner_id,expires,snapshot)"
                        + " values('valid','valid',?,?,?,?)",
                postId,
                author,
                Instant.now().plusSeconds(60).getEpochSecond(),
                db.json(
                        map(
                                "cover_id",
                                usedId,
                                "body",
                                "![预览图](" + used.get("get_absolute_url") + ")")));
        db.execute(
                "insert into blog_post_preview(id,digest,post_id,owner_id,expires,snapshot)"
                        + " values('expired','expired',?,?,?,?)",
                postId,
                author,
                Instant.now().minusSeconds(60).getEpochSecond(),
                db.json(map("cover_id", unusedId)));

        String references = string(media.details(usedId).get("uses"));
        for (String section :
                List.of("站点头像", "独立页面", "文章正文", "历史版本封面", "个人导航", "写作草稿", "有效预览封面", "有效预览内容")) {
            assertTrue(references.contains(section), references);
        }
        var state = media.inspection();
        assertEquals(2, state.get("total"));
        assertEquals(1, state.get("unused_total"));
        assertNotEquals("0 B", state.get("media_usage"));
        assertEquals("0 B", state.get("drive_usage"));
        var rejected =
                assertThrows(
                        IllegalArgumentException.class,
                        () -> media.deleteUnused(Set.of(usedId, unusedId)));
        assertTrue(rejected.getMessage().contains("站点头像"));
        assertNotNull(media.details(unusedId));
        assertTrue(Files.isRegularFile(data.resolve("media").resolve(string(unused.get("image")))));

        db.update("blog_site", 1, map("avatar_id", null));
        db.update("blog_post", postId, map("body", ""));
        db.execute("delete from blog_page where id=?", pageId);
        db.execute("delete from blog_version where id=?", versionId);
        db.execute("delete from blog_user_navigation");
        db.execute("delete from blog_editor_draft where owner_id=?", author);
        db.execute("delete from blog_post_preview where id='valid'");
        assertEquals(1, media.deleteUnused(Set.of(usedId)));
        assertNull(media.details(usedId));
        assertFalse(Files.exists(data.resolve("media").resolve(string(used.get("image")))));
        assertNotNull(media.details(unusedId));
    }

    /**
     * 新图片保存后原访问地址不变，失败或过期提交不会破坏新文件。
     *
     * @throws IOException 无法构造或读取测试图片时
     */
    @Test
    void replacesImageWithoutChangingThePublicUrl() throws IOException {
        var original = files.addImage(image(4), "测试图", true);
        long id = number(original.get("id"));
        String oldName = string(original.get("image"));
        Path oldFile = data.resolve("media").resolve(oldName);
        assertEquals("", original.get("alt_text"));
        assertTrue(Files.isRegularFile(oldFile));

        files.replaceImage(id, oldName, image(9), "山水长卷");
        var changed = media.details(id);
        String newName = string(changed.get("image"));
        Path newFile = data.resolve("media").resolve(newName);
        assertEquals(original.get("get_absolute_url"), changed.get("get_absolute_url"));
        assertEquals("山水长卷", changed.get("alt_text"));
        assertFalse(Files.exists(oldFile));
        byte[] savedBytes = Files.readAllBytes(newFile);
        assertTrue(savedBytes.length > 0);

        var invalid =
                new MockMultipartFile("image", "invalid.png", "image/png", new byte[] {1, 2, 3});
        assertThrows(
                IllegalArgumentException.class,
                () -> files.replaceImage(id, newName, invalid, "无效内容"));
        assertThrows(
                IllegalArgumentException.class,
                () -> files.replaceImage(id, oldName, image(12), "过期内容"));
        assertEquals("山水长卷", media.details(id).get("alt_text"));
        assertArrayEquals(savedBytes, Files.readAllBytes(newFile));
        try (var directory = Files.list(newFile.getParent())) {
            assertEquals(1, directory.count());
        }
    }

    /**
     * 构建符合真实上传路径的 PNG。
     *
     * @param width 生成图片的像素宽度
     * @return 作为上传请求提交的测试图片
     * @throws IOException 生成 PNG 失败时
     */
    private static MockMultipartFile image(int width) throws IOException {
        var image = new BufferedImage(width, 5, BufferedImage.TYPE_INT_RGB);
        var bytes = new ByteArrayOutputStream();
        ImageIO.write(image, "png", bytes);
        return new MockMultipartFile("image", "test.png", "image/png", bytes.toByteArray());
    }
}
