# AlexB 导航开发者交接指南

适用于采用 Spring Boot、MyBatis 和 Vue 3 的 AlexB 博客。

第一次修改项目时，建议先读[项目解读与二次开发手册](项目解读与二次开发手册.md)，跟着练习站找到页面、接口和数据库字段，再用下方索引查文件。

[目录索引](#3-目录索引) · [根目录与部署](#4-根目录部署和文档) · [Java 后端](#5-java-源码和测试) · [前端](#6-前端源码) · [业务 SQL](#业务-sql-映射) · [页面模板](#前台与后台模板) · [静态资源](#8-样式图片字体和第三方资源) · [本机文件](#9-本机目录数据和生成文件)

从首页改动开始，依次读 [CatalogPages.java](../src/main/java/cn/alexb/blog/web/CatalogPages.java)、[blog-home.vue](../frontend/src/views/blog-home.vue)、[portal.js](../frontend/src/portal.js) 和 [yunqi-home.css](../frontend/public/static/blog/yunqi-home.css)。遇到页面缺少数据，回到 [Pages.java](../src/main/java/cn/alexb/blog/view/Pages.java) 核对发给 Vue 的页面模型。

文件表中的名称可点击。开发环境、依赖缓存、构建输出和个人数据按用途单列，数量随机器和构建变化。

## 1. 先运行一份独立副本

按[源码构建步骤](../README.md#首次部署)准备独立 PostgreSQL 和上传目录。运行 Maven clean verify 时，测试启动隔离 PostgreSQL，并编译前端组件。默认应用入口在 8198，独立后端在 8199。数据库表用途见[逐表核查](database-tables.md)。

## 2. 请求如何变成页面

1. 前端入口处理静态资源并把请求转发给 Java。直接访问 /api/search/?q=Java 可查看 JSON。
2. SessionGate 校验来源、会话、权限和提交令牌。Spring MVC 根据原始路径选择控制器。
3. Pages 返回视图标识、当前账号允许看到的数据、元信息和 HTTP 状态。前端代理保留原生表单、重定向和二进制下载，首屏在浏览器完成。
4. main.js 挂载 Vue，vue-model.js 注册组件，Vue Router 管理页面及列表查询变化，assets.js 按需加载旧控件。

### 跟着一次站内搜索读代码

1. 浏览器请求 `/search/?q=Java`。[CatalogPages.search](../src/main/java/cn/alexb/blog/web/CatalogPages.java) 读取关键词、筛选条件和排序方式。
2. [BlogContent](../src/main/java/cn/alexb/blog/service/BlogContent.java) 通过 [BlogContentMapper.xml](../src/main/resources/mapper/BlogContentMapper.xml) 读取公开文章和项目。[CatalogPagesMapper.xml](../src/main/resources/mapper/CatalogPagesMapper.xml) 补充可检索的独立页。
3. CatalogPages 的 `searchDocuments` 汇总候选内容，`score` 计算相关度，`fragments` 拆出高亮片段。调整排名时先看这三个方法。
4. [Pages](../src/main/java/cn/alexb/blog/view/Pages.java) 返回页面模型，浏览器渲染结果。[blog-list.vue](../frontend/src/views/blog-list.vue) 放搜索框和分页，[blog-search_result.vue](../frontend/src/components/blog-search_result.vue) 放结果卡片，[blog-search_fragments.vue](../frontend/src/components/blog-search_fragments.vue) 标记命中词，[search.css](../frontend/public/static/blog/search.css) 控制样式。

首页的网页搜索跳转由 HomeToolsPages 处理。输入时出现的百度联想词来自 SearchSuggestions。

### Java 分包与 SQL 位置

应用入口 BlogApplication 位于 cn.alexb.blog，Spring 从这里扫描子包。测试按被测模块归入对应包，跨模块的旧库回归测试在 dao，源码规约检查在 convention。

| 子包 | 主要职责 |
| --- | --- |
| web | HTTP 入口、访问控制、表单与响应组装 |
| service | 文章、首页配置、订阅、备份等业务规则 |
| sync | 笔记本配对、增量同步、设备状态和冲突处理 |
| manager | 文件存储、邮件网关、统计和 KaTeX 公式转换 |
| dao | MyBatis 映射注册、连接与事务、审计和结构迁移 |
| view | 页面模型、模板资源、Markdown 与展示格式 |
| security | 会话、设备、登录防护和后台角色 |
| config、command | 站点配置、Web 配置和维护命令 |
| document、util | 文档导入导出和公共工具 |

业务查询与写入放在 [生产 Mapper](../src/main/resources/mapper/) 中，测试数据与断言用的映射放在 [测试 Mapper](../src/test/resources/mapper/) 中。按 Java 调用点的“命名空间.语句名”定位对应 XML。普通参数使用 MyBatis 绑定，动态表名和列名取自内部模型并经过 Database.identifier 校验。PostgreSQL 新库脚本位于 resources/database/postgresql.sql，由 MyBatis SqlRunner 在当前连接执行。

涉及多个写入的操作通过 Database.transaction 复用连接。新增映射后运行 Maven clean verify，同时检查旧库迁移、事务回滚与审计记录。

### 常见修改从哪里入手

| 操作或现象 | 先看 Java | 模板、脚本与验证重点 |
| --- | --- | --- |
| 首页搜索、导航和布局 | CatalogPages.home、HomeTools、HomeToolsPages | blog-home.vue、portal.js、shortcuts.js。分别验证首次访问、已有浏览器偏好和后台覆盖。 |
| 新增菜单，修改品牌或标题 | BlogContent.site、Pages、StudioModels | blog-base.vue、vue-model.js、yunqi.css。菜单内容由站点记录提供，新库默认菜单在 DatabaseSetup。 |
| 搜索或图书馆缺少条目 | CatalogPages.search、score、library | blog-list.vue、blog-search_result.vue、blog-library.vue。核对发布时间、分类和历史别名。 |
| 阅读、目录、代码复制 | ReaderPages.article、Markdown.render | blog-post.vue、reading.js、site.js、yunqi-reader.css。检查目录锚点和窄屏阅读设置。 |
| 收藏与续读进度 | ReaderSync、Pages | progress.js、reading-list.js、blog-reading_list.vue。测试访客和已登录账号分别保存及跨设备同步。 |
| 写作、预检和版本 | EditorialPages、PostEditing | admin-form.vue、editor.js、editorial.js。验证草稿预览、版本比较、恢复和导出。 |
| 新增后台模型 | Studio.MODELS、StudioLists、StudioModels | 同步处理列表、字段、权限和删除关系。通用模板是 admin-list.vue 和 admin-form.vue。 |
| 分享与图片访问 | AssetStore、ReaderPages、PublicAddress | drive-share.js。检查媒体和网盘分开存储，分享时间与公开根地址正确。 |
| 替换水墨图或主题 | Pages、CatalogPages.home | scenes.html、portal.js 和 yunqi*.css。三种尺寸的画幅保持一致，核对浅色、深色和移动端。 |

### 读写数据前先定位存储

- `blog.config` 指定配置文件，未指定时先找 `.alexb-runtime/postgresql/blog.env`，再找根目录的 `.env.django`。Spring 环境优先于本地配置文件。`blog.data` 可覆盖 `ALEXB_DATA_DIR`，源码站点默认使用 `.alexb-runtime/data`。
- PostgreSQL 为唯一关系数据库，POSTGRES_HOST 必填。
- 新站使用 `init_db`，旧站升级前阅读[升级说明](java-deployment.md#初始化和升级)。`upgrade_db` 迁移馆藏字段、退役旧媒体结构，并把旧知识条目原地转为文章。首页配置、公开网址和阅读进度由 HomeTools、PublicAddress、ReaderSync 分别维护。首次运行前先核对连接目标，不能把 `check` 当成完全无写入的离线扫描。
- 正文使用 `blog_post`，历史链接使用 `blog_postslug`，版本使用 `blog_version`。书目与文章分表保存。编辑别名后验证旧链接跳转、图谱和文章互链。新文章别名留空时按标题生成，同名时追加随机后缀。编辑时留空沿用原地址。
- `backup_assets` 只归档可选 MongoDB 访问统计。迁移还要独立备份关系数据库和网盘目录，参见 [部署手册](java-deployment.md)。
- 首页账号复用 `auth_user`，注册仅写入普通用户。`blog_user_navigation` 按账号保存新增项、隐藏网址和顺序。该表由 HomeAccounts 启动时补齐，备份站点时与关系库一起保存。
- 访客收藏、阅读历史和界面偏好依赖浏览器本地存储。已登录读者和工作人员可同步收藏、稍后读和阅读进度。便签和浏览器偏好保存在本机。待办默认保存在本机，用户开启同步后按账号和修订号合并。

### 首页账号与摸鱼区接口

首页 `/` 的 `navigationAccount` 仅在当前账号登录且未预览访客视图时提供。首页导航和摸鱼页均支持匿名访问。

| 请求 | 页面或参数 | 返回与注意事项 |
| --- | --- | --- |
| POST /account/register/ | username、password、confirmation | 成功 204 并登录。普通账号不会拥有工作人员入口。 |
| POST /account/login/、/account/logout/ | 登录提交用户名和密码，退出无需业务参数 | 成功 204 后重新读取首页。登录失败 401，短时操作过多返回 429。 |
| GET /account/navigation/ | 当前会话，无用户参数 | 返回 owner、name、revision 和 preferences。标识与版本均为字符串。 |
| POST /account/navigation/ | owner、revision、preferences。最后一项是 JSON 字符串 | 支持 extra、hidden、order。成功返回新 revision。未登录 401，版本冲突 409。 |
| GET /account/tasks/ | 当前会话 | 返回 owner、revision 和 items，初次读取的修订号为字符串 0。 |
| POST /account/tasks/ | JSON 请求体含 owner、revision 和完整的 items | 最多 2000 项。账号或修订号不符返回 409，重新拉取后合并。 |
| GET /moyu/ | 公开页面 | 首屏包含平台名称、分类和原榜入口。打开首页不请求上游热榜。 |
| GET /moyu/boards/{id}/ | 已登记的平台标识 | 返回 items、updatedAt 和 stale。正常缓存 5 分钟，失败后 60 秒重试。旧榜保留至多 24 小时，未登记 404，无可用数据 503。 |

网页账号写入需通过同源和 CSRF 校验。待办使用 JSON，笔记本通过同步令牌访问 /api/notebook-sync/v1/tasks。登录后其他设备可在重新打开或切回首页时获取个人导航。访客导航继续保存在本机，主动导入后才写入账号。

增加热榜来源时，在 TrendBoards 更新平台清单、提取逻辑和目标域名，给 TrendBoardsTest 添加一份离线样例，同时检查 moyu.js 的名称、图标与分类显示。上游请求只由服务端按固定配置发出。

## 3. 目录索引

表中的目录都从项目根目录算起。应用资源、测试资源与可重建目录分别管理。

| 目录 | 职责 |
| --- | --- |
| `./` | 项目根目录。先读 README，按需要进入 Java、页面模板、交互脚本或部署目录。 |
| `deploy/` | 部署所需的启动器和示例配置，区别于源码根目录下的本机启动文件。 |
| `deploy/windows/` | 制作 Windows 发行包使用的启动模板。 |
| `docs/` | 面向开发、使用、迁移和部署的说明。 |
| `UpNote本地笔记本/` | [笔记本开发索引](alexnote-development.md)涵盖 WPF、Node 本地服务、浏览器界面、测试和打包。 |
| `scripts/` | 隔离的博客与笔记本端到端测试。 |
| `frontend/` | 前端工程，包含独立页面、组件、路由、交互和样式。 |
| `frontend/src/` | Vue 组件和浏览器交互。 |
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
| `frontend/src/views/` | Vue 页面位于 views，共享组件位于 components，由 Vite 编译。 |
| `frontend/public/static/` | 由前端服务提供的公开文件。此处只放可公开分发的资源。 |
| `frontend/public/static/blog/` | 业务样式和固定素材。资源按 server/document.js 指定的次序加载，后面的主题规则可覆盖基础样式。 |
| `frontend/public/static/blog/yunqi/` | 云起主题使用的本地图片、字形和字体许可。 |
| `frontend/public/static/blog/scenes/` | 外观面板可选的摄影背景。署名、原图地址与位置来自 scenes.html 中的 data-scene-catalog。 |
| `frontend/public/static/admin/` | 保留后台仍调用的 Django 风格控件、图标与基础主题。业务覆盖优先放在 static/blog。 |
| `frontend/public/static/admin/css/` | 旧版管理控件资源。当前表单只加载 widgets.css 供日期和双栏选择使用，其余管理样式由 studio.css 及对应页面样式提供。 |
| `frontend/public/static/admin/js/` | 写作后台仍依赖的脚本，assets.js 按页面单独加载。 |
| `frontend/public/static/admin/js/admin/` | 日期输入和关联对象弹窗。 |
| `frontend/public/static/admin/js/vendor/` | 后台第三方脚本与授权文件。 |
| `frontend/public/static/admin/js/vendor/jquery/` | 关联对象控件的运行依赖。 |
| `frontend/public/static/admin/img/` | 后台 CSS、列表及模板引用的图标文件。 |

## 4. 根目录、部署和文档

### 根目录

| 文件 | 用途与修改提示 |
| --- | --- |
| [README.md](../README.md) | 项目入口、构建命令和部署文档链接。首次接手先确认所用 JDK 和 Node.js 版本。 |
| [RELEASE.md](../RELEASE.md) | 本版变化、附件说明及旧站升级注意事项。 |
| [pom.xml](../pom.xml) | 定义后端依赖、Java 目标版本与 Spring Boot 打包规则。 |
| [Dockerfile](../Dockerfile) | 使用 frontend、backend 两个构建目标，部署时在内部网络连接两个服务。 |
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
| [test-evaluation-2026-12-17.md](test-evaluation-2026-12-17.md) | 早期测试评估，记录当时覆盖的场景和缺口。报告中的路径对应旧版源码。 |
| [studio.png](studio.png)、[studio-posts.png](studio-posts.png)、[studio-mobile.png](studio-mobile.png) | README 的演示站截图，分别展示工作台、文章列表和手机侧栏。 |
| [account-and-backups.md](../docs/account-and-backups.md) | 注册模式、邮箱网关、TOTP、定期备份及独立环境恢复演练。 |
| [java-deployment.md](../docs/java-deployment.md) | 服务端构建、配置优先级、Docker 运行、维护命令与数据恢复说明。 |
| [windows10-deployment.md](../docs/windows10-deployment.md) | Windows 空站从程序包校验、安装、数据库配置到上线的操作手册。新库与已有库步骤不同。 |
| [navigation.md](../docs/navigation.md) | 首页布局、常用站点、搜索、工具和阅读进度的用户操作说明。 |
| [migration-baseline.md](../docs/migration-baseline.md) | 旧站迁移前的功能与运行基线。核对历史行为时使用，环境细节以当前实际配置为准。 |
| [migration-verification.md](../docs/migration-verification.md) | 迁移阶段的验收记录与差异。排查旧路径、旧数据库兼容问题时查阅。 |
| [database-tables.md](../docs/database-tables.md) | 按模块列出生产 PostgreSQL 表的用途与读写入口。 |
| [library-and-catalog.md](../docs/library-and-catalog.md) | 图书格式、在线阅读和旧库转换步骤。 |
| [notebook-sync-contract.md](../docs/notebook-sync-contract.md) | 客户端和服务端共用的同步协议。 |
| [alexnote-sync-release.md](../docs/alexnote-sync-release.md) | 笔记本与博客同步的发布说明。 |
| [alexnote-updates.md](../docs/alexnote-updates.md) | Windows 更新包签名、分发和验证流程。 |
| [test-evaluation-2026-12-17.md](../docs/test-evaluation-2026-12-17.md) | 历史测试评估，当前结果以本次构建为准。 |
| [首页](home.png)、[书架](library-shelf.png)、[手机阅读](ebook-mobile.png) | 前台说明截图。 |
| [工作台](studio.png)、[文章列表](studio-posts.png)、[手机后台](studio-mobile.png) | 后台说明截图。 |

### 结构检查和隔离联调

| 文件 | 用途与修改提示 |
| --- | --- |
| [check-source-index.mjs](../scripts/check-source-index.mjs) | 核对跟踪文件、开发索引和生产表清单。 |
| [run-e2e-all.mjs](../scripts/run-e2e-all.mjs) | 启动隔离环境并汇总结果。需先生成前端 dist 和后端可执行 JAR。 |
| [e2e-isolated-stack.mjs](../scripts/e2e-isolated-stack.mjs) | 在临时目录创建 PostgreSQL 数据库，启动和关闭博客服务。 |
| [e2e-clients.mjs](../scripts/e2e-clients.mjs) | 管理独立笔记本客户端和测试报告。 |
| [e2e-helpers.mjs](../scripts/e2e-helpers.mjs) | 准备博客样本和场景共用的操作。 |
| [e2e-scenarios-local.mjs](../scripts/e2e-scenarios-local.mjs) | 本地编辑、导入导出和界面回归。 |
| [e2e-scenarios-sync.mjs](../scripts/e2e-scenarios-sync.mjs) | 配对、双向同步、冲突与重试场景。 |
| [cdp-browser.mjs](../scripts/cdp-browser.mjs) | 通过 Chrome DevTools 协议驱动浏览器。 |
| [sql.mjs](../scripts/sql.mjs) | 为测试数据中的 SQL 字面值转义。 |

## 5. Java 源码和测试

以下子包位于 `src/main/java/cn/alexb/blog/`。从浏览器地址查代码时先看 web 和 sync，从表名查 SQL 时先看 Mapper。

### 启动入口

| 文件 | 用途与修改提示 |
| --- | --- |
| [BlogApplication.java](../src/main/java/cn/alexb/blog/BlogApplication.java) | 解析启动参数。维护命令使用非 Web 模式，正常启动则按设置增加 Tomcat 监听入口。 |

### config 站点与 Web 配置

| 文件 | 用途与修改提示 |
| --- | --- |
| [BlogSettings.java](../src/main/java/cn/alexb/blog/config/BlogSettings.java) | 汇总 Spring 环境和旧版配置文件，定位数据目录、时区、局域网网卡与站点来源。Lan 记录封装网段。 |
| [WebConfiguration.java](../src/main/java/cn/alexb/blog/config/WebConfiguration.java) | 映射 /static/** 到类路径静态资源。上传内容由相应控制器按权限提供。 |

### web HTTP 请求入口

| 文件 | 用途与修改提示 |
| --- | --- |
| [AccountCenter.java](../src/main/java/cn/alexb/blog/web/AccountCenter.java) | 展示资料、头像、已验证邮箱、登录设备、改密和注销功能。 |
| [AccountRecovery.java](../src/main/java/cn/alexb/blog/web/AccountRecovery.java) | 邮箱验证、发送找回邮件及重置凭据。 |
| [ArticleShare.java](../src/main/java/cn/alexb/blog/web/ArticleShare.java) | 为公开文章生成可用于分享的站内水墨图，私密预览不提供分享图片。 |
| [CatalogPages.java](../src/main/java/cn/alexb/blog/web/CatalogPages.java) | 处理首页、列表、搜索、图书馆、归档及独立页。负责分页、关键词评分与结果片段。 |
| [BlogErrors.java](../src/main/java/cn/alexb/blog/web/BlogErrors.java) | 处理 /error，404 返回 Vue 页面模型，其余错误保留状态码并返回文本。 |
| [CommentThreads.java](../src/main/java/cn/alexb/blog/web/CommentThreads.java) | 关联登录读者与新评论，保护评论的归属和回复结构。 |
| [EditorialPages.java](../src/main/java/cn/alexb/blog/web/EditorialPages.java) | 文章新增、编辑、私密预览、Markdown 导入导出、版本浏览和检查接口。表单写入与版本逻辑委托 PostEditing。 |
| [HomeAccounts.java](../src/main/java/cn/alexb/blog/web/HomeAccounts.java) | 首页注册、登录、退出与个人导航接口。新账号是普通用户。导航以当前会话确定所属账号，版本不一致时拒绝覆盖。 |
| [PersonalTasks.java](../src/main/java/cn/alexb/blog/web/PersonalTasks.java) | 按当前账号读写同步待办，拒绝覆盖更新的修订。 |
| [HomeToolsPages.java](../src/main/java/cn/alexb/blog/web/HomeToolsPages.java) | 将网页搜索转为选定引擎的跳转，处理首页工具表单和专栏旧地址。 |
| [OfflinePages.java](../src/main/java/cn/alexb/blog/web/OfflinePages.java) | 提供离线书架、Service Worker 和对访客公开的正文快照。 |
| [Operations.java](../src/main/java/cn/alexb/blog/web/Operations.java) | 维护站长专用的审计列表、内容备份下载与恢复演练入口。 |
| [ReaderPages.java](../src/main/java/cn/alexb/blog/web/ReaderPages.java) | 处理文章正文、旧别名跳转、评论、媒体、网盘分享、RSS、JSON Feed、robots 和站点地图。后台预览也复用正文组装逻辑。 |
| [ReaderSubscriptions.java](../src/main/java/cn/alexb/blog/web/ReaderSubscriptions.java) | 查询当前用户仍可公开访问的评论回复和新文章，保存账号订阅及处理邮箱退订。 |
| [ReaderSync.java](../src/main/java/cn/alexb/blog/web/ReaderSync.java) | 按账号和条目键保存阅读及学习快照，以变更时间处理多设备合并。与 progress.js 同步约定字段。 |
| [ReadingMap.java](../src/main/java/cn/alexb/blog/web/ReadingMap.java) | 从公开文章及历史别名构建引用关系，生成图谱、专栏、文章反向引用和随机阅读入口。 |
| [SearchSuggestions.java](../src/main/java/cn/alexb/blog/web/SearchSuggestions.java) | 首页搜索联想与缓存。 |
| [SharedPostPreview.java](../src/main/java/cn/alexb/blog/web/SharedPostPreview.java) | 生成并验证会过期或可撤销的文章预览链接。 |
| [Studio.java](../src/main/java/cn/alexb/blog/web/Studio.java) | 后台登录、退出、工作台、密码修改及通用表单定义。Model 注册表是列表与编辑页共用的入口清单。 |
| [StudioLists.java](../src/main/java/cn/alexb/blog/web/StudioLists.java) | 处理模型列表的检索、筛选、日期层级、列展示、批量动作和下载链接。 |
| [StudioModels.java](../src/main/java/cn/alexb/blog/web/StudioModels.java) | 通用模型的表单定义、校验、关系更新、历史记录和删除确认，另处理网盘下载、公开网址设置等管理操作。 |
| [TrendBoards.java](../src/main/java/cn/alexb/blog/web/TrendBoards.java) | 提供摸鱼页与各平台热榜，按平台合并并发请求。维护固定来源、更新间隔、字段映射、可跳转域名和失效缓存。 |
| [WatchCatalog.java](../src/main/java/cn/alexb/blog/web/WatchCatalog.java) | 调用看剧AI 的公开日历，校验作品地址并按周缓存。提供固定 GitHub 版本的开放短片、播放地址和署名。 |

### service 业务规则

| 文件 | 用途与修改提示 |
| --- | --- |
| [BlogContent.java](../src/main/java/cn/alexb/blog/service/BlogContent.java) | 批量加载文章和关联的分类、标签、书目，生成模板可直接读取的显示字段。公开查询与后台按主键读取有不同可见范围。 |
| [HomeTools.java](../src/main/java/cn/alexb/blog/service/HomeTools.java) | 定义搜索引擎、显示模式、链接、模块和专栏配置。读写新旧首页设置表，给新站提供默认布局。 |
| [LifecycleCleanup.java](../src/main/java/cn/alexb/blog/service/LifecycleCleanup.java) | 清理过期速率、令牌和设备，可配置回收站、审计记录的保留期限。 |
| [NewsletterDelivery.java](../src/main/java/cn/alexb/blog/service/NewsletterDelivery.java) | 显式启用后为经验证且已订阅的邮箱发布文章更新，负责持久化队列、收件核对及投递重试。 |
| [PostDeletion.java](../src/main/java/cn/alexb/blog/service/PostDeletion.java) | 对照确认清单永久删除文章和专属关联，在同一事务中更新数据库和受影响的专栏。 |
| [PostDrafts.java](../src/main/java/cn/alexb/blog/service/PostDrafts.java) | 保存文章编辑工作副本，用版本校验拒绝过期写入。 |
| [PostEditing.java](../src/main/java/cn/alexb/blog/service/PostEditing.java) | 将表单转为文章记录。新文章可自动生成地址，正文、别名和标签在事务中写入，支持去重快照、版本比较与恢复。 |
| [Projects.java](../src/main/java/cn/alexb/blog/service/Projects.java) | 从公开 GitHub 仓库同步项目字段，并按模型处理删除时的关系清理。与 AssetStore 配合删除关联的磁盘文件。 |
| [PublicAddress.java](../src/main/java/cn/alexb/blog/service/PublicAddress.java) | 保存并解析用于站外分享、订阅和规范链接的站点根地址。与本地监听、后台登录来源分开管理。 |
| [SiteBackup.java](../src/main/java/cn/alexb/blog/service/SiteBackup.java) | 从数据库快照导出内容 ZIP，验证归档文件、校验值和内容引用。 |
| [SitePresentation.java](../src/main/java/cn/alexb/blog/service/SitePresentation.java) | 维护公告、公共 SEO 标题与默认描述以及维护模式设置。 |
| [StaticSiteExport.java](../src/main/java/cn/alexb/blog/service/StaticSiteExport.java) | 导出可单独打开的公开文章、独立页、项目目录和引用的公开图片。 |

### sync 笔记本同步

| 文件 | 用途与修改提示 |
| --- | --- |
| [NotebookSyncController.java](../src/main/java/cn/alexb/blog/sync/NotebookSyncController.java) | 客户端接口，处理同步、在线操作、网盘传输和导出。 |
| [NotebookSyncWebController.java](../src/main/java/cn/alexb/blog/sync/NotebookSyncWebController.java) | 会话登录的工作人员可在网页上配对和发起同步。 |
| [NotebookSyncAdvice.java](../src/main/java/cn/alexb/blog/sync/NotebookSyncAdvice.java) | 将同步接口异常转换为 JSON 响应。 |
| [NotebookSyncService.java](../src/main/java/cn/alexb/blog/sync/NotebookSyncService.java) | 验证设备和令牌，按快照和变更游标分页。 |
| [NotebookSyncStore.java](../src/main/java/cn/alexb/blog/sync/NotebookSyncStore.java) | 安装触发器，回填实体状态并读取当前业务行。 |
| [NotebookSyncMutations.java](../src/main/java/cn/alexb/blog/sync/NotebookSyncMutations.java) | 检查版本、处理重试并映射本地新建记录的主键。 |
| [NotebookSyncEvents.java](../src/main/java/cn/alexb/blog/sync/NotebookSyncEvents.java) | 以 SSE 唤醒客户端，定期清理过期变更。 |
| [NotebookSyncSqlErrors.java](../src/main/java/cn/alexb/blog/sync/NotebookSyncSqlErrors.java) | 将数据库约束错误转换为中文提示。 |

### dao 数据访问与迁移

| 文件 | 用途与修改提示 |
| --- | --- |
| [AuditTrail.java](../src/main/java/cn/alexb/blog/dao/AuditTrail.java) | 将受控数据库变更及审计事件放在同一个事务中。 |
| [Database.java](../src/main/java/cn/alexb/blog/dao/Database.java) | 管理 MyBatis 会话、JDBC 事务、结果类型转换和 JSON 编解码。 |
| [DatabaseSetup.java](../src/main/java/cn/alexb/blog/dao/DatabaseSetup.java) | 区分新库建表与旧库馆藏升级，维护内容类型和权限。初始化脚本从 resources/database 读取。 |
| [RetiredCatalog.java](../src/main/java/cn/alexb/blog/dao/RetiredCatalog.java) | 升级旧库时转换知识条目并清理退役结构。 |

### manager 存储与外部服务

| 文件 | 用途与修改提示 |
| --- | --- |
| [AccountAvatar.java](../src/main/java/cn/alexb/blog/manager/AccountAvatar.java) | 核对头像大小、尺寸和格式，重编码上传图像。 |
| [AccountMail.java](../src/main/java/cn/alexb/blog/manager/AccountMail.java) | 一次性令牌、已验证邮箱和邮件网关调用。 |
| [Analytics.java](../src/main/java/cn/alexb/blog/manager/Analytics.java) | 累计每日阅读量，生成工作台趋势和热门文章。根据配置使用关系库或 MongoDB。 |
| [AssetArchive.java](../src/main/java/cn/alexb/blog/manager/AssetArchive.java) | 备份与恢复可选的 MongoDB 日访问量，网盘与关系库独立备份。 |
| [AssetStore.java](../src/main/java/cn/alexb/blog/manager/AssetStore.java) | 保存网盘文件和元数据。磁盘写入与数据库登记失败时要处理残留文件。 |
| [BoardCache.java](../src/main/java/cn/alexb/blog/manager/BoardCache.java) | 读取和写入 Redis 的公共榜单快照，连接故障时短暂退避。 |
| [EquationRenderer.java](../src/main/java/cn/alexb/blog/manager/EquationRenderer.java) | 负责创建、重置和关闭 Node 进程。仅用于数学公式，超时后重建子进程。 |

### security 会话与权限

| 文件 | 用途与修改提示 |
| --- | --- |
| [AccountDevices.java](../src/main/java/cn/alexb/blog/security/AccountDevices.java) | 查询和撤销登录设备，会话与登录时的凭据版本绑定。 |
| [AdminRoles.java](../src/main/java/cn/alexb/blog/security/AdminRoles.java) | 管理账号与角色的权限边界、角色模板和兼容初始化。 |
| [LoginGuard.java](../src/main/java/cn/alexb/blog/security/LoginGuard.java) | 为首页与后台登录统一实现限速、锁定、注册策略和 TOTP。 |
| [SessionGate.java](../src/main/java/cn/alexb/blog/security/SessionGate.java) | 请求进入控制器前处理账号、访问入口和表单提交检查。内部 Account 提供当前请求可用的权限视图。 |

### view 页面渲染

| 文件 | 用途与修改提示 |
| --- | --- |
| [Markdown.java](../src/main/java/cn/alexb/blog/view/Markdown.java) | 解析 Markdown，生成正文、锚点目录、代码与数学公式，并提供链接提取和阅读时长估算。 |
| [Pages.java](../src/main/java/cn/alexb/blog/view/Pages.java) | 将当前请求的页面数据、元信息、视图名称和缓存头交给前端。 |
| [StudioDisplay.java](../src/main/java/cn/alexb/blog/view/StudioDisplay.java) | 集中格式化分享地址、日期与文件大小，编辑表单和列表分别调用。 |

### document 文章格式转换

| 文件 | 用途与修改提示 |
| --- | --- |
| [ContentExports.java](../src/main/java/cn/alexb/blog/document/ContentExports.java) | 编码可下载的文章文件，复用文章元数据并校验文件格式。 |
| [ContentImports.java](../src/main/java/cn/alexb/blog/document/ContentImports.java) | 把 HTML、DOCX 和单篇 Notion ZIP 的正文转换为草稿文本与元数据。 |

### command 运维命令

| 文件 | 用途与修改提示 |
| --- | --- |
| [Maintenance.java](../src/main/java/cn/alexb/blog/command/Maintenance.java) | ApplicationRunner 处理 check、建库、升级、管理员引导、清理过期记录和资产归档等命令。 |

### util 通用工具

| 文件 | 用途与修改提示 |
| --- | --- |
| [ExternalUrls.java](../src/main/java/cn/alexb/blog/util/ExternalUrls.java) | 公开外链校验和规范化。 |

### 前后端集成测试支持

| 文件 | 作用 |
| --- | --- |
| [PostgresFixture.java](../src/test/java/cn/alexb/blog/support/PostgresFixture.java) | 在临时目录创建和停止独立测试集群。 |
| [FrontendFixture.java](../src/test/java/cn/alexb/blog/support/FrontendFixture.java) | 将 Vue 组件与随机端口上的测试 API 配对。 |

### 自动化测试

`src/test/java/cn/alexb/blog/`  与生产代码同包，允许直接验证包内服务。

| 文件 | 用途与修改提示 |
| --- | --- |
| [SearchSuggestionsTest.java](../src/test/java/cn/alexb/blog/web/SearchSuggestionsTest.java) | 联想词接口、异常与缓存回归。 |
| [ExternalUrlsTest.java](../src/test/java/cn/alexb/blog/util/ExternalUrlsTest.java) | 外部地址校验与规范化测试。 |
| [AdminEntryTest.java](../src/test/java/cn/alexb/blog/security/AdminEntryTest.java) | 用模拟请求验证不同入口的访问和跳转约定，覆盖公开网址与本机表单来源。 |
| [LegacyDatabaseTest.java](../src/test/java/cn/alexb/blog/dao/LegacyDatabaseTest.java) | 在临时 PostgreSQL 旧库和随机端口上启动真实站点，验证前台、发布、登录、分享、评论及阅读进度等行为。 |
| [RetiredCatalogTest.java](../src/test/java/cn/alexb/blog/dao/RetiredCatalogTest.java) | 验证旧知识条目迁移和清理结果。 |
| [TrendBoardsTest.java](../src/test/java/cn/alexb/blog/web/TrendBoardsTest.java) | 用离线数据和可控时钟测试热榜解析、重复请求、来源失败与缓存过期，不依赖网络。 |
| [WatchCatalogTest.java](../src/test/java/cn/alexb/blog/web/WatchCatalogTest.java) | 覆盖日历解析、GitHub 播放出处、缓存共享和跨周失效。 |
| [AccountCenterTest.java](../src/test/java/cn/alexb/blog/web/AccountCenterTest.java) | 用临时库和模拟邮件网关验证账号及评论管理流程。 |
| [ContentImportsTest.java](../src/test/java/cn/alexb/blog/document/ContentImportsTest.java) | 检验常用迁移格式、压缩包解压限制与文档解析边界。 |
| [ContentExportsTest.java](../src/test/java/cn/alexb/blog/document/ContentExportsTest.java) | 校验下载格式、正文和导入时可恢复的元数据。 |
| [LifecycleCleanupTest.java](../src/test/java/cn/alexb/blog/service/LifecycleCleanupTest.java) | 验证过期记录清理、回收站保留期和默认保护。 |
| [SeriesProfileTest.java](../src/test/java/cn/alexb/blog/service/SeriesProfileTest.java) | 验证旧专栏兼容、永久地址、重复校验和公开封面限制。 |
| [EbookImportTest.java](../src/test/java/cn/alexb/blog/document/EbookImportTest.java) | 验证电子书格式、章节解析与文件校验。 |
| [SourceConventionsTest.java](../src/test/java/cn/alexb/blog/convention/SourceConventionsTest.java) | 用 JDK 编译器语法树检查具名类型、枚举值、字段、方法、参数和异常的文档。错误报告包含文件和行号。 |
| [NotebookSyncIntegrationTest.java](../src/test/java/cn/alexb/blog/sync/NotebookSyncIntegrationTest.java) | 验证同步接口、幂等、并发提交和设备隔离。 |

### 测试 SQL 映射

`src/test/resources/mapper/`

| 文件 | 用途与修改提示 |
| --- | --- |
| [AccountCenterTestMapper.xml](../src/test/resources/mapper/AccountCenterTestMapper.xml) | 为账号测试准备用户、验证记录和断言数据。 |
| [LegacyDatabaseTestMapper.xml](../src/test/resources/mapper/LegacyDatabaseTestMapper.xml) | 建立旧站样例，验证迁移和写入结果，用触发器模拟批量删除失败。 |
| [NotebookSyncIntegrationTestMapper.xml](../src/test/resources/mapper/NotebookSyncIntegrationTestMapper.xml) | 创建同步测试数据，模拟交错提交并查询测试结果。 |
| [LifecycleCleanupTestMapper.xml](../src/test/resources/mapper/LifecycleCleanupTestMapper.xml) | 准备有效和过期记录，统计清理后各表剩余行数。 |

### 测试数据结构

`src/test/resources/`  仅测试类路径加载的夹具。

| 文件 | 用途与修改提示 |
| --- | --- |
| [legacy-schema.sql](../src/test/resources/legacy-schema.sql) | 历史站点的建表结构，供 LegacyDatabaseTest 在临时库准备样例。它与新库结构的差异是测试条件，不能用来初始化正式库。 |

### 新增 Java 代码的检查要求

按《Java开发手册》v1.5.0 华山版正文第 21 至 22 页的注释规约，具名类型、类字段、方法、构造器及枚举值使用 Javadoc。方法说明应写明业务结果和边界条件，参数、返回值及声明的异常按签名记录。record 组件用所属类型的 `@param` 描述。方法内部只解释必要的原因、事务边界和回退条件，单行注释放在语句上方。

`SourceConventionsTest` 在构建时检查 Java 文件名、包路径、启动根包、单行 120 字符上限和制表符。每个文件只放一个同名顶层类型。注释检查覆盖署名、创建日期、泛型及普通参数、record 组件、返回值和声明异常。单独运行可执行 `mvn.cmd "-Dtest=SourceConventionsTest" test`。语义是否准确仍需通过代码评审确认，尤其是无数据时的行为、权限范围和事务时点。

**历史署名**　HomeTools、ReaderSync 和 ReadingMap 的原始文件未署名，按项目所有者指定补记为 AlexB。其他原有署名保持不变。原文件已有明确日期时优先保留，其余旧类型以当前工作区的文件创建日补录，嵌套类型沿用外层文件日期。此日期不等同于可核验的首次提交日期。

## 6. 前端源码

### 工具链与入口

`frontend/`  前端工程，包含独立页面、组件、路由、交互和样式。

| 文件 | 用途与修改提示 |
| --- | --- |
| [package.json](../frontend/package.json) | 管理 JavaScript 依赖与开发、构建和启动命令。 |
| [package-lock.json](../frontend/package-lock.json) | npm 锁文件，固定传递依赖与校验信息。通过 npm 更新，与 package.json 一并维护。 |
| [vite.config.js](../frontend/vite.config.js) | 配置 Vue 单文件组件、开发代理和浏览器入口。 |

### 浏览器入口和独立服务

| 文件 | 用途 |
| --- | --- |
| [index.html](../frontend/index.html) | Vite HTML 入口，提供挂载点和主题加载顺序。 |
| [router/index.js](../frontend/src/router/index.js) | 路由匹配、翻页、搜索及切换条件时取消过时请求。 |
| [api/pages.js](../frontend/src/api/pages.js) | 请求同源 JSON 页面模型。 |
| [assets.js](../frontend/src/assets.js) | Vue 挂载后按需引入有依赖顺序的控件。 |
| [server/index.js](../frontend/server/index.js) | 对外提供 dist 内的生产资源并转发业务请求。 |
| [server/gateway.js](../frontend/server/gateway.js) | 为 API、文件、重定向和原生表单保留同源路径。 |
| [server/document.js](../frontend/server/document.js) | 组装 SEO 信息、样式和初始 JSON。 |
| [server/desktop.js](../frontend/server/desktop.js) | Windows 统一启动入口，管理本机、局域网和 FRP 代理。 |
| [check-alexnote.js](../frontend/server/check-alexnote.js) | 校验发布清单的签名和安装包摘要。 |
| [alexnote-key.json](../frontend/server/alexnote-key.json) | 更新验签公钥，与客户端信任的密钥配套。 |
| [latest.json](../frontend/public/static/alexnote/windows-x64/latest.json) | 签名更新清单。对应 ZIP 按版本与摘要命名，位于[同一发布目录](../frontend/public/static/alexnote/windows-x64/)。 |
| [test/component.js](../frontend/test/component.js)、[test/site.js](../frontend/test/site.js) | 为 Java 集成测试生成组件快照，生产构建独立运行。 |
| [annotations.js](../frontend/src/interactions/annotations.js) | 原有选区实验代码，未绑定到文章页。 |

### 共用逻辑

`frontend/src/`  Vue 组件和浏览器交互。

| 文件 | 用途与修改提示 |
| --- | --- |
| [main.js](../frontend/src/main.js) | 读取页面模型、合并阅读进度、挂载 Vue 和原生控件。 |
| [vue-model.js](../frontend/src/vue-model.js) | 注册布局、活动页面和子组件，提供兼容模板的日期、链接与字段函数。新增页面交互在这里绑定 setup 状态。 |
| [home-model.js](../frontend/src/home-model.js) | 首页和后台共用的导航结构、模块名称、排序和导出。 |
| [icons.js](../frontend/src/icons.js) | 为首页、其他栏目和写作后台注册相同的线性图标。 |
| [portal.js](../frontend/src/portal.js) | 首页的布局、场景解码、时钟、搜索、快捷键和工具对话框。通过首页数据模型读取各模块名称。 |
| [portal-tools.js](../frontend/src/portal-tools.js) | 便签、待办、番茄钟和文本转换。用户开启同步后，通过账号接口交换待办。 |
| [account.js](../frontend/src/account.js) | 处理注册、登录和退出表单，封装个人导航同步请求与错误信息。 |
| [moyu.js](../frontend/src/moyu.js) | 按平台获取榜单、跨平台搜索并处理分类、置顶、展开和重试。 |
| [kanju.js](../frontend/src/kanju.js) | 管理播出日期、片目筛选、短剧切换、片单和本机打开记录。 |
| [watch-player.js](../frontend/src/watch-player.js) | 只在看剧页加载，通过 HLS.js 播放从 GitHub 清单选取的公开分片，并支持 MP4 备用地址。 |
| [shortcuts.js](../frontend/src/shortcuts.js) | 合并站长入口与个人排序，处理分组、导入导出及状态检查。改动备份字段时要兼容旧文件。 |
| [progress.js](../frontend/src/progress.js) | 区分访客和账号的本机记录，首屏合并服务器快照并重试未同步的更新。与 ReaderSync 的键名和时间单位配套。 |
| [task-list.js](../frontend/src/task-list.js) | 按字段合并本地、基线和远端待办。与笔记本共用相同实现。 |
| [reading.js](../frontend/src/reading.js) | 管理正文阅读偏好、文章引用图谱检索及中心节点。图谱连线数据来自 ReadingMap。 |

### 页面交互

`frontend/src/interactions/`  页面级脚本。部分由 Vite 单独输出，部分通过 vue-model 或 portal 引用。

| 文件 | 用途与修改提示 |
| --- | --- |
| [drive-share.js](../frontend/src/interactions/drive-share.js) | 后台网盘列表和详情页共用的分享链接复制控件。地址和是否过期由服务端决定。 |
| [header.js](../frontend/src/interactions/header.js) | 前台移动导航、前后台共用的弹出菜单和键盘焦点处理。 |
| [studio-navigation.js](../frontend/src/interactions/studio-navigation.js) | 对后台已授权入口分组，管理桌面侧栏收起状态和手机抽屉的键盘焦点。 |
| [list-filters.js](../frontend/src/interactions/list-filters.js) | 管理后台筛选分组，窄屏支持顶部折叠。 |
| [studio-list.js](../frontend/src/interactions/studio-list.js) | 处理列表批量选择、计数和动作提交。 |
| [article-links.js](../frontend/src/interactions/article-links.js) | 按标题检索已发布内容，在正文选区插入可选的 Markdown 互链。 |
| [editor.js](../frontend/src/interactions/editor.js) | Markdown 编辑、实时预览、站内链接插入和按作者保存工作副本。 |
| [book-upload.js](../frontend/src/interactions/book-upload.js) | 在书目表单提交前检查文件大小。 |
| [editorial.js](../frontend/src/interactions/editorial.js) | 发布前调用预检接口，显示摘要、图片、链接等问题，处理作者的继续提交选择。 |
| [hero-background.js](../frontend/src/interactions/hero-background.js) | 首屏绘制前恢复已选背景与色调，图片切换交给 portal.js。 |
| [home-tools-admin.js](../frontend/src/interactions/home-tools-admin.js) | 首页管理表单的校验、模块与专栏排序、配置导入导出。部分字段与公共首页共用。 |
| [motion.js](../frontend/src/interactions/motion.js) | 合并滚动更新，控制顶部进度、回到顶部、目录高亮与入场效果。遵循系统减弱动态效果设置。 |
| [reading-list.js](../frontend/src/interactions/reading-list.js) | 收藏、最近阅读、滚动位置保存与跳转。读取正文页及收藏列表的 data-reading-* 标记。 |
| [site.js](../frontend/src/interactions/site.js) | 处理窄屏目录、代码复制、文章分享、站内命令面板和评论回复。 |
| [site-settings.js](../frontend/src/interactions/site-settings.js) | 站点导航与社交链接的表单行编辑、排序和介绍预览。 |
| [theme.js](../frontend/src/interactions/theme.js) | 在首屏样式加载前读取主题，处理明暗、定时和系统切换。前台和后台共用。 |
| [notebook-sync.js](../frontend/src/interactions/notebook-sync.js) | 管理网页配对、同步请求和设备反馈。 |

## 7. 数据库、电子书与 Vue 模板

### 服务器专用资源

[scenes.html](../src/main/resources/scenes.html) 存放摄影目录及署名。公式进程使用 [equation.cjs](../src/main/resources/math/equation.cjs)、[KaTeX](../src/main/resources/math/katex.min.js) 和[许可](../src/main/resources/math/LICENSE)。服务端生成分享图与静态导出时使用[大图](../src/main/resources/static/blog/yunqi/lake-1600.webp)、[小图](../src/main/resources/static/blog/yunqi/lake-960.webp)和[阅读样式](../src/main/resources/static/blog/pwa/reader.css)。旧后台的国际化地址仍提供[控件词典](../src/main/resources/static/blog/admin-i18n.js)。

### 运行参数

`src/main/resources/`  应用运行时资源。Maven 会将此目录内的文件按相对路径复制到类路径。

| 文件 | 用途与修改提示 |
| --- | --- |
| [application.properties](../src/main/resources/application.properties) | Spring Boot 默认地址、端口、会话、文件上传上限和缓存策略。业务数据库与工作目录另由 BlogSettings 解析。 |

### 业务 SQL 映射

`src/main/resources/mapper/`

| 文件 | 用途与修改提示 |
| --- | --- |
| [AccountCenterMapper.xml](../src/main/resources/mapper/AccountCenterMapper.xml) | 读写账号资料、头像、密码，注销时清理账号关联数据。 |
| [AccountDevicesMapper.xml](../src/main/resources/mapper/AccountDevicesMapper.xml) | 登记登录设备、更新活跃时间、撤销设备并清理过期记录。 |
| [AccountMailMapper.xml](../src/main/resources/mapper/AccountMailMapper.xml) | 保存邮箱验证和找回密码令牌，使用后使令牌失效。 |
| [AdminRolesMapper.xml](../src/main/resources/mapper/AdminRolesMapper.xml) | 补齐后台权限项，查询角色模板和账号管理权限。 |
| [AnalyticsMapper.xml](../src/main/resources/mapper/AnalyticsMapper.xml) | 写入每日访问量，读取工作台趋势、热门文章和运行统计。 |
| [ArticleShareMapper.xml](../src/main/resources/mapper/ArticleShareMapper.xml) | 为分享图片读取已公开的文章标题和站点信息。 |
| [AuditTrailMapper.xml](../src/main/resources/mapper/AuditTrailMapper.xml) | 写入操作审计事件，查询对象的历史操作。 |
| [BlogContentMapper.xml](../src/main/resources/mapper/BlogContentMapper.xml) | 读取站点信息、公开文章、置顶列表、分类、标签、书目和公开项目。 |
| [CatalogPagesMapper.xml](../src/main/resources/mapper/CatalogPagesMapper.xml) | 读取列表分类绑定、可搜索独立页、书目、友链和历史地址。 |
| [CommentThreadsMapper.xml](../src/main/resources/mapper/CommentThreadsMapper.xml) | 保存评论归属，核对回复对象，查询、撤回、审核和清理评论。 |
| [DatabaseMapper.xml](../src/main/resources/mapper/DatabaseMapper.xml) | 配置数据库连接、补齐基础表，提供通用插入和按主键更新。 |
| [DatabaseSetupMapper.xml](../src/main/resources/mapper/DatabaseSetupMapper.xml) | 检测旧表和字段，迁移馆藏、置顶、媒体及旧学习路线数据。 |
| [EditorialPagesMapper.xml](../src/main/resources/mapper/EditorialPagesMapper.xml) | 读取编辑基线、文章版本、引用目标和导入所需的书目。 |
| [HomeAccountsMapper.xml](../src/main/resources/mapper/HomeAccountsMapper.xml) | 注册普通用户，按账号和修订号保存个人导航及同步待办。 |
| [HomeToolsMapper.xml](../src/main/resources/mapper/HomeToolsMapper.xml) | 读写全站首页工具和布局配置，迁移旧站默认值。 |
| [HomeToolsPagesMapper.xml](../src/main/resources/mapper/HomeToolsPagesMapper.xml) | 为设置表单查询可选文章，维护专栏旧地址跳转。 |
| [LifecycleCleanupMapper.xml](../src/main/resources/mapper/LifecycleCleanupMapper.xml) | 发布已到期的定时文章，清理过期凭据、限速计数和审计记录。 |
| [LoginGuardMapper.xml](../src/main/resources/mapper/LoginGuardMapper.xml) | 记录登录失败、锁定和动态验证码使用情况，写入安全事件。 |
| [MaintenanceMapper.xml](../src/main/resources/mapper/MaintenanceMapper.xml) | 为命令行检查、管理员初始化和项目同步提供数据。 |
| [NotebookSyncMapper.xml](../src/main/resources/mapper/NotebookSyncMapper.xml) | 同步表、触发器、令牌、设备、变更分页和写入回执。 |
| [NewsletterDeliveryMapper.xml](../src/main/resources/mapper/NewsletterDeliveryMapper.xml) | 将文章通知加入发件队列，核对订阅状态并记录投递或重试结果。 |
| [OfflinePagesMapper.xml](../src/main/resources/mapper/OfflinePagesMapper.xml) | 读取访客可见的文章，供离线快照使用。 |
| [OperationsMapper.xml](../src/main/resources/mapper/OperationsMapper.xml) | 后台按条件查询审计事件。 |
| [PagesMapper.xml](../src/main/resources/mapper/PagesMapper.xml) | 为阅读清单查询公开文章的当前路径和历史别名。 |
| [PostDeletionMapper.xml](../src/main/resources/mapper/PostDeletionMapper.xml) | 永久删除文章及其关联，更新专栏并记录外部访问量清理任务。 |
| [PostDraftsMapper.xml](../src/main/resources/mapper/PostDraftsMapper.xml) | 按作者和文章读写工作副本，检查修订号并清理已提交的副本。 |
| [PostEditingMapper.xml](../src/main/resources/mapper/PostEditingMapper.xml) | 校验文章关联和别名，维护标签、置顶、版本快照与恢复数据。 |
| [PostMapper.xml](../src/main/resources/mapper/PostMapper.xml) | 按分类、书目或标签找出受影响的文章，供后台列表与编辑页保存快照。 |
| [ProjectsMapper.xml](../src/main/resources/mapper/ProjectsMapper.xml) | 处理通用对象删除及关联清理，包括评论、用户组和权限关系。 |
| [PublicAddressMapper.xml](../src/main/resources/mapper/PublicAddressMapper.xml) | 保存与读取公开站点根地址。 |
| [ReaderPagesMapper.xml](../src/main/resources/mapper/ReaderPagesMapper.xml) | 解析文章旧地址，查询网盘分享、旧图片引用和站点地图条目。 |
| [ReaderSubscriptionsMapper.xml](../src/main/resources/mapper/ReaderSubscriptionsMapper.xml) | 保存通知偏好、订阅和退订，读取已审核回复及公开文章。 |
| [ReaderSyncMapper.xml](../src/main/resources/mapper/ReaderSyncMapper.xml) | 读写账号的阅读进度、收藏、稍后读和专栏订阅状态。 |
| [ReadingMapMapper.xml](../src/main/resources/mapper/ReadingMapMapper.xml) | 用历史别名解析文章引用，并处理专栏旧地址跳转。 |
| [SessionGateMapper.xml](../src/main/resources/mapper/SessionGateMapper.xml) | 查询会话所属用户及权限，更新登录时间和请求限速计数。 |
| [SharedPostPreviewMapper.xml](../src/main/resources/mapper/SharedPostPreviewMapper.xml) | 创建和撤销临时预览，按凭证摘要查找有效快照。 |
| [SiteBackupMapper.xml](../src/main/resources/mapper/SiteBackupMapper.xml) | 设置导出事务隔离级别，读取备份表、别名、评论及网盘清单。 |
| [SitePresentationMapper.xml](../src/main/resources/mapper/SitePresentationMapper.xml) | 读写公告、标题模板、默认描述和维护模式。 |
| [StaticSiteExportMapper.xml](../src/main/resources/mapper/StaticSiteExportMapper.xml) | 读取生成静态网站所需的公开文章、独立页、链接和站点资料。 |
| [StudioListsMapper.xml](../src/main/resources/mapper/StudioListsMapper.xml) | 为后台列表取数，处理筛选、批量发布、置顶和可见性修改。 |
| [StudioMapper.xml](../src/main/resources/mapper/StudioMapper.xml) | 读取工作台文章与评论统计，处理后台改密和失败计数清理。 |
| [StudioModelsMapper.xml](../src/main/resources/mapper/StudioModelsMapper.xml) | 查询后台编辑对象，校验重名，维护关联、分享、历史和跳转。 |

### 建表脚本

`src/main/resources/database/`  只在显式初始化空库时执行的数据库脚本，改表时要另处理已有站点的升级。

| 文件 | 用途与修改提示 |
| --- | --- |
| [postgresql.sql](../src/main/resources/database/postgresql.sql) | PostgreSQL 空库的 public 表、标识列、关联约束与索引。 |

建表加载器按英文分号切分语句。新增 SQL 注释时，勿在注释内部使用英文分号。旧库兼容测试应保留专用结构。

### 图书馆与在线阅读

[格式与数据升级](library-and-catalog.md) · [EbookImport.java](../src/main/java/cn/alexb/blog/document/EbookImport.java) · [EpubImport.java](../src/main/java/cn/alexb/blog/document/EpubImport.java) · [EbookShelf.java](../src/main/java/cn/alexb/blog/service/EbookShelf.java) · [EbookMapper.xml](../src/main/resources/mapper/EbookMapper.xml) · [EbookReader.java](../src/main/java/cn/alexb/blog/web/EbookReader.java) · [阅读器组件](../frontend/src/reader/EbookReader.vue)

上传的书籍由 EbookImport 识别格式，EPUB 交给 EpubImport 拆章。EbookShelf 通过 EbookMapper 保存原件、分章和版本。EbookReader 按权限提供文件、章节和进度接口。

| 阅读器文件 | 用途 |
| --- | --- |
| [shelf.js](../frontend/src/reader/shelf.js) | 按账号和书籍版本筛选本机续读记录。 |
| [pdf.js](../frontend/src/reader/pdf.js) | 加载 PDF 并按页渲染。 |
| [kindle-worker.js](../frontend/src/reader/kindle-worker.js) | 在工作线程中解析 Kindle 电子书。 |
| [kindle.js](../frontend/src/reader/kindle.js) | 过滤解析后的正文，只允许本地插图。 |
| [ebook.css](../frontend/src/reader/ebook.css) | 阅读区排版与窄屏工具栏。 |

### 前台与后台模板

`frontend/src/views/`  Vue 页面位于 views，共享组件位于 components，由 Vite 编译。

| 文件 | 用途与修改提示 |
| --- | --- |
| [blog-base.vue](../frontend/src/components/blog-base.vue) | 公共页面外壳，包含品牌、导航、主题开关、活动页面占位和页脚。 |
| [site-wordmark.vue](../frontend/src/components/site-wordmark.vue) | 前后台共用的站点头像、字标、印章和自定义名称。 |
| [blog-home.vue](../frontend/src/views/blog-home.vue) | 起始页，包含搜索栏、快捷入口、阅读卡片、可排序模块与工具对话框。由 portal.js 管理交互。 |
| [blog-post.vue](../frontend/src/views/blog-post.vue) | 文章与私密预览共用的正文页，含目录、阅读设置、章节、收藏、引用和评论。 |
| [blog-list.vue](../frontend/src/views/blog-list.vue) | 文章、笔记、分类、归档详情及站内搜索共用的列表和分页布局。 |
| [blog-entry.vue](../frontend/src/components/blog-entry.vue) | 普通列表中的单条记录，显示标题、发布日期、分类、摘要和相关标签。 |
| [notebook-sync-button.vue](../frontend/src/components/notebook-sync-button.vue) | 前后台共用的同步按钮和状态提示。 |
| [blog-search_result.vue](../frontend/src/components/blog-search_result.vue) | 搜索命中的条目，组合标题、摘要片段和阅读链接。 |
| [blog-search_fragments.vue](../frontend/src/components/blog-search_fragments.vue) | 按服务端的命中标记输出普通文本与高亮片段，避免拼接任意 HTML。 |
| [blog-archive.vue](../frontend/src/views/blog-archive.vue) | 按月份跳转至相应时段的公开记录。 |
| [blog-taxonomy.vue](../frontend/src/views/blog-taxonomy.vue) | 分类或标签索引，展示条目数量与详情链接。 |
| [blog-library.vue](../frontend/src/views/blog-library.vue) | 书架与书目详情共用模板，展示读书状态及馆藏文章。 |
| [blog-ebook.vue](../frontend/src/views/blog-ebook.vue) | 挂载阅读器并传入当前书籍和进度。 |
| [blog-moyu.vue](../frontend/src/views/blog-moyu.vue) | 摸鱼页的标题、搜索框、榜单、来源链接与异常提示。 |
| [blog-kanju.vue](../frontend/src/views/blog-kanju.vue) | 看剧页的浏览分区、日历、影片列表和来源跳转。 |
| [blog-map.vue](../frontend/src/views/blog-map.vue) | 呈现文章引用关系、关键词筛选和专栏入口。图形交互由 reading.js 负责。 |
| [blog-reading_list.vue](../frontend/src/views/blog-reading_list.vue) | 收藏分组、最近阅读、稍后读和本机自动续读设置，条目由浏览器脚本填充。 |
| [blog-account-center.vue](../frontend/src/views/blog-account-center.vue) | 用户资料、头像、密码、登录设备和注销操作表单。 |
| [blog-account-subscriptions.vue](../frontend/src/views/blog-account-subscriptions.vue) | 订阅设置、站内评论与文章通知、邮件退订确认。 |
| [blog-account-recovery.vue](../frontend/src/views/blog-account-recovery.vue) | 从邮件链接确认地址或重设密码的页面。 |
| [blog-privacy.vue](../frontend/src/views/blog-privacy.vue) | 展示本站 Cookie、账号及浏览统计说明。 |
| [blog-series.vue](../frontend/src/views/blog-series.vue) | 展示专栏目录、章节和仅当前账号可见的订阅及阅读进度。 |
| [admin-shared_preview.vue](../frontend/src/views/admin-shared_preview.vue) | 创建、查看和撤销带有效期的文章预览地址。 |
| [admin-comment_reply.vue](../frontend/src/views/admin-comment_reply.vue) | 审核人员回复已公开顶级评论的表单。 |
| [admin-backup.vue](../frontend/src/views/admin-backup.vue) | 下载便携包、提交备份校验并查看演练结果。 |
| [admin-audit.vue](../frontend/src/views/admin-audit.vue) | 对审计事件按对象筛选及分页。 |
| [admin-presentation.vue](../frontend/src/views/admin-presentation.vue) | 编辑站点公告、标题模板、搜索展示和维护模式。 |
| [blog-page.vue](../frontend/src/views/blog-page.vue) | 站点介绍与 Markdown 独立页的公共正文布局。 |
| [blog-projects.vue](../frontend/src/views/blog-projects.vue) | 公开项目的说明、技术栈和项目链接。 |
| [blog-links.vue](../frontend/src/views/blog-links.vue) | 根据后台设置展示友链与站点说明。 |
| [html-error.vue](../frontend/src/views/html-error.vue) | 保留前台导航与返回入口的站点错误页。 |
| [admin-shell.vue](../frontend/src/components/admin-shell.vue) | 后台布局，组合工作台头部、面包屑、消息和当前表单或列表。 |
| [admin-header.vue](../frontend/src/components/admin-header.vue) | 后台品牌、账号操作、前台跳转与权限相关导航。 |
| [admin-login.vue](../frontend/src/views/admin-login.vue) | 后台登录表单，提交服务端给出的目标路径及表单令牌。 |
| [admin-studio_index.vue](../frontend/src/views/admin-studio_index.vue) | 写作工作台，显示写作入口、稿件数量、审核项和访问统计。 |
| [admin-app.vue](../frontend/src/views/admin-app.vue) | 内容管理的模型入口索引，按权限显示查看与新增操作。 |
| [admin-list.vue](../frontend/src/views/admin-list.vue) | 模型列表、搜索、筛选、列展示、批量操作和分页。 |
| [admin-notebook_sync.vue](../frontend/src/views/admin-notebook_sync.vue) | 工作人员管理配对令牌与同步设备。 |
| [admin-form.vue](../frontend/src/views/admin-form.vue) | 后台通用录入表单，承载文章编辑、上传、关联对象及只读字段。 |
| [admin-home_tools.vue](../frontend/src/views/admin-home_tools.vue) | 站长设置公共导航、首页模块、搜索模式、背景和专栏的表单。 |
| [admin-import.vue](../frontend/src/views/admin-import.vue) | Markdown 导入与馆藏上传入口，可选择关联书目。 |
| [admin-versions.vue](../frontend/src/views/admin-versions.vue) | 一篇文章的历史快照列表，进入单个版本查看差异。 |
| [admin-version_diff.vue](../frontend/src/views/admin-version_diff.vue) | 对照当前稿与历史版本，展示可恢复字段、正文变化和恢复表单。 |
| [admin-confirm.vue](../frontend/src/views/admin-confirm.vue) | 后台删除确认页，提交已选对象及表单校验信息。 |
| [admin-history.vue](../frontend/src/views/admin-history.vue) | 指定对象的后台操作记录及空状态。 |
| [admin-message.vue](../frontend/src/views/admin-message.vue) | 已完成操作的结果提示与后续返回入口。 |
| [native.json](../frontend/src/native.json) | 场景元数据、阅读条目和 Markdown 工具栏的原生 HTML 模板。由 Java 解析，并在浏览器挂载后还原，须保持合法 JSON。 |
| [THIRD-PARTY-NOTICES.txt](../frontend/THIRD-PARTY-NOTICES.txt) | 前端依赖的第三方版权和授权声明，随依赖版本更新并一同分发。 |

## 8. 样式、图片、字体和第三方资源

### 站点样式与脚本

`frontend/public/static/blog/`  业务样式和固定素材。资源按 server/document.js 指定的次序加载，后面的主题规则可覆盖基础样式。

| 文件 | 用途与修改提示 |
| --- | --- |
| [admin-i18n.js](../frontend/public/static/blog/admin-i18n.js) | 后台日期和多选控件使用的中文词典、复数和日期格式化工具。 |
| [palette.css](../frontend/public/static/blog/palette.css) | 前后台共用色值、字体、字标、印章、山水和明暗主题。修改基础字体和主题色先查这里。 |
| [site.css](../frontend/public/static/blog/site.css) | 前台布局、菜单、列表、表单和正文的基础规则，也包含打印与窄屏规则。 |
| [hero-background.css](../frontend/public/static/blog/hero-background.css) | 摄影背景与主色调的映射，保留旧背景 ID 与自定义图片的取色结果。 |
| [motion.css](../frontend/public/static/blog/motion.css) | 导航、滚动提示、内容进入、主题过渡与减弱动态效果的样式。 |
| [portal.css](../frontend/public/static/blog/portal.css) | 首页布局、工具弹窗、文章阅读设置及图谱等基础组件的样式。 |
| [moyu.css](../frontend/public/static/blog/moyu.css) | 摸鱼榜单的多栏布局、排序数字、平台图章、明暗主题和移动适配。 |
| [kanju.css](../frontend/public/static/blog/kanju.css) | 看剧页的周历、海报、状态反馈和桌面及手机布局。 |
| [yunqi.css](../frontend/public/static/blog/yunqi.css) | 水墨主题的公共页头、栏目标题和响应式尺寸。 |
| [yunqi-home.css](../frontend/public/static/blog/yunqi-home.css) | 云起首页的诗句、山水画幅、快捷入口、置顶文章与续读卡片排版。 |
| [yunqi-reader.css](../frontend/public/static/blog/yunqi-reader.css) | 水墨正文题签、目录、正文栏、收藏操作、宽栏阅读及移动端排版。 |
| [search.css](../frontend/public/static/blog/search.css) | 站内筛选和命中词高亮。 |
| [account-center.css](../frontend/public/static/blog/account-center.css) | 用户中心、邮箱验证和找回密码页面的水墨样式。 |
| [post-preview.js](../frontend/public/static/blog/post-preview.js) | 将分享链接片段提交给预览服务并打开已授权页面。 |

### 安装与离线阅读

站点安装与手动保存离线正文需要浏览器支持 Service Worker，并使用 HTTPS 或本机回环地址。离线保存用公开正文的独立快照，书架存储仅限当前浏览器。

| 文件 | 用途 |
| --- | --- |
| [worker.js](../src/main/resources/pwa/worker.js) | 管理静态资源及手动保存的公开正文，离线时回退到书架或对应快照。 |
| [shelf.html](../src/main/resources/pwa/shelf.html) | 无账号上下文的离线书架，可打开和移除已保存内容。 |
| [app.webmanifest](../frontend/public/static/blog/pwa/app.webmanifest) | PWA 安装元数据与应用图标的引用。 |
| [reader.js](../frontend/public/static/blog/pwa/reader.js) | 连接离线保存入口、书架、删除操作和 Service Worker。 |
| [reader.css](../frontend/public/static/blog/pwa/reader.css) | 离线正文和书架的水墨文字排版。 |
| [icon-192.png](../frontend/public/static/blog/pwa/icon-192.png) | 桌面和手机安装图标，192 × 192 像素。 |
| [icon-512.png](../frontend/public/static/blog/pwa/icon-512.png) | 安装时使用的大尺寸图标，512 × 512 像素。 |
| [library.css](../frontend/public/static/blog/library.css) | 书架布局、馆藏卡片以及书目与文章之间的视觉层级。 |
| [reading-list.css](../frontend/public/static/blog/reading-list.css) | 收藏与最近阅读分栏、条目和操作按钮。 |
| [studio-list.css](../frontend/public/static/blog/studio-list.css) | 后台模型表格、筛选、批量操作和手机字段布局。 |
| [notebook-sync.css](../frontend/public/static/blog/notebook-sync.css) | 同步按钮、设备列表与状态样式。 |
| [studio.css](../frontend/public/static/blog/studio.css) | 后台配色、登录页、工作台和通用管理布局。 |
| [portal-admin.css](../frontend/public/static/blog/portal-admin.css) | 首页工具后台页专用的可变行、表单、壁纸和排序控件。 |
| [authoring.css](../frontend/public/static/blog/authoring.css) | Markdown 编辑与实时预览布局、字号、代码块和窄屏适配。 |
| [editorial.css](../frontend/public/static/blog/editorial.css) | 发布检查与版本对比样式，区分新增、删除和提醒内容。 |
| [alps.webp](../frontend/public/static/blog/alps.webp) | 雪山导航布局的默认摄影背景，仍由 native.json 注册。 |

### 云起主题

`frontend/public/static/blog/yunqi/`  云起主题使用的本地图片、字形和字体许可。

| 文件 | 用途与修改提示 |
| --- | --- |
| [koi.svg](../frontend/public/static/blog/yunqi/koi.svg) | 摸鱼页标题的双鲤和水纹插图，作为背景装饰。 |
| [lake.webp](../frontend/public/static/blog/yunqi/lake.webp) | 山水横卷原尺寸版本，适合大屏和高像素密度屏幕。 |
| [lake-1600.webp](../frontend/public/static/blog/yunqi/lake-1600.webp) | 宽 1600 像素的中档横卷，供桌面和高像素密度移动设备选用。 |
| [lake-960.webp](../frontend/public/static/blog/yunqi/lake-960.webp) | 宽 960 像素的小图，适用于窄屏和较小显示尺寸。 |
| [bamboo.webp](../frontend/public/static/blog/yunqi/bamboo.webp) | 带透明区域的竹影，用于续读卡片、栏目标题及登录页。 |
| [favicon.png](../frontend/public/static/blog/yunqi/favicon.png) | 浏览器标签栏图标，链接写在 Pages 的页面头部。 |
| [social.jpg](../frontend/public/static/blog/yunqi/social.jpg) | 文章无独立封面时使用的默认分享图。 |
| [cormorant.woff2](../frontend/public/static/blog/yunqi/cormorant.woff2) | 站点拉丁字标与日期数字的本地字体。 |
| [ma-shan.woff2](../frontend/public/static/blog/yunqi/ma-shan.woff2) | 诗句与印章使用的中文字体子集。增加新题字前确认字形覆盖。 |
| [OFL-Cormorant-Garamond.txt](../frontend/public/static/blog/yunqi/OFL-Cormorant-Garamond.txt) | 与拉丁字标字体一起分发的许可文本。 |
| [OFL-Ma-Shan-Zheng.txt](../frontend/public/static/blog/yunqi/OFL-Ma-Shan-Zheng.txt) | 马善政字体的来源、子集说明与授权条款。 |

### 可选摄影场景

`frontend/public/static/blog/scenes/`  外观面板可选的摄影背景。署名、原图地址与位置来自 scenes.html 中的 data-scene-catalog。

| 文件 | 用途与修改提示 |
| --- | --- |
| [industrial-amber.webp](../frontend/public/static/blog/scenes/industrial-amber.webp) | 「琥珀管线」摄影背景，场景键为 industrial-amber。 |
| [teal-tide.webp](../frontend/public/static/blog/scenes/teal-tide.webp) | 「冰岛潮纹」摄影背景，场景键为 teal-tide。 |
| [lavender-dunes.webp](../frontend/public/static/blog/scenes/lavender-dunes.webp) | 「暮色沙丘」摄影背景，场景键为 lavender-dunes。 |
| [green-steel.webp](../frontend/public/static/blog/scenes/green-steel.webp) | 「绿钢桥架」摄影背景，场景键为 green-steel。 |
| [sandstone.webp](../frontend/public/static/blog/scenes/sandstone.webp) | 「羚羊峡谷」摄影背景，场景键为 sandstone。 |
| [rotterdam-blue.webp](../frontend/public/static/blog/scenes/rotterdam-blue.webp) | 「鹿特丹蓝调」摄影背景，场景键为 rotterdam-blue。同时是个人工作台的默认背景。 |
| [pink-salt-lake.webp](../frontend/public/static/blog/scenes/pink-salt-lake.webp) | 「粉色盐湖」摄影背景，场景键为 pink-salt-lake。 |
| [morning-forest.webp](../frontend/public/static/blog/scenes/morning-forest.webp) | 「林间晨雾」摄影背景，场景键为 morning-forest。 |
| [refinery.webp](../frontend/public/static/blog/scenes/refinery.webp) | 「炼厂夜景」摄影背景，场景键为 refinery。 |
| [white-sands.webp](../frontend/public/static/blog/scenes/white-sands.webp) | 「落日白沙」摄影背景，场景键为 white-sands。 |
| [misty-evergreen.webp](../frontend/public/static/blog/scenes/misty-evergreen.webp) | 「苔绿雾林」摄影背景，场景键为 misty-evergreen。 |

### 后台控件样式

`frontend/public/static/admin/css/`  管理界面共用的基础样式。

| 文件 | 用途与修改提示 |
| --- | --- |
| [base.css](../frontend/public/static/admin/css/base.css) | 后台通用变量、控件、标签与操作图标。 |
| [changelists.css](../frontend/public/static/admin/css/changelists.css) | 管理列表、搜索框、批量操作栏与筛选区域。 |
| [forms.css](../frontend/public/static/admin/css/forms.css) | 后台字段组、相关对象按钮及表单布局，引用 widgets.css。 |
| [responsive.css](../frontend/public/static/admin/css/responsive.css) | 窄屏下调整通用后台布局。 |
| [widgets.css](../frontend/public/static/admin/css/widgets.css) | 日期、时间、双栏多选等管理控件的样式与图标引用。 |

### 后台控件脚本

`frontend/public/static/admin/js/`  写作后台仍依赖的脚本，assets.js 按页面单独加载。

| 文件 | 用途与修改提示 |
| --- | --- |
| [calendar.js](../frontend/public/static/admin/js/calendar.js) | 日历网格、翻月与日期选择，和 DateTimeShortcuts 配套。 |
| [core.js](../frontend/public/static/admin/js/core.js) | 日期及 DOM 操作辅助函数，供日期与选择器脚本调用。 |
| [filters.js](../frontend/public/static/admin/js/filters.js) | 管理列表的筛选面板交互与展开状态。 |
| [jquery.init.js](../frontend/public/static/admin/js/jquery.init.js) | 保存后台专用的 jQuery 引用，供关联弹窗等脚本使用。 |
| [popup_response.js](../frontend/public/static/admin/js/popup_response.js) | 读取关联对象保存结果并通知打开弹窗的父窗口。 |
| [SelectBox.js](../frontend/public/static/admin/js/SelectBox.js) | 管理可选项缓存和筛选，与双栏选择器配套。 |
| [SelectFilter2.js](../frontend/public/static/admin/js/SelectFilter2.js) | 将多选输入转换为左右列表，依赖 core 与 SelectBox。 |

### 日期与关联对象控件

`frontend/public/static/admin/js/admin/`  日期输入和关联对象弹窗。

| 文件 | 用途与修改提示 |
| --- | --- |
| [DateTimeShortcuts.js](../frontend/public/static/admin/js/admin/DateTimeShortcuts.js) | 为写作表单的日期时间字段提供日历、今日、现在等快捷操作。 |
| [RelatedObjectLookups.js](../frontend/public/static/admin/js/admin/RelatedObjectLookups.js) | 打开关联对象弹窗并把结果回填到当前字段，使用 pagehide 处理页面离开。 |

### 后台库

`frontend/public/static/admin/js/vendor/jquery/`  关联对象控件的运行依赖。

| 文件 | 用途与修改提示 |
| --- | --- |
| [jquery.min.js](../frontend/public/static/admin/js/vendor/jquery/jquery.min.js) | 浏览器实际加载的 jQuery 压缩版本，须早于 jquery.init.js。 |
| [LICENSE.txt](../frontend/public/static/admin/js/vendor/jquery/LICENSE.txt) | jQuery 的许可与版权声明。 |

### 管理图标和许可

`frontend/public/static/admin/img/`  后台 CSS、列表及模板引用的图标文件。

| 文件 | 用途与修改提示 |
| --- | --- |
| [calendar-icons.svg](../frontend/public/static/admin/img/calendar-icons.svg) | 日历翻页控件使用的图标组。 |
| [icon-addlink.svg](../frontend/public/static/admin/img/icon-addlink.svg) | 新增关联对象或登记新增操作的图标。 |
| [icon-alert.svg](../frontend/public/static/admin/img/icon-alert.svg) | 后台告警和提示标识。 |
| [icon-calendar.svg](../frontend/public/static/admin/img/icon-calendar.svg) | 日期输入的日历入口。 |
| [icon-changelink.svg](../frontend/public/static/admin/img/icon-changelink.svg) | 编辑关联对象的操作图标。 |
| [icon-clock.svg](../frontend/public/static/admin/img/icon-clock.svg) | 时间输入的快捷选择入口。 |
| [icon-deletelink.svg](../frontend/public/static/admin/img/icon-deletelink.svg) | 删除关联记录的图标。 |
| [icon-hidelink.svg](../frontend/public/static/admin/img/icon-hidelink.svg) | 隐藏关联或切换显示状态的图标。 |
| [icon-no.svg](../frontend/public/static/admin/img/icon-no.svg) | 列表布尔字段的否定状态。 |
| [icon-unknown-alt.svg](../frontend/public/static/admin/img/icon-unknown-alt.svg) | 多选框说明等控件的辅助提示图标。 |
| [icon-unknown.svg](../frontend/public/static/admin/img/icon-unknown.svg) | 控件中的未知状态提示。 |
| [icon-viewlink.svg](../frontend/public/static/admin/img/icon-viewlink.svg) | 只读查看关联对象的图标。 |
| [icon-yes.svg](../frontend/public/static/admin/img/icon-yes.svg) | 列表布尔字段的肯定状态。 |
| [inline-delete.svg](../frontend/public/static/admin/img/inline-delete.svg) | 行内删除操作图标。 |
| [search.svg](../frontend/public/static/admin/img/search.svg) | 搜索栏和筛选输入的放大镜图标。 |
| [selector-icons.svg](../frontend/public/static/admin/img/selector-icons.svg) | 多选过滤器中移动条目和切换选区的图标组。 |
| [sorting-icons.svg](../frontend/public/static/admin/img/sorting-icons.svg) | 表格排序方向及清除排序的图标组。 |
| [tooltag-add.svg](../frontend/public/static/admin/img/tooltag-add.svg) | 后台工具链接中的新增动作标识。 |
| [tooltag-arrowright.svg](../frontend/public/static/admin/img/tooltag-arrowright.svg) | 工具链接中的向右箭头。 |
| [LICENSE](../frontend/public/static/admin/img/LICENSE) | 图标集合的许可文本。 |
| [README.txt](../frontend/public/static/admin/img/README.txt) | 图标来源与所适用的许可说明。 |

## 9. 本机目录、数据和生成文件

这些路径会随部署和构建变化。项目内仅说明用途与重建方式，表内不输出密钥、账户、文件原名或数据库记录。

| 路径 | 用途或重建方式 |
| --- | --- |
| `.git/` | Git 的提交、分支、索引和仓库配置，由 Git 维护。 |
| `.blog-node` | 本机启动器读取的 Node.js 路径。 |
| `.alexb-runtime/data/before-ink-20261219/` | 历史主题切换时保留的本机数据目录。 |
| `.alexb-runtime/data/pg-online-5433/` | 本地 PostgreSQL 相关目录，实际连接目标由运行配置决定。 |
| `.alexb-runtime` | 源码站点的本地运行目录，按业务数据对待。 |
| `.alexb-runtime/data` | 默认数据根目录，可能包含数据库、媒体、网盘及历史备份。 |
| `.alexb-runtime/data/blog.before-navigation-20261214.sqlite3` | 调整首页导航前留存的数据库副本。切换版本时核对对应的媒体及程序。 |
| `.alexb-runtime/data/blog.before-public-url-20261214.sqlite3` | 调整公开网址前留存的数据库副本，保留供回退核查。 |
| `.alexb-runtime/postgresql/` | 本机专用实例目录，包含集群、连接配置和私有凭据，按数据库管理。 |
| `.alexb-runtime/data/blog.sqlite3` | 原站历史副本，仅供归档。 |
| `.alexb-runtime/data/drive` | 网盘文件本体，以存储键命名。对应关系来自数据库，不能按无扩展名判定为垃圾文件。 |
| `.alexb-runtime/data/media` | 上传媒体根目录，数据库只保存访问标识和相对路径。 |
| `.alexb-runtime/data/media/images` | 已转码的 WebP 图片及封面，空目录也可能由上传流程创建。 |
| `.env.django` | 未指定 blog.config 且缺少 .alexb-runtime/postgresql/blog.env 时使用的旧配置。不要放入发布包。 |
| `.idea` | IDE 的工程配置和本机工作状态。 |
| `.idea/.gitignore` | IDE 自身的忽略规则。 |
| `.idea/compiler.xml` | IntelliJ IDEA 编译器和注解处理设置。 |
| `.idea/encodings.xml` | IDE 中源码与资源目录的字符编码映射。 |
| `.idea/jarRepositories.xml` | IDE 用于解析依赖的仓库配置。 |
| `.idea/misc.xml` | 当前工程 SDK 和项目级选项。 |
| `.idea/vcs.xml` | IDEA 的版本控制目录映射。 |
| `.idea/workspace.xml` | 个人窗口、运行记录和工作区状态，通常仅保留在本机。 |
| `.maven-cache` | 本机 Maven 仓库，按组织、组件和版本存放依赖及校验文件。离线构建指定此目录可避免重新下载。 |
| `frontend/dist` | Vite 输出，在 Maven 打包前生成。修改源脚本后先重新执行 npm 构建。 |
| `frontend/dist/static` | 由前端服务提供，包含从 public/static 复制的资源和独立脚本。 |
| `frontend/dist/static/blog` | 业务样式、固定素材和独立交互脚本。带哈希的主入口在 dist/assets。 |
| `frontend/dist/static/blog/editor.js` | 由 editor.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/editorial.js` | 由 editorial.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/hero-background.js` | 由 hero-background.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/motion.js` | 由 motion.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/reading-list.js` | 由 reading-list.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/site.js` | 由 site.js 打包的页面交互脚本。 |
| `frontend/dist/static/blog/theme.js` | 由 theme.js 打包的页面交互脚本。 |
| `frontend/node_modules` | npm 安装的直接和传递依赖，目录内容由锁文件决定。不要在其中修改业务代码。 |
| `target` | Maven 输出目录。clean 会删除上次打包结果，勿存业务数据。 |
| `target/alexb-blog.jar` | Spring Boot 可执行应用，含生产类、MyBatis 映射、后端资源和依赖。启动脚本读取此文件。 |
| `target/alexb-blog.jar.original` | Spring Boot 重打包前生成的普通 Maven JAR，不作为日常启动入口。 |
| `target/classes` | 由 src/main/java 编译的生产类及从 src/main/resources 复制的资源。 |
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
| 首页仍显示旧背景 | 先查浏览器个人外观与首页工具配置，再查 scenes.html 和 portal.js。浏览器偏好可覆盖站点默认值。 |
| 首屏正常但按钮无反应 | 核对浏览器资源请求、main.js、模板组件名和 data-* 选择器。核对 dist/assets 资源路径。 |
| 找不到渲染进程 | 先查 Node.js 版本与 PATH，再检查 BLOG_NODE 或可选的本地 .blog-node 文件。新装机器不要照抄旧机器路径。 |
| 明明修改了页面却没生效 | 确认启动的是刚生成的 target/alexb-blog.jar。修改组件后需构建并重启前端。 |
| 本地文章数与预期不同 | 核实实际加载的配置文件、数据库类型、数据目录以及发布时区。不要用初始化尝试恢复已有内容。 |
| 提交后某一项校验失败 | 先读 target/surefire-reports 中对应测试类的报告。若是源码注释缺失，按报告行号定位。 |

**提交前**　增删或移动文件时更新本页或笔记本开发索引。将改动暂存后执行 `node scripts/check-source-index.mjs` 校验文件索引和 PostgreSQL 表清单。先构建前端，再执行完整 Maven 测试。用独立测试库检查访客和工作人员两种视图、桌面与手机布局、文章预览和站点配置。修改数据库时分别核对 PostgreSQL 新库脚本、旧库升级路径和对应测试。配置、数据库、上传内容与个人工作区都不进入源码交付包。
