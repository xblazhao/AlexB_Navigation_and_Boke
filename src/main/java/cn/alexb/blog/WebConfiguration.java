package cn.alexb.blog;

import jakarta.servlet.RequestDispatcher;
import jakarta.servlet.http.HttpServletRequest;

import org.springframework.boot.web.servlet.error.ErrorController;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * 注册站点的静态资源入口。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Configuration
class WebConfiguration implements WebMvcConfigurer {
    /** 由 Spring MVC 创建配置实例并回调静态资源注册方法。 */
    WebConfiguration() {}

    /**
     * 将历史静态资源路径映射到打包资源目录。
     *
     * @param registry Spring MVC 的静态资源映射注册表
     */
    @Override
    public void addResourceHandlers(ResourceHandlerRegistry registry) {
        registry.addResourceHandler("/static/**").addResourceLocations("classpath:/static/");
    }
}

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
    /** 渲染 Vue 页面和错误页的响应工厂。 */
    private final Pages views;

    /**
     * 复用站点页面服务，使缺失页面保留公共导航。
     *
     * @param views 将页面上下文转换为 Vue 首屏响应的服务
     */
    BlogErrors(Pages views) {
        this.views = views;
    }

    /**
     * 按错误状态返回站点的 404 页面或简短文本提示。
     *
     * @param request 当前 HTTP 请求
     * @return 保留原错误状态的页面或文本响应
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
