# AlexB 导航、博客与 AlexNote

AlexB 是可自托管的浏览器起始页和 Markdown 博客。你可以在网页管理文章、笔记、电子书和项目，也可以在 Windows 上使用 AlexNote 离线写作、向博客投稿，或在两端同步个人待办。

[下载 v2.4.1](https://github.com/xblazhao/AlexB_Navigation_and_Boke/releases/tag/v2.4.1) · [发行说明](RELEASE.md) · [首次部署](#首次部署) · [旧站升级](#旧站升级) · [二次开发入门](docs/项目解读与二次开发手册.md) · [开发指南](docs/developer-guide.md)

> **已有站点升级前请先备份。** 从 v2.0.0 升级需在数据库副本上运行 `upgrade_db`。旧知识条目转为文章，正文中的链接转成显示文字，旧 Django 权限和操作历史迁入博客表。详见[栏目迁移与电子书](docs/library-and-catalog.md)。

![AlexB 导航首页](docs/home.png)

## AlexNote 本地笔记本

下载 [Windows x64 便携包](https://github.com/xblazhao/AlexB_Navigation_and_Boke/releases/download/v2.4.1/AlexNote-Windows-x64-2.4.1.zip)，完整解压到可写目录，双击 `AlexNote.exe`。便携包内置 Node.js 运行环境。自托管用户在「同步与配对」里填写自己的博客地址。

- 普通本地笔记保存在 SQLite 和 Markdown 文件中。第一次上传时可指定类型、分类、标签和发布时间。同步草稿会跟随编辑更新，已发布或定时文章的本机修改需确认后再提交。
- 在博客后台「本地笔记本」管理设备、下载配对文件或撤销配对。遇到版本冲突，可比较两端内容、手动合并或另存为草稿。
- 如需同步独立待办，请在首页「工具 → 待办」和客户端「我的待办」分别开启同步。个人待办与 Markdown 任务列表分开保存。
- 新版支持检查签名更新。升级旧客户端前请先退出程序并备份整个 `data` 文件夹。公网部署建议使用 HTTPS。

[客户端源码与构建](UpNote本地笔记本/README.md) · [使用说明](UpNote本地笔记本/使用说明.md) · [发布与回滚](docs/alexnote-updates.md) · [同步协议](docs/notebook-sync-contract.md)

## 日常使用

| 想做的事 | 从哪里开始 |
| --- | --- |
| 搜网页或查博客 | 在首页按 `/` 聚焦搜索框，选择搜索引擎或点「站内搜索」。按 `Ctrl / Cmd + K` 快速跳转。 |
| 整理个人导航 | 点「自定义」，添加链接、分组并拖动排序。登录后可在其他设备读取个人导航。 |
| 继续阅读 | 打开「我的阅读」查看收藏、稍后读和最近记录。文章页可调整字号、纸色与阅读宽度。 |
| 整理文章 | 按分类和标签检索，通过专栏、文章互链和反向引用串联内容。 |
| 上传电子书 | 在后台「图书馆书目」选文件并保存，读者可在图书馆打开并续读。[格式与升级说明](docs/library-and-catalog.md) |
| 写作和发布 | 在 `/admin/` 编辑 Markdown，查看预览、恢复草稿、比较历史版本，设置定时发布或置顶。 |
| 展示与分享 | 从后台维护项目、友链和网盘分享。订阅入口为 `/feed.xml` 和 `/feed.json`。 |

访客导航、便签、待办和界面偏好保存在当前浏览器。登录后，收藏与阅读进度可以跨设备同步。[导航与阅读说明](docs/navigation.md)

<details>
<summary>查看写作后台、文章列表、图书馆与手机阅读器</summary>

![写作工作台](docs/studio.png)
![文章列表与筛选](docs/studio-posts.png)
<img src="docs/studio-mobile.png" alt="手机后台侧栏" width="270">

![图书馆书架与格式筛选](docs/library-shelf.png)
<img src="docs/ebook-mobile.png" alt="手机电子书阅读器" width="270">

</details>

## 首次部署

运行发行包需要 **Java 21+、Node.js 22.12+ 和 PostgreSQL**。请先准备一个专用空库及有权建表的应用账号。Redis 和 MongoDB 按需启用。

### 选择安装方式

- **Windows**　下载并解压 [Windows x64 整包](https://github.com/xblazhao/AlexB_Navigation_and_Boke/releases/download/v2.4.1/AlexB-Navigation-Windows-x64-v2.4.1.zip)，进入含 `start.cmd` 的目录，在 `config/blog.env` 填写数据库配置。整包已包含前端及其生产依赖。[Windows 安装手册](docs/windows10-deployment.md)
- **分开部署**　下载同一版本的 `alexb-blog.jar` 和 `alexb-frontend-v2.4.1.zip`。将前端解压到 `frontend/`，把[配置模板](deploy/windows/blog.env.example)复制为私有的 `config/blog.env`。前端使用 Node.js 提供静态文件和同源代理，后端调用 Node.js 转换正文中的数学公式。
- **从源码构建**　按[开发与测试](#开发与测试)生成 `target/alexb-blog.jar` 和 `frontend/dist/`。

### 配置并创建空站

填写 `POSTGRES_HOST`、`POSTGRES_PORT`、`POSTGRES_DB`、`POSTGRES_USER` 和 `POSTGRES_PASSWORD`。环境变量优先于文件配置。上传目录应放在构建目录之外。

以下命令适用于 Windows 整包。在解压目录打开 PowerShell，仅在第一次创建空站时执行。若管理员已存在，重新执行 `bootstrap_admin` 会重置该账号的密码。

```powershell
$env:BLOG_CONFIG = "$PWD\config\blog.env"
$env:BLOG_DATA = "$PWD\data"
$jar = ".\app\target\alexb-blog.jar"
java -jar $jar --blog.command=init_db
if ($LASTEXITCODE) { throw '初始化失败，请检查空库和权限' }
$env:BLOG_ADMIN_USERNAME = Read-Host '管理员用户名'
if ([string]::IsNullOrWhiteSpace($env:BLOG_ADMIN_USERNAME)) { throw '用户名不能为空' }
java -jar $jar --blog.command=bootstrap_admin
if ($LASTEXITCODE) { throw '创建管理员失败' }
.\start.cmd --check
if ($LASTEXITCODE) { throw '数据库检查失败' }
.\start.cmd --local
```

打开 [首页](http://127.0.0.1:8198/) 和 [后台](http://127.0.0.1:8198/admin/)。新站默认没有文章，也不预置外部快捷网址。旧站请先看[栏目迁移与电子书](docs/library-and-catalog.md)。

分开部署时将上面的 `$jar` 改为实际路径。建库和创建管理员后，在两个终端分别运行 `java --enable-native-access=ALL-UNNAMED -jar alexb-blog.jar` 和 `npm --prefix frontend start`。后续启动只需恢复配置并启动两个服务。

## 开发与测试

**第一次读这个项目，建议从[项目解读与二次开发手册](docs/项目解读与二次开发手册.md)开始。** 手册从文章列表上的一句说明讲起，带你找到 Vue 模板、Java 方法和数据库查询。源码中的中文注释解释了发布状态、草稿冲突、电子书续读和多设备同步等处理细节。

| 想做的事 | 从这里开始 |
| --- | --- |
| 在 Windows 上使用模拟数据练习 | [启动一份临时博客](docs/项目解读与二次开发手册.md#启动一份练习站) · [三个上手练习](docs/项目解读与二次开发手册.md#三个上手练习) |
| 从页面追到后端 | [跟着一篇文章读代码](docs/项目解读与二次开发手册.md#跟着一篇文章读代码) · [后台写作和发布](docs/项目解读与二次开发手册.md#后台写作和发布) |
| 查找要改的文件和数据表 | [博客开发指南](docs/developer-guide.md) · [笔记本开发索引](docs/alexnote-development.md) · [数据库表清单](docs/database-tables.md) |

### 从源码构建

以下命令获取带有最新注释和手册的 `main` 分支。若要复现 v2.4.1 发行时的源码，请把第一行的 `--branch main` 换成 `--branch v2.4.1`。已有本地仓库可跳过克隆步骤。

源码默认使用 JDK 25，发行包按 Java 21 兼容目标构建。需要 Maven 3.9 或更高版本、Node.js 22.12+ 和 PostgreSQL 工具。将 `initdb` 和 `pg_ctl` 加入 PATH，或设置 `PG_BIN` 指向 PostgreSQL 的 bin 目录。运行集成测试的系统账号需要能创建临时数据库集群。

```sh
git clone --branch main https://github.com/xblazhao/AlexB_Navigation_and_Boke.git
cd AlexB_Navigation_and_Boke
npm --prefix frontend ci
npm --prefix frontend run build
mvn "-Djava.version=21" clean verify
```

已配置好数据库后，在 IDEA 运行 `BlogApplication`，另一终端执行 `npm --prefix frontend run dev`。访问 Vite 输出的开发地址。Windows 源码目录也可运行 `启动.bat --local` 预览生产构建。

| 目录 | 修改内容 |
| --- | --- |
| [frontend/src](frontend/src/) | Vue 3 单文件组件、JavaScript、Vue Router、接口请求和交互 |
| [frontend/public/static](frontend/public/static/) | 水墨主题、字体、图片、阅读与后台样式 |
| [frontend/server](frontend/server/) | 同源代理、分享元信息、静态服务及 Windows 启动入口 |
| [src/main/java/cn/alexb/blog](src/main/java/cn/alexb/blog/) | Spring Boot 控制器、业务服务、权限、事务和维护命令 |
| [src/main/resources/mapper](src/main/resources/mapper/) | MyBatis 业务查询、更新与结构升级 |
| [src/test](src/test/) | PostgreSQL 隔离测试、页面和 Java 规约检查 |
| [UpNote本地笔记本](UpNote本地笔记本/) | Windows 桌面窗口、本地服务、离线笔记和同步 |
| [scripts](scripts/) | 文件索引检查和隔离联调工具，参见[提交前检查](docs/项目解读与二次开发手册.md#提交前检查) |

## Docker

分别构建前后端镜像。下面的示例假设 PostgreSQL 和上传目录已准备好，配置文件位于 `/srv/alexb/config/blog.env`。数据库主机须能从容器内访问。

```sh
docker build --target backend -t alexb-api:2.4.1 .
docker build --target frontend -t alexb-web:2.4.1 .
docker network create alexb
docker run -d --name backend --network alexb -v /srv/alexb/config:/app/config:ro -v /srv/alexb/data:/app/data alexb-api:2.4.1
docker run -d --name frontend --network alexb -p 127.0.0.1:8198:8198 alexb-web:2.4.1
```

新空库在启动常驻容器前先运行 `docker run --rm --network alexb -v /srv/alexb/config:/app/config:ro -v /srv/alexb/data:/app/data alexb-api:2.4.1 --blog.command=init_db`。创建管理员时使用相同挂载，加上 `-it -e BLOG_ADMIN_USERNAME=站长用户名`，并把命令换成 `--blog.command=bootstrap_admin`。

## 配置与公网访问

| 变量 | 作用 |
| --- | --- |
| `BLOG_CONFIG`、`BLOG_DATA` | 指定私有配置文件和持久化数据目录。 |
| `BLOG_HOST`、`BLOG_PORT`、`BLOG_API` | 前端默认监听 `127.0.0.1:8198`，API 默认地址为 `http://127.0.0.1:8199`。 |
| `BLOG_SITE_URL`、`ALLOWED_HOSTS` | 后端的公开根地址和允许访问的主机名。反向代理保留原始 Host。 |
| `BLOG_DB_POOL_SIZE` | HikariCP 每实例连接上限，默认 12。多实例合计需要预留维护连接。 |
| `BLOG_REDIS_URL` | 可选的公开热榜共享缓存。未设置时使用实例本地缓存。 |
| `BLOG_ANALYTICS`、`MONGO_ENABLED` | 访问计数和可选的 MongoDB 统计。默认关系库统计使用 PostgreSQL。 |

Windows 整包执行 `start.cmd` 可启用局域网与 FRP 回环入口。FRP 指向 `127.0.0.1:8197`。公网使用 HTTPS，Java API 端口留在内网。多个实例共享站点时需配置会话保持和共享上传目录。[部署与并发配置](docs/java-deployment.md)

## 旧站升级

1. 暂停写入，备份旧程序、配置、关系数据库、网盘和图片。启用 MongoDB 统计时单独备份统计数据。
2. **SQLite 旧站**先离线转换到独立的 PostgreSQL 库，核对账号、文章、版本、时间、布尔值、文件引用和自增序列。发行包没有自动跨库导入命令。`init_db` 只用于空库。
3. **旧媒体库**在升级前记录 UUID 与图片文件的对应关系。仍需通过原地址访问的图片要转换并保存为 `legacy-article-media/<UUID>.webp`。升级会移除旧媒体表及相关字段。
4. 将新版配置指向 PostgreSQL 副本，依次运行 `java -jar alexb-blog.jar --blog.command=upgrade_db` 和 `java -jar alexb-blog.jar --blog.command=check`。确认成功后再启动匹配的前端。
5. 核对首页、后台登录、文章和旧地址、搜索、网盘及订阅。切换前保留原库和原程序，回滚前先保存切换后的新增内容。

[数据库表用途](docs/database-tables.md) · [完整备份与恢复](docs/account-and-backups.md) · [开发者交接指南](docs/developer-guide.md)
