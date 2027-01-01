package cn.alexb.blog.sync;

import static cn.alexb.blog.dao.Database.map;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.security.SessionGate.Account;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.web.Studio;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.Map;

/**
 * 提供博客网页同源同步按钮、令牌配对管理及后台入口页面接口。
 *
 * <p>这些接口要求 staff session，非 Bearer 的 POST 由 SessionGate 执行标准 CSRF 与 Origin 校验。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author AlexB
 */
@RestController
public class NotebookSyncWebController {
    /** 后台身份与权限服务。 */
    private final SessionGate access;

    /** 网页端状态、令牌与信号服务。 */
    private final NotebookSyncService service;

    /** SSE 广播器。 */
    private final NotebookSyncEvents events;

    /** 后台页面模型渲染器。 */
    private final Studio studio;

    /** 公网来源服务。 */
    private final PublicAddress publicAddress;

    /** 运行配置。 */
    private final BlogSettings settings;

    /**
     * 注入网页同步接口依赖。
     *
     * @param access 后台身份服务
     * @param service 网页同步服务
     * @param events SSE 广播器
     * @param studio 后台页面渲染器
     * @param publicAddress 公网来源服务
     * @param settings 运行配置
     */
    public NotebookSyncWebController(
            SessionGate access,
            NotebookSyncService service,
            NotebookSyncEvents events,
            Studio studio,
            PublicAddress publicAddress,
            BlogSettings settings) {
        this.access = access;
        this.service = service;
        this.events = events;
        this.studio = studio;
        this.publicAddress = publicAddress;
        this.settings = settings;
    }

    /**
     * 返回当前账号名下的设备在线状态、令牌列表及信号状态。
     *
     * @param includeTokens 是否同时读取令牌概况
     * @param req 当前请求
     * @return status 接口响应
     */
    @GetMapping({"/notebook-sync/web/status", "/notebook-sync/web/status/"})
    public ResponseEntity<?> status(
            @RequestParam(name = "includeTokens", defaultValue = "true") boolean includeTokens,
            HttpServletRequest req) {
        return ResponseEntity.ok().body(service.webStatus(actor(req), includeTokens));
    }

    /**
     * 创建一次性 Bearer 同步令牌并返回配对 JSON。
     *
     * @param body 名称、设备标识与有效天数
     * @param req 当前请求
     * @return 一次性令牌及配对信息
     */
    @PostMapping({"/notebook-sync/web/tokens", "/notebook-sync/web/tokens/"})
    public ResponseEntity<?> createToken(
            @RequestBody Map<String, Object> body, HttpServletRequest req) {
        return ResponseEntity.ok().body(service.createToken(req, actor(req), body));
    }

    /**
     * 撤销指定令牌。
     *
     * @param body 包含 id 的请求体
     * @param req 当前请求
     * @return 撤销结果
     */
    @PostMapping({"/notebook-sync/web/tokens/revoke", "/notebook-sync/web/tokens/revoke/"})
    public ResponseEntity<?> revokeToken(
            @RequestBody Map<String, Object> body, HttpServletRequest req) {
        var result = service.revokeToken(actor(req), body);
        events.disconnectToken(String.valueOf(body.get("id")).strip());
        return ResponseEntity.ok().body(result);
    }

    /**
     * 触发“立即同步”信号广播，本地客户端收到 SSE 后先推后拉。
     *
     * @param body 可选 postId 和 targetDeviceId 请求体
     * @param req 当前请求
     * @return 新信号序号与在线设备数
     */
    @PostMapping({"/notebook-sync/web/request", "/notebook-sync/web/request/"})
    public ResponseEntity<?> requestSync(
            @RequestBody(required = false) Map<String, Object> body, HttpServletRequest req) {
        return ResponseEntity.ok()
                .body(service.bumpSignal(actor(req), body == null ? Map.of() : body));
    }

    /**
     * 网页原生 EventSource 同源 SSE 订阅入口，复用统一广播器。
     *
     * @param req 当前请求
     * @return SseEmitter 响应
     */
    @GetMapping({"/notebook-sync/web/events", "/notebook-sync/web/events/"})
    public ResponseEntity<SseEmitter> events(HttpServletRequest req) {
        Account account = actor(req);
        return NotebookSyncController.sse(events.subscribe(account.id(), "", null));
    }

    /**
     * 后台本地笔记本同步配对与管理入口页面。
     *
     * @param req 当前后台请求
     * @return 供工作人员管理设备及配对令牌的后台页面模型
     */
    @GetMapping({"/admin/blog/notebook-sync/", "/admin/blog/notebook-sync"})
    public ResponseEntity<String> adminPage(HttpServletRequest req) {
        Account user = access.user(req);
        if (!user.staff()) {
            throw new NotebookSyncService.ForbiddenException("仅工作人员可访问本地笔记本管理。");
        }
        String configured = settings.get("SITE_URL", "").replaceAll("/+$", "");
        String serverUrl = configured.isEmpty() ? publicAddress.origin(req) : configured;
        return studio.view(
                req,
                "notebook_sync",
                map(
                        "title", "本地笔记本同步",
                        "crumb_model", "本地笔记本同步",
                        "crumb_url", "/admin/blog/notebook-sync/",
                        "server_url", serverUrl));
    }

    /**
     * 校验当前请求工作人员身份。
     *
     * @param req 当前请求
     * @return 工作人员身份
     */
    private Account actor(HttpServletRequest req) {
        Account account = access.user(req);
        if (!account.staff() || req.getAttribute("alexb.sync.token") != null) {
            throw new NotebookSyncService.ForbiddenException("请登录博客后台管理同步设备及令牌。");
        }
        return account;
    }
}
