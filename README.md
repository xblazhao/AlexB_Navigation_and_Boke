# AlexB 导航 · 个人博客与起始页

打开浏览器就能搜索网页、访问常用网站、继续读上次没看完的文章。站长可以在同一个后台写 Markdown、整理知识库、展示作品、交换友链。默认主题「云起山水」把水墨山景、宋体和朱砂印章从首页延续到写作工作台。

**[下载 v1.1.0](https://github.com/xblazhao/AlexB_Navigation_and_Boke/releases/tag/v1.1.0)** · [版本说明](RELEASE.md) · [日常使用](#日常使用) · [首次部署](#首次部署) · [Docker](#docker) · [旧站升级](#旧站升级) · [开发指南](docs/developer-guide.md)

> **从 v1.0.0 升级前，请先备份并迁移正文图片。** 本版移除了旧媒体库及关联字段。请先读[旧站升级](#旧站升级)，再运行数据库迁移。

![云起山水主题的写作工作台，左侧为分组导航，右侧是创作入口、发布状态和最近更新](docs/studio.png)

*上图使用独立演示站。新站初始文章数为 0，左侧菜单按账号权限显示。*

## 日常使用

| 场景 | 操作 |
| --- | --- |
| 把首页当浏览器起始页 | 直接访问 `/` 即可使用。按 `/` 聚焦搜索框，点「站内搜索」查博客，按 `Ctrl/Cmd + K` 快速跳转。 |
| 管理常用网站 | 搜索框下点「自定义」，输入名称、网址和分组。拖动排序，触屏可点「上移」「下移」。 |
| 跨设备阅读 | 从右上角注册、登录。在「我的阅读」查看收藏、稍后读和最近阅读，点首页「继续阅读」恢复进度。 |
| 写作与置顶 | 进入 `/admin/`，点「新建文章」或「新建笔记」。链接别名可留空，引用其他文章时用「插入文章链接」。公开且已到发布时间的文章、笔记、知识条目和馆藏文章都可置顶。 |
| 发布项目 | 在「站点管理 → 项目」填写 GitHub 仓库链接和使用链接。两项可分别保存。仓库支持完整网址、克隆地址或 `owner/repo`。 |
| 交换友链 | 在「站点管理 → 友链」录入对方的名称、网址、简介和排序。首页项目下方展示排序靠前的两条有效友链。打开 `/links/` 复制本站名片发给对方。 |
| 管理账号与内容 | 在「账号与运维」分配工作人员权限、查看审计日志和导出备份。读者可在 `/account/center/` 修改资料和管理登录设备。 |
| 浏览其他栏目 | `/map/` 查看引用关系，`/series/` 阅读专栏，`/moyu/` 看热榜，`/kanju/` 找片。订阅地址为 `/feed.xml` 和 `/feed.json`。 |

访客导航保存在本机。登录后，个人导航和阅读进度随账号同步。「导入访客导航」会用本机设置替换账号导航。便签、待办和外观偏好留在当前浏览器。详见[导航与阅读说明](docs/navigation.md)。

<details>
<summary>查看手机后台和文章管理界面</summary>

手机点左上角展开抽屉，电脑点同一按钮可收起侧栏，给编辑器留出更多空间。

<img src="docs/studio-mobile.png" alt="手机后台展开侧栏" width="270">

![电脑端文章列表、排序、批量操作和筛选栏](docs/studio-posts.png)

</details>

## 首次部署

运行需要 **Java 21 或更高版本**和 **Node.js 22.12 或更高版本**。应用通过 Node.js 渲染 Vue 首屏，运行期间也需要可用的 `node` 命令。以下三种方式任选一种，准备好后继续[创建空站](#创建空站)。

| 方式 | 适合场景 | 从哪里开始 |
| --- | --- | --- |
| [单文件 JAR](#单文件-jar) | 快速试用、已有 Java 环境 | 下载 `alexb-blog.jar` |
| [Windows 部署包](#windows-部署包) | 希望使用启动脚本、配置模板和离线手册 | 下载 `AlexB-Navigation-Windows-x64-v1.1.0.zip` |
| [源码构建](#源码构建) | 二次开发或自行打包 | 克隆仓库，安装 Maven 与 npm |

### 单文件 JAR

从 [Release](https://github.com/xblazhao/AlexB_Navigation_and_Boke/releases/tag/v1.1.0) 下载 JAR 和 `SHA256SUMS.txt`，放入新的空目录。在该目录打开 PowerShell，核对校验值并指定 JAR 路径。

```powershell
$jar = '.\alexb-blog.jar'
$hash = (Get-FileHash $jar -Algorithm SHA256).Hash
if ((Get-Content .\SHA256SUMS.txt) -notcontains "$hash  alexb-blog.jar") { throw 'JAR 校验失败' }
```

新目录没有数据库配置且环境中未设置 `POSTGRES_HOST` 时，程序使用 SQLite，默认数据目录为 `.alexb-runtime/data/`。

### Windows 部署包

下载部署包和同版 `SHA256SUMS.txt`。按 [Windows 手册](docs/windows10-deployment.md) 校验后解压到新目录，例如 `C:\AlexBBlog`。GitHub 自动提供的 Source code 压缩包适合自行编译。

部署包的 `config\blog.env` 默认指向本机 PostgreSQL。使用前创建专用空库并配置数据库账号。**想用 SQLite 快速试用**，把文件中的主机行改为 `POSTGRES_HOST=`，并确认终端没有同名环境变量覆盖该项。

```powershell
Set-Location C:\AlexBBlog
$env:BLOG_CONFIG = "$PWD\config\blog.env"
$env:BLOG_DATA = "$PWD\data"
$jar = '.\app\target\alexb-blog.jar'
```

### 源码构建

准备 Git、JDK 21 或 25、Maven 3.9.x、Node.js 22.12+ 和 npm 10+。在没有业务数据库连接变量的新终端中执行。首次构建需要访问 npm 仓库和 Maven Central。

```powershell
git clone --branch v1.1.0 https://github.com/xblazhao/AlexB_Navigation_and_Boke.git
Set-Location AlexB_Navigation_and_Boke
npm.cmd --prefix frontend ci
if ($LASTEXITCODE -ne 0) { throw '安装依赖失败' }
npm.cmd --prefix frontend run build
if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
mvn.cmd "-Djava.version=21" clean verify
if ($LASTEXITCODE -ne 0) { throw '编译或测试失败' }
$jar = '.\target\alexb-blog.jar'
```

Vite 先生成浏览器资源和服务端渲染脚本，Maven 再将它们打入 JAR。省略 `-Djava.version=21` 时，POM 默认使用 Java 25。Linux 和 macOS 使用 `npm`、`mvn` 和对应的 shell 语法。

### 创建空站

在刚才的 PowerShell 窗口执行。每个空库只初始化一次。按提示输入两次密码。再次对已有超级管理员执行 `bootstrap_admin` 会重设密码。

```powershell
if ($env:BLOG_ADMIN_PASSWORD) { throw '请先检查当前终端已有的管理员密码变量' }
java --enable-native-access=ALL-UNNAMED -jar $jar --blog.command=init_db
if ($LASTEXITCODE -ne 0) { throw '初始化失败，请核对目标数据库' }
$env:BLOG_ADMIN_USERNAME = Read-Host '新管理员用户名'
if ([string]::IsNullOrWhiteSpace($env:BLOG_ADMIN_USERNAME)) { throw '用户名不能为空' }
java --enable-native-access=ALL-UNNAMED -jar $jar --blog.command=bootstrap_admin
if ($LASTEXITCODE -ne 0) { throw '创建管理员失败' }
java --enable-native-access=ALL-UNNAMED -jar $jar --blog.command=check
if ($LASTEXITCODE -ne 0) { throw '数据库或 Vue 渲染检查失败' }
java --enable-native-access=ALL-UNNAMED -jar $jar
```

访问[本机首页](http://127.0.0.1:8198/)和[写作后台](http://127.0.0.1:8198/admin/)。新建一篇文章，发布并勾选「置顶」，再用访客窗口打开首页核对。需要内置 Java 知识库时，停服后执行 `java -jar $jar --blog.command=import_knowledge`。

按 `Ctrl+C` 停服。下次启动请从同一目录运行，并恢复上面对应的配置和路径。

- 单文件版运行 `java --enable-native-access=ALL-UNNAMED -jar alexb-blog.jar`。
- Windows 包运行 `.\start.cmd --check` 检查，运行 `.\start.cmd --local` 仅监听本机。
- 源码版运行 `java --enable-native-access=ALL-UNNAMED -jar target/alexb-blog.jar`。Windows 下的 `.\启动.bat` 会启用多入口模式。

## Docker

以下命令在源码根目录运行。镜像内包含 Java 和 Node.js，命名卷中的 SQLite 与上传文件可跨容器保留。

```sh
docker build -t alexb-blog:1.1.0 .
docker volume create alexb-data
# 仅对新空卷执行下面两行
docker run --rm -v alexb-data:/app/data alexb-blog:1.1.0 --blog.command=init_db
docker run --rm -it -v alexb-data:/app/data -e BLOG_ADMIN_USERNAME=alexb_admin alexb-blog:1.1.0 --blog.command=bootstrap_admin

docker run --rm -v alexb-data:/app/data alexb-blog:1.1.0 --blog.command=check
docker run -d --name alexb-blog --restart unless-stopped -p 127.0.0.1:8198:8198 -v alexb-data:/app/data alexb-blog:1.1.0
```

查看日志用 `docker logs -f alexb-blog`。若需配置文件，在每条 `docker run` 的镜像名前加入 `-v /绝对路径/blog.env:/app/config/blog.env:ro`。外部数据库主机名需能从容器内访问。

## 配置与公网访问

| 设置 | 用途 |
| --- | --- |
| `BLOG_CONFIG`、`BLOG_DATA` | 用进程环境变量指定配置文件和持久化目录。默认配置文件为工作目录下的 `.env.django`，按 UTF-8 键值读取。建议使用绝对路径，数据目录放在构建目录外。 |
| `BLOG_NODE` | 服务启动时找不到 Node.js，可指定可执行文件完整路径。 |
| `POSTGRES_HOST`、`POSTGRES_PORT`、`POSTGRES_DB`、`POSTGRES_USER`、`POSTGRES_PASSWORD` | 主机非空时连接 PostgreSQL。切换连接配置不会自动搬迁数据。进程环境优先于[配置文件](deploy/windows/blog.env.example)。 |
| `BLOG_REGISTRATION` | 默认 `open`。可改为 `closed` 或 `invite`。邀请模式还需设置至少 12 位的 `BLOG_REGISTRATION_INVITE`。 |
| `BLOG_SITE_URL`、`ALLOWED_HOSTS` | 独立域名部署时设置公网根地址和允许的主机名。例如 `https://blog.example.com` 和 `blog.example.com`。反向代理保留原始 Host。 |
| `BLOG_ANALYTICS`、`MONGO_ENABLED` | 设为 `0` 可分别停用新增阅读计数和可选的 MongoDB 统计。 |

单入口默认监听 `127.0.0.1:8198`。Windows 部署包运行 `.\start.cmd` 可启用局域网与 FRP 回环入口。FRP 转发到 `127.0.0.1:8197`，公网使用 HTTPS，在后台「网站公网地址」填写实际根地址。此地址用于友链名片和分享。FRP 入口支持读者登录、导航同步和后台管理，评论区只读。

## 旧站升级

**升级会改变数据库结构。请先在独立副本上演练。** 从 v1.0.0 升级需要处理旧媒体库。已经使用过开发版的站点也请核对 `pinned_at` 字段。

1. 停止写入，保存旧程序、部署配置和完整数据目录。SQLite 停服后连同现有 WAL、SHM 一起复制。PostgreSQL 用 `pg_dump` 备份，另存网盘文件和可选 MongoDB 数据。
2. 在旧库仍可查询时，记录 `blog_media` 中 UUID 与图片文件的对应关系。将仍由正文、独立页或站点介绍引用的图片按原 UUID 存为 `<数据目录>/legacy-article-media/<UUID>.webp`，UUID 使用带连字符的形式。源文件需要是真正的 WebP。仅改扩展名无法转换图片。
3. 用新版 JAR，将 `BLOG_CONFIG` 和 `BLOG_DATA` 指向副本，核对数据库连接。执行下面的迁移和检查。已有库请跳过建库和管理员初始化。

```powershell
java --enable-native-access=ALL-UNNAMED -jar $jar --blog.command=upgrade_db
if ($LASTEXITCODE -ne 0) { throw '升级失败，检查日志与备份' }
java --enable-native-access=ALL-UNNAMED -jar $jar --blog.command=check
```

4. 核对账号、文章数量、旧图片、项目链接、网盘和置顶顺序。演练通过后，用停写后的最新备份按相同步骤切换。若需回滚，恢复匹配的程序与数据，先保存切换后产生的新内容。

迁移会移除旧媒体表、旧封面及相关配置，补齐馆藏和置顶字段。旧置顶文章缺少置顶时间时采用最后更新时间。后台「备份」导出的便携包可校验内容和关联关系，整站恢复还需数据库、配置与文件本体。详见[迁移说明](docs/java-deployment.md#初始化和升级)和[备份恢复手册](docs/account-and-backups.md)。

## 排查与开发

- **找不到站点数据库**　检查启动目录、`BLOG_DATA`、`BLOG_CONFIG` 和当前终端的 `POSTGRES_HOST`，确认指向正确的实例。
- **Vue 渲染失败**　用运行服务的账号执行 `node -v`，确认 Node.js 路径可用。源码部署需先构建前端，再打包 JAR。
- **首页置顶栏为空**　核对发布状态、定时发布时间、置顶勾选和首页模块设置。
- **端口被占用**　在 JAR 启动命令末尾加 `--server.port=8298`，再访问对应端口。

[开发者交接指南](docs/developer-guide.md)按目录介绍 Spring Boot、Vue、静态资源和测试。[Windows 部署手册](docs/windows10-deployment.md)收录建库、启动与局域网配置。[账号与备份手册](docs/account-and-backups.md)涵盖工作人员权限、TOTP、邮箱验证和恢复演练。
