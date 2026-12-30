# AlexB导航 Java 与 Vue 部署说明

## 前端与后端

[源码构建和 Docker 部署](../README.md#首次部署) · [PostgreSQL 表清单](database-tables.md)

- 前端由 Vue 3、Vue Router 和 Vite 构建。部署 frontend/dist、frontend/server、package.json 和锁文件，在 frontend 目录运行 npm ci --omit=dev，使用 npm start。BLOG_HOST 和 BLOG_PORT 默认是 127.0.0.1、8198。BLOG_API 指向内部 HTTP 地址，默认 http://127.0.0.1:8199。
- Java API 独立启动。JAR 包含 MyBatis 映射、数据库脚本、公式转换器和离线快照所需的资源。服务器需提供 Node.js 22.12+ 给 KaTeX。生产浏览器使用 Vite 编译的组件。前端代理给直接访问的链接添加分享元数据和初始 JSON，页面由浏览器渲染。禁用 JavaScript 时没有完整的交互页面。
- 反向代理保留 Host，外部使用 HTTPS 时设置后端环境变量 BLOG_SITE_URL 和 ALLOWED_HOSTS。将 API 端口限制在内网。前端转发真实连接地址，后端 BLOG_TRUSTED_PROXIES 只登记实际前端代理 IP。使用多层代理时在入口分别验证来源限速。
- Windows 运行启动脚本时，浏览器使用 8198，FRP 转发至回环 8197。后者转入专用 API 8196，普通文章评论保持只读。--local 仅启动本地入口。

## 数据库与并发

POSTGRES_HOST、POSTGRES_PORT、POSTGRES_DB、POSTGRES_USER、POSTGRES_PASSWORD 由进程环境或私有 BLOG_CONFIG 文件提供。BLOG_DATA 指定持久化数据目录。每个后端实例使用独立 HikariCP 连接池，BLOG_DB_POOL_SIZE 默认 12，获取连接上限 5 秒。按 PostgreSQL 的 max_connections 为各实例、维护脚本和其他服务分配总预算。Tomcat 默认最多 120 个请求线程，压测时观察队列、连接等待、CPU、错误率与 P95。

配置 BLOG_REDIS_URL 后，各实例共享公开热榜快照。平台内并发请求合并，本地命中直接返回，共享缓存超时后退回已有来源路径。未配置时仅用本地缓存。数据库的 blog_newsletter_outbox 负责邮件任务持久化、认领和重试，发送服务需按幂等键去重。

在同一站点部署多个实例时，使用同一个 PostgreSQL 库、共享的上传目录和一致的站点配置。Servlet 会话存储于实例内，请在负载均衡器开启会话保持。实例故障或切换时可能需要重新登录。先单实例完成初始化或升级，再逐个启动其他实例。

备份使用 pg_dump，并保留配置、drive 和 legacy-article-media。启用 MongoDB 时单独备份统计数据。还原演练与正式站点使用独立数据库。

## 维护命令

使用 java -jar target/alexb-blog.jar --blog.command=<命令>。常用命令包括 check、upgrade_db、bootstrap_admin、import_knowledge、prune_blog、clearsessions、sync_github、backup_assets 和 restore_assets。资产命令仅处理可选的 MongoDB 访问统计，需加 --blog.archive=<文件路径>。数据库和网盘文件另行备份。

常驻服务启动一小时后首次运行清理，之后每轮结束一小时再执行，也可手动运行 `java -jar target/alexb-blog.jar --blog.command=prune_blog`。它会清理过期的频控记录、登录失败计数、邮箱验证与找回令牌、文章预览链接和设备会话。回收站内容与应用审计日志默认永久保留。

- `BLOG_TRASH_RETENTION_DAYS` 为正整数时，按文章在回收站中的最后修改时间永久清理到期内容。会随文章删除评论、历史版本、作者工作副本和阅读记录。备份后再启用。
- `BLOG_AUDIT_RETENTION_DAYS` 为正整数时，删除超过保留期限的应用审计记录。Web 服务器日志与 MongoDB 的访问统计维护各自独立。
- 两项配置都可留空或填 `0` 关闭。删文后 MongoDB 统计暂时无法清理时，维护任务会重试。媒体文件清理仍由后台人员确认；草稿和仍有效的预览引用也受删除保护。

## 初始化和升级

新建 PostgreSQL 空站时先创建专用空库和角色。按 Windows 手册第 5 节设置 `BLOG_CONFIG`、`BLOG_DATA` 和 `BLOG_NODE` 后，在 `app` 目录执行以下命令。初始化只运行一次，保持空站时不要执行 `import_knowledge`。

~~~powershell
java -jar target/alexb-blog.jar --blog.command=init_db
if ($LASTEXITCODE -ne 0) { throw '初始化失败' }
$env:BLOG_ADMIN_USERNAME = Read-Host '请输入新站后台用户名'
if ([string]::IsNullOrWhiteSpace($env:BLOG_ADMIN_USERNAME)) { throw '请输入非空用户名' }
java -jar target/alexb-blog.jar --blog.command=bootstrap_admin
~~~

启动服务会清理旧版路线入口、首页模块和对应进度键，并将旧版默认分类改为「综合实践与速查」。其他模块的顺序、专栏与普通阅读记录会保留。

**旧版数据库须先显式升级。** 停服并备份数据库、旧 `media/images` 以及网盘文件后，在副本上用新版 JAR 运行 `java -jar target/alexb-blog.jar --blog.command=upgrade_db`，核对文章、项目和网盘后再升级原站。该命令会补齐馆藏字段，移除 `blog_media` 表、旧封面和头像关联及旧媒体配置。仍被正文引用的图片，在升级前按原媒体 UUID 存为 `<数据目录>/legacy-article-media/<UUID>.webp`，原 `/media/<UUID>/` 链接继续可用。备份时一并保留这个目录。已有站点请勿运行 `init_db`。

**线上数据保护。** 部署时沿用线上数据库及上传目录。每次发布前保存并校验数据库归档、上传文件和配置。涉及删表或删列时，在切换前暂停写入，从最新线上快照恢复到独立库，检查依赖并执行迁移。对照迁移前后的文章正文、版本、账号和附件，再切换到新库。回滚优先保留发布后的线上写入，避免直接用发布前快照覆盖。仅在新库尚未接受写入时，才将旧应用和原库一并切回。

独立的可选命令 `--blog.command=retire_learning_route` 才会永久删除符合以下条件的旧版内置文章：

- 文章类型为 `reference`，当前别名为 `java-ref-roadmap`，分类标识为 `java-00-roadmap`。
- 标题为《Java 全栈学习路线》或《Java 全栈实战路线：从零做出学习卡片》。

删除包含其版本、评论、工作副本、历史别名和相关阅读记录。重复升级不会重建这篇文章。已存在的站点请勿运行 `init_db`。
