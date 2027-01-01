package cn.alexb.blog.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * 注册站点的静态资源入口。
 *
 * <p>仅映射类路径中的静态文件，上传内容由各自的控制器按权限提供。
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
