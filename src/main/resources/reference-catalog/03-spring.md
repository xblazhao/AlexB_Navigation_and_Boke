# Spring 与 Java 后端

## spring-boot | Spring Boot：创建项目、配置与启动
从 Initializr 建立 REST 服务，掌握依赖注入、配置绑定、Profile 和 Actuator。

### 最短路径

1. 在 Spring Initializr 选择 Java、构建工具和项目兼容的 JDK，加入 Spring Web 和 Validation。
2. 运行 `./mvnw spring-boot:run`，为现有应用加一个 `GET /api/notes` 并验证 JSON 返回值。
3. 用构造器注入服务与仓储。使用 `@ConfigurationProperties` 表达同一组配置，数据库密码从环境注入。
4. 用 `./mvnw verify` 验证，用 `java -jar` 运行实际产物。生产探针使用所部署版本的 Actuator 配置。

Profile 适合切换运行环境的配置，功能行为应尽量通过显式配置和测试固定。遇到启动失败先读异常链末端，再回溯 Bean 和属性来源。

继续查阅：[Spring Initializr](https://start.spring.io/) · [Spring Boot 参考](https://docs.spring.io/spring-boot/reference/) · [Spring Framework 参考](https://docs.spring.io/spring-framework/reference/)

## spring-mvc | Spring MVC、REST、校验和接口文档
覆盖 Controller、请求参数、分页、统一错误、OpenAPI、GraphQL 与 WebFlux 的定位。

| 问题 | 常用做法 |
| --- | --- |
| 请求体校验 | DTO 上定义约束，在入口启用校验 |
| 创建记录 | 返回 `201 Created`，按契约给出新资源位置 |
| 列表分页 | 设分页上限，并使用稳定排序和唯一第二排序键 |
| 统一错误 | 使用 `@RestControllerAdvice`，明确错误码和字段信息 |
| 文档与联调 | 用 OpenAPI 固定请求与响应，例子要与测试对齐 |

GraphQL 适合客户端灵活选择字段，需要兼顾复杂度限制、授权和数据加载。WebFlux 用于响应式链路，依赖阻塞数据库驱动时先弄清线程模型。对于使用普通 JDBC 的小项目，MVC 更容易建立故障定位路径。

继续查阅：[Spring REST 教程](https://spring.io/guides/gs/rest-service) · [Spring MVC](https://docs.spring.io/spring-framework/reference/web/webmvc.html) · [Spring GraphQL](https://docs.spring.io/spring-graphql/reference/) · [OpenAPI 规范](https://spec.openapis.org/oas/latest.html)

## spring-transactions | Spring 事务、代理和回滚
理解 @Transactional、传播、隔离和事务内外的副作用。

把「新增笔记并分配标签」放在一个服务方法中。第二条写入故意失败，然后用集成测试确认第一条写入是否一起回滚。代理模式下直接调用本类方法可能绕开事务切面。默认回滚规则和数据库约束都应在所用版本中验证。连接池打满时，观察事务时长、慢 SQL 和等待连接的线程。

另一服务的 HTTP 请求或消息发送不是本数据库事务的一部分。需要可靠转发时，可在同一事务写业务表和 outbox 表，再由独立进程发布，并用消费者幂等去重。

继续查阅：[Spring 事务管理](https://docs.spring.io/spring-framework/reference/data-access/transaction.html) · [PostgreSQL 事务隔离](https://www.postgresql.org/docs/current/transaction-iso.html)

## spring-security | Spring Security、Session、JWT 和 OIDC
从密码存储和访问授权出发，区分 Cookie 会话、JWT 和 OAuth 2.0/OIDC。

- 同源站点可用服务端会话，配合安全的 Cookie 与 CSRF 防护。凭据随浏览器自动发送时，为修改数据的操作配置相应保护。
- 后端验证令牌时校验签名、签发者、受众和过期时间。应在每个资源操作中判断当前用户能否读取或修改该对象。
- OAuth 2.0 处理授权委托，OIDC 在此基础上提供身份信息。应用可接入成熟的身份提供者。
- 区分身份未认证与权限不足。用自动化测试覆盖游客、普通用户、内容所有者和管理员。

继续查阅：[Spring Security](https://docs.spring.io/spring-security/reference/) · [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html) · [Keycloak 文档](https://www.keycloak.org/documentation) · [OWASP 防御速查手册](https://cheatsheetseries.owasp.org/)

## java-frameworks | Servlet、Tomcat、Jakarta EE、Quarkus 与 Micronaut
理解 Servlet 容器、企业规范和 Spring 之外的 Java 框架选型。

| 技术 | 学习起点 |
| --- | --- |
| Servlet 与 Tomcat | 看一次请求从容器到过滤器、Servlet 和响应的调用顺序 |
| Jakarta EE | 用 JAX-RS、CDI 和 Persistence 组合小应用，确认运行容器支持的规范版本 |
| Quarkus | 比较 JVM 部署和原生构建的启动、内存及配置差异 |
| Micronaut | 从构造器注入和 HTTP Server 开始，测量部署环境中的启动和内存 |
| Thymeleaf / Vaadin | 小型后台可尝试服务端页面或 Java UI，评估客户端交互复杂度 |

接手传统应用时，先确认 JDK、容器版本、WAR 构建与 `javax` / `jakarta` 命名空间；做迁移前用测试固定现有行为。

继续查阅：[Tomcat 文档](https://tomcat.apache.org/) · [Jakarta EE 教程中心](https://jakarta.ee/learn/) · [Quarkus 入门](https://quarkus.io/guides/getting-started/) · [Micronaut 指南](https://guides.micronaut.io/latest/index.html) · [Thymeleaf 文档](https://www.thymeleaf.org/documentation.html) · [Vaadin 文档](https://vaadin.com/docs/latest)

## spring-ioc-aop | Spring IoC、Bean 生命周期与 AOP
查阅 Bean 定义、构造器注入、作用域、后置处理与代理边界。

用 `@Configuration` 注册一个有接口的 Markdown 导出器，把接口注入业务服务，并在测试上下文替换实现。单例 Bean 适合无状态服务，处理请求时的可变状态放在局部变量或明确的请求范围中。

给公开服务方法加一个计时切面，对比从外部 Bean 调用和方法内部自调用的表现。代理模式下，是否经过代理决定 advice 能否执行。异常、缓存和事务是跨职责规则，定义顺序后用集成测试验证实际行为。

继续查阅：[Spring IoC 容器](https://docs.spring.io/spring-framework/reference/core/beans.html) · [Spring AOP](https://docs.spring.io/spring-framework/reference/core/aop.html)
