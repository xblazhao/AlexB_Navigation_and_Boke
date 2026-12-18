# 综合实践与速查

## capstone | 综合项目：做一个可检索的学习笔记库
用卡片、标签和收藏练习接口、事务、前端联调、测试和部署。

### 划分迭代

1. 建表 `note`、`tag`、`note_tag`，由 Flyway 管理版本。首版支持创建卡片和按标签分页。
2. 定义 `POST /api/notes` 与 `GET /api/notes`，响应包含稳定排序。对无效参数返回统一错误，对不存在的记录返回 404。
3. 前端完成列表、详情和表单。换搜索词时重置分页并取消已过时请求。
4. 添加登录和卡片所有者校验。用测试覆盖匿名访问、跨账号访问和更新冲突。
5. 用 Compose 启动前后端和 PostgreSQL。在空库上部署，写出恢复命令并实际恢复一份数据。

### 用真实场景验收

插入 1,000 张卡片并观察检索耗时。打开两个窗口编辑同一条卡片，尝试检测并处理版本冲突。新增 Redis 或全文索引前，先保存数据库执行计划和延迟基线。

继续查阅：[Spring REST 入门](https://spring.io/guides/gs/rest-service) · [PostgreSQL 入门](https://www.postgresql.org/docs/current/tutorial.html) · [Docker 入门](https://docs.docker.com/get-started/)

## glossary | 全栈关键词速查与故障入口
用事务、N+1、跨域、幂等和追踪 ID 快速定位常见问题。

| 现象 | 优先核对 | 对应条目 |
| --- | --- | --- |
| 数据更新了一半 | 事务边界、异常传播、调用是否经过代理 | [Spring 事务](/post/java-ref-spring-transactions/) |
| 列表越长，SQL 越多 | ORM 次级查询、批量加载、投影 | [JPA 与 Hibernate](/post/java-ref-jpa-hibernate/) |
| Postman 能访问，浏览器失败 | Origin、预检、凭据模式、服务端响应头 | [浏览器与 HTTP](/post/java-ref-browser-http/) |
| 同一个动作执行两次 | 重试来源、业务幂等键、唯一约束 | [消息交付](/post/java-ref-message-delivery/) |
| 只有少数请求超慢 | P95/P99、连接池等待、下游 span | [可观测性](/post/java-ref-observability/) |
| 构建机能打包，本机失败 | JDK、Wrapper、锁文件和仓库设置 | [Maven 与 Gradle](/post/java-ref-maven-gradle/) |

报错先记录具体版本、完整异常链、发生时间和最小可重现步骤。根据标识追踪同一个请求，避免把不同请求的日志拼成一条因果链。

继续查阅：[MDN HTTP](https://developer.mozilla.org/zh-CN/docs/Web/HTTP) · [OpenTelemetry 概念](https://opentelemetry.io/docs/concepts/)
