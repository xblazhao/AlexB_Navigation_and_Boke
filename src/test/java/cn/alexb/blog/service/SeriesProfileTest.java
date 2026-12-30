package cn.alexb.blog.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.List;

/**
 * 核对旧专栏配置能继续使用，新字段受首页设置的同一套校验保护。
 *
 * <p>旧配置读取和新字段校验共用 {@link HomeTools} 的配置入口。检查持久化字段时保留旧格式样本。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
class SeriesProfileTest {
    /** 由 JUnit 创建测试实例。 */
    SeriesProfileTest() {}

    /**
     * 兼容旧配置中的媒体字段，重写时只保留专栏文本、地址和文章顺序。
     *
     * @throws JsonProcessingException 旧配置或重写后的配置无法解析
     */
    @Test
    void keepsLegacyColumnsAndTheirOrderWithoutStoredMedia() throws JsonProcessingException {
        var json = new ObjectMapper();
        var profile =
                json.readValue(
                        """
                {"layout":"B","modules":[],"wallpaper":"/media/old/","rotation":"manual",
                 "series":[{"name":"同名专栏","posts":[12,11],"intro":"简介","cover":"/media/old/"},
                           {"name":"同名专栏","posts":[13]}]}
                """,
                        HomeTools.Profile.class);
        assertTrue(profile.valid());
        var columns = profile.series();
        assertEquals(List.of(12L, 11L), columns.getFirst().posts());
        assertEquals("简介", columns.getFirst().intro());
        assertFalse(columns.getFirst().slug().equals(columns.getLast().slug()));
        var rewritten = json.valueToTree(profile);
        assertFalse(rewritten.has("wallpaper"));
        assertFalse(rewritten.at("/series/0").has("cover"));
        assertEquals(columns, json.treeToValue(rewritten, HomeTools.Profile.class).series());
    }

    /**
     * 防止不合法的地址标识或重复地址进入专栏配置。
     *
     * @throws JsonProcessingException 测试配置无法解析
     */
    @Test
    void rejectsUnusableAndDuplicateAddresses() throws JsonProcessingException {
        var json = new ObjectMapper();
        String profile =
                """
                {"layout":"B","modules":[],"rotation":"manual","series":[%s]}
                """;
        String good =
                """
                {"name":"第一辑","posts":[8],"slug":"java-series","intro":"简介"}
                """;
        assertTrue(json.readValue(profile.formatted(good), HomeTools.Profile.class).valid());
        assertFalse(
                json.readValue(profile.formatted(good + "," + good), HomeTools.Profile.class)
                        .valid());
        assertFalse(
                json.readValue(
                                profile.formatted(good.replace("java-series", "../x")),
                                HomeTools.Profile.class)
                        .valid());
    }
}
