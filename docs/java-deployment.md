# AlexB导航 Java 与 Vue 部署说明

Windows 和 Docker 发布流程使用 Java 21 兼容目标、Spring Boot 3.5.16、Vue 3.5.26、TypeScript 5.9.3 和 Vite 7.3.1。运行成品请准备 JDK 21 与 Node.js 22.12 以上。Windows 成品包的样例配置需要 PostgreSQL 专用空库，也可清空 `POSTGRES_HOST` 改用 SQLite。Node.js 用于 Vue 服务端渲染，在运行时也不能移除。没有全局 Node.js 时，可把环境变量 `BLOG_NODE` 设为 Node 可执行文件的完整路径。

源码 `pom.xml` 默认目标是 Java 25。下面的发布命令单独指定 Java 21 兼容目标。使用默认目标打包时，编译与运行环境都需 JDK 25。重新构建还需 Maven 3.9.x 和 npm 10.x。首次构建需能访问 Maven Central 和 npm 注册中心。测试会启动 HTTP 服务并使用独立临时 SQLite 数据库。请使用没有指向业务数据库的环境变量的独立构建终端。

Windows 批处理也支持从本地 .blog-node 文件读取 Node.js 可执行文件路径，文件中只写路径。Vite 将浏览器脚本和 Vue SSR 进程输出到 frontend/dist，Maven 随应用打包。修改前端后先执行前端构建，再执行 Maven。

## Windows

在新 Windows 电脑上，按 [Windows 10 部署手册](windows10-deployment.md) 安装软件、准备数据库和验收。程序包的 `start.cmd` 会定位到本包的 `config/blog.env` 和 `data`。仅本机使用时选择 `start.cmd --local`。以下命令只用于从源码构建。

```powershell
npm.cmd --prefix frontend ci
npm.cmd --prefix frontend run build
mvn.cmd "-Djava.version=21" clean verify
```

桌面入口为 http://127.0.0.1:8198/。Windows 脚本启用旧部署入口模式，启动日志会列出可用的局域网地址和 FRP 转发地址。单独运行 JAR 默认只监听本机 8198 端口。试运行时可通过 --server.port 和 --blog.data 指定隔离端口和已有数据库副本。

FRP 入口支持访客直接浏览、用户自行注册和登录、个人导航同步，以及工作人员登录后台。公网访问 /admin/ 会在当前站点进入后台登录流程。请先为公网入口配置 HTTPS，并核对网站公网地址或 DJANGO_TUNNEL_URL 与实际访问地址的协议、主机和端口一致。注册不会授予后台权限。

## 首页工具

在后台打开「站点设置 → 首页工具」配置公共与工作人员专用入口、默认搜索、模块、布局、壁纸和专栏。新站默认启用五种搜索范围并预选百度，已保存的搜索模式继续生效。Java 启动时会在现有数据库中补建 `blog_home_tools`、`blog_home_profile`、`blog_reader_progress` 和 `blog_user_navigation`，设置及账号阅读进度随数据库备份。更新前先备份旧库和媒体，详见 [导航与阅读功能说明](navigation.md)。

## 数据与配置

- Windows 空站部署包默认指向本机 PostgreSQL，库名为 `alexb_blog`，角色为 `alexb_app`，需要先建库和配置口令。上传目录为 `data/media` 和 `data/drive`。不带部署配置单独运行源码目录的 JAR 时，若 `POSTGRES_HOST` 为空，使用 `.alexb-runtime/data/blog.sqlite3`。
- 支持通过 POSTGRES_HOST、POSTGRES_PORT、POSTGRES_DB、POSTGRES_USER 和 POSTGRES_PASSWORD 连接已有 PostgreSQL 数据库。连接 PostgreSQL 时仍需保留上传目录。两种数据库均沿用旧表结构。
- Java 默认兼容读取现有 .env.django 的键值。可以通过 BLOG_CONFIG 或 --blog.config 指向独立配置。通过进程环境变量设置 POSTGRES_PASSWORD 和 MONGO_URI 时，这些值优先于配置文件。
- 对独立部署设置 BLOG_SITE_URL 为入口的完整根 URL，ALLOWED_HOSTS 为允许的主机名列表，以逗号分隔。HTTP 反向代理应保留原始 Host。受控反向代理部署可设置 SERVER_FORWARD_HEADERS_STRATEGY=native。
- 可选统计配置沿用 MONGO_URI、MONGO_DB 和 MONGO_ENABLED。站点时区沿用 BLOG_TIME_ZONE。多个本机监听启用时，DJANGO_TUNNEL_URL 沿用已有 FRP 公网入口，frpc 进程仍由部署方管理。
- 转发入口限流默认按访客会话隔离。若前置 HTTP 代理会覆盖 `X-Forwarded-For`，可把该代理的来源 IP 放入 `BLOG_TRUSTED_PROXIES`，应用只从这些显式可信代理读取客户端地址。不要把公网客户端地址加入该配置。
- 后台 `/admin/blog/site/public-url/` 可单独设置对外链接根地址。该设置优先于部署默认值，清空后回落到原配置。该地址也用来识别 FRP 入口的表单来源，不改变本机监听地址。桌面多入口模式下转发目标为 `127.0.0.1:8197`，独立部署仍需自行配置反向代理与允许的主机名。详见 [Windows 部署说明](windows10-deployment.md) 的「网站公网地址和网盘分享」。
- 切换期间先停止写入并制作完整备份。SQLite 需在服务停止后复制数据库及可能存在的 WAL 和 SHM 文件，或使用 SQLite 在线备份工具。PostgreSQL 使用 pg_dump。两种配置都需备份 media 和 drive。回滚时停止服务，恢复备份和对应的应用版本。活动会话需重新登录。

## 容器

首次使用空数据卷请按 [README 的 Docker 部署步骤](../README.md#docker-部署) 建库并创建管理员。以下命令用于已经初始化过的本地数据目录，在项目根目录运行。

```sh
docker build -t alexb-blog .
docker run --rm -p 127.0.0.1:8198:8198 \
  -e BLOG_SITE_URL=http://127.0.0.1:8198 \
  -v "$PWD/.alexb-runtime/data:/app/data" \
  alexb-blog
```

可将配置文件挂载到 /app/config/blog.env，或通过容器环境配置数据库。挂载目录需要可读写。容器保留单入口。Windows 的 FRP 回环入口支持账号、个人导航和后台表单，普通文章页的公网评论提交仍受限。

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
