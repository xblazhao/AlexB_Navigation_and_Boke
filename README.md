# AlexB 导航 · 个人博客与起始页

把浏览器首页设为 AlexB，就能在同一屏搜索网页、打开常用网站、浏览最新文章，或从上次读到的段落继续。默认主题「云起山水」采用水墨山景和宋体排版，电脑和手机共用一套页面。

[日常使用](#日常使用) · [源码部署](#源码部署) · [Docker 部署](#docker-部署) · [配置与公网访问](#配置与公网访问) · [备份与升级](#备份与升级) · [常见问题](#常见问题)

![云起山水主题的空站首页，搜索框和常用网站下方是最新文章与继续阅读](docs/home.png)

## 日常使用

### 读者和访客

| 想做什么 | 怎么操作 |
| --- | --- |
| 搜索内容 | 在首页按 `/` 聚焦搜索框。左侧切换搜索引擎，点「站内搜索」查找博客内容。 |
| 整理常用网站 | 点搜索框下的「自定义」，填写网站名称、完整网址和分组。拖动排序，手机上可点「上移」「下移」。 |
| 跨设备续读 | 点右上角「登录 → 注册账号」。登录后，个人导航、收藏、稍后读、最近阅读和续读位置随账号同步。在 `/reading-list/` 整理阅读记录。 |
| 调整首页 | 右上角滑杆图标打开「工具」，可使用便签、待办、番茄钟，或在「外观」切换布局、壁纸、诗句和时钟。 |
| 发现内容 | 从顶栏打开文章、笔记、知识库和图书馆。在 `/map/` 查看文章引用关系和专栏，订阅可用 `/feed.xml` 或 `/feed.json`。 |
| 摸鱼和看剧 | 在 `/moyu/` 筛选平台热榜，在 `/kanju/` 按日期找片、查看历史和片单。榜单、日历与播放入口受外部来源可用性影响。 |

**访客可以直接使用首页。** 访客修改的导航保存在当前浏览器。首次登录后如要带走这些设置，点「导入访客导航」并核对提示，该操作会替换账号导航。便签、壁纸和搜索偏好保留在本机。更多操作见[导航与阅读功能说明](docs/navigation.md)。

### 作者和站长

1. 访问 `/admin/`，使用初始化时创建的管理员账号登录。普通读者注册后没有后台权限。要让其他作者参与写作，在「用户与角色」创建工作人员并按需授权。
2. 在「站点设置 → 首页工具」调整公共导航、默认搜索和首页模块。工作人员专用入口可单独设置。在「公告与 SEO」配置站点描述、分享图和维护模式。
3. 从「工作台 → 新建文章」填写标题和 Markdown 正文，先预览再发布。**链接别名可以留空**，系统会生成地址。需要引用另一篇文章时，点「插入文章链接」按标题选择。改标题会保留原地址。
4. 在「文章与笔记」管理草稿、发布状态和回收站。误删可从回收站恢复，确认永久删除后只能借助备份恢复。清理图片前，在 `/admin/blog/media/governance/` 检查引用。

## 源码部署

适合从 GitHub 克隆后在本机建一个空站。以下示例使用 **PowerShell、Java 21 兼容构建和 SQLite**。如已有站点，直接看[备份与升级](#备份与升级)。如已拿到包含 `app/`、`config/` 和 `start.cmd` 的 Windows 成品包，按 [Windows 部署手册](docs/windows10-deployment.md) 操作。

### 1. 准备环境

| 工具 | 版本和用途 |
| --- | --- |
| Git | 克隆源码和拉取更新 |
| JDK | 推荐 21 或 25。下方命令显式指定 Java 21 目标，省略该参数时项目默认使用 Java 25 |
| Maven | 3.9.x，用于编译 Spring Boot、运行测试和打包 |
| Node.js | 推荐 22.12+ 或 24 LTS。Vue 3 在服务端渲染页面，**运行 JAR 时也要保留 Node.js** |
| npm | 建议 10 或以上，用锁文件安装前端依赖 |

先在新终端用 `java -version`、`mvn.cmd -version`、`node -v`、`npm.cmd -v` 检查版本。首次构建需要访问 npm 仓库和 Maven Central。构建终端请勿预设指向业务库的环境变量。

### 2. 获取源码并构建

```powershell
git clone https://github.com/xblazhao/AlexB_Navigation_and_Boke.git
Set-Location AlexB_Navigation_and_Boke

npm.cmd --prefix frontend ci
if ($LASTEXITCODE -ne 0) { throw '前端依赖安装失败' }
npm.cmd --prefix frontend run build
if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
mvn.cmd "-Djava.version=21" clean verify
if ($LASTEXITCODE -ne 0) { throw '后端构建或测试失败' }
```

Linux 和 macOS 可分别使用 `cd`、`npm`、`mvn` 执行对应步骤。Vite 先生成浏览器脚本和服务端渲染文件，Maven 再把 `frontend/dist/` 打入 `target/alexb-blog.jar`。修改前端后按同样顺序重新构建。

### 3. 首次建库并创建管理员

在项目根目录执行。全新克隆且未配置 `POSTGRES_HOST` 时，数据位于 `.alexb-runtime/data/`。若使用 PostgreSQL 或自定义数据目录，请先完成[部署配置](#部署配置)，从初始化到正式运行始终使用同一套配置。

```powershell
java --enable-native-access=ALL-UNNAMED -jar target/alexb-blog.jar --blog.command=init_db
if ($LASTEXITCODE -ne 0) { throw '初始化失败，请核对数据库和数据目录' }

$env:BLOG_ADMIN_USERNAME = 'alexb_admin'
if ($env:BLOG_ADMIN_PASSWORD) { throw '请先核对终端中已有的管理员密码变量' }
java --enable-native-access=ALL-UNNAMED -jar target/alexb-blog.jar --blog.command=bootstrap_admin
if ($LASTEXITCODE -ne 0) { throw '管理员创建失败' }
```

可将 `alexb_admin` 换成自己的用户名。Linux 和 macOS 用 `export BLOG_ADMIN_USERNAME=alexb_admin` 设置。请在交互式终端按提示输入两次密码。密码至少 8 位，避免纯数字、常见密码和与用户名相似的密码。没有预设密码。

> `init_db` 只用于空库。再次对同名超级管理员执行 `bootstrap_admin` 会重设其密码。平时启动直接执行下一节。

### 4. 检查并启动

```powershell
java --enable-native-access=ALL-UNNAMED -jar target/alexb-blog.jar --blog.command=check
if ($LASTEXITCODE -ne 0) { throw '数据库或 Vue 渲染检查失败' }
java --enable-native-access=ALL-UNNAMED -jar target/alexb-blog.jar
```

检查通过后应看到数据库类型和文章数量。新站显示 **0 篇文章** 属正常情况。如需导入随源码提供的 Java 知识库，可在停服时运行 `java -jar target/alexb-blog.jar --blog.command=import_knowledge`。

打开[本机首页](http://127.0.0.1:8198/)和[管理后台](http://127.0.0.1:8198/admin/)，发布一篇测试文章，再用访客窗口核对首页和站内搜索。按 `Ctrl+C` 停止服务。下次从同一目录运行最后一条启动命令即可。

## Docker 部署

仓库根目录的 [Dockerfile](Dockerfile) 包含前端构建、Java 21 打包和运行环境。下面用命名卷保存 SQLite、媒体和网盘文件，主机只开放回环地址。每条命令成功后再继续。

```sh
docker build -t alexb-blog:local .
docker volume create alexb-data

# 仅首次使用全新数据卷时运行这两条命令
docker run --rm -v alexb-data:/app/data alexb-blog:local --blog.command=init_db
docker run --rm -it -v alexb-data:/app/data -e BLOG_ADMIN_USERNAME=alexb_admin alexb-blog:local --blog.command=bootstrap_admin

docker run --rm -v alexb-data:/app/data alexb-blog:local --blog.command=check
docker run -d --name alexb-blog --restart unless-stopped -p 127.0.0.1:8198:8198 -v alexb-data:/app/data alexb-blog:local
```

用 `docker logs -f alexb-blog` 查看日志，用 `docker stop alexb-blog` 和 `docker start alexb-blog` 停止及启动。重新创建容器时挂载原数据卷。如使用外部配置，在**每条** `docker run` 命令的镜像名前加上 `-v /绝对路径/blog.env:/app/config/blog.env:ro`。PostgreSQL 主机名需能从容器内访问。

## 配置与公网访问

### 部署配置

程序默认从工作目录读取 `.env.django`，沿用的是旧版文件名，当前后端使用 Spring Boot。可用环境变量 `BLOG_CONFIG` 指向独立的 UTF-8 配置文件。文件每行填写一项 `键=值`，同名进程环境变量优先。Windows 路径建议用正斜杠。

正式部署建议把配置和数据放在源码目录外。在新的 PowerShell 终端中，可先执行下面的命令，再从建库或启动步骤继续。每次重新打开终端都要恢复相同设置，长期运行可把它们写入服务管理器的环境配置。

```powershell
$env:BLOG_CONFIG = 'C:/AlexB/config/blog.env'
$env:BLOG_DATA = 'C:/AlexB/data'
```

- **SQLite** 适合个人使用。保持 `POSTGRES_HOST` 未设置或留空，确认数据目录可写。默认数据库文件为 `blog.sqlite3`。
- **PostgreSQL** 先建专用空库和应用角色，将[配置样例](deploy/windows/blog.env.example)复制到上面的配置路径，填写 `POSTGRES_HOST`、`POSTGRES_PORT`、`POSTGRES_DB`、`POSTGRES_USER`，通过受保护的配置提供 `POSTGRES_PASSWORD`。样例默认启用 PostgreSQL。切换连接参数不会迁移旧库内容。
- **上传文件** 保存在数据目录下的 `media/` 和 `drive/`。使用 PostgreSQL 也要持久化该目录。避免把配置、数据或备份放进 `target/`，Maven 的 `clean` 会清空它。

| 配置项 | 作用 |
| --- | --- |
| `BLOG_NODE` | Node.js 可执行文件的完整路径。后台服务找不到系统 Node 时设置 |
| `BLOG_TIME_ZONE` | 发布和统计时区，默认 `Asia/Shanghai` |
| `BLOG_REGISTRATION` | `open` 默认允许注册，`closed` 关闭注册，`invite` 要求同时提供至少 12 位的 `BLOG_REGISTRATION_INVITE` |
| `BLOG_STAFF_TOTP_SECRETS` | 按用户名配置工作人员的动态验证码密钥，详见[账号手册](docs/account-and-backups.md) |
| `BLOG_ACCOUNT_MAIL_RELAY_URL`、`BLOG_ACCOUNT_MAIL_RELAY_TOKEN`、`BLOG_ACCOUNT_PUBLIC_URL` | 用于邮箱验证与找回密码。新文章邮件还需开启 `BLOG_NEWSLETTER_DELIVERY=1` |
| `BLOG_ANALYTICS` | 设为 `0` 停止新增阅读计数。MongoDB 统计为可选项，可用 `MONGO_ENABLED=0` 关闭 |

请将真实配置、邀请码、口令和密钥保存在部署环境中。仓库仅提供样例，克隆源码不会带走原站账号和文章。

### 选择访问方式

| 场景 | 设置 |
| --- | --- |
| 仅本机 | 直接启动 JAR，默认监听 `127.0.0.1:8198`。端口占用时在启动命令末尾加 `--server.port=8298` |
| Windows 局域网 | 首次初始化并构建后，在源码根目录运行 `.\启动.bat --check`，再运行 `.\启动.bat`。手机连接同一网络后使用启动日志中的局域网地址 |
| 独立域名 | 反向代理将 HTTPS 请求转到 `127.0.0.1:8198`，保留原始 Host。设置进程环境变量 `BLOG_SITE_URL=https://blog.example.com` 和 `ALLOWED_HOSTS=blog.example.com`，替换为自己的域名 |
| Windows + FRP | 用上述批处理开启多入口，另行运行 frpc，转发至 `127.0.0.1:8197`。在后台「网站公网地址」填写实际 HTTPS 根地址，或配置 `DJANGO_TUNNEL_URL`。后台值优先 |

公网地址应包含实际协议和非默认端口，去掉 `/admin/` 等页面路径。FRP 入口支持访客浏览、读者注册登录、个人导航同步和工作人员登录，文章评论区只读。上线前用访客和普通读者分别测试访问，核对分享链接、注册策略和后台权限。

## 备份与升级

后台「备份」位于 `/admin/operations/backup/`，可以导出内容便携包、校验备份或导出公开静态站。便携包含配置、文章原始 Markdown、评论及文件清单。**恢复整站还需要数据库、上传文件和部署配置。**

1. **保留同一时间点的副本。** 停止站点写入，记下当前版本 `git rev-parse HEAD`。SQLite 停服后复制整个数据目录，包含可能存在的 WAL 和 SHM 文件。PostgreSQL 使用 `pg_dump`，另存 `media/`、`drive/`、部署配置和已启用的 MongoDB 数据。
2. **先用副本演练。** 在独立目录和数据库还原备份，确认测试环境没有指向原库。拉取新版本可用 `git pull --ff-only`，随后重新构建。旧版数据库按[初始化和升级说明](docs/java-deployment.md#初始化和升级)执行 `java -jar target/alexb-blog.jar --blog.command=upgrade_db`。已有站点不要执行 `init_db`。
3. **验证后切换。** 运行 `--blog.command=check`，核对文章数，试开旧文章、项目及网盘文件，测试后台登录。通过后再对正式环境执行相同步骤。回滚时一起恢复对应版本的程序、数据库和上传文件。

> 旧库须执行 `upgrade_db` 移除站内媒体表及关联字段；旧 `/media/` 图片链接不再可用，文章正文、项目和网盘保留。此命令不清理磁盘文件，也不会删除旧路线文章。详见[升级说明](docs/java-deployment.md#初始化和升级)。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| 找不到 `start.cmd` | GitHub 仓库提供源码。请先构建并初始化。根目录 `启动.bat` 用于源码构建后的多入口启动，`deploy/windows/start.cmd` 是成品包模板 |
| 提示未找到站点数据库 | 新站先执行 `init_db`。旧站先检查当前工作目录、`BLOG_DATA`、`BLOG_CONFIG` 和数据库连接，尤其是开机自启时的环境变量 |
| Vue 渲染失败或页面缺少资源 | 确认运行账号能执行 `node -v`，必要时设置 `BLOG_NODE`。重新构建前端和 JAR 后执行 `check` |
| 管理员密码没有输入提示 | 在系统交互式终端执行 `bootstrap_admin`，Docker 使用 `-it`。自动化部署时只能通过受保护的进程环境提供 `BLOG_ADMIN_PASSWORD`，用后移除 |
| 域名访问异常或表单提交失败 | 核对允许的主机名、代理转发的 Host、HTTPS 协议和外部端口，确认后台没有保留旧的公网地址 |

## 进一步阅读

- [开发者交接指南](docs/developer-guide.md)按目录和文件说明 Java 服务、Vue 模板、前端交互、静态资源与测试。
- [Java 部署与维护](docs/java-deployment.md)列出维护命令、数据保留策略和旧版迁移规则。
- [账号、审计与恢复](docs/account-and-backups.md)说明权限、邮件网关、通知和完整恢复演练。
- [Windows 部署手册](docs/windows10-deployment.md)包含打包目录、PostgreSQL 建库、局域网和开机运行步骤。
- 历史版本可查阅[迁移前基线](docs/migration-baseline.md)与[迁移验收记录](docs/migration-verification.md)。
