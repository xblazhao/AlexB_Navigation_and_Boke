package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.map;
import static cn.alexb.blog.dao.Database.number;
import static cn.alexb.blog.dao.Database.string;

import cn.alexb.blog.manager.AccountMail;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.view.Pages;

import jakarta.annotation.PreDestroy;
import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * 提供邮箱链接确认和自助找回密码页面。
 *
 * <p>验证邮件和重置密码页面共用 {@code blog-account-recovery.vue}。增加提交字段时，同步检查令牌确认、表单校验与失效分支。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
class AccountRecovery {
    /** 访客入口及其派生操作的 URI 前缀。 */
    private static final String PATH = "/account/recovery/";

    /** 发送请求和令牌校验共享的时间窗口。 */
    private static final int WINDOW = 900;

    /** 每个时间窗口的操作限制。 */
    private static final int LIMIT = 8;

    /** 链接提交认证与请求限流。 */
    private final SessionGate access;

    /** 账号邮箱及令牌服务。 */
    private final AccountMail mail;

    /** 访客恢复页面。 */
    private final Pages pages;

    /** 发送邮件与网页请求隔离，队列满时舍弃过量请求。 */
    private final ThreadPoolExecutor sender =
            new ThreadPoolExecutor(
                    1,
                    2,
                    30,
                    TimeUnit.SECONDS,
                    new ArrayBlockingQueue<>(32),
                    Thread.ofVirtual().name("account-mail-", 0).factory(),
                    new ThreadPoolExecutor.DiscardPolicy());

    /**
     * 配置访客恢复入口。
     *
     * @param access 会话和限流服务
     * @param mail 邮箱验证和一次性令牌服务
     * @param pages 使用公开布局的渲染器
     */
    AccountRecovery(SessionGate access, AccountMail mail, Pages pages) {
        this.access = access;
        this.mail = mail;
        this.pages = pages;
    }

    /** 应用关闭时中止排队邮件。 */
    @PreDestroy
    void shutdown() {
        sender.shutdownNow();
    }

    /**
     * 打开找回密码表单。
     *
     * @param request 当前访客请求
     * @return 找回密码页面
     */
    @GetMapping(PATH)
    ResponseEntity<String> requestPage(HttpServletRequest request) {
        return render(request, "request", "", 200, "", "");
    }

    /**
     * 请求向符合条件的邮箱发送重置链接。
     *
     * @param request 当前访客请求
     * @param email 用户填写的邮箱
     * @return 固定结果，避免暴露账号是否存在
     */
    @PostMapping(PATH)
    ResponseEntity<String> send(HttpServletRequest request, @RequestParam String email) {
        if (!mail.enabled()) {
            return render(request, "request", "", 503, "", "站点尚未配置邮件发送。");
        }
        if (!access.rate(request, "account-recovery-request", LIMIT, WINDOW)) {
            return render(request, "request", "", 429, "", "操作过于频繁，请稍后重试。");
        }
        String address = AccountMail.normalize(email);
        if (!address.isEmpty()) {
            sender.execute(
                    () -> {
                        var account = mail.recoveryAccount(address);
                        if (account != null) {
                            mail.issue(account, "reset");
                        }
                    });
        }
        return render(request, "done", "", 200, "如果该地址绑定了启用的账号，请查收重置邮件。", "");
    }

    /**
     * 邮箱链接的确认页，阅读邮件或访问链接本身不会消耗令牌。
     *
     * @param request 当前请求
     * @param token 邮件链接的令牌
     * @return 确认页面
     */
    @GetMapping(PATH + "verify/")
    ResponseEntity<String> verification(
            HttpServletRequest request, @RequestParam(defaultValue = "") String token) {
        var row = mail.lookup(token, "verify");
        if (row == null) {
            return render(request, "done", "", 400, "", "邮件链接无效或已过期。");
        }
        if (number(row.get("owner_id")) != access.user(request).id()) {
            return render(request, "done", "", 401, "", "请先登录申请验证的账号，再打开邮件链接。");
        }
        return render(request, "verify", token, 200, "", "");
    }

    /**
     * 提交邮箱验证确认。
     *
     * @param request 当前请求
     * @param token 来自邮件的一次性令牌
     * @return 验证状态页面
     */
    @PostMapping(PATH + "verify/")
    ResponseEntity<String> verify(HttpServletRequest request, @RequestParam String token) {
        long id = access.user(request).id();
        if (id == 0) {
            return render(request, "done", "", 401, "", "请先登录申请验证的账号。");
        }
        boolean verified = mail.confirm(token, id);
        return verified
                ? render(request, "done", "", 200, "邮箱已验证。", "")
                : render(request, "done", "", 400, "", "链接已失效，或邮箱已被其他账号验证。");
    }

    /**
     * 打开密码重置表单，确认前不会修改账号。
     *
     * @param request 当前访客请求
     * @param token 一次性重置令牌
     * @return 重置表单或失效提示
     */
    @GetMapping(PATH + "reset/")
    ResponseEntity<String> resetForm(
            HttpServletRequest request, @RequestParam(defaultValue = "") String token) {
        if (mail.lookup(token, "reset") == null) {
            return render(request, "done", "", 400, "", "邮件链接无效或已过期。");
        }
        return render(request, "reset", token, 200, "", "");
    }

    /**
     * 重置密码并撤销原来的所有会话。
     *
     * @param request 当前访客请求
     * @param token 一次性重置令牌
     * @param password 新密码
     * @param confirmation 新密码确认
     * @return 重置状态，成功后可以重新登录
     */
    @PostMapping(PATH + "reset/")
    ResponseEntity<String> reset(
            HttpServletRequest request,
            @RequestParam String token,
            @RequestParam String password,
            @RequestParam String confirmation) {
        if (!access.rate(request, "account-recovery-reset", LIMIT, WINDOW)) {
            return render(request, "done", "", 429, "", "操作过于频繁，请稍后重试。");
        }
        var row = mail.lookup(token, "reset");
        if (row == null) {
            return render(request, "done", "", 400, "", "邮件链接无效或已过期。");
        }
        String error =
                AccountCenter.checkNewPassword(password, confirmation, string(row.get("username")));
        if (error != null) {
            return render(request, "reset", token, 400, "", error);
        }
        long owner = mail.reset(token, password);
        if (owner == 0) {
            return render(request, "done", "", 400, "", "邮件链接无效或已过期。");
        }
        if (request.getSession(false) != null && access.user(request).id() == 0) {
            request.getSession().invalidate();
        }
        request.removeAttribute("alexb.account");
        return render(request, "done", "", 200, "密码已重置，请重新登录。", "");
    }

    /**
     * 在普通布局下渲染恢复界面，允许同源表单提交，避免将链接内的令牌作为来源信息发送给其他站点。
     *
     * @param request 当前请求
     * @param mode 页面当前显示状态
     * @param token 有效的一次性令牌，其他状态下为空
     * @param status HTTP 状态
     * @param notice 成功消息
     * @param error 错误消息
     * @return 恢复界面
     */
    private ResponseEntity<String> render(
            HttpServletRequest request,
            String mode,
            String token,
            int status,
            String notice,
            String error) {
        return pages.page(
                request,
                "blog-account-recovery",
                map(
                        "title",
                        "邮箱验证与密码找回",
                        "noindex",
                        true,
                        "mode",
                        mode,
                        "recoveryToken",
                        token,
                        "notice",
                        notice,
                        "error",
                        error,
                        "mailEnabled",
                        mail.enabled()),
                status,
                Map.of("Referrer-Policy", "same-origin"));
    }
}
