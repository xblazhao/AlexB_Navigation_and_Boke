package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import org.springframework.stereotype.Service;

import java.io.IOException;
import java.net.URI;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;

/**
 * 维护项目公开元数据与后台模型删除行为。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Service
class Projects {
    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 保存或删除网盘磁盘文件的服务。 */
    private final AssetStore assets;

    /** 获取公开仓库元数据的 HTTP 客户端，不跟随重定向。 */
    private final HttpClient client =
            HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(6))
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();

    /**
     * 管理项目同步结果和后台删除所关联的磁盘文件。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param assets 管理网盘文件的存储服务
     */
    Projects(Database db, AssetStore assets) {
        this.db = db;
        this.assets = assets;
    }

    /**
     * 从 GitHub 读取公开数据并更新指定项目。
     *
     * @param row 包含项目主键和仓库标识的项目记录
     * @throws IllegalArgumentException 仓库标识无效或无法获取公开元数据时
     */
    void sync(Map<String, Object> row) {
        String repository = string(row.get("repository"));
        if (repository.isBlank()) {
            throw new IllegalArgumentException("请填写 GitHub 仓库。");
        }
        if (!validRepository(repository)) {
            throw new IllegalArgumentException("请输入 owner/repo。");
        }
        try {
            var response =
                    client.send(
                            HttpRequest.newBuilder(
                                            URI.create(
                                                    "https://api.github.com/repos/" + repository))
                                    .header("Accept", "application/vnd.github+json")
                                    .header("X-GitHub-Api-Version", "2022-11-28")
                                    .header("User-Agent", "AlexB-Blog")
                                    .timeout(Duration.ofSeconds(6))
                                    .GET()
                                    .build(),
                            HttpResponse.BodyHandlers.ofInputStream());
            try (var body = response.body()) {
                if (response.statusCode() != 200) {
                    throw new IllegalArgumentException("无法读取公开仓库。请检查仓库地址、网络和 GitHub API 限额。");
                }
                var data = db.jsonMap(new String(body.readNBytes(250000), StandardCharsets.UTF_8));
                if (flag(data.get("private")) || !"public".equals(data.get("visibility"))) {
                    throw new IllegalArgumentException("只能同步公开仓库。");
                }
                db.update(
                        "blog_project",
                        number(row.get("id")),
                        map(
                                "synced",
                                Instant.now(),
                                "github",
                                db.json(
                                        map(
                                                "description",
                                                CatalogPages.limit(
                                                        string(data.get("description")), 300),
                                                "language",
                                                CatalogPages.limit(
                                                        string(data.get("language")), 50),
                                                "stars",
                                                data.getOrDefault("stargazers_count", 0),
                                                "forks",
                                                data.getOrDefault("forks_count", 0),
                                                "archived",
                                                flag(data.get("archived")),
                                                "updated",
                                                CatalogPages.limit(
                                                        string(data.get("pushed_at")), 10)))));
            }
        } catch (IOException e) {
            throw new IllegalArgumentException("无法读取公开仓库。请检查仓库地址、网络和 GitHub API 限额。", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalArgumentException("仓库同步已取消。", e);
        }
    }

    /**
     * 将仓库首页和克隆地址转换为旧表及 GitHub 同步共用的 owner/repo。
     * 只去除 GitHub 的明确前缀，其他主机和多余路径仍由仓库格式校验拒绝。
     *
     * @param input 管理员粘贴的地址或仓库简写
     * @return 去除地址前缀、网页参数及克隆后缀的候选标识
     */
    static String normalizeRepository(String input) {
        String path =
                input.replaceFirst(
                        "(?i)^(?:(?:https?://)?(?:www\\.)?github\\.com/|git@github\\.com:)", "");
        if (!path.equals(input)) {
            path = path.split("[?#]", 2)[0];
        }
        return path.replaceFirst("/$", "").replaceFirst("\\.git$", "");
    }

    /**
     * 校验 GitHub 仓库标识以限制请求目标。
     *
     * @param value 待验证的 owner/repo 字符串
     * @return 是否符合 GitHub 所有者和仓库名的组合格式
     */
    static boolean validRepository(String value) {
        return value.matches("[A-Za-z0-9][A-Za-z0-9-]{0,38}/(?!\\.+$)[A-Za-z0-9_.-]{1,100}");
    }

    /**
     * 为没有协议的使用链接补全 HTTPS，显式协议及站内路径不做改写。
     *
     * @param input 管理员填写的项目使用地址
     * @return 等待校验的完整网址或站内路径
     */
    static String normalizeUsageUrl(String input) {
        if (input.matches(
                "(?i)(?:localhost|[a-z0-9-]+(?:\\.[a-z0-9-]+)+)(?::[0-9]+)?(?:[/?#].*)?")) {
            return "https://" + input;
        }
        return input;
    }

    /**
     * 后台录入及列表展示共用地址规则，站内地址必须以单个斜杠开头。
     *
     * @param value 已补全协议的地址
     * @return 是否可作为使用链接
     */
    static boolean validUsageUrl(String value) {
        if (!value.startsWith("/")) {
            return HomeTools.validUrl(value);
        }
        try {
            return !value.startsWith("//") && URI.create(value).getRawAuthority() == null;
        } catch (IllegalArgumentException ex) {
            return false;
        }
    }

    /**
     * 按模型清理关联再删除记录和适用的文件。
     *
     * @param model 后台登记的模型定义
     * @param rows 调用方已经确认可删除的模型记录
     */
    void delete(Studio.Model model, List<Map<String, Object>> rows) {
        db.transaction(
                () -> {
                    for (var row : rows) {
                        var id = row.get("id");
                        switch (model.key()) {
                            case "category" ->
                                    db.execute(
                                            "update blog_post set category_id=null where"
                                                    + " category_id=?",
                                            id);
                            case "tag" ->
                                    db.execute("delete from blog_post_tags where tag_id=?", id);
                            case "librarybook" ->
                                    db.execute(
                                            "update blog_post set library_book_id=null where"
                                                    + " library_book_id=?",
                                            id);
                            case "comment" ->
                                    db.execute(
                                            "delete from blog_comment where id in (with recursive"
                                                    + " replies(id) as (select id from blog_comment"
                                                    + " where parent_id=? union select c.id from"
                                                    + " blog_comment c join replies r on"
                                                    + " c.parent_id=r.id) select id from replies)",
                                            id);
                            case "user" -> {
                                db.execute("delete from auth_user_groups where user_id=?", id);
                                db.execute(
                                        "delete from auth_user_user_permissions where user_id=?",
                                        id);
                                db.execute("delete from django_admin_log where user_id=?", id);
                            }
                            case "group" -> {
                                db.execute(
                                        "delete from auth_group_permissions where group_id=?", id);
                                db.execute("delete from auth_user_groups where group_id=?", id);
                            }
                        }
                        db.execute("delete from " + model.table() + " where id=?", id);
                    }
                    return null;
                });
        for (var row : rows) {
            if (model.key().equals("drivefile")) {
                assets.deleteDrive(row.get("blob"));
            }
        }
    }
}
