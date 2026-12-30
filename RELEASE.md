# AlexB 导航与个人博客 v2.0.0

本版将 Vue 前端与 Spring Boot API 拆分为两个可独立部署的服务，统一使用 PostgreSQL。首页、文章、后台和分享链接沿用原有地址。

**升级前请确认两项变化。** 站点需要同时部署前端和后端。旧版 SQLite 数据需要先转换到 PostgreSQL，直接替换 JAR 无法完成升级。

## 下载选择

| 文件 | 适用场景 |
| --- | --- |
| `AlexB-Navigation-Windows-x64-v2.0.0.zip` | Windows 整包，含前后端、启动脚本、空白配置样例、手册和本版源码 |
| `alexb-blog.jar` | Java 21 兼容的后端服务，默认端口 8199 |
| `alexb-frontend-v2.0.0.zip` | 前端构建、Node.js 同源代理和生产依赖，解压后在包目录执行 `npm start`，默认端口 8198 |
| `SHA256SUMS.txt` | 上述三个发行文件的 SHA-256 摘要 |

运行环境需要 Java 21+、Node.js 22.12+ 和 PostgreSQL。Windows 用户下载整包即可，分开部署时请下载同版 JAR 和前端 ZIP。[首次部署](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/v2.0.0/README.md#首次部署)

## 本版变化

- **页面与路由**　44 个页面和共享模板迁为 Vue 单文件组件，使用 JavaScript、Vue Router 与 Vite。搜索、筛选和列表翻页可以原地更新，原生表单、重定向和下载继续通过同源入口处理。
- **渲染方式**　浏览器负责页面渲染，前端代理保留标题、规范链接和分享元信息。关闭 JavaScript 的浏览器和仅获取原始 HTML 的工具无法看到完整正文。后端保留 KaTeX 公式转换。
- **持久化**　业务 SQL 集中在 MyBatis XML，PostgreSQL 连接由 HikariCP 管理。新库停止创建 Django 历史迁移和旧会话表，保留权限与后台操作历史需要的表。[46 张表的用途](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/v2.0.0/docs/database-tables.md)
- **并发与运维**　首页摘要查询减少正文传输。可通过 `BLOG_REDIS_URL` 跨实例共享公开热榜，连接故障时回退到本地缓存和上游读取。邮件投递复用 PostgreSQL 发件队列。多实例部署需启用会话保持并共享上传目录。
- **开发与测试**　Java 按职责分包，新增源码路径、命名和注释检查。集成测试使用独立 PostgreSQL 实例，页面测试使用编译后的 Vue 组件。

## 从 v1.x 升级

1. 暂停写入，保存旧程序、数据库、私有配置、网盘文件及图片，先在副本演练。
2. 使用 SQLite 的站点先离线转换数据，核对文章、版本、账号、文件引用及自增序列。已有 PostgreSQL 的站点先还原独立副本。`init_db` 仅用于新空库。
3. 若还保留旧媒体库，先将正文引用的图片按 UUID 保存到 `legacy-article-media/`。升级会移除退役媒体结构及相关字段。
4. 用新版后端指向 PostgreSQL 副本，依次执行 `--blog.command=upgrade_db` 和 `--blog.command=check`。启动同版前端，验证登录、搜索、文章旧链接、网盘和订阅后再切换。
5. 若需回滚，先保存切换后的新增数据，再恢复匹配的旧版应用、配置与数据库。

## 发布验证

本次按 Java 21 编译目标打包，76 项 Maven 测试全部通过。已在 Windows 本机验证 PostgreSQL 迁移、首页、搜索翻页及文章阅读。共享缓存测试使用模拟 Redis，实际 Redis、Docker 和公网反向代理需在目标环境验收。

[部署手册](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/v2.0.0/docs/java-deployment.md) · [备份与恢复](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/v2.0.0/docs/account-and-backups.md) · [对比 v1.1.0](https://github.com/xblazhao/AlexB_Navigation_and_Boke/compare/v1.1.0...v2.0.0)
