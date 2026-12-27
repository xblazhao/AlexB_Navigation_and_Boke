# AlexB 导航开发者交接指南

**版本 1.0.0 · 2026 年 12 月 19 日**　适用于当前 Spring Boot、JDBC、Vue 3 源码。

从首页改动开始，依次读 [CatalogPages.java](../src/main/java/cn/alexb/blog/CatalogPages.java)、[blog-home.html](../src/main/resources/vue/blog-home.html)、[portal.ts](../frontend/src/portal.ts) 和 [yunqi-home.css](../src/main/resources/static/blog/yunqi-home.css)。遇到页面缺少数据，回到 [Pages.java](../src/main/java/cn/alexb/blog/Pages.java) 核对发给 Vue 的页面模型和模板。

文件表中的名称可点击。开发环境、依赖缓存、构建输出和个人数据按用途单列，数量随机器和构建变化。

## 1. 先运行一份独立副本

源码默认按 **Java 25** 编译。JDK、Maven、Node.js、npm 分别负责 Java 编译及运行、依赖与打包、页面渲染、前端依赖安装。打包后的应用仍会启动 Node.js。建议使用 Maven 3.9.x、Node.js 22.12 以上及 npm 10 以上。

在源码根目录打开 PowerShell，使用没有指向业务数据库的环境变量的终端。已有匹配的前端依赖时，可跳过安装步骤。下方示例在系统临时目录新建一份 SQLite 库，不使用原站数据目录。

```powershell
npm.cmd --prefix frontend ci
if ($LASTEXITCODE -ne 0) { throw '依赖安装失败' }
npm.cmd --prefix frontend run build
if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
mvn.cmd clean verify
if ($LASTEXITCODE -ne 0) { throw '构建未通过' }

$work = Join-Path ([IO.Path]::GetTempPath()) ('alexb-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$cfg = Join-Path $work 'dev.properties'
Set-Content -LiteralPath $cfg -Value 'MONGO_ENABLED=0' -Encoding ascii
$opts = @("--blog.config=$cfg", "--blog.data=$work", '--POSTGRES_HOST=', '--MONGO_ENABLED=0')
java --enable-native-access=ALL-UNNAMED -jar target/alexb-blog.jar @opts --blog.command=init_db
if ($LASTEXITCODE -ne 0) { throw '没有完成临时库初始化' }
java --enable-native-access=ALL-UNNAMED -jar target/alexb-blog.jar @opts --blog.command=check
if ($LASTEXITCODE -ne 0) { throw '数据库或 Vue 渲染检查失败' }
java --enable-native-access=ALL-UNNAMED -jar target/alexb-blog.jar @opts --server.address=127.0.0.1 --server.port=18268 --blog.multiple-listeners=false
```

访问 [临时首页](http://127.0.0.1:18268/) 和 [后台登录](http://127.0.0.1:18268/admin/)，按 Ctrl+C 停止。临时空站默认没有文章或管理员。要在这个独立库导入内置教程，停服务后复用同一 PowerShell 窗口中的 `$opts` 并执行 `java -jar target/alexb-blog.jar @opts --blog.command=import_knowledge`。不要把初始化命令用于原站。

**版本选择**　普通构建读取 pom.xml 的 Java 25 目标。打包给 Java 21 环境时运行 `mvn.cmd "-Djava.version=21" clean verify`，Dockerfile 也采用该兼容目标。两种构建会覆盖同一路径的 JAR，交付前核对构建日志中的 release 值。

## 2. 请求如何变成页面

1. `BlogApplication` 决定启动服务还是执行维护命令。`BlogSettings` 读取环境、配置文件和目录。`Database` 决定连接 PostgreSQL 还是 SQLite。
2. `SessionGate` 先确定当前入口与账号上下文，再由 Spring MVC 选择控制器。控制器只把本次访问可见的字段交给模板。
3. `Pages.page` 选择公共或后台外壳，准备当前页、公共组件、元信息和所需资源。`VueRenderer` 将模型与模板通过逐行 JSON 交给 Node。
4. `server.ts` 与 `vue-model.ts` 生成首屏。浏览器收到 HTML 后，`browser.ts` 读取同一批数据并接管已有 DOM，这一步称为水合。只改一端的字段名会让首屏与交互结果不一致。
5. `frontend/src/interactions/` 中的独立入口负责后续操作。修改模板的 id、class 或 data-* 标记后，同时检查脚本选择器和 CSS。

### 常见修改从哪里入手

| 操作或现象 | 先看 Java | 模板、脚本与验证重点 |
| --- | --- | --- |
| 首页搜索、导航和布局 | CatalogPages.home、HomeTools、HomeToolsPages | blog-home.html、portal.ts、shortcuts.ts。分别验证首次访问、已有浏览器偏好和后台覆盖。 |
| 新增菜单，修改品牌或标题 | BlogContent.site、Pages、StudioModels | blog-base.html、vue-model.ts、yunqi.css。菜单内容由站点记录提供，新库默认菜单在 DatabaseSetup。 |
| 搜索或知识库缺少条目 | CatalogPages.search、score、knowledge | blog-list.html、blog-search_result.html、blog-knowledge.html。核对发布时间、分类和历史别名。 |
| 阅读、目录、代码复制 | ReaderPages.article、Markdown.render | blog-post.html、reading.ts、site.js、yunqi-reader.css。检查目录锚点和窄屏阅读设置。 |
| 收藏与续读进度 | ReaderSync、Pages | progress.ts、reading-list.js、blog-reading_list.html。测试访客和已登录账号分别保存及跨设备同步。 |
| 写作、预检和版本 | EditorialPages、PostEditing | admin-form.html、editor.js、editorial.js。验证草稿预览、版本比较、恢复和导出。 |
| 新增后台模型 | Studio.MODELS、StudioLists、StudioModels | 同步处理列表、字段、权限和删除关系。通用模板是 admin-list.html 和 admin-form.html。 |
| 分享与图片访问 | AssetStore、ReaderPages、PublicAddress | drive-share.ts。检查媒体和网盘分开存储，分享时间与公开根地址正确。 |
| 替换水墨图或主题 | Pages、CatalogPages.home | native.json、portal.ts 和 yunqi*.css。三种尺寸的画幅保持一致，核对浅色、深色和移动端。 |

### 读写数据前先定位存储

- `blog.config` 指定配置文件，默认值为根目录的 `.env.django`。Spring 环境优先于本地配置文件。`blog.data` 可覆盖 `ALEXB_DATA_DIR`，源码站点默认使用 `.alexb-runtime/data`。
- `POSTGRES_HOST` 非空时使用 PostgreSQL，留空使用数据目录中的 `blog.sqlite3`。数据库连接信息以部署环境为准。磁盘上存在 SQLite 文件不代表当前实例正在使用它。
- 新站使用 `init_db`，旧站升级前阅读[升级说明](java-deployment.md#初始化和升级)。`upgrade_db` 迁移馆藏字段并退役旧媒体结构，旧版内置学习路线由 `retire_learning_route` 单独清理。首页配置、公开网址和阅读进度由 HomeTools、PublicAddress、ReaderSync 分别维护。首次运行前先核对连接目标，不能把 `check` 当成完全无写入的离线扫描。
- 正文使用 `blog_post`，历史链接使用 `blog_postslug`，版本使用 `blog_version`。书目与文章分表保存。编辑别名后验证旧链接跳转、图谱和文章互链。新文章别名留空时按标题生成，同名时追加随机后缀。编辑时留空沿用原地址。
- `backup_assets` 只归档可选 MongoDB 访问统计。迁移还要独立备份关系数据库和网盘目录，参见 [部署手册](java-deployment.md)。
- 首页账号复用 `auth_user`，注册仅写入普通用户。`blog_user_navigation` 按账号保存新增项、隐藏网址和顺序。该表由 HomeAccounts 启动时补齐，备份站点时与关系库一起保存。
- 访客收藏、阅读历史和界面偏好依赖浏览器本地存储。已登录读者和工作人员可同步收藏、稍后读和阅读进度。便签、待办和浏览器偏好不要当作服务端数据库的一部分。

### 首页账号与摸鱼区接口

首页 `/` 的 `navigationAccount` 仅在当前账号登录且未预览访客视图时提供。首页导航和摸鱼页均支持匿名访问。

| 请求 | 页面或参数 | 返回与注意事项 |
| --- | --- | --- |
| POST /account/register/ | username、password、confirmation | 成功 204 并登录。普通账号不会拥有工作人员入口。 |
| POST /account/login/、/account/logout/ | 登录提交用户名和密码，退出无需业务参数 | 成功 204 后重新读取首页。登录失败 401，短时操作过多返回 429。 |
| GET /account/navigation/ | 当前会话，无用户参数 | 返回 owner、name、revision 和 preferences。标识与版本均为字符串。 |
| POST /account/navigation/ | owner、revision、preferences。最后一项是 JSON 字符串 | 支持 extra、hidden、order。成功返回新 revision。未登录 401，版本冲突 409。 |
| GET /moyu/ | 公开页面 | 首屏包含平台名称、分类和原榜入口。打开首页不请求上游热榜。 |
| GET /moyu/boards/{id}/ | 已登记的平台标识 | 返回 items、updatedAt 和 stale。正常缓存 5 分钟，失败后 60 秒重试。旧榜保留至多 24 小时，未登记 404，无可用数据 503。 |

账号接口通过同站表单提交，使用现有 CSRF 校验。登录后其他设备可在重新打开或切回首页时获取个人导航。访客导航继续保存在本机，主动导入后才写入账号。

增加热榜来源时，在 TrendBoards 更新平台清单、提取逻辑和目标域名，给 TrendBoardsTest 添加一份离线样例，同时检查 moyu.ts 的名称、图标与分类显示。上游请求只由服务端按固定配置发出。

## 3. 目录索引

表中的目录都从项目根目录算起。应用资源、测试资源与可重建目录分别管理。

| 目录 | 职责 |
| --- | --- |
| `./` | 项目根目录。先读 README，按需要进入 Java、页面模板、交互脚本或部署目录。 |
| `deploy/` | 部署所需的启动器和示例配置，区别于源码根目录下的本机启动文件。 |
| `deploy/windows/` | 制作 Windows 发行包使用的启动模板。 |
| `docs/` | 面向开发、使用、迁移和部署的说明。 |
| `frontend/` | 前端工具链。组件模板在 Java 资源目录，脚本和交互逻辑在这里。 |
| `frontend/src/` | 浏览器和服务端渲染共用的 Vue 逻辑。 |
| `frontend/src/interactions/` | 页面级脚本。部分由 Vite 单独输出，部分通过 vue-model 或 portal 引用。 |
| `src/` | Maven 默认源码根，生产代码与测试用例独立打包。 |
| `src/main/` | 生产应用，Java 源码与资源经 Maven 一起进入应用包。 |
| `src/main/java/` | Java 编译根。Spring Boot 从应用启动类所在的包扫描组件。 |
| `src/main/java/cn/` | Java 包名的顶层命名空间。 |
| `src/main/java/cn/alexb/` | AlexB 应用的命名空间。 |
| `src/test/` | 测试代码与临时数据库结构，仅在构建验证阶段使用。 |
| `src/test/java/` | JUnit 测试编译根。 |
| `src/test/java/cn/` | 测试包的顶层命名空间。 |
| `src/test/java/cn/alexb/` | 与生产侧相同的项目命名空间。 |
| `src/main/java/cn/alexb/blog/` | Java 后端主包。下表按职责而非字母顺序列出。 |
| `src/test/java/cn/alexb/blog/` | 与生产代码同包，允许直接验证包内服务。 |
| `src/test/resources/` | 仅测试类路径加载的夹具。 |
| `src/main/resources/` | 应用运行时资源。Maven 会将此目录内的文件按相对路径复制到类路径。 |
| `src/main/resources/database/` | 只在显式初始化空库时执行的数据库脚本，改表时要另处理已有站点的升级。 |
| `src/main/resources/reference-catalog/` | import_knowledge 的输入。一级标题是分类，二级标题提供稳定别名和标题，其后依次为摘要及正文。 |
| `src/main/resources/vue/` | Vue 模板由 Pages 从资源目录加载。页面名称对应文件名，浏览器和 Node.js 使用同一套模板。 |
| `src/main/resources/static/` | 由 WebConfiguration 挂载到 /static/ 的公开文件。此处只放可公开分发的资源。 |
| `src/main/resources/static/blog/` | 业务样式和固定素材。资源按 Pages 指定的次序加载，后面的主题规则可覆盖基础样式。 |
| `src/main/resources/static/blog/yunqi/` | 云起主题使用的本地图片、字形和字体许可。 |
| `src/main/resources/static/blog/scenes/` | 外观面板可选的摄影背景。署名、原图地址与位置来自 native.json 中的 data-scene-catalog。 |
| `src/main/resources/static/vendor/` | 运行时直接提供给浏览器的第三方资源，和 npm 安装的构建依赖分开。 |
| `src/main/resources/static/vendor/vue/` | 浏览器加载的 Vue 全局构建。 |
| `src/main/resources/static/admin/` | 保留后台仍调用的 Django 风格控件、图标与基础主题。业务覆盖优先放在 static/blog。 |
| `src/main/resources/static/admin/css/` | 旧版管理控件资源。当前表单只加载 widgets.css 供日期和双栏选择使用，其余管理样式由 studio.css 及对应页面样式提供。 |
| `src/main/resources/static/admin/js/` | 写作后台仍依赖的脚本，Pages 按页面单独加载。 |
| `src/main/resources/static/admin/js/admin/` | 日期输入和关联对象弹窗。 |
| `src/main/resources/static/admin/js/vendor/` | 后台第三方脚本与授权文件。 |
| `src/main/resources/static/admin/js/vendor/jquery/` | 关联对象控件的运行依赖。 |
| `src/main/resources/static/admin/img/` | 后台 CSS、列表及模板引用的图标文件。 |

## 4. 根目录、部署和文档

### 根目录

| 文件 | 用途与修改提示 |
| --- | --- |
| [README.md](../README.md) | 项目入口、构建命令和部署文档链接。首次接手先确认所用 JDK 和 Node.js 版本。 |
| [RELEASE.md](../RELEASE.md) | 本版变化、附件说明及旧站升级注意事项。 |
| [pom.xml](../pom.xml) | 定义 Spring Boot 依赖、Java 目标版本与资源合并规则。修改前端输出路径时同步修改 resources。 |
| [Dockerfile](../Dockerfile) | 分三阶段打包。先构建前端，再用 Maven 生成兼容 Java 21 的 JAR，最后将 JAR 与 Node.js 放进运行镜像。 |
| [.dockerignore](../.dockerignore) | Docker 构建上下文使用白名单，排除数据库、IDE、依赖目录和本机配置。新增构建输入时记得放行。 |
| [.gitattributes](../.gitattributes) | 指定批处理文件检出时使用 CRLF，Shell 脚本使用 LF，二进制资源按原样保存。 |
| [.gitignore](../.gitignore) | 排除 target、本地依赖缓存、站点数据和环境文件。已有 Git 索引的文件不会因新增规则自动取消跟踪。 |
| [启动.bat](../%E5%90%AF%E5%8A%A8.bat) | 桌面入口，设置 UTF-8 代码页并在项目目录调用 Java 启动脚本，转发启动参数和退出码。 |
| [启动-Java.bat](../%E5%90%AF%E5%8A%A8-Java.bat) | 检查 Java 与 JAR，读取有效的本地 Node 路径，支持 --check 诊断和桌面多入口启动。 |

### Windows 发布模板

`deploy/windows/`  制作 Windows 发行包使用的启动模板。

| 文件 | 用途与修改提示 |
| --- | --- |
| [start.cmd](../deploy/windows/start.cmd) | 部署目录入口。定位 app/target 下的 JAR、config/blog.env 与 data，提供 --check 和 --local 两种常用选项。 |
| [blog.env.example](../deploy/windows/blog.env.example) | 部署环境样例。发布时复制为 config/blog.env，并在目标机器填写实际值。不得将真实口令写回样例。 |

### 维护与部署资料

`docs/`  面向开发、使用、迁移和部署的说明。

| 文件 | 用途与修改提示 |
| --- | --- |
| [developer-guide.md](../docs/developer-guide.md) | 本指南。添加、改名或移除源码、资源和脚本时同步更新下方文件表。 |
| [home.png](home.png) | 早期版本的空站首页截图。 |
| [studio.png](studio.png)、[studio-posts.png](studio-posts.png)、[studio-mobile.png](studio-mobile.png) | README 的演示站截图，分别展示工作台、文章列表和手机侧栏。 |
| [account-and-backups.md](../docs/account-and-backups.md) | 注册模式、邮箱网关、TOTP、定期备份及独立环境恢复演练。 |
| [java-deployment.md](../docs/java-deployment.md) | 服务端构建、配置优先级、Docker 运行、维护命令与数据恢复说明。 |
| [windows10-deployment.md](../docs/windows10-deployment.md) | Windows 空站从程序包校验、安装、数据库配置到上线的操作手册。新库与已有库步骤不同。 |
| [navigation.md](../docs/navigation.md) | 首页布局、常用站点、搜索、工具和阅读进度的用户操作说明。 |
| [migration-baseline.md](../docs/migration-baseline.md) | 旧站迁移前的功能与运行基线。核对历史行为时使用，环境细节以当前实际配置为准。 |
| [migration-verification.md](../docs/migration-verification.md) | 迁移阶段的验收记录与差异。排查旧路径、旧数据库兼容问题时查阅。 |

## 5. Java 源码和测试

### 应用和后台

`src/main/java/cn/alexb/blog/`  Java 后端主包。下表按职责而非字母顺序列出。

| 文件 | 用途与修改提示 |
| --- | --- |
| [BlogApplication.java](../src/main/java/cn/alexb/blog/BlogApplication.java) | 解析启动参数。维护命令使用非 Web 模式，正常启动则按设置增加 Tomcat 监听入口。 |
| [BlogSettings.java](../src/main/java/cn/alexb/blog/BlogSettings.java) | 汇总 Spring 环境和旧版配置文件，定位数据目录、时区、局域网网卡与站点来源。Lan 记录封装网段。 |
| [WebConfiguration.java](../src/main/java/cn/alexb/blog/WebConfiguration.java) | 映射 /static/** 到类路径静态资源。同文件中的 BlogErrors 接收 /error，并为 404 复用站点布局。 |
| [SessionGate.java](../src/main/java/cn/alexb/blog/SessionGate.java) | 请求进入控制器前处理账号、访问入口和表单提交检查。内部 Account 提供当前请求可用的权限视图。 |
| [Database.java](../src/main/java/cn/alexb/blog/Database.java) | 封装 JDBC 连接、事务复用、参数绑定、结果集转换和 JSON 编解码。Work 和 Task 是回调契约。 |
| [DatabaseSetup.java](../src/main/java/cn/alexb/blog/DatabaseSetup.java) | 区分新库建表与旧库馆藏升级，维护内容类型和权限。初始化脚本从 resources/database 读取。 |
| [Maintenance.java](../src/main/java/cn/alexb/blog/Maintenance.java) | ApplicationRunner 处理 check、建库、升级、管理员引导、知识导入、清理过期记录和资产归档等命令。 |
| [PublicAddress.java](../src/main/java/cn/alexb/blog/PublicAddress.java) | 保存并解析用于站外分享、订阅和规范链接的站点根地址。与本地监听、后台登录来源分开管理。 |
| [Pages.java](../src/main/java/cn/alexb/blog/Pages.java) | 组装每个请求的页面模型和模板，调用 VueRenderer，再拼接元信息、JS、CSS 和缓存头。新增页面资源时先查这里。 |
| [VueRenderer.java](../src/main/java/cn/alexb/blog/VueRenderer.java) | 负责创建、重置和关闭 Node 进程。页面与公式共用串行管道，超时后重建进程。 |
| [Markdown.java](../src/main/java/cn/alexb/blog/Markdown.java) | 解析 Markdown，生成正文、锚点目录、代码与数学公式，并提供链接提取和阅读时长估算。 |
| [BlogContent.java](../src/main/java/cn/alexb/blog/BlogContent.java) | 批量加载文章和关联的分类、标签、媒体、书目，生成模板可直接读取的显示字段。公开查询与后台按主键读取有不同可见范围。 |
| [CatalogPages.java](../src/main/java/cn/alexb/blog/CatalogPages.java) | 处理首页、列表、搜索、知识库、图书馆、归档及独立页。负责分页、关键词评分与结果片段。 |
| [ReaderPages.java](../src/main/java/cn/alexb/blog/ReaderPages.java) | 处理文章正文、旧别名跳转、评论、媒体、网盘分享、RSS、JSON Feed、robots 和站点地图。后台预览也复用正文组装逻辑。 |
| [HomeTools.java](../src/main/java/cn/alexb/blog/HomeTools.java) | 定义搜索引擎、显示模式、链接、模块和专栏配置。读写新旧首页设置表，给新站提供默认布局。 |
| [HomeAccounts.java](../src/main/java/cn/alexb/blog/HomeAccounts.java) | 首页注册、登录、退出与个人导航接口。新账号是普通用户。导航以当前会话确定所属账号，版本不一致时拒绝覆盖。 |
| [TrendBoards.java](../src/main/java/cn/alexb/blog/TrendBoards.java) | 提供摸鱼页与各平台热榜，按平台合并并发请求。维护固定来源、更新间隔、字段映射、可跳转域名和失效缓存。 |
| [WatchCatalog.java](../src/main/java/cn/alexb/blog/WatchCatalog.java) | 调用看剧AI 的公开日历，校验作品地址并按周缓存。提供固定 GitHub 版本的开放短片、播放地址和署名。 |
| [AccountAvatar.java](../src/main/java/cn/alexb/blog/AccountAvatar.java) | 核对头像大小、尺寸和格式，重编码上传图像。 |
| [AccountCenter.java](../src/main/java/cn/alexb/blog/AccountCenter.java) | 展示资料、头像、已验证邮箱、登录设备、改密和注销功能。 |
| [AccountDevices.java](../src/main/java/cn/alexb/blog/AccountDevices.java) | 查询和撤销登录设备，会话与登录时的凭据版本绑定。 |
| [AccountMail.java](../src/main/java/cn/alexb/blog/AccountMail.java) | 一次性令牌、已验证邮箱和邮件网关调用。 |
| [ReaderSubscriptions.java](../src/main/java/cn/alexb/blog/ReaderSubscriptions.java) | 查询当前用户仍可公开访问的评论回复和新文章，保存账号订阅及处理邮箱退订。 |
| [NewsletterDelivery.java](../src/main/java/cn/alexb/blog/NewsletterDelivery.java) | 显式启用后为经验证且已订阅的邮箱发布文章更新，负责持久化队列、收件核对及投递重试。 |
| [AccountRecovery.java](../src/main/java/cn/alexb/blog/AccountRecovery.java) | 邮箱验证、发送找回邮件及重置凭据。 |
| [AdminRoles.java](../src/main/java/cn/alexb/blog/AdminRoles.java) | 管理账号与角色的权限边界、角色模板和兼容初始化。 |
| [ArticleShare.java](../src/main/java/cn/alexb/blog/ArticleShare.java) | 为公开文章生成可用于分享的站内水墨图，私密预览不提供分享图片。 |
| [AuditTrail.java](../src/main/java/cn/alexb/blog/AuditTrail.java) | 将受控数据库变更及审计事件放在同一个事务中。 |
| [CommentThreads.java](../src/main/java/cn/alexb/blog/CommentThreads.java) | 关联登录读者与新评论，保护评论的归属和回复结构。 |
| [ContentExports.java](../src/main/java/cn/alexb/blog/ContentExports.java) | 编码可下载的文章文件，复用文章元数据并校验文件格式。 |
| [ContentImports.java](../src/main/java/cn/alexb/blog/ContentImports.java) | 把 HTML、DOCX 和单篇 Notion ZIP 的正文转换为草稿文本与元数据。 |
| [LifecycleCleanup.java](../src/main/java/cn/alexb/blog/LifecycleCleanup.java) | 清理过期速率、令牌和设备，可配置回收站、审计记录的保留期限。 |
| [LoginGuard.java](../src/main/java/cn/alexb/blog/LoginGuard.java) | 为首页与后台登录统一实现限速、锁定、注册策略和 TOTP。 |
| [MediaGovernance.java](../src/main/java/cn/alexb/blog/MediaGovernance.java) | 计算媒体引用、确认清理并汇总磁盘占用。 |
| [MediaPages.java](../src/main/java/cn/alexb/blog/MediaPages.java) | 提供媒体治理列表、替换、替代文本编辑与清理确认页。 |
| [Operations.java](../src/main/java/cn/alexb/blog/Operations.java) | 维护站长专用的审计列表、内容备份下载与恢复演练入口。 |
| [OfflinePages.java](../src/main/java/cn/alexb/blog/OfflinePages.java) | 提供离线书架、Service Worker 和对访客公开的正文快照。 |
| [PostDrafts.java](../src/main/java/cn/alexb/blog/PostDrafts.java) | 保存文章编辑工作副本，用版本校验拒绝过期写入。 |
| [SharedPostPreview.java](../src/main/java/cn/alexb/blog/SharedPostPreview.java) | 生成并验证会过期或可撤销的文章预览链接。 |
| [SiteBackup.java](../src/main/java/cn/alexb/blog/SiteBackup.java) | 从数据库快照导出内容 ZIP，验证归档文件、校验值和内容引用。 |
| [SitePresentation.java](../src/main/java/cn/alexb/blog/SitePresentation.java) | 维护公告、公共 SEO 标题与默认描述以及维护模式设置。 |
| [StaticSiteExport.java](../src/main/java/cn/alexb/blog/StaticSiteExport.java) | 导出可单独打开的公开文章、独立页、项目目录和引用的公开图片。 |
| [HomeToolsPages.java](../src/main/java/cn/alexb/blog/HomeToolsPages.java) | 将网页搜索转为选定引擎的跳转，处理首页工具的设置表单和配图上传。 |
| [ReadingMap.java](../src/main/java/cn/alexb/blog/ReadingMap.java) | 从公开文章及历史别名构建引用关系，生成图谱、专栏、文章反向引用和随机阅读入口。 |
| [ReaderSync.java](../src/main/java/cn/alexb/blog/ReaderSync.java) | 按账号和条目键保存阅读及学习快照，以变更时间处理多设备合并。与 progress.ts 同步约定字段。 |
| [Analytics.java](../src/main/java/cn/alexb/blog/Analytics.java) | 累计每日阅读量，生成工作台趋势和热门文章。根据配置使用关系库或 MongoDB。 |
| [Studio.java](../src/main/java/cn/alexb/blog/Studio.java) | 后台登录、退出、工作台、密码修改及通用表单定义。Model 注册表是列表与编辑页共用的入口清单。 |
| [StudioDisplay.java](../src/main/java/cn/alexb/blog/StudioDisplay.java) | 集中格式化分享地址、日期与文件大小，编辑表单和列表分别调用。 |
| [StudioLists.java](../src/main/java/cn/alexb/blog/StudioLists.java) | 处理模型列表的检索、筛选、日期层级、列展示、批量动作和下载链接。 |
| [StudioModels.java](../src/main/java/cn/alexb/blog/StudioModels.java) | 通用模型的表单定义、校验、关系更新、历史记录和删除确认，另处理网盘下载、公开网址设置等管理操作。 |
| [EditorialPages.java](../src/main/java/cn/alexb/blog/EditorialPages.java) | 文章新增、编辑、私密预览、Markdown 导入导出、版本浏览和检查接口。表单写入与版本逻辑委托 PostEditing。 |
| [PostEditing.java](../src/main/java/cn/alexb/blog/PostEditing.java) | 将表单转为文章记录。新文章可自动生成地址，正文、别名和标签在事务中写入，支持去重快照、版本比较与恢复。 |
| [PostDeletion.java](../src/main/java/cn/alexb/blog/PostDeletion.java) | 对照确认清单永久删除文章和专属关联，在同一事务中更新数据库和受影响的专栏。 |
| [Projects.java](../src/main/java/cn/alexb/blog/Projects.java) | 从公开 GitHub 仓库同步项目字段，并按模型处理删除时的关系清理。与 AssetStore 配合删除关联的磁盘文件。 |
| [AssetStore.java](../src/main/java/cn/alexb/blog/AssetStore.java) | 校验上传图片并转码为 WebP，保存网盘文件和元数据。磁盘写入与数据库登记失败时要处理残留文件。 |
| [AssetArchive.java](../src/main/java/cn/alexb/blog/AssetArchive.java) | 备份与恢复媒体文件以及可选的 MongoDB 日访问量。恢复前对照已恢复数据库的媒体清单，网盘与关系库需另行备份。 |

### 自动化测试

`src/test/java/cn/alexb/blog/`  与生产代码同包，允许直接验证包内服务。

| 文件 | 用途与修改提示 |
| --- | --- |
| [AdminEntryTest.java](../src/test/java/cn/alexb/blog/AdminEntryTest.java) | 用模拟请求验证不同入口的访问和跳转约定，覆盖公开网址与本机表单来源。 |
| [LegacyDatabaseTest.java](../src/test/java/cn/alexb/blog/LegacyDatabaseTest.java) | 在临时 SQLite 旧库和随机端口上启动真实站点，验证前台、发布、登录、分享、评论及阅读进度等行为。 |
| [TrendBoardsTest.java](../src/test/java/cn/alexb/blog/TrendBoardsTest.java) | 用离线数据和可控时钟测试热榜解析、重复请求、来源失败与缓存过期，不依赖网络。 |
| [WatchCatalogTest.java](../src/test/java/cn/alexb/blog/WatchCatalogTest.java) | 覆盖日历解析、GitHub 播放出处、缓存共享和跨周失效。 |
| [AccountCenterTest.java](../src/test/java/cn/alexb/blog/AccountCenterTest.java) | 用临时库和模拟邮件网关验证账号及评论管理流程。 |
| [ContentImportsTest.java](../src/test/java/cn/alexb/blog/ContentImportsTest.java) | 检验常用迁移格式、压缩包解压限制与文档解析边界。 |
| [ContentExportsTest.java](../src/test/java/cn/alexb/blog/ContentExportsTest.java) | 校验下载格式、正文和导入时可恢复的元数据。 |
| [LifecycleCleanupTest.java](../src/test/java/cn/alexb/blog/LifecycleCleanupTest.java) | 验证过期记录清理、回收站保留期和默认保护。 |
| [SeriesProfileTest.java](../src/test/java/cn/alexb/blog/SeriesProfileTest.java) | 验证旧专栏兼容、永久地址、重复校验和公开封面限制。 |
| [MediaGovernanceTest.java](../src/test/java/cn/alexb/blog/MediaGovernanceTest.java) | 验证引用保护、替换、孤立媒体清理及占用统计。 |
| [SourceConventionsTest.java](../src/test/java/cn/alexb/blog/SourceConventionsTest.java) | 用 JDK 编译器语法树检查具名类型、枚举值、字段、方法、参数和异常的文档。错误报告包含文件和行号。 |

### 测试数据结构

`src/test/resources/`  仅测试类路径加载的夹具。

| 文件 | 用途与修改提示 |
| --- | --- |
| [legacy-schema.sql](../src/test/resources/legacy-schema.sql) | 历史站点的建表结构，供 LegacyDatabaseTest 在临时库准备样例。它与新库结构的差异是测试条件，不能用来初始化正式库。 |

### 新增 Java 代码的检查要求

按《Java开发手册》v1.5.0 华山版正文第 21 至 22 页的注释规约，具名类型、类字段、方法、构造器及枚举值使用 Javadoc。方法说明应写明业务结果和边界条件，参数、返回值及声明的异常按签名记录。record 组件用所属类型的 `@param` 描述。方法内部只解释必要的原因、事务边界和回退条件，单行注释放在语句上方。

`SourceConventionsTest` 在构建时检查注释结构。单独运行可执行 `mvn.cmd "-Dtest=SourceConventionsTest" test`。语义是否准确仍需通过代码评审确认，尤其是无数据时的行为、权限范围和事务时点。

**历史署名**　HomeTools、ReaderSync 和 ReadingMap 的原始文件未署名，按项目所有者指定补记为 AlexB。其他原有署名保持不变。原文件已有明确日期时优先保留，其余旧类型以当前工作区的文件创建日补录，嵌套类型沿用外层文件日期。此日期不等同于可核验的首次提交日期。

## 6. 前端源码

### 工具链与入口

`frontend/`  前端工具链。组件模板在 Java 资源目录，脚本和交互逻辑在这里。

| 文件 | 用途与修改提示 |
| --- | --- |
| [package.json](../frontend/package.json) | 定义依赖及 build 命令，先执行 TypeScript 检查，随后分别构建浏览器和 Node 两个目标。 |
| [package-lock.json](../frontend/package-lock.json) | npm 锁文件，固定传递依赖与校验信息。通过 npm 更新，与 package.json 一并维护。 |
| [tsconfig.json](../frontend/tsconfig.json) | TypeScript 编译范围、目标与类型检查规则。JS 交互脚本也通过 Vite 参与打包。 |
| [vite.config.ts](../frontend/vite.config.ts) | 定义浏览器多入口、输出文件名与 server 模式。资源名需同时匹配 Pages 及 VueRenderer。 |

### 共用逻辑

`frontend/src/`  浏览器和服务端渲染共用的 Vue 逻辑。

| 文件 | 用途与修改提示 |
| --- | --- |
| [browser.ts](../frontend/src/browser.ts) | 读取 view-data、view-templates 和 native-templates。先合并阅读进度，再让 Vue 接管首屏，最后恢复原生 template 节点。 |
| [server.ts](../frontend/src/server.ts) | 读取标准输入中的逐行 JSON，调用 Vue 服务端渲染或 KaTeX，逐行返回结果。调试信息只能写标准错误。 |
| [vue-model.ts](../frontend/src/vue-model.ts) | 注册布局、活动页面和子组件，提供兼容模板的日期、链接与字段函数。新增页面交互在这里绑定 setup 状态。 |
| [home-model.ts](../frontend/src/home-model.ts) | 首页和后台共用的导航结构、模块名称、排序和导出。 |
| [icons.ts](../frontend/src/icons.ts) | 为首页、其他栏目和写作后台注册相同的线性图标。 |
| [portal.ts](../frontend/src/portal.ts) | 首页的布局、场景解码、时钟、搜索、快捷键和工具对话框。通过首页数据模型读取各模块名称。 |
| [portal-tools.ts](../frontend/src/portal-tools.ts) | 便签、任务、番茄钟和文本转换工具。依赖浏览器存储与计时器，放在客户端执行。 |
| [account.ts](../frontend/src/account.ts) | 处理注册、登录和退出表单，封装个人导航同步请求与错误信息。 |
| [moyu.ts](../frontend/src/moyu.ts) | 按平台获取榜单、跨平台搜索并处理分类、置顶、展开和重试。 |
| [kanju.ts](../frontend/src/kanju.ts) | 管理播出日期、片目筛选、短剧切换、片单和本机打开记录。 |
| [watch-player.ts](../frontend/src/watch-player.ts) | 只在看剧页加载，通过 HLS.js 播放从 GitHub 清单选取的公开分片，并支持 MP4 备用地址。 |
| [shortcuts.ts](../frontend/src/shortcuts.ts) | 合并站长入口与个人排序，处理分组、导入导出及状态检查。改动备份字段时要兼容旧文件。 |
| [progress.ts](../frontend/src/progress.ts) | 区分访客和账号的本机记录，首屏合并服务器快照并重试未同步的更新。与 ReaderSync 的键名和时间单位配套。 |
| [reading.ts](../frontend/src/reading.ts) | 管理正文阅读偏好、知识图谱检索及中心节点。图谱连线数据来自 ReadingMap。 |

### 页面交互

`frontend/src/interactions/`  页面级脚本。部分由 Vite 单独输出，部分通过 vue-model 或 portal 引用。

| 文件 | 用途与修改提示 |
| --- | --- |
| [drive-share.ts](../frontend/src/interactions/drive-share.ts) | 后台网盘列表和详情页共用的分享链接复制控件。地址和是否过期由服务端决定。 |
| [header.ts](../frontend/src/interactions/header.ts) | 前台移动导航、前后台共用的弹出菜单和键盘焦点处理。 |
| [studio-navigation.ts](../frontend/src/interactions/studio-navigation.ts) | 对后台已授权入口分组，管理桌面侧栏收起状态和手机抽屉的键盘焦点。 |
| [list-filters.ts](../frontend/src/interactions/list-filters.ts) | 管理后台筛选分组，窄屏支持顶部折叠。 |
| [article-links.ts](../frontend/src/interactions/article-links.ts) | 按标题检索已发布内容，在正文选区插入可选的 Markdown 互链。 |
| [editor.js](../frontend/src/interactions/editor.js) | Markdown 编辑、实时预览、文件上传和按作者保存工作副本。 |
| [editorial.js](../frontend/src/interactions/editorial.js) | 发布前调用预检接口，显示摘要、图片、链接等问题，处理作者的继续提交选择。 |
| [hero-background.js](../frontend/src/interactions/hero-background.js) | 首屏绘制前恢复已选背景与色调，图片切换交给 portal.ts。 |
| [home-tools-admin.ts](../frontend/src/interactions/home-tools-admin.ts) | 首页管理表单的校验、图标上传、模块与专栏排序、配置导入导出。部分字段与公共首页共用。 |
| [motion.js](../frontend/src/interactions/motion.js) | 合并滚动更新，控制顶部进度、回到顶部、目录高亮与入场效果。遵循系统减弱动态效果设置。 |
| [reading-list.js](../frontend/src/interactions/reading-list.js) | 收藏、最近阅读、滚动位置保存与跳转。读取正文页及收藏列表的 data-reading-* 标记。 |
| [site.js](../frontend/src/interactions/site.js) | 处理窄屏目录、代码复制、文章分享、站内命令面板和评论回复。 |
| [site-settings.ts](../frontend/src/interactions/site-settings.ts) | 站点导航与社交链接的表单行编辑、排序和介绍预览。 |
| [theme.ts](../frontend/src/interactions/theme.ts) | 在首屏样式加载前读取主题，处理明暗、定时和系统切换。前台和后台共用。 |

## 7. 数据库、知识库与 Vue 模板

### 运行参数

`src/main/resources/`  应用运行时资源。Maven 会将此目录内的文件按相对路径复制到类路径。

| 文件 | 用途与修改提示 |
| --- | --- |
| [application.properties](../src/main/resources/application.properties) | Spring Boot 默认地址、端口、会话、文件上传上限和缓存策略。业务数据库与工作目录另由 BlogSettings 解析。 |

### 建表脚本

`src/main/resources/database/`  只在显式初始化空库时执行的数据库脚本，改表时要另处理已有站点的升级。

| 文件 | 用途与修改提示 |
| --- | --- |
| [sqlite.sql](../src/main/resources/database/sqlite.sql) | SQLite 空库的表、外键和索引。测试和本地部署可使用此方言。 |
| [postgresql.sql](../src/main/resources/database/postgresql.sql) | PostgreSQL 空库的 public 表、标识列、关联约束与索引。语义应与 SQLite 版本对应。 |

建表加载器按英文分号切分语句。新增 SQL 注释时，勿在注释内部使用英文分号。旧库兼容测试应保留专用结构。

### 内置知识文档

`src/main/resources/reference-catalog/`  import_knowledge 的输入。一级标题是分类，二级标题提供稳定别名和标题，其后依次为摘要及正文。

| 文件 | 用途与修改提示 |
| --- | --- |
| [00-practice.md](../src/main/resources/reference-catalog/00-practice.md) | 综合项目练习与全栈术语速查。 |
| [01-language.md](../src/main/resources/reference-catalog/01-language.md) | Java 语言、集合、并发与运行时基础条目。 |
| [02-engineering.md](../src/main/resources/reference-catalog/02-engineering.md) | 开发工具、构建及工程协作条目。 |
| [03-spring.md](../src/main/resources/reference-catalog/03-spring.md) | Spring 与后端应用开发条目。 |
| [04-data.md](../src/main/resources/reference-catalog/04-data.md) | SQL、数据库和数据持久化条目。 |
| [05-frontend.md](../src/main/resources/reference-catalog/05-frontend.md) | 浏览器与前端开发条目。 |
| [06-distributed.md](../src/main/resources/reference-catalog/06-distributed.md) | 分布式设计、缓存与中间件条目。 |
| [07-testing.md](../src/main/resources/reference-catalog/07-testing.md) | 测试、质量与安全相关条目。 |
| [08-delivery.md](../src/main/resources/reference-catalog/08-delivery.md) | 部署、运维与可观测性条目。 |
| [09-extensions.md](../src/main/resources/reference-catalog/09-extensions.md) | 生态扩展和专题阅读资料。 |

导入命令会跳过已占用的文章标识。修改 Markdown 文件不会自动改写已有文章，也不会随服务启动重复导入。

### 前台与后台模板

`src/main/resources/vue/`  Vue 模板由 Pages 从资源目录加载。页面名称对应文件名，浏览器和 Node.js 使用同一套模板。

| 文件 | 用途与修改提示 |
| --- | --- |
| [blog-base.html](../src/main/resources/vue/blog-base.html) | 公共页面外壳，包含品牌、导航、主题开关、活动页面占位和页脚。 |
| [site-wordmark.html](../src/main/resources/vue/site-wordmark.html) | 前后台共用的站点头像、字标、印章和自定义名称。 |
| [blog-home.html](../src/main/resources/vue/blog-home.html) | 起始页，包含搜索栏、快捷入口、阅读卡片、可排序模块与工具对话框。由 portal.ts 管理交互。 |
| [blog-post.html](../src/main/resources/vue/blog-post.html) | 文章与私密预览共用的正文页，含目录、阅读设置、章节、收藏、引用和评论。 |
| [blog-list.html](../src/main/resources/vue/blog-list.html) | 文章、笔记、分类、归档详情及站内搜索共用的列表和分页布局。 |
| [blog-entry.html](../src/main/resources/vue/blog-entry.html) | 普通列表中的单条记录，显示标题、封面、摘要和相关标签。 |
| [blog-search_result.html](../src/main/resources/vue/blog-search_result.html) | 搜索命中的条目，组合标题、摘要片段和阅读链接。 |
| [blog-search_fragments.html](../src/main/resources/vue/blog-search_fragments.html) | 按服务端的命中标记输出普通文本与高亮片段，避免拼接任意 HTML。 |
| [blog-archive.html](../src/main/resources/vue/blog-archive.html) | 按月份跳转至相应时段的公开记录。 |
| [blog-taxonomy.html](../src/main/resources/vue/blog-taxonomy.html) | 分类或标签索引，展示条目数量与详情链接。 |
| [blog-knowledge.html](../src/main/resources/vue/blog-knowledge.html) | Java 知识库检索、技术分类导航和分组条目。 |
| [blog-library.html](../src/main/resources/vue/blog-library.html) | 书架与书目详情共用模板，展示读书状态及馆藏文章。 |
| [blog-moyu.html](../src/main/resources/vue/blog-moyu.html) | 摸鱼页的标题、搜索框、榜单、来源链接与异常提示。 |
| [blog-kanju.html](../src/main/resources/vue/blog-kanju.html) | 看剧页的浏览分区、日历、影片列表和来源跳转。 |
| [blog-map.html](../src/main/resources/vue/blog-map.html) | 呈现文章引用关系、关键词筛选和专栏入口。图形交互由 reading.ts 负责。 |
| [blog-reading_list.html](../src/main/resources/vue/blog-reading_list.html) | 收藏分组、最近阅读、稍后读和本机自动续读设置，条目由浏览器脚本填充。 |
| [blog-account-center.html](../src/main/resources/vue/blog-account-center.html) | 用户资料、头像、密码、登录设备和注销操作表单。 |
| [blog-account-subscriptions.html](../src/main/resources/vue/blog-account-subscriptions.html) | 订阅设置、站内评论与文章通知、邮件退订确认。 |
| [blog-account-recovery.html](../src/main/resources/vue/blog-account-recovery.html) | 从邮件链接确认地址或重设密码的页面。 |
| [blog-privacy.html](../src/main/resources/vue/blog-privacy.html) | 展示本站 Cookie、账号及浏览统计说明。 |
| [blog-series.html](../src/main/resources/vue/blog-series.html) | 展示专栏目录、章节和仅当前账号可见的订阅及阅读进度。 |
| [admin-shared_preview.html](../src/main/resources/vue/admin-shared_preview.html) | 创建、查看和撤销带有效期的文章预览地址。 |
| [admin-media_governance.html](../src/main/resources/vue/admin-media_governance.html) | 展示媒体占用、引用筛选和待确认清理列表。 |
| [admin-media_edit.html](../src/main/resources/vue/admin-media_edit.html) | 展示媒体引用，编辑替代文本并替换原图片。 |
| [admin-comment_reply.html](../src/main/resources/vue/admin-comment_reply.html) | 审核人员回复已公开顶级评论的表单。 |
| [admin-backup.html](../src/main/resources/vue/admin-backup.html) | 下载便携包、提交备份校验并查看演练结果。 |
| [admin-audit.html](../src/main/resources/vue/admin-audit.html) | 对审计事件按对象筛选及分页。 |
| [admin-presentation.html](../src/main/resources/vue/admin-presentation.html) | 编辑站点公告、标题模板、搜索展示和维护模式。 |
| [blog-page.html](../src/main/resources/vue/blog-page.html) | 站点介绍与 Markdown 独立页的公共正文布局。 |
| [blog-projects.html](../src/main/resources/vue/blog-projects.html) | 公开项目的说明、技术栈和项目链接。 |
| [blog-links.html](../src/main/resources/vue/blog-links.html) | 根据后台设置展示友链与站点说明。 |
| [html-error.html](../src/main/resources/vue/html-error.html) | 保留前台导航与返回入口的站点错误页。 |
| [admin-shell.html](../src/main/resources/vue/admin-shell.html) | 后台布局，组合工作台头部、面包屑、消息和当前表单或列表。 |
| [admin-header.html](../src/main/resources/vue/admin-header.html) | 后台品牌、账号操作、前台跳转与权限相关导航。 |
| [admin-login.html](../src/main/resources/vue/admin-login.html) | 后台登录表单，提交服务端给出的目标路径及表单令牌。 |
| [admin-studio_index.html](../src/main/resources/vue/admin-studio_index.html) | 写作工作台，显示写作入口、稿件数量、审核项和访问统计。 |
| [admin-app.html](../src/main/resources/vue/admin-app.html) | 内容管理的模型入口索引，按权限显示查看与新增操作。 |
| [admin-list.html](../src/main/resources/vue/admin-list.html) | 模型列表、搜索、筛选、列展示、批量操作和分页。 |
| [admin-form.html](../src/main/resources/vue/admin-form.html) | 后台通用录入表单，承载文章编辑、上传、关联对象及只读字段。 |
| [admin-home_tools.html](../src/main/resources/vue/admin-home_tools.html) | 站长设置公共导航、首页模块、搜索模式、背景和专栏的表单。 |
| [admin-import.html](../src/main/resources/vue/admin-import.html) | Markdown 导入与馆藏上传入口，可选择关联书目。 |
| [admin-versions.html](../src/main/resources/vue/admin-versions.html) | 一篇文章的历史快照列表，进入单个版本查看差异。 |
| [admin-version_diff.html](../src/main/resources/vue/admin-version_diff.html) | 对照当前稿与历史版本，展示可恢复字段、正文变化和恢复表单。 |
| [admin-confirm.html](../src/main/resources/vue/admin-confirm.html) | 后台删除确认页，提交已选对象及表单校验信息。 |
| [admin-history.html](../src/main/resources/vue/admin-history.html) | 指定对象的后台操作记录及空状态。 |
| [admin-message.html](../src/main/resources/vue/admin-message.html) | 已完成操作的结果提示与后续返回入口。 |
| [native.json](../src/main/resources/vue/native.json) | 场景元数据、阅读条目和 Markdown 工具栏的原生 HTML 模板。由 Java 解析，并在浏览器挂载后还原，须保持合法 JSON。 |
| [THIRD-PARTY-NOTICES.txt](../src/main/resources/vue/THIRD-PARTY-NOTICES.txt) | 前端依赖的第三方版权和授权声明，随依赖版本更新并一同分发。 |

## 8. 样式、图片、字体和第三方资源

### 站点样式与脚本

`src/main/resources/static/blog/`  业务样式和固定素材。资源按 Pages 指定的次序加载，后面的主题规则可覆盖基础样式。

| 文件 | 用途与修改提示 |
| --- | --- |
| [admin-i18n.js](../src/main/resources/static/blog/admin-i18n.js) | 后台日期和多选控件使用的中文词典、复数和日期格式化工具。 |
| [palette.css](../src/main/resources/static/blog/palette.css) | 前后台共用色值、字体、字标、印章、山水和明暗主题。修改基础字体和主题色先查这里。 |
| [site.css](../src/main/resources/static/blog/site.css) | 前台布局、菜单、列表、表单和正文的基础规则，也包含打印与窄屏规则。 |
| [hero-background.css](../src/main/resources/static/blog/hero-background.css) | 摄影背景与主色调的映射，保留旧背景 ID 与自定义图片的取色结果。 |
| [motion.css](../src/main/resources/static/blog/motion.css) | 导航、滚动提示、内容进入、主题过渡与减弱动态效果的样式。 |
| [portal.css](../src/main/resources/static/blog/portal.css) | 首页布局、工具弹窗、文章阅读设置及图谱等基础组件的样式。 |
| [moyu.css](../src/main/resources/static/blog/moyu.css) | 摸鱼榜单的多栏布局、排序数字、平台图章、明暗主题和移动适配。 |
| [kanju.css](../src/main/resources/static/blog/kanju.css) | 看剧页的周历、海报、状态反馈和桌面及手机布局。 |
| [yunqi.css](../src/main/resources/static/blog/yunqi.css) | 水墨主题的公共页头、栏目标题和响应式尺寸。 |
| [yunqi-home.css](../src/main/resources/static/blog/yunqi-home.css) | 云起首页的诗句、山水画幅、快捷入口、置顶文章与续读卡片排版。 |
| [yunqi-reader.css](../src/main/resources/static/blog/yunqi-reader.css) | 水墨正文题签、目录、正文栏、收藏操作、宽栏阅读及移动端排版。 |
| [search.css](../src/main/resources/static/blog/search.css) | 站内筛选和命中词高亮。 |
| [account-center.css](../src/main/resources/static/blog/account-center.css) | 用户中心、邮箱验证和找回密码页面的水墨样式。 |
| [post-preview.js](../src/main/resources/static/blog/post-preview.js) | 将分享链接片段提交给预览服务并打开已授权页面。 |

### 安装与离线阅读

站点安装与手动保存离线正文需要浏览器支持 Service Worker，并使用 HTTPS 或本机回环地址。离线保存用公开正文的独立快照，书架存储仅限当前浏览器。

| 文件 | 用途 |
| --- | --- |
| [worker.js](../src/main/resources/pwa/worker.js) | 管理静态资源及手动保存的公开正文，离线时回退到书架或对应快照。 |
| [shelf.html](../src/main/resources/pwa/shelf.html) | 无账号上下文的离线书架，可打开和移除已保存内容。 |
| [app.webmanifest](../src/main/resources/static/blog/pwa/app.webmanifest) | PWA 安装元数据与应用图标的引用。 |
| [reader.js](../src/main/resources/static/blog/pwa/reader.js) | 连接离线保存入口、书架、删除操作和 Service Worker。 |
| [reader.css](../src/main/resources/static/blog/pwa/reader.css) | 离线正文和书架的水墨文字排版。 |
| [icon-192.png](../src/main/resources/static/blog/pwa/icon-192.png) | 桌面和手机安装图标，192 × 192 像素。 |
| [icon-512.png](../src/main/resources/static/blog/pwa/icon-512.png) | 安装时使用的大尺寸图标，512 × 512 像素。 |
| [library.css](../src/main/resources/static/blog/library.css) | 书架布局、馆藏卡片以及书目与文章之间的视觉层级。 |
| [reading-list.css](../src/main/resources/static/blog/reading-list.css) | 收藏与最近阅读分栏、条目和操作按钮。 |
| [studio-list.css](../src/main/resources/static/blog/studio-list.css) | 后台模型表格、筛选、批量操作和手机字段布局。 |
| [studio.css](../src/main/resources/static/blog/studio.css) | 后台配色、登录页、工作台和通用管理布局。 |
| [portal-admin.css](../src/main/resources/static/blog/portal-admin.css) | 首页工具后台页专用的可变行、表单、壁纸和排序控件。 |
| [authoring.css](../src/main/resources/static/blog/authoring.css) | Markdown 编辑与实时预览布局、字号、代码块和窄屏适配。 |
| [editorial.css](../src/main/resources/static/blog/editorial.css) | 发布检查与版本对比样式，区分新增、删除和提醒内容。 |
| [alps.webp](../src/main/resources/static/blog/alps.webp) | 雪山导航布局的默认摄影背景，仍由 native.json 注册。 |

### 云起主题

`src/main/resources/static/blog/yunqi/`  云起主题使用的本地图片、字形和字体许可。

| 文件 | 用途与修改提示 |
| --- | --- |
| [koi.svg](../src/main/resources/static/blog/yunqi/koi.svg) | 摸鱼页标题的双鲤和水纹插图，作为背景装饰。 |
| [lake.webp](../src/main/resources/static/blog/yunqi/lake.webp) | 山水横卷原尺寸版本，适合大屏和高像素密度屏幕。 |
| [lake-1600.webp](../src/main/resources/static/blog/yunqi/lake-1600.webp) | 宽 1600 像素的中档横卷，供桌面和高像素密度移动设备选用。 |
| [lake-960.webp](../src/main/resources/static/blog/yunqi/lake-960.webp) | 宽 960 像素的小图，适用于窄屏和较小显示尺寸。 |
| [bamboo.webp](../src/main/resources/static/blog/yunqi/bamboo.webp) | 带透明区域的竹影，用于续读卡片、栏目标题及登录页。 |
| [favicon.png](../src/main/resources/static/blog/yunqi/favicon.png) | 浏览器标签栏图标，链接写在 Pages 的页面头部。 |
| [social.jpg](../src/main/resources/static/blog/yunqi/social.jpg) | 文章无独立封面时使用的默认分享图。 |
| [cormorant.woff2](../src/main/resources/static/blog/yunqi/cormorant.woff2) | 站点拉丁字标与日期数字的本地字体。 |
| [ma-shan.woff2](../src/main/resources/static/blog/yunqi/ma-shan.woff2) | 诗句与印章使用的中文字体子集。增加新题字前确认字形覆盖。 |
| [OFL-Cormorant-Garamond.txt](../src/main/resources/static/blog/yunqi/OFL-Cormorant-Garamond.txt) | 与拉丁字标字体一起分发的许可文本。 |
| [OFL-Ma-Shan-Zheng.txt](../src/main/resources/static/blog/yunqi/OFL-Ma-Shan-Zheng.txt) | 马善政字体的来源、子集说明与授权条款。 |

### 可选摄影场景

`src/main/resources/static/blog/scenes/`  外观面板可选的摄影背景。署名、原图地址与位置来自 native.json 中的 data-scene-catalog。

| 文件 | 用途与修改提示 |
| --- | --- |
| [industrial-amber.webp](../src/main/resources/static/blog/scenes/industrial-amber.webp) | 「琥珀管线」摄影背景，场景键为 industrial-amber。 |
| [teal-tide.webp](../src/main/resources/static/blog/scenes/teal-tide.webp) | 「冰岛潮纹」摄影背景，场景键为 teal-tide。 |
| [lavender-dunes.webp](../src/main/resources/static/blog/scenes/lavender-dunes.webp) | 「暮色沙丘」摄影背景，场景键为 lavender-dunes。 |
| [green-steel.webp](../src/main/resources/static/blog/scenes/green-steel.webp) | 「绿钢桥架」摄影背景，场景键为 green-steel。 |
| [sandstone.webp](../src/main/resources/static/blog/scenes/sandstone.webp) | 「羚羊峡谷」摄影背景，场景键为 sandstone。 |
| [rotterdam-blue.webp](../src/main/resources/static/blog/scenes/rotterdam-blue.webp) | 「鹿特丹蓝调」摄影背景，场景键为 rotterdam-blue。同时是个人工作台的默认背景。 |
| [pink-salt-lake.webp](../src/main/resources/static/blog/scenes/pink-salt-lake.webp) | 「粉色盐湖」摄影背景，场景键为 pink-salt-lake。 |
| [morning-forest.webp](../src/main/resources/static/blog/scenes/morning-forest.webp) | 「林间晨雾」摄影背景，场景键为 morning-forest。 |
| [refinery.webp](../src/main/resources/static/blog/scenes/refinery.webp) | 「炼厂夜景」摄影背景，场景键为 refinery。 |
| [white-sands.webp](../src/main/resources/static/blog/scenes/white-sands.webp) | 「落日白沙」摄影背景，场景键为 white-sands。 |
| [misty-evergreen.webp](../src/main/resources/static/blog/scenes/misty-evergreen.webp) | 「苔绿雾林」摄影背景，场景键为 misty-evergreen。 |

### 浏览器 Vue 运行库

`src/main/resources/static/vendor/vue/`  浏览器加载的 Vue 全局构建。

| 文件 | 用途与修改提示 |
| --- | --- |
| [vue.global.prod.js](../src/main/resources/static/vendor/vue/vue.global.prod.js) | 带模板编译器的 Vue 生产构建，向 browser.ts 提供全局 Vue 对象。升级时核对 npm 中的服务端版本。 |
| [LICENSE](../src/main/resources/static/vendor/vue/LICENSE) | Vue 运行库的授权文件。更换库文件时同步检查。 |

### 后台控件样式

`src/main/resources/static/admin/css/`  管理界面共用的基础样式。

| 文件 | 用途与修改提示 |
| --- | --- |
| [base.css](../src/main/resources/static/admin/css/base.css) | 后台通用变量、控件、标签与操作图标。 |
| [changelists.css](../src/main/resources/static/admin/css/changelists.css) | 管理列表、搜索框、批量操作栏与筛选区域。 |
| [forms.css](../src/main/resources/static/admin/css/forms.css) | 后台字段组、相关对象按钮及表单布局，引用 widgets.css。 |
| [responsive.css](../src/main/resources/static/admin/css/responsive.css) | 窄屏下调整通用后台布局。 |
| [widgets.css](../src/main/resources/static/admin/css/widgets.css) | 日期、时间、双栏多选等管理控件的样式与图标引用。 |

### 后台控件脚本

`src/main/resources/static/admin/js/`  写作后台仍依赖的脚本，Pages 按页面单独加载。

| 文件 | 用途与修改提示 |
| --- | --- |
| [actions.js](../src/main/resources/static/admin/js/actions.js) | 列表批量选择、已选计数和动作提交。 |
| [calendar.js](../src/main/resources/static/admin/js/calendar.js) | 日历网格、翻月与日期选择，和 DateTimeShortcuts 配套。 |
| [core.js](../src/main/resources/static/admin/js/core.js) | 日期及 DOM 操作辅助函数，供日期与选择器脚本调用。 |
| [filters.js](../src/main/resources/static/admin/js/filters.js) | 管理列表的筛选面板交互与展开状态。 |
| [jquery.init.js](../src/main/resources/static/admin/js/jquery.init.js) | 保存后台专用的 jQuery 引用，供关联弹窗等脚本使用。 |
| [popup_response.js](../src/main/resources/static/admin/js/popup_response.js) | 读取关联对象保存结果并通知打开弹窗的父窗口。 |
| [SelectBox.js](../src/main/resources/static/admin/js/SelectBox.js) | 管理可选项缓存和筛选，与双栏选择器配套。 |
| [SelectFilter2.js](../src/main/resources/static/admin/js/SelectFilter2.js) | 将多选输入转换为左右列表，依赖 core 与 SelectBox。 |

### 日期与关联对象控件

`src/main/resources/static/admin/js/admin/`  日期输入和关联对象弹窗。

| 文件 | 用途与修改提示 |
| --- | --- |
| [DateTimeShortcuts.js](../src/main/resources/static/admin/js/admin/DateTimeShortcuts.js) | 为写作表单的日期时间字段提供日历、今日、现在等快捷操作。 |
| [RelatedObjectLookups.js](../src/main/resources/static/admin/js/admin/RelatedObjectLookups.js) | 打开关联对象弹窗并把结果回填到当前字段，使用 pagehide 处理页面离开。 |

### 后台库

`src/main/resources/static/admin/js/vendor/jquery/`  关联对象控件的运行依赖。

| 文件 | 用途与修改提示 |
| --- | --- |
| [jquery.min.js](../src/main/resources/static/admin/js/vendor/jquery/jquery.min.js) | 浏览器实际加载的 jQuery 压缩版本，须早于 jquery.init.js。 |
| [LICENSE.txt](../src/main/resources/static/admin/js/vendor/jquery/LICENSE.txt) | jQuery 的许可与版权声明。 |

### 管理图标和许可

`src/main/resources/static/admin/img/`  后台 CSS、列表及模板引用的图标文件。

| 文件 | 用途与修改提示 |
| --- | --- |
| [calendar-icons.svg](../src/main/resources/static/admin/img/calendar-icons.svg) | 日历翻页控件使用的图标组。 |
| [icon-addlink.svg](../src/main/resources/static/admin/img/icon-addlink.svg) | 新增关联对象或登记新增操作的图标。 |
| [icon-alert.svg](../src/main/resources/static/admin/img/icon-alert.svg) | 后台告警和提示标识。 |
| [icon-calendar.svg](../src/main/resources/static/admin/img/icon-calendar.svg) | 日期输入的日历入口。 |
| [icon-changelink.svg](../src/main/resources/static/admin/img/icon-changelink.svg) | 编辑关联对象的操作图标。 |
| [icon-clock.svg](../src/main/resources/static/admin/img/icon-clock.svg) | 时间输入的快捷选择入口。 |
| [icon-deletelink.svg](../src/main/resources/static/admin/img/icon-deletelink.svg) | 删除关联记录的图标。 |
| [icon-hidelink.svg](../src/main/resources/static/admin/img/icon-hidelink.svg) | 隐藏关联或切换显示状态的图标。 |
| [icon-no.svg](../src/main/resources/static/admin/img/icon-no.svg) | 列表布尔字段的否定状态。 |
| [icon-unknown-alt.svg](../src/main/resources/static/admin/img/icon-unknown-alt.svg) | 多选框说明等控件的辅助提示图标。 |
| [icon-unknown.svg](../src/main/resources/static/admin/img/icon-unknown.svg) | 控件中的未知状态提示。 |
| [icon-viewlink.svg](../src/main/resources/static/admin/img/icon-viewlink.svg) | 只读查看关联对象的图标。 |
| [icon-yes.svg](../src/main/resources/static/admin/img/icon-yes.svg) | 列表布尔字段的肯定状态。 |
| [inline-delete.svg](../src/main/resources/static/admin/img/inline-delete.svg) | 行内删除操作图标。 |
| [search.svg](../src/main/resources/static/admin/img/search.svg) | 搜索栏和筛选输入的放大镜图标。 |
| [selector-icons.svg](../src/main/resources/static/admin/img/selector-icons.svg) | 多选过滤器中移动条目和切换选区的图标组。 |
| [sorting-icons.svg](../src/main/resources/static/admin/img/sorting-icons.svg) | 表格排序方向及清除排序的图标组。 |
| [tooltag-add.svg](../src/main/resources/static/admin/img/tooltag-add.svg) | 后台工具链接中的新增动作标识。 |
| [tooltag-arrowright.svg](../src/main/resources/static/admin/img/tooltag-arrowright.svg) | 工具链接中的向右箭头。 |
| [LICENSE](../src/main/resources/static/admin/img/LICENSE) | 图标集合的许可文本。 |
| [README.txt](../src/main/resources/static/admin/img/README.txt) | 图标来源与所适用的许可说明。 |

## 9. 本机目录、数据和生成文件

这些路径会随部署和构建变化。项目内仅说明用途与重建方式，表内不输出密钥、账户、文件原名或数据库记录。

| 路径 | 用途或重建方式 |
| --- | --- |
| `.alexb-runtime` | 源码站点的本地运行目录，按业务数据对待。 |
| `.alexb-runtime/data` | 默认数据根目录，可能包含数据库、媒体、网盘及历史备份。 |
| `.alexb-runtime/data/blog.before-navigation-20261214.sqlite3` | 调整首页导航前留存的数据库副本。切换版本时核对对应的媒体及程序。 |
| `.alexb-runtime/data/blog.before-public-url-20261214.sqlite3` | 调整公开网址前留存的数据库副本，保留供回退核查。 |
| `.alexb-runtime/data/blog.sqlite3` | 本机 SQLite 数据文件。是否正在使用取决于数据源配置。 |
| `.alexb-runtime/data/drive` | 网盘文件本体，以存储键命名。对应关系来自数据库，不能按无扩展名判定为垃圾文件。 |
| `.alexb-runtime/data/media` | 上传媒体根目录，数据库只保存访问标识和相对路径。 |
| `.alexb-runtime/data/media/images` | 已转码的 WebP 图片及封面，空目录也可能由上传流程创建。 |
| `.env.django` | 源码站点默认读取的本地连接与运行配置，名称来自历史版本。不要放入发布包。 |
| `.idea` | IDE 的工程配置和本机工作状态。 |
| `.idea/.gitignore` | IDE 自身的忽略规则。 |
| `.idea/compiler.xml` | IntelliJ IDEA 编译器和注解处理设置。 |
| `.idea/encodings.xml` | IDE 中源码与资源目录的字符编码映射。 |
| `.idea/jarRepositories.xml` | IDE 用于解析依赖的仓库配置。 |
| `.idea/misc.xml` | 当前工程 SDK 和项目级选项。 |
| `.idea/workspace.xml` | 个人窗口、运行记录和工作区状态，通常仅保留在本机。 |
| `.maven-cache` | 本机 Maven 仓库，按组织、组件和版本存放依赖及校验文件。离线构建指定此目录可避免重新下载。 |
| `frontend/dist` | Vite 输出，在 Maven 打包前生成。修改源脚本后先重新执行 npm 构建。 |
| `frontend/dist/static` | 进入应用静态资源树的浏览器产物。 |
| `frontend/dist/static/blog` | 浏览器脚本输出。vue-pages.js 来自 browser.ts，其余为独立交互入口。 |
| `frontend/dist/static/blog/editor.js` | 由 editor.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/editorial.js` | 由 editorial.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/hero-background.js` | 由 hero-background.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/motion.js` | 由 motion.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/reading-list.js` | 由 reading-list.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/site.js` | 由 site.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/theme.js` | 由 theme.ts 打包的页面交互脚本。 |
| `frontend/dist/static/blog/vue-pages.js` | 由 browser.ts 及依赖生成的浏览器挂载入口。 |
| `frontend/dist/vue` | Node 服务端渲染产物目录。 |
| `frontend/dist/vue/render.cjs` | 由 server.ts 生成的 Node 渲染脚本。VueRenderer 启动时从类路径读取。 |
| `frontend/node_modules` | npm 安装的直接和传递依赖，目录内容由锁文件决定。不要在其中修改业务代码。 |
| `target` | Maven 输出目录。clean 会删除上次打包结果，勿存业务数据。 |
| `target/alexb-blog.jar` | Spring Boot 可执行应用，含生产类、模板、静态资源、前端构建和依赖。启动脚本读取此文件。 |
| `target/alexb-blog.jar.original` | Spring Boot 重打包前生成的普通 Maven JAR，不作为日常启动入口。 |
| `target/classes` | 编译后的生产类和资源副本，来自 src/main/resources 与 frontend/dist。 |
| `target/generated-sources` | 注解处理器可能生成的生产源代码。 |
| `target/generated-test-sources` | 注解处理器可能生成的测试源代码。 |
| `target/maven-archiver` | 打包生成的项目坐标信息。 |
| `target/maven-status` | 编译器记录的输入和生成文件清单。 |
| `target/surefire-reports` | 按测试类保存的文本和 XML 验证报告。 |
| `target/test-classes` | 测试类和测试资源，不放入生产 JAR。 |

### 依赖和生成文件的读法

- Maven 仓库中的 `.pom` 描述模块坐标和依赖，`.jar` 是运行库或插件，校验文件和仓库元数据供 Maven 解析下载结果。不要把本机仓库复制进应用源码。
- npm 包中的 `package.json` 描述包入口，各包的 `dist` 和 `lib` 是库文件，`.d.ts` 是类型声明，`.map` 用于定位源文件。`.bin` 是命令包装器。授权文本随库一起保留。
- 任何出现在 `target/classes/static` 下的浏览器资源都应该能追溯到 `src/main/resources/static` 或 `frontend/dist/static`。修复源文件后重建，不要直接修改复制品。

## 10. 常见问题与交接检查

| 现象 | 核对顺序 |
| --- | --- |
| 首页仍显示旧背景 | 先查浏览器个人外观与首页工具配置，再查 native.json 和 portal.ts。浏览器偏好可覆盖站点默认值。 |
| 首屏正常但按钮无反应 | 核对浏览器资源请求、vue-pages.js、模板组件名和 data-* 选择器。确认前端构建产物已进入 JAR。 |
| 找不到渲染进程 | 先查 Node.js 版本与 PATH，再检查 BLOG_NODE 或可选的本地 .blog-node 文件。新装机器不要照抄旧机器路径。 |
| 明明修改了页面却没生效 | 确认启动的是刚生成的 target/alexb-blog.jar。模板在 Java 端有缓存，Node 进程使用启动时的脚本。 |
| 本地文章数与预期不同 | 核实实际加载的配置文件、数据库类型、数据目录以及发布时区。不要用初始化尝试恢复已有内容。 |
| 提交后某一项校验失败 | 先读 target/surefire-reports 中对应测试类的报告。若是源码注释缺失，按报告行号定位。 |

**提交前**　先构建前端，再执行完整 Maven 测试。用独立测试库检查访客和工作人员两种视图、桌面与手机布局、文章预览和站点配置。修改数据库时分别核对两种新库脚本、旧库升级路径和对应测试。配置、数据库、上传内容与个人工作区都不进入源码交付包。
