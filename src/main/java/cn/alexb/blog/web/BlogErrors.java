package cn.alexb.blog.web;

import cn.alexb.blog.view.Pages;

import jakarta.servlet.RequestDispatcher;
import jakarta.servlet.http.HttpServletRequest;

import org.springframework.boot.web.servlet.error.ErrorController;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.RequestMapping;

/**
 * 在 Spring Boot 错误分发时生成站点响应。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Controller
class BlogErrors implements ErrorController {
    /** 生成页面和错误响应数据的工厂。 */
    private final Pages views;

    /**
     * 复用站点页面服务，使缺失页面保留公共导航。
     *
     * @param views 组装页面 JSON 模型和响应头的服务
     */
    BlogErrors(Pages views) {
        this.views = views;
    }

    /**
     * 404 交给 Vue 错误页显示站点导航，其他状态返回简短文本。
     *
     * @param request 当前 HTTP 请求
     * @return 保留原状态码的页面模型或文本，缺少错误属性时按 404 处理
     */
    @RequestMapping("/error")
    ResponseEntity<String> error(HttpServletRequest request) {
        Object raw = request.getAttribute(RequestDispatcher.ERROR_STATUS_CODE);
        int status = raw instanceof Integer code ? code : 404;
        if (status == 404) {
            return views.missing(request);
        }
        if (status == 403) {
            return ReaderPages.text(status, "禁止访问。");
        }
        if (status == 405) {
            return ReaderPages.text(status, "");
        }
        return ReaderPages.text(status, status >= 500 ? "暂时无法访问，请稍后再试。" : "请求无法处理。");
    }
}
