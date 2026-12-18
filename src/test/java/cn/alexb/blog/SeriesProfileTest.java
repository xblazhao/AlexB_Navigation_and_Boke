package cn.alexb.blog;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

/**
 * 核对旧专栏配置能继续使用，新字段受首页设置的同一套校验保护。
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
     * 从旧 JSON 生成可持久化的地址，兼容已有的同名专栏。
     *
     * @throws JsonProcessingException 旧配置或重写后的配置无法解析
     */
    @Test
    void keepsLegacyColumnsAndTheirOrder() throws JsonProcessingException {
        var json = new ObjectMapper();
        var profile =
                json.readValue(
                        """
                {"layout":"B","modules":[],"wallpaper":"","rotation":"manual",
                 "series":[{"name":"同名专栏","posts":[12,11]},{"name":"同名专栏","posts":[13]}]}
                """,
                        HomeTools.Profile.class);
        assertTrue(profile.valid());
        var columns = profile.series();
        assertEquals(12L, columns.getFirst().posts().getFirst());
        assertEquals("", columns.getFirst().intro());
        assertEquals("", columns.getFirst().cover());
        assertFalse(columns.getFirst().slug().equals(columns.getLast().slug()));
        assertEquals(
                columns,
                json.readValue(json.writeValueAsString(profile), HomeTools.Profile.class).series());
    }

    /**
     * 防止不合法的地址标识、重复地址或外站图片进入专栏配置。
     *
     * @throws JsonProcessingException 测试配置无法解析
     */
    @Test
    void rejectsUnusableAddressesAndCover() throws JsonProcessingException {
        var json = new ObjectMapper();
        String profile =
                """
                {"layout":"B","modules":[],"wallpaper":"","rotation":"manual","series":[%s]}
                """;
        String good =
                """
                {"name":"第一辑","posts":[8],"slug":"java-series","intro":"简介",
                 "cover":"/media/a5936b29-3a05-470f-92ea-c67614787600/"}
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
        assertFalse(
                json.readValue(
                                profile.formatted(good.replace("/media/", "https://example.test/")),
                                HomeTools.Profile.class)
                        .valid());
    }
}
