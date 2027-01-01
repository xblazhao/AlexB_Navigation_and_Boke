package cn.alexb.blog;

import cn.alexb.blog.config.BlogSettings;

import org.apache.catalina.connector.Connector;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.web.embedded.tomcat.TomcatServletWebServerFactory;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.annotation.EnableScheduling;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 启动 Spring Boot 站点或单次维护命令，并在桌面模式下配置额外的监听入口。
 *
 * <p>{@link cn.alexb.blog.command.Maintenance} 接收单次运维命令。调整启动参数时，同步核对桌面启动器、发行包启动器和 {@link BlogSettings} 中的配置来源。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@SpringBootApplication(
        exclude = org.springframework.boot.autoconfigure.mongo.MongoAutoConfiguration.class)
@EnableScheduling
public class BlogApplication {
    /** 由 Spring 创建应用配置实例，入口参数由 main 方法处理。 */
    public BlogApplication() {}

    /**
     * 根据启动参数运行网站服务或执行单次维护命令。
     *
     * @param args Spring Boot 参数，包含维护命令时不启动 Web 容器
     */
    public static void main(String[] args) {
        SpringApplication app = new SpringApplication(BlogApplication.class);
        Map<String, Object> settings = new LinkedHashMap<>();
        settings.put("blog.multiple-listeners", "false");
        app.setDefaultProperties(settings);
        // 从这里区分两种启动方式。带 blog.command 时只运行维护任务，完成后退出，浏览器不会有可访问的端口。
        boolean command =
                java.util.Arrays.stream(args)
                        .anyMatch(
                                arg ->
                                        arg.equals("--blog.command")
                                                || arg.startsWith("--blog.command="));
        if (command) {
            app.setWebApplicationType(WebApplicationType.NONE);
            try (var ignored = app.run(args)) {}
        } else {
            app.run(args);
        }
    }

    /**
     * 按部署配置增加FRP 专用的回环 API 入口。
     *
     * @param settings 提供站点运行参数和路径的配置对象
     * @return 设置主监听地址和附加端口的 Tomcat 工厂定制器
     */
    @Bean
    WebServerFactoryCustomizer<TomcatServletWebServerFactory> blogListeners(BlogSettings settings) {
        return factory -> {
            if (!settings.multipleListeners()) {
                return;
            }
            // 桌面模式预留 FRP 回环入口。后台更换域名不必改监听地址或重启服务。
            factory.addAdditionalTomcatConnectors(
                    connector("127.0.0.1", BlogSettings.FORWARD_API_PORT));
        };
    }

    /**
     * 在指定本机地址和端口建立 HTTP 监听器。
     *
     * @param address 要绑定的本机 IP 地址
     * @param port 当前入口的监听端口
     * @return 绑定到指定本机入口的 Tomcat 连接器
     */
    private Connector connector(String address, int port) {
        var connector = new Connector(TomcatServletWebServerFactory.DEFAULT_PROTOCOL);
        connector.setProperty("address", address);
        connector.setProperty("maxParameterCount", "10000");
        connector.setPort(port);
        return connector;
    }
}
