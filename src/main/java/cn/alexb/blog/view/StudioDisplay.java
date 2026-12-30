package cn.alexb.blog.view;

import static cn.alexb.blog.dao.Database.instant;
import static cn.alexb.blog.dao.Database.string;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.service.PublicAddress;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.stereotype.Component;

import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.Map;

/**
 * 供模型列表和编辑表单共用的后台字段展示规则。
 *
 * <p>列表与表单通过本类共用字段展示规则。调整日期、文件大小或分享地址时，核对两类页面及 {@link PublicAddress} 提供的站点地址。
 *
 * <p>创建日期 2026-12-19。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Component
public class StudioDisplay {
    /** 站点时间与日期显示使用同一时区。 */
    private final BlogSettings settings;

    /** 网盘有效外链按站点的公网根地址生成。 */
    private final PublicAddress publicAddress;

    /**
     * 在全站共享同一套日期和分享地址格式。
     *
     * @param settings 站点配置
     * @param publicAddress 当前站点公网地址
     */
    StudioDisplay(BlogSettings settings, PublicAddress publicAddress) {
        this.settings = settings;
        this.publicAddress = publicAddress;
    }

    /**
     * 仅在分享有效期内提供下载地址，列表和编辑页均由 Vue 转义并渲染。
     *
     * @param row 含分享状态和到期时间的网盘记录
     * @param req 本次页面或接口请求
     * @return 有效的分享地址、尚未分享或已经过期的状态说明
     */
    public String shareLink(Map<String, Object> row, HttpServletRequest req) {
        if (row.get("share_token") == null) {
            return "未分享";
        }
        if (row.get("share_until") == null
                || !instant(row.get("share_until")).isAfter(Instant.now())) {
            return "已过期";
        }
        var raw = string(row.get("share_token"));
        var token =
                raw.length() == 32
                        ? raw.replaceFirst("^(.{8})(.{4})(.{4})(.{4})(.{12})$", "$1-$2-$3-$4-$5")
                        : raw;
        return publicAddress.origin(req) + "/share/" + token + "/";
    }

    /**
     * 以站点时区格式化列表日期。
     *
     * @param value 来自数据库的日期时间字段
     * @return 站点时区内的日期时间，缺失时显示短横线
     */
    public String formatTime(Object value) {
        return value == null
                ? "-"
                : instant(value)
                        .atZone(settings.zone())
                        .format(DateTimeFormatter.ofPattern("uuuu年M月d日 HH:mm"));
    }

    /**
     * 以与网盘列表一致的单位显示文件大小。
     *
     * @param n 文件的字节数
     * @return 以字节、KB 或 MB 表示的文件大小
     */
    public String formatSize(long n) {
        if (n < 1024) {
            return n + " 字节";
        }
        return String.format(
                Locale.ROOT,
                "%.1f %s",
                n < 1048576 ? n / 1024.0 : n / 1048576.0,
                n < 1048576 ? "KB" : "MB");
    }
}
