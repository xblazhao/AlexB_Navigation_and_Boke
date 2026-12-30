package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.map;
import static cn.alexb.blog.service.HomeTools.*;
import static cn.alexb.blog.web.ReaderPages.param;
import static cn.alexb.blog.web.ReaderPages.redirect;
import static cn.alexb.blog.web.Studio.flash;
import static cn.alexb.blog.web.Studio.forbidden;

import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.BlogContent;
import cn.alexb.blog.service.HomeTools;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.util.ExternalUrls;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;

import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/**
 * 管理首页工具设置，并将公开搜索请求转发给所选引擎。
 *
 * <p>管理表单向 {@link HomeTools} 读写公共配置，网页搜索端点读取当前引擎选项。前端管理项由 {@code home-tools-admin.js} 构造。
 *
 * <p>创建日期 2026-12-11。
 *
 * @author Codex
 * @since 1.0.0
 */
@RestController
class HomeToolsPages {
    /** 首页系统链接及网页搜索配置。 */
    private final HomeTools homeTools;

    /** 验证会话、CSRF 与工作人员权限的过滤器。 */
    private final SessionGate access;

    /** 后台页面布局和通知消息的入口。 */
    private final Studio studio;

    /** 提供可编排的公开文章。 */
    private final Database db;

    /**
     * 将首页配置的读写和权限校验接入写作后台。
     *
     * @param homeTools 提供首页导航、布局和搜索设置的服务
     * @param access 当前账号和后台访问权限的查询入口
     * @param studio 提供后台公共布局、表单和操作提示的服务
     * @param db 站点业务数据的 JDBC 访问服务
     */
    HomeToolsPages(HomeTools homeTools, SessionGate access, Studio studio, Database db) {
        this.db = db;
        this.homeTools = homeTools;
        this.access = access;
        this.studio = studio;
    }

    /**
     * 按后台配置接受网页关键词并返回固定搜索引擎的重定向。
     *
     * @param request 当前 HTTP 请求
     * @return 指向可用搜索引擎的跳转，关键词或模式无效时返回首页
     */
    @GetMapping("/web-search/")
    ResponseEntity<Void> webSearch(HttpServletRequest request) {
        var query = param(request, "q");
        var engine = homeTools.read().engine(param(request, "engine"));
        var location =
                engine == null
                                || query.isEmpty()
                                || query.codePointCount(0, query.length())
                                        > (engine == Engine.SITE ? 100 : MAX_QUERY)
                        ? "/"
                        : engine.searchUrl + URLEncoder.encode(query, StandardCharsets.UTF_8);
        return ResponseEntity.status(302)
                .location(URI.create(location))
                .header("Cache-Control", "no-store")
                .header("Referrer-Policy", "no-referrer")
                .build();
    }

    /**
     * 以站点配置权限控制显示和保存首页工具表单。
     *
     * @param request 当前 HTTP 请求
     * @return 站点工具编辑页、拒绝响应或保存后的跳转
     */
    @RequestMapping(
            path = SETTINGS_PATH,
            method = {RequestMethod.GET, RequestMethod.POST})
    ResponseEntity<String> settings(HttpServletRequest request) {
        var user = access.user(request);
        boolean editable = user.can("change_site");
        boolean updating = request.getMethod().equals("POST");
        if (!user.view("site") || updating && !editable) {
            return forbidden();
        }

        var errors = new ArrayList<String>();
        Settings form = homeTools.read();
        if (updating) {
            var mode = Mode.from(param(request, "search_mode"));
            var engine = Engine.from(param(request, "default_engine"));
            if (mode == null || engine == null) {
                errors.add("请选择有效的搜索设置。");
            } else if (!mode.engines.contains(engine) && !mode.engines.isEmpty()) {
                // 保持有效配置并在回显中显示本模式实际可用的首选引擎。
                engine = mode.engines.getFirst();
            }
            var links = readLinks(request, errors);
            var profile = form.profile();
            if (request.getParameter("profile") != null) {
                try {
                    profile = homeTools.parse(param(request, "profile"));
                } catch (IllegalArgumentException e) {
                    errors.add(e.getMessage());
                }
            }
            if (errors.isEmpty()) {
                saveSeriesRedirects(form.profile(), profile);
                homeTools.save(
                        new Settings(
                                links.stream().filter(link -> !link.label().isEmpty()).toList(),
                                mode,
                                engine,
                                profile));
                flash(request, "success", "首页工具设置已保存。");
                return redirect(SETTINGS_PATH);
            }
            form =
                    new Settings(
                            links,
                            mode == null ? Mode.BOTH : mode,
                            engine == null ? Engine.BAIDU : engine,
                            profile);
        }

        var rows =
                form.links().isEmpty() && editable
                        ? List.of(new Link("", "", "常用", false, ""))
                        : form.links();
        return studio.view(
                request,
                "home_tools",
                map(
                        "title",
                        "首页工具",
                        "settings_links",
                        settingsLinks(user.superuser()),
                        "crumb_model",
                        "站点设置",
                        "crumb_url",
                        "/admin/blog/site/",
                        "body_class",
                        "change-form app-blog model-site",
                        "editable",
                        editable,
                        "links",
                        rows,
                        "errors",
                        errors,
                        "max_links",
                        MAX_LINKS,
                        "profile",
                        form.profile(),
                        "module_keys",
                        MODULES,
                        "post_options",
                        db.rows(
                                "HomeToolsPagesMapper.settingsSelectPost",
                                java.time.Instant.now()),
                        "max_label",
                        MAX_LABEL,
                        "max_url",
                        MAX_URL,
                        "search_mode",
                        form.mode().key(),
                        "default_engine",
                        form.preferred().key(),
                        "search_modes",
                        Arrays.stream(Mode.values())
                                .map(value -> option(value.key(), value.label))
                                .toList(),
                        "search_engines",
                        Arrays.stream(Engine.values())
                                .map(value -> option(value.key(), value.label))
                                .toList()));
    }

    /**
     * 按编辑顺序收集并验证按钮名称和地址。
     *
     * @param request 当前 HTTP 请求
     * @param errors 收集导航按钮校验错误的容器
     * @return 按提交顺序收集的快捷链接，保存前调用方需检查错误列表
     */
    private List<Link> readLinks(HttpServletRequest request, List<String> errors) {
        var labels = fields(request, "link_label");
        var urls = fields(request, "link_url");
        var groups = fields(request, "link_group");
        var visibility = fields(request, "link_members");
        var endpoints = fields(request, "link_health");
        if (request.getParameter("profile") != null
                && (groups.length != labels.length
                        || visibility.length != labels.length
                        || endpoints.length != labels.length)) {
            errors.add("导航字段不完整，请刷新页面。");
        }
        if (labels.length != urls.length || labels.length > MAX_LINKS) {
            errors.add("链接行数据不完整，每次最多保存 " + MAX_LINKS + " 个入口。");
        }
        var links = new ArrayList<Link>();
        int count = Math.min(MAX_LINKS, Math.max(labels.length, urls.length));
        for (int i = 0; i < count; i++) {
            var label = i < labels.length ? labels[i].strip() : "";
            var url = i < urls.length ? urls[i].strip() : "";
            var normalizedUrl = ExternalUrls.normalize(url);
            if (!label.isEmpty() || !url.isEmpty()) {
                if (label.isEmpty() || label.length() > MAX_LABEL) {
                    errors.add("第 " + (i + 1) + " 行请输入 1–" + MAX_LABEL + " 个字符的按钮名称。");
                }
                if (url.length() > MAX_URL || normalizedUrl.isEmpty()) {
                    errors.add("第 " + (i + 1) + " 行请输入完整的 HTTP 或 HTTPS 地址。");
                }
            }
            var group = i < groups.length ? groups[i].strip() : "";
            var health = i < endpoints.length ? endpoints[i].strip() : "";
            if (group.length() > 24 || !health.isEmpty() && !validUrl(health)) {
                errors.add("第 " + (i + 1) + " 行分组或健康状态地址无效。");
            }
            links.add(
                    new Link(
                            label,
                            normalizedUrl.isEmpty() ? url : normalizedUrl,
                            group.isEmpty() ? "常用" : group,
                            i < visibility.length && "1".equals(visibility[i]),
                            health));
        }
        var seen = new java.util.HashSet<String>();
        for (var link : links) {
            if (link.url().isEmpty() || seen.add(link.url())) {
                continue;
            }
            errors.add("公共快捷链接不能重复使用同一网址。");
            break;
        }
        return links;
    }

    /**
     * 专栏按名称识别同一条目，改地址后保存旧地址跳转。
     *
     * @param previous 修改前的专栏布局
     * @param next 将要保存的专栏布局
     */
    private void saveSeriesRedirects(Profile previous, Profile next) {
        for (var old : previous.series()) {
            var replacement =
                    next.series().stream()
                            .filter(item -> item.name().equals(old.name()))
                            .findFirst()
                            .orElse(null);
            if (replacement != null && !old.slug().equals(replacement.slug())) {
                db.execute(
                        "HomeToolsPagesMapper.saveSeriesRedirectsDeleteSlugRedirect",
                        replacement.slug());
                db.execute(
                        "HomeToolsPagesMapper.saveSeriesRedirectsInsertSlugRedirect",
                        old.slug(),
                        "/series/" + replacement.slug() + "/");
            }
        }
    }

    /**
     * 首页工具页可直接跳转到同一组站点配置。
     *
     * @param superuser 当前账号是否可以编辑超管专属配置
     * @return 当前账号可访问的站点设置入口
     */
    private List<Map<String, Object>> settingsLinks(boolean superuser) {
        var links =
                new ArrayList<>(
                        List.of(
                                map("label", "站点资料", "url", "/admin/blog/site/"),
                                map("label", "网站公网地址", "url", PublicAddress.PATH)));
        if (superuser) {
            links.add(map("label", "公告与搜索展示", "url", "/admin/operations/presentation/"));
        }
        return links;
    }

    /**
     * 读取可重复提交的表单字段，允许空列表。
     *
     * @param request 当前 HTTP 请求
     * @param name 可重复提交的表单控件名称
     * @return 与字段同名的所有表单值，缺省时返回空数组
     */
    private String[] fields(HttpServletRequest request, String name) {
        var fields = request.getParameterValues(name);
        return fields == null ? new String[0] : fields;
    }
}
