package cn.alexb.blog;

import static cn.alexb.blog.Database.map;
import static cn.alexb.blog.Database.string;

import org.springframework.stereotype.Service;

import java.util.Map;

/**
 * 保存站点的公告和默认搜索引擎展示设置。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Service
class SitePresentation {
    /** 提供更新后的设置及备份数据。 */
    private final Database db;

    /**
     * 为已有站点建立独立的展示设置。
     *
     * @param db 当前站点数据库
     */
    SitePresentation(Database db) {
        this.db = db;
    }

    /**
     * 获取供站点和后台表单共用的设置。
     *
     * @return 当前设置，未保存时返回各自的默认值
     */
    Map<String, Object> read() {
        var row = db.optional("select * from blog_site_presentation where id=1");
        return row == null
                ? map(
                        "title_template",
                        "",
                        "description",
                        "",
                        "image_path",
                        "",
                        "notice",
                        "",
                        "maintenance",
                        false)
                : row;
    }

    /**
     * 判断是否只允许工作人员进入公开区域。
     *
     * @return 站点开启维护时为真
     */
    boolean maintenance() {
        var row = db.optional("select maintenance from blog_site_presentation where id=1");
        return row != null && Database.flag(row.get("maintenance"));
    }

    /**
     * 校验站点公告、搜索元数据和实际存在的公开分享图。
     *
     * @param template 由固定站点占位符组成的标题模板
     * @param description 此站点的备选搜索描述
     * @param image 站点公开媒体的相对访问路径
     * @param notice 首页及公开栏目公告
     * @param maintenance 是否暂时关闭公开区域
     * @throws IllegalArgumentException 设置超出范围或图片未公开时
     */
    void save(
            String template, String description, String image, String notice, boolean maintenance) {
        if (template.length() > 100
                || description.length() > 240
                || notice.length() > 280
                || !template.isEmpty()
                        && (!template.contains("{title}") || !template.contains("{site}"))) {
            throw new IllegalArgumentException("标题模板需包含 {title} 与 {site}。请核对各字段长度。");
        }
        if (!image.isBlank()
                && !image.matches("/media/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/")) {
            throw new IllegalArgumentException("分享图需选择媒体库中的公开图片，填写其站内访问路径。");
        }
        db.transaction(
                () -> {
                    if (db.postgres()) {
                        db.executeDdl(
                                "lock table blog_media, blog_site_presentation in share row"
                                    + " exclusive mode");
                    }
                    if (!image.isBlank()
                            && db.optional(
                                            "select id from blog_media where key=? and public=true",
                                            image.substring(7, image.length() - 1).replace("-", ""))
                                    == null) {
                        throw new IllegalArgumentException("选中的分享图已移除或取消公开。");
                    }
                    db.execute(
                            """
                            insert into blog_site_presentation(id,title_template,description,image_path,notice,maintenance)
                            values (1,?,?,?,?,?)
                            on conflict(id) do update set title_template=excluded.title_template,description=excluded.description,
                                image_path=excluded.image_path,notice=excluded.notice,maintenance=excluded.maintenance
                            """,
                            template,
                            description,
                            image,
                            notice,
                            maintenance);
                    return null;
                });
    }

    /**
     * 将栏目与站点标题写入可配置模板。
     *
     * @param settings 当前展示设置
     * @param title 栏目标题
     * @param name 站点名称
     * @return 浏览器标题
     */
    static String title(Map<String, Object> settings, String title, String name) {
        String template = string(settings.get("title_template"));
        if (title.isBlank() || title.equals(name)) {
            return name;
        }
        if (template.isBlank()) {
            return title + " · " + name;
        }
        return java.util.regex.Pattern.compile("\\{(?:site|title)\\}")
                .matcher(template)
                .replaceAll(
                        match ->
                                java.util.regex.Matcher.quoteReplacement(
                                        match.group().equals("{site}") ? name : title));
    }
}
