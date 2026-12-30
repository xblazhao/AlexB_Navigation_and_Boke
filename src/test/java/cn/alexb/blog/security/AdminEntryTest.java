package cn.alexb.blog.security;

import cn.alexb.blog.support.PostgresFixture;

import static org.junit.jupiter.api.Assertions.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.service.SitePresentation;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.nio.file.Path;

/**
 * 后台入口在公网和私网的访问约定测试。
 *
 * <p>使用模拟请求区分公网、私网及代理入口。修改入口策略时，配套验证允许访问、拒绝访问和跳转目标。
 *
 * <p>创建日期 2026-12-10。
 *
 * @author Codex
 * @since 1.0.0
 */
class AdminEntryTest {
    /** 隔离所有初始化、升级和写入的测试服务。 */
    private PostgresFixture postgres;

    /** 为每个入口用例创建独立的测试实例，临时目录由 JUnit 注入。 */
    AdminEntryTest() {}

    /** 由 JUnit 按用例创建的临时目录，用于隔离站点配置和数据。 */
    @TempDir Path data;

    /**
     * 初始化每个用例的数据库服务。
     *
     * @throws Exception 初始化或启动失败时
     */
    @org.junit.jupiter.api.BeforeEach
    void startDatabase() throws Exception {
        postgres = new PostgresFixture(data);
    }

    /** 模拟过滤器持有的连接池。 */
    private Database db;

    /** 释放用例独享的数据库服务。 */
    @org.junit.jupiter.api.AfterEach
    void stopDatabase() {
        if (db != null) {
            db.close();
        }
        if (postgres != null) {
            postgres.close();
        }
    }

    /**
     * 验证公网入口保留当前主机的后台登录跳转，普通内容写入仍受限。
     *
     * @throws Exception 无法创建临时站点或执行模拟请求时
     */
    @Test
    void forwardedAdminUsesSameOriginLogin() throws Exception {
        var access = gate(true);
        for (String path : new String[] {"/admin/", "/admin/blog/"}) {
            var response = request(access, "GET", path, 8196, null);
            assertEquals(302, response.getStatus());
            assertEquals("/admin/login/?next=" + path, response.getRedirectedUrl());
        }
        assertEquals(403, request(access, "POST", "/admin/", 8196, null).getStatus());
        assertEquals(403, request(access, "POST", "/account/register/", 8196, null).getStatus());
        assertEquals(405, request(access, "POST", "/", 8196, null).getStatus());
        assertEquals(405, request(access, "POST", "/post/public-article/", 8196, null).getStatus());
    }

    /**
     * 后台别名和矩阵参数形式也必须经过工作人员检查。
     *
     * @throws Exception 无法创建临时站点或执行模拟请求时
     */
    @Test
    void normalizedAdminAliasesStillRequireStaff() throws Exception {
        var access = gate(true);
        for (String path :
                new String[] {"/%61dmin/", "/admin;x/", "/%61dmin/password_change/"}) {
            var response = request(access, "GET", path, 8196, null);
            assertEquals(302, response.getStatus(), path);
            assertTrue(response.getRedirectedUrl().startsWith("/admin/login/?next=/admin/"), path);
        }
    }

    /**
     * FRP 回环入口缺少可信客户端头时按会话分开限流。
     *
     * @throws Exception 无法创建临时站点或执行模拟请求时
     */
    @Test
    void forwardedVisitorsHaveIndependentRateBuckets() throws Exception {
        var access = gate(true);
        var first = new MockHttpServletRequest("POST", "/account/register/");
        first.setLocalPort(BlogSettings.FORWARD_API_PORT);
        first.addHeader("X-Forwarded-For", "203.0.113.10");
        var second = new MockHttpServletRequest("POST", "/account/register/");
        second.setLocalPort(BlogSettings.FORWARD_API_PORT);
        second.addHeader("X-Forwarded-For", "203.0.113.20");
        assertTrue(access.rate(first, "register-test", 1, 900));
        assertFalse(access.rate(first, "register-test", 1, 900));
        assertTrue(access.rate(second, "register-test", 1, 900));
    }

    /**
     * 验证私网地址补斜线时保留登录跳转参数。
     *
     * @throws Exception 无法创建临时站点或执行模拟请求时
     */
    @Test
    void privateEntryAddsTrailingSlashBeforeAuthenticationAndKeepsLoginQuery() throws Exception {
        var access = gate(false);
        assertEquals("/admin/", request(access, "GET", "/admin", 8198, null).getRedirectedUrl());
        assertEquals(
                "/admin/login/?next=/admin/",
                request(access, "GET", "/admin/login", 8198, "next=/admin/").getRedirectedUrl());
    }

    /**
     * 新增分享域名仅在转发端口使用，不能扩大直连入口接受的主机范围。
     *
     * @throws Exception 无法创建临时站点或执行模拟请求时
     */
    @Test
    void publicAddressIsLimitedToForwardingPort() throws Exception {
        // 使用与桌面启动脚本相同的端口判定，保留浏览器送来的公网 Host。
        var access = gate(true);
        var forwarded = new MockHttpServletRequest("GET", "/share/example/");
        forwarded.setServerName("links.example.org");
        forwarded.setLocalPort(8196);
        var response = new MockHttpServletResponse();
        access.doFilter(forwarded, response, (req, res) -> res.getWriter().write("read"));
        assertEquals("read", response.getContentAsString());
        assertFalse(access.user(forwarded).staff());
        // 同一域名不能作为直连入口的新增来源。
        var local = new MockHttpServletRequest("GET", "/admin/login/");
        local.setServerName("links.example.org");
        local.setLocalPort(8198);
        var denied = new MockHttpServletResponse();
        access.doFilter(local, denied, (req, res) -> fail("后台不应接受新增的公网 Host"));
        assertEquals(400, denied.getStatus());
    }

    /**
     * 设置公网域名后，两个本机入口仍按各自的浏览器来源提交后台表单。
     *
     * @throws Exception 无法创建临时站点或执行模拟请求时
     */
    @Test
    void publicAddressDoesNotChangeLocalFormOrigins() throws Exception {
        // 提交到登录页只验证过滤器行为，不会连接公网或写入管理员账号。
        var access = gate(true);
        for (String host : new String[] {"localhost", "127.0.0.1"}) {
            var request = new MockHttpServletRequest("POST", "/admin/login/");
            request.setLocalAddr("127.0.0.1");
            request.setLocalPort(8198);
            request.setServerName(host);
            request.setServerPort(8198);
            request.addHeader("Origin", "http://" + host + ":8198");
            String csrf = java.util.UUID.randomUUID().toString();
            request.setCookies(new jakarta.servlet.http.Cookie("csrftoken", csrf));
            request.addParameter("csrfmiddlewaretoken", csrf);
            var response = new MockHttpServletResponse();
            access.doFilter(request, response, (req, res) -> res.getWriter().write("accepted"));
            assertEquals("accepted", response.getContentAsString());
        }
    }

    /**
     * 公网入口接受本站表单，登录页仍由控制器渲染。普通注册不改变后台授权逻辑。
     *
     * @throws Exception 创建入口或提交模拟请求失败时
     */
    @Test
    void forwardedAccountAndAdminAcceptConfiguredOrigins() throws Exception {
        var gate = gate(true);
        for (String path :
                new String[] {
                    "/account/login/", "/account/register/", "/account/navigation/",
                    "/account/reader-progress/", "/admin/login/"
                }) {
            var req = new MockHttpServletRequest("POST", path);
            req.setServerName("links.example.org");
            req.setLocalPort(8196);
            req.addHeader("Origin", "https://links.example.org");
            String csrf = java.util.UUID.randomUUID().toString();
            req.setCookies(new jakarta.servlet.http.Cookie("csrftoken", csrf));
            req.addHeader("X-CSRFToken", csrf);
            var res = new MockHttpServletResponse();
            gate.doFilter(req, res, (r, s) -> s.getWriter().write("accepted"));
            assertEquals("accepted", res.getContentAsString());
            assertTrue(res.getHeader("Cache-Control").contains("no-store"));
        }
    }

    /**
     * 构造固定站点地址的入口过滤器。
     *
     * @param multiple 是否模拟多端口部署
     * @return 使用临时站点配置构建的测试过滤器
     * @throws Exception 无法创建临时站点或执行模拟请求时
     */
    private SessionGate gate(boolean multiple) throws Exception {
        var environment =
                postgres.environment()
                        .withProperty("blog.config", "does-not-exist-admin-test.env")
                        .withProperty("blog.data", data.toString())
                        .withProperty("blog.command", "init_db")
                        .withProperty("blog.multiple-listeners", Boolean.toString(multiple))
                        .withProperty("ALEXB_LAN_IPV4", "192.168.3.24/24")
                        .withProperty("DJANGO_TUNNEL_URL", "http://public.example:52860");
        // 从启动配置和后台分别设置不同的地址，确认保存不会改动原有入口。
        var settings = new BlogSettings(environment);
        db = new Database(settings, new ObjectMapper());
        var address = new PublicAddress(db, settings);
        if (multiple) {
            assertEquals("http://public.example:52860", address.configured());
        }
        address.save("https://links.example.org/");
        assertEquals("https://links.example.org", new PublicAddress(db, settings).configured());
        return new SessionGate(db, settings, address, new SitePresentation(db));
    }

    /**
     * 模拟实际连接端口和请求路径并收集过滤器响应。
     *
     * @param access 被测的入口过滤器
     * @param method 模拟的 HTTP 方法
     * @param path 站内请求路径
     * @param port 请求到达的服务端口
     * @param query 可选的原始查询字符串
     * @return 过滤器写入的模拟响应
     * @throws Exception 无法创建临时站点或执行模拟请求时
     */
    private MockHttpServletResponse request(
            SessionGate access, String method, String path, int port, String query)
            throws Exception {
        var request = new MockHttpServletRequest(method, path);
        request.setServerName(port == 8196 ? "public.example" : "127.0.0.1");
        request.setLocalPort(port);
        request.setQueryString(query);
        var response = new MockHttpServletResponse();
        access.doFilter(
                request,
                response,
                (r, s) -> fail("Entry redirect or rejection must end the request"));
        return response;
    }
}
