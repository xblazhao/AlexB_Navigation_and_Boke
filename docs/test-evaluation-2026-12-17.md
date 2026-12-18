# AlexB导航 深度测试评测报告

- **评测日期**：2026-12-17
- **评测对象**为评测当日的项目源码（Spring Boot 3.5.16 + Vue 3.5.26 SSR/水合 + JDBC 双数据源）
- **评测方式**：纯静态代码审查（只读）。未启动服务、未执行构建、未访问外部热榜/看剧/GitHub 源；本报告为唯一新增文件，未改动任何源码、配置、模板或构建产物。
- **审查范围**：`src/main/java/cn/alexb/blog/*.java`（29 个类）、`src/main/resources/vue/*.html` 与 `native.json`、`frontend/src/**`、`src/main/resources/database/*.sql`、`src/test/java/**`、`docs/**`、`deploy/**`、`Dockerfile`、启动脚本。
- **结论概述**：整体架构完整、安全基线意识较强（CSRF、PBKDF2、路径穿越防护、上传校验、永久删除事务与二次确认、版本快照、SSR 模板转义等均实现得比较扎实）。但当前存在 **1 个交付阻断问题、8 个高优先级缺陷、若干中低优先级问题与一批半成品/缺失功能**，其中「构建产物落后于源码」「FRP 公网入口下限流按 127.0.0.1 全局共享」「后台用户/权限管理整条链路不可达」「操作历史永远为空」「媒体删除遗留孤儿文件与坏图引用」建议列为下一轮必须修复项。

---

## 一、问题统计

| 等级 | 数量 | 说明 |
| --- | --- | --- |
| P0 阻断 | 1 | 影响当前交付包正确性，必须先处理 |
| P1 严重 | 8 | 核心功能失效、内容损坏、安全/可用性风险 |
| P2 中等 | 10 | 功能半成品、明显体验/性能/一致性问题 |
| P3 轻微 | 9 | 健壮性、可访问性、文档与细节问题 |

> 等级定义：P0=交付前必须修复；P1=影响核心用户路径或存在安全/数据风险；P2=明显缺陷或体验/性能问题，应排期修复；P3=改进建议。

---

## 二、缺陷明细

### P0 阻断

#### R-01 构建产物（JAR 与前端 dist）落后于当前源码
- **位置**：`target/alexb-blog.jar`、`frontend/dist/**` 与源码时间戳
- **证据**：`target/alexb-blog.jar` 生成于 2026-12-17 20:11，`frontend/dist/vue/render.cjs`、`frontend/dist/static/blog/*.js` 同样为 20:11。以下源码晚于构建产物（20:55–21:10）：
  - `src/main/java/cn/alexb/blog/Pages.java`
  - `src/main/resources/vue/blog-base.html`、`blog-home.html`
  - `src/main/resources/static/blog/site.css`、`portal.css`、`motion.css`、`yunqi.css`、`yunqi-home.css`
  - `frontend/src/interactions/motion.js`、`site.js`、`theme.ts`
  - `frontend/src/watch-player.ts`
  - `src/test/java/cn/alexb/blog/LegacyDatabaseTest.java`
- **影响**：`启动.bat`、`启动-Java.bat`、`deploy/windows/start.cmd` 均直接运行 `target/alexb-blog.jar`；当前交付包中的页面模板、CSS、浏览器脚本、看剧播放器和测试都与源码不一致。源码里已修复的问题在打包运行版本中并不存在，验收结论会失真。
- **建议**：发布前强制重新构建并校验：
  ```powershell
  npm.cmd --prefix frontend ci
  npm.cmd --prefix frontend run build
  mvn.cmd "-Djava.version=21" clean verify
  ```
- **验收**：`target/alexb-blog.jar`、`frontend/dist/**` 的修改时间晚于全部源码；`vue-pages.js` 的哈希与页面引用参数一致；`java -jar target/alexb-blog.jar --blog.command=check` 通过；在复制库/临时库上至少走通首页、文章、后台编辑、看剧四个页面。
- **补充**：当前本机 PATH 中的 Node 为 v12.22.0，不满足 `package.json`/文档要求的 Node 22.12+，直接在本机执行前端构建或 `start.cmd` 版本检查会失败，需要显式设置 `BLOG_NODE` 或升级/切换 Node。

---

### P1 严重

#### B-01 后台用户、用户组与细粒度权限管理整条链路不可达
- **位置**：
  - `src/main/java/cn/alexb/blog/Studio.java:69-81`（`MODELS` 注册表只登记 11 个 blog 模型，没有 `user`、`group`）
  - `src/main/java/cn/alexb/blog/StudioModels.java:211-214`（`lookup("auth","user")` 恒为 `null`，返回 404）
  - `src/main/java/cn/alexb/blog/StudioModels.java:459-468`（`/admin/auth/user/{id}/password/` 因 `lookup` 为 `null` 同样返回 404）
  - `src/main/java/cn/alexb/blog/StudioLists.java:1054-1059`（`lookup` 只在 `MODELS` 中查找，`/admin/auth/user/`、`/admin/auth/group/` 全部 404）
  - `src/main/java/cn/alexb/blog/StudioModels.java:532-588`（已经写好 `user`、`group` 字段、校验、保存、关系更新逻辑，但无入口）
  - `src/main/java/cn/alexb/blog/DatabaseSetup.java:94-112`（`init_db` 只为 blog 模型创建 content type 与权限，未创建 `auth` 的 `add/change/delete/view_user`、`*_group` 权限）
  - `src/main/java/cn/alexb/blog/SessionGate.java:107-128`（模板权限也仅覆盖 blog 模型）
- **问题**：页面注册的读者账号（`HomeAccounts`）无法在后台被提升为工作人员、无法分配细粒度权限、无法重置他人密码、无法管理用户组。唯一可用的授权方式是命令行 `bootstrap_admin`，它只会创建/覆盖超级管理员。
- **影响**：多作者、分权审核（例如只给评论审核权限或只给媒体权限）无法配置；`Projects.delete`、`StudioModels.validate/save/relate` 中为 `user`/`group` 编写的大段逻辑成为死代码；文档/开发者指南中「按模型权限」「通用模型」的描述与实际能力不符。
- **建议**（二选一，推荐前者）：
  1. 将 `user`、`group` 注册进后台入口（`MODELS` 增加 `auth` 应用分组），在 `init_db`/启动迁移中补齐 `auth` 权限记录，并为 `templatePermissions`、`studioLinks`、`StudioModels.fields` 补全权限判定与测试；
  2. 如果短期不开放用户管理，则明确从代码中移除或标注未启用，并在后台与文档说明「仅支持 bootstrap_admin 创建超管」，避免误导。
- **验收**：超级管理员可在后台创建普通工作人员、勾选/取消权限、重置密码、停用账号；被停用账号立即无法登录；仅有 `view_comment` 的账号访问文章列表返回 403 或菜单不可见；新库与旧库升级后都能看到「用户」「用户组」入口（如采用方案 1）。

#### B-02 FRP 公网入口下，限流按 `remoteAddr=127.0.0.1` 全局共享，且没有任何真实 IP 识别
- **位置**：
  - `src/main/java/cn/alexb/blog/SessionGate.java:423-450`（`rate()` 使用 `request.getRemoteAddr()` 作为计数键）
  - `src/main/java/cn/alexb/blog/BlogApplication.java:65-71`、`src/main/java/cn/alexb/blog/BlogSettings.java:30-31`（FRP 回环入口为 `127.0.0.1:8197`）
  - `src/main/java/cn/alexb/blog/HomeAccounts.java:123,156`（注册 6 次/15 分钟、登录 12 次/15 分钟）
  - `src/main/java/cn/alexb/blog/ReaderPages.java:148`（评论 5 次/10 分钟）
  - `src/main/java/cn/alexb/blog/Studio.java:132`（后台登录 8 次/15 分钟）
  - `src/main/resources/application.properties`（未配置 `server.forward-headers-strategy` 等可信代理处理）
- **问题**：公网访客经 frpc 转发到 `127.0.0.1:8197` 后，所有请求的 `remoteAddr` 都是 `127.0.0.1`。所有公网用户共享同一个限流桶：任意一条公网来源做 8 次错误后台登录，或 12 次错误前台登录，或 6 次注册尝试，就会把该时间窗内**全站所有人**的对应操作锁死；`blog_ratebucket` 里也只剩一条 `127.0.0.1` 记录，无法审计真实来源。
- **建议**：
  - 明确可信代理边界：仅当请求来自回环/显式配置的代理地址时，才解析 `X-Forwarded-For`/`X-Real-IP`（并校验 frpc 配置确实写入该头）；或由配置开关 `BLOG_TRUSTED_PROXIES` 控制。
  - 注册/登录/后台登录在按 IP 之外增加按用户名（或用户名+IP）的独立窗口，降低单点锁死影响。
  - 配套开启可信代理的 Host/Scheme 处理，避免与 `origin`/CSRF 判定冲突。
- **验收**：在 FRP 转发入口用两个不同客户端真实 IP 并发测试：A 触发限流后 B 仍可正常注册/登录/评论；后台限流记录/日志能区分不同来源；伪造 `X-Forwarded-For` 的直连请求不能绕过限流。

#### B-03 后台「网站公网地址」未纳入 Host 白名单与来源判断，非转发端口用公网域名访问会被 400 拒绝
- **位置**：
  - `src/main/java/cn/alexb/blog/BlogSettings.java:150-182`（`allowedHost` 只比对 `tunnelUrl()`、`blog.site-url`、`SITE_URL`、`ALLOWED_HOSTS`）
  - `src/main/java/cn/alexb/blog/PublicAddress.java:107-114`（`matchesForwardedHost` 只在 `multipleListeners && localPort==FORWARD_PORT` 时生效）
  - `src/main/java/cn/alexb/blog/PublicAddress.java:88-99`、`SessionGate.java:315-322,364`（`origin` 与 `matchesOrigin` 对直连端口不使用后台保存的 `override`）
  - `src/main/java/cn/alexb/blog/StudioModels.java:104-170`（后台设置页提示「保存只改变链接，不会开通公网访问或更改本机监听」）
- **问题**：管理员在后台把「网站公网地址」设为 `https://blog.example.com` 后，如果实际是通过反向代理/端口映射直接访问 `8198`（或 Docker/独立部署经反代到 8198）并携带 `Host: blog.example.com`，`matchesForwardedHost` 不生效，`allowedHost` 也不认识这个域名 → 所有请求返回 400。即使 Host 被环境变量放行，非转发端口的 CSRF 来源判定仍用 `settings.origin(request)` 而不是 `publicAddress`，可能出现保存设置后表单 403。
- **建议**：`allowedHost` 增加对 `publicAddress.configured()` 主机名的允许；`origin`/`matchesOrigin` 统一考虑后台保存的公开地址（仅对匹配该 Host 的请求生效），并补充 `AdminEntryTest`/集成测试覆盖「后台设置域名 → 反代 Host 访问 → GET/POST 均成功」。
- **验收**：在单入口/反代部署下，后台保存公网地址后，用该域名 Host 访问首页、登录、提交表单均不出现 400/403；清除设置后恢复原配置行为。

#### B-04 后台「历史」页面数据源从不写入，所有新操作的历史永远为空
- **位置**：
  - `src/main/java/cn/alexb/blog/StudioModels.java:403-434`（`history` 只读 `django_admin_log`）
  - `src/main/java/cn/alexb/blog/Projects.java:170`（整个后端只在删除用户时 `delete from django_admin_log`）
  - 全仓 `grep django_admin_log` 无任何 `insert`
  - `src/main/java/cn/alexb/blog/EditorialPages.java:163`、`StudioModels.java:288`（编辑页都提供「历史」入口）
- **问题**：Java 实现没有向 `django_admin_log` 写入任何记录。编辑文章、修改站点、审核评论、删除对象后打开「历史」页，始终显示模板空态「此对象没有修改记录。它可能没有通过管理站点添加。」
- **建议**：实现统一审计写入（内容类型、对象 ID、操作类型 `add/change/delete`、操作者、变更摘要、时间），挂在保存/删除/审核/状态变更的公共出口（事务提交后或同事务）；或暂时下线所有「历史」入口以免误导。
- **验收**：新增/修改文章、审核评论、修改站点设置、删除媒体后，对应对象的 `/admin/.../{id}/history/` 出现最新记录（时间、用户、动作摘要正确）；删除用户时其历史按现有逻辑清理。

#### B-05 媒体删除不清理磁盘文件，不检查正文/页面/首页配置引用，会产生坏图与磁盘孤儿
- **位置**：
  - `src/main/java/cn/alexb/blog/Projects.java:150-156`（删除 `media` 只清空 `blog_post.cover_id`、`blog_site.avatar_id` 并删数据库行；只对 `drivefile` 调用了 `assets.deleteDrive`）
  - `src/main/java/cn/alexb/blog/AssetStore.java:202`（`deleteMedia` 已实现但全仓无调用）
  - `src/main/resources/vue/admin-form.html:19-20`、`StudioModels.java:286-328`（无引用提示）
- **问题**：
  1. 删除媒体记录后 `data/media/images/*.webp` 永久残留，`backup_assets` 以数据库为准不再包含它们，形成不可见磁盘垃圾；
  2. 文章正文 Markdown 中引用的图片、独立页正文、站点介绍、`blog_home_profile.wallpaper`、`blog_home_tools.links[].icon` 都不会被检查或清理，删除后前台出现坏图，且 `EditorialPages.linkWarning` 会提示图片缺失，但管理员事前没有被告知引用关系。
- **建议**：删除前查询/列出引用位置（文章正文/封面、页面正文、站点介绍/头像、首页壁纸/图标、首页配置链接）并要求二次确认；确认后在同一流程清理非公开或已无引用的磁盘文件（调用 `deleteMedia`，失败回滚或记录告警）；对正文引用可提供「保留媒体仅删除引用」或直接阻止并提示。
- **验收**：删除被文章正文/首页壁纸引用的媒体会给出明确引用清单或阻止删除；删除未引用媒体后 `data/media/images` 对应文件消失；删除网盘/媒体失败时数据库与磁盘状态可解释。

#### B-06 数学公式解析损坏内容：单行 `$$...$$` 渲染错误，正文成对 `$` 金额文本被吞掉美元符号
- **位置**：
  - `src/main/java/cn/alexb/blog/Markdown.java:49-56`（`MATH_MARKUP`：块级 `$$` 要求开头 `$$` 后紧跟换行；行内 `(?<!\$)` 只排除自身后是 `$` 的情况）
  - `src/main/java/cn/alexb/blog/Markdown.java:218-247`（渲染失败替换为转义后的表达式）
  - `src/main/java/cn/alexb/blog/VueRenderer.java:87-95`（公式渲染异常回退为纯文本）
  - `frontend/src/server.ts:19-22`（KaTeX `throwOnError: true`）
- **问题**：
  1. 单行块级公式 `$$E=mc^2$$`：块规则要求 `$$` 后换行，匹配失败；随后正则从第二个 `$` 起命中行内规则 `$E=mc^2$`，最终输出为字面量 `$` + 行内公式 + `$`，而不是居中的块级公式。
  2. 正文里出现成对美元符号的普通文本（如「价格 $5 到 $10 之间」）：`$5 到 $` 被当成行内公式，KaTeX 解析 `5 到` 抛错，回退为纯文本 `5 到`，前后两个 `$` 被消耗掉，原文被破坏为「价格 5 到10 之间」。
- **建议**：
  - 支持单行 `$$...$$` 为块级公式；对行内 `$` 增加边界规则（如左侧不能紧邻数字/空白模式收紧、要求成对且内容非纯空白或常见货币上下文排除），或直接采用更成熟的分词规则（如 remark-math 的规则集）。
  - 公式转换失败时保留原始 `$...$`/`$$...$$` 文本（含定界符），而不是只输出表达式内容。
- **验收**：`$$E=mc^2$$`、多行块公式、`$x^2$` 均正确；含「$5 到 $10」「$100 和 $200」的文章保存/预览后原样显示美元符号；非法公式保留原文并给出可见降级。

#### B-07 页面渲染与公式渲染被单个 Node 进程串行化，存在全站阻塞与线程池卡死风险
- **位置**：
  - `src/main/java/cn/alexb/blog/VueRenderer.java:36-44`（单线程 + 容量 1 队列的 `ThreadPoolExecutor`）
  - `src/main/java/cn/alexb/blog/VueRenderer.java:105-143`（`synchronized request()`，8 秒超时，异常/超时后 `reset()` 强杀进程）
  - `src/main/java/cn/alexb/blog/VueRenderer.java:150-169`（重启子进程）
  - `src/main/java/cn/alexb/blog/Markdown.java:220-225`（正文每个公式都同步调用 `vue.equation`）
- **问题**：
  1. 所有前台/后台页面 SSR 与每个数学公式都共用同一个 `synchronized` 单进程串行管道；任意一个慢渲染或包含多个公式的文章（每个公式一次 Node 往返）会阻塞全站其他页面的首屏。
  2. 超时后仅 `reset()` 强杀子进程，但没有重建已经占用/卡死的 `input` 单线程执行器；如果唯一的工作线程正卡在 `source.write`（管道写满）或 `sink.readLine()` 未及时返回，后续所有渲染请求都会被 `AbortPolicy` 拒绝，整站持续返回 500 直到重启。
  3. 一次公式超时属于 `startup=true` 的 `RendererException`，会直接向上冒泡导致整篇正文 500，而不是像普通公式错误那样降级。
- **建议**：
  - 渲染工作进程改为小池（例如 2–4 个固定进程/按需扩容）或按请求隔离故障并重建执行器；超时后重建 `ThreadPoolExecutor` 与进程，避免旧任务占住唯一线程。
  - 单篇文章的多个公式合并为一次批量渲染请求，或在 Java 端设置整页渲染预算并降级为代码文本。
  - 增加压力/超时故障注入测试（模拟 Node 挂起、慢响应、公式报错）。
- **验收**：并发 20 个页面请求（含一篇 50 公式文章）不会让其他页面超过合理延迟；模拟 Node 不响应 8 秒后，下一次请求可自动恢复；单公式错误只降级该公式不影响整页。

#### B-08 公网 FRP 入口下公网访客无法提交评论（405），但后台/文档未在前台给出预期提示
- **位置**：
  - `src/main/java/cn/alexb/blog/SessionGate.java:373-380`（非 `GET/HEAD` 且不在 `/admin/`、`/account/` 下的请求在转发端口返回 405）
  - `docs/java-deployment.md:47`（明确写到「普通文章页的公网评论提交仍受限」）
  - `src/main/resources/vue/blog-post.html:68-73`（无论入口都展示评论表单）
- **问题**：按当前最常见的公网部署（FRP→8197），访客在文章页看到并填写评论表单，提交后得到空白 405 错误页，评论功能对公网访客实际不可用；同时 `ReaderPages.comment` 的 5 条/10 分钟限流、评论审核流程只在本地/局域网入口有意义。
- **建议**：产品层面确认是「开放公网评论」还是「明确关闭」：
  - 若开放：把 `/post/{slug}/` 的评论 POST 加入转发端口白名单，同时结合 B-02 的真实 IP 限流、验证码/蜜罐与更严格审核；
  - 若暂不开放：在转发端口渲染的页面上隐藏评论表单并提示「评论功能仅局域网内开放」，或由后台配置开关控制，避免空白 405。
- **验收**：公网入口访客提交评论得到符合产品设计的成功/明确提示页面；不会出现只有空白的 405 页面。

#### B-09 普通读者账号无法同步阅读/学习进度，且本机阅读记录与访客数据共用同一存储键
- **位置**：
  - `src/main/java/cn/alexb/blog/ReaderSync.java:72-80`（仅 `staff()` 可写）
  - `src/main/java/cn/alexb/blog/Pages.java:175-180`（只有 `user.staff()` 才下发 `reader_state`）
  - `frontend/src/progress.ts:33-36,76-84`（非 staff 不设置 `window.alexProgress`，suffix 为空 `''`）
  - `frontend/src/interactions/reading-list.js:3`、`learning.js:7`（使用 `${suffix}`，普通账号与访客共用 `alexb:reading-list:v1`、`alexb.learning.completed.v1`）
- **问题**：普通注册读者登录后，首页/文章页展示的是该浏览器上**访客**的收藏、续读与课程进度，且不会跨设备同步；退出登录后这些记录仍留在访客列表里。文档虽然说明「阅读进度同步沿用原有工作人员登录」，但前台文案与交互上容易让普通用户误以为登录后进度属于账号，且同一浏览器多位读者/访客之间相互覆盖。
- **建议**：
  - 短期：普通账号使用独立的本机存储后缀（如 `:user:<id>`），并在阅读列表/学习路线文案中明确「普通账号暂不同步进度」；
  - 长期：为所有登录账号开放阅读/学习进度同步（权限与容量限制沿用 `ReaderSync` 校验，`/admin/reader-progress/` 改为独立的 `/account/reader-progress/` 或放开非 staff 的该接口），并补充跨账号隔离测试。
- **验收**：同一浏览器先访客收藏文章 A，再登录普通读者账号，读者看到的不是访客的列表；同一普通读者在两台设备登录后进度可合并（若开放同步）；退出后访客记录恢复。

---

### P2 中等

#### M-01 首页工作台「评论审核」卡片中文章标题永远显示为空
- **位置**：`src/main/java/cn/alexb/blog/Studio.java:280-289`（SQL 选出 `p.title` 后执行 `row.put("post", row.get("title"))`，把 `post` 写成字符串）；`src/main/resources/vue/admin-studio_index.html:45`（模板读取 `comment?.post?.title`，字符串没有 `title` 属性）
- **现象**：工作台「评论审核」列表渲染为 `评论者 · `，文章标题缺失；点击仍可进入评论编辑页。
- **建议**：把 `row.put("post", map("title", row.get("title")))` 或模板改为 `comment?.title`（同时核对 `recent_comments` 的其它使用处）。
- **验收**：待审核评论卡片显示「昵称 · 文章标题」，无标题时显示明确占位。

#### M-02 发布前检查把 `/map/`、`/random/`、`/moyu/`、`/kanju/` 误判为失效站内链接
- **位置**：`src/main/java/cn/alexb/blog/EditorialPages.java:827-877`（`sitePath` 白名单包含 `/articles/`、`/notes/`、`/reading/`、`/reading-list/`、`/knowledge/`、`/learning/`、`/library/`、`/about/`、`/search/`、`/tags/`、`/categories/`、`/archive/`、`/links/`、`/projects/`、订阅与 sitemap/robots，但没有 `/map/`、`/random/`、`/moyu/`、`/kanju/`）
- **现象**：文章正文写入 `[知识图谱](/map/)` 或 `[随机阅读](/random/)` 等站内链接后点击「检查当前内容」，始终报「找不到这个站内地址。请更新地址。」；发布时会被要求确认「仍然发布」。
- **建议**：补齐合法入口（`/map/`、`/random/`、`/moyu/`、`/kanju/`，以及后续新增的固定前台路由），最好从单一路由注册表生成，避免新增页面时漏改。
- **验收**：正文链接这 4 个入口时检查通过；链接不存在的 `/foo/` 仍能正确报警。

#### M-03 页面模型 `view-data` 重复嵌入全部文章正文，列表页/首页/文章页 HTML 体积膨胀
- **位置**：
  - `src/main/java/cn/alexb/blog/Pages.java:297-302`（把整个 `ctx` 序列化进 `view-data`）
  - `src/main/java/cn/alexb/blog/BlogContent.java:99-135`（`posts()` 返回 `select *`，含完整 `body`）
  - `src/main/java/cn/alexb/blog/CatalogPages.java:125-168`（首页传入 `featured`、`more_pinned`、`latest`、`notes`、`review` 的完整 post 对象）
  - `src/main/java/cn/alexb/blog/CatalogPages.java:721-745,913-972`（列表页与搜索结果同样携带完整 post map）
  - `src/main/java/cn/alexb/blog/ReaderPages.java:213-232`（文章页同时嵌入原始 Markdown `post.body` 与渲染后的 `html`）
- **影响**：首页与每页列表都会把多篇长文的 Markdown 原文序列化到 HTML 的 `<script id="view-data">` 中（虽然客户端模板大多只用到标题/摘要/时间/URL），首屏传输与解析成本随文章长度线性增长；文章页正文被重复发送两份。属于明显的性能与带宽浪费。
- **建议**：服务端把模板真正需要的字段裁剪为摘要模型（列表卡片字段、首页卡片字段），文章页去掉 `post.body`（或仅在编辑器/预览需要时下发）；搜索页只需裁剪后的 `post`。给 `view-data` 体积加体积上限/回归指标。
- **验收**：一篇 20KB 文章出现在首页列表时，首页 HTML 不包含该文完整 Markdown 正文；文章页 `view-data` 不含重复 `post.body`；SSR 页面功能不受影响。

#### M-04 媒体图片全部 `private, no-store`，无法被浏览器/代理缓存
- **位置**：`src/main/java/cn/alexb/blog/ReaderPages.java:463-504`（成功响应固定 `Cache-Control: private, no-store`，无 ETag/Last-Modified 长缓存策略）
- **影响**：同一篇或跨页面的封面、文章中多张图片、站点头像，每次访问/翻页都重新下载；列表页多张缩略图也重复请求，移动网络体验差。
- **建议**：公开媒体（`public=true`）或已确认公开引用的媒体使用带内容哈希文件名/不可变 UUID 的长期缓存（如 `public, max-age=31536000, immutable`），或至少启用 ETag 与 `private, max-age=...`；非公开媒体继续 `no-store`。
- **验收**：刷新与跨页访问时公开图片命中缓存（Network 显示 from cache/304），非公开草稿图片仍不被缓存。

#### M-05 后台模型列表可测性/正确性问题：排序按字符串、状态列排序无效、筛选计数开关是空操作、日期层级链接丢查询参数
- **位置**：
  - `src/main/java/cn/alexb/blog/StudioLists.java:300-309`（列排序把值转成字符串比较）
  - `src/main/java/cn/alexb/blog/StudioLists.java:555-611`（`cell` 中 `state` 列由 `status`+`publish_at` 计算，但行数据中无 `state` 字段，按「状态」排序时所有值相同）
  - `src/main/java/cn/alexb/blog/StudioLists.java:264-268` + `src/main/resources/vue/admin-list.html:66`（`_facets` 只切换「显示计数/隐藏计数」文案，从不输出任何计数）
  - `src/main/java/cn/alexb/blog/StudioLists.java:916-987`（日期层级深链使用硬编码 `?updated__...`，丢失 `q`、类型、分类等已有查询条件；`rawYear` 且多月分支的年份取自 `dates.getFirst()`）
  - `src/main/java/cn/alexb/blog/StudioLists.java:840-857`（批量置顶/取消置顶/开关评论不更新 `updated`，列表「最后更新」不变，且绕过版本快照）
- **建议**：按字段类型比较（时间用 `instant()`、数字用 `number()`、布尔与枚举按定义顺序）；状态排序映射到 `status` 或计算值；补全或移除 `_facets` 计数功能；层级与筛选链接统一通过 `query(req, key, value)` 生成；批量状态操作同步更新 `updated` 并在需要时写版本快照。
- **验收**：媒体按大小排序为数值顺序，文章按状态/置顶排序正确；点击日期层级不丢当前搜索/筛选条件；`_facets` 要么显示各选项真实数量，要么删除该按钮。

#### M-06 编辑文章缺少并发冲突保护、slug 需手填且导出/导入元数据不一致
- **位置**：
  - `src/main/java/cn/alexb/blog/EditorialPages.java:129-154`、`PostEditing.java:400-438`（保存时直接按 `id` 覆盖，不校验加载时的 `updated` 或 `base_updated`；只有版本恢复有 `base_updated` 校验）
  - `src/main/java/cn/alexb/blog/PostEditing.java:160-161`、`frontend/src/interactions/editor.js`（slug 为必填文本，无随标题自动生成/拼音/改写建议；用户漏填只能看到服务端报错）
  - `src/main/java/cn/alexb/blog/PostEditing.java:696-714`（导出元数据只含 title/slug/excerpt/kind/topic/allowComments；不包含 tags、cover、pinned、publish_at、status 等，重新导入后丢失）
- **影响**：两个标签页或两位工作人员同时编辑同一篇文章会静默互相覆盖（只能事后从版本历史找回）；新作者需要自己编造 URL 别名；导出「可重新导入」是部分可逆。
- **建议**：编辑表单加入 `base_updated` 隐藏字段，保存时若不一致返回冲突提示并展示差异/加载最新；标题输入时自动生成并允许人工修改 slug（保留已发布文章旧 slug 作为历史别名）；导出/导入补全可恢复字段或明确标注可迁移字段范围。
- **验收**：A、B 同时打开文章，A 保存后 B 再保存被拦截并提示刷新对比；新建文章输入标题自动得到可用 slug 且可修改；导出文件重新导入后标题/摘要/类型/分类/标签/置顶/封面（存在时）保持一致。

#### M-07 首页工具校验失败时丢失用户已编辑的布局/专栏配置
- **位置**：`src/main/java/cn/alexb/blog/HomeToolsPages.java:124-148`（`profile = homeTools.parse(param(req,"profile"))` 抛错后 `profile` 仍为 `form.profile()` 即数据库旧值，随后回填的 `form` 使用旧 `profile`）
- **现象**：管理员在首页工具改了布局/壁纸/专栏顺序，同时某个导航地址写错；提交后导航输入保留，但布局/模块/专栏回退成保存前的值，需要重新编辑。
- **建议**：解析失败时保留提交的原始 `profile` 文本（可在前端保持原 JSON，服务端用宽松结构回显并在模板中提示错误），只拒绝保存。
- **验收**：同时制造导航行错误与有效的新专栏配置，提交后错误提示出现且新专栏配置仍显示在表单中。

#### M-08 面包屑/日期等小范围渲染或逻辑缺陷
- **位置**：
  - `src/main/java/cn/alexb/blog/Analytics.java:144-150`：SQLite/关系库热门文章按 `p.title` 分组，两篇同标题文章浏览量合并；且热门列表不返回文章 ID/链接
  - `src/main/java/cn/alexb/blog/StudioModels.java:132-139,723-751`：`effective_url` 在控制器已 `Pages.escape`，`widget` 只读分支又 `Pages.escape` 一次（双重转义，当前域名不含特殊字符时不可见）
  - `frontend/src/portal-tools.ts:25,55-65,73`：番茄钟把 `timer.end` 持久化在 localStorage，隔天/数小时后打开首页时 `remaining` 归零，`tick()` 会自动触发「专注结束/休息结束」并启动下一轮计时与桌面通知
  - `src/main/resources/vue/blog-home.html:55,62-63`：默认「B · 云起山水」进入 `inkScene` 时整个 `.stage-footer` 隐藏，首屏没有「换背景」「专注模式」按钮（只能在工具弹窗中进入）；与「按 Esc 退出专注/右下角图标恢复」的说明存在可发现性落差
- **建议**：热门统计按 `post_id` 分组并关联标题与链接；统一只读字段转义职责；番茄钟恢复时若 `end` 已过期超过合理阈值（如跳过一整轮休息），只清空 `end` 并提示上次已完成而不自动开启下一轮；评估在山水首屏保留右下角控制组或提供悬浮入口。
- **验收**：同标题两篇文章在热门统计中分别展示且可跳转；隔天打开首页不会凭空出现番茄钟提醒；默认山水首页可直观看到换背景/专注入口（或产品明确接受隐藏并更新文档）。

---

### P3 轻微与改进项

| ID | 位置 | 问题与建议 |
| --- | --- | --- |
| L-01 | `HomeTools.java:338-349,356-384` | 数据库中的 `mode_key`/`engine_key` 或 `profile` 若损坏（手工改库、旧版本字段），`Mode.from` 返回 `null` 或 `parse` 抛 `IllegalArgumentException`，首页与后台设置页直接 500。建议读取时容错回退到默认配置并记录告警。 |
| L-02 | `AssetStore.java:202`、`Studio.java:425-438`、`StudioModels.java:478-484` | `Studio.password` 与 `StudioModels.userPassword` 未限制新密码最大长度（仅 HTML `maxlength=128`），超大请求体可让 PBKDF2 消耗大量 CPU；前台注册限制了 128。建议统一 8–128 且前后端一致校验；修改密码后建议使其他会话失效。 |
| L-03 | `SessionGate.java:423-450` | `blog_ratebucket` 只在手工执行 `prune_blog` 时清理，长期运行持续增长；建议在写入前/定时任务顺手清理过期桶，或后台提供周期清理。 |
| L-04 | `EditorialPages.java:698-730` | Markdown 导入要求元数据块紧随 `---\n{`，且普通导入不校验扩展名、空文件也生成空草稿；导出元数据与导入可识别字段不对称（见 M-06）。建议统一导入/导出规范与校验。 |
| L-05 | `Pages.java:303-305` | `native.json` 原文直接拼进 `<script id="native-templates" type="application/json">`，未像其它 JSON 那样转义 `<`；将来若模板出现 `</script>` 会截断文档。建议对该 JSON 也做 `<`→`\u003c` 转义。 |
| L-06 | `frontend/src/interactions/reading-list.js:150,167-170`、`frontend/src/shortcuts.ts` | 文章滚动时每 250ms 可能触发一次 `alexProgress.save` 与后端写入（对登录 staff），持续滚动产生高频网络与数据库写入；建议仅位置变化超过阈值或间隔 ≥2s 再同步。 |
| L-07 | `src/main/resources/vue/blog-post.html:19-20`、`frontend/src/vue-model.ts:80-86` | 预览草稿的 `post.updated` 有值而 `publish_at` 为空时显示「更新」时间正常；但 `state` 默认缺少 `books/page/columns/outbound/inbound` 等字段，依赖模板 `v-if` 恰好不访问，后续维护容易踩空。建议在 `PageModel` 补齐默认字段。 |
| L-08 | `src/main/java/cn/alexb/blog/EditorialPages.java:120,217`、`StudioModels.java:459-488` | 仅授 `add_post` 的账号可新建文章，但保存后无 `view_post` 权限无法再打开编辑（`edit` 首行 `view("post")` 要求），权限组合不直觉；建议明确文档或让 `add_post` 隐含查看/修改自己创建内容的能力，或后台权限说明提示需成对授权。 |
| L-09 | `docs/developer-guide.md`、`README.md`、`docs/migration-verification.md` | 文档与实际存在漂移：迁移记录写「7 项测试」而当前测试方法更多；开发者指南未提及新增的看剧/摸鱼页面与本次发现的新结构；若按 B-01 保留半成品代码也应在文档标注。建议发布前统一核对目录表与命令。 |

---

## 三、功能缺失清单（产品视角）

| 模块 | 当前状态 | 缺失/不足 | 建议需求 |
| --- | --- | --- | --- |
| 后台账号与权限 | 仅命令行 `bootstrap_admin` 能创建超管；普通注册账号无后台入口 | 无用户/用户组管理 UI、无法授予细粒度权限、无密码重置/停用入口、无权限矩阵说明 | 上线用户与用户组管理，支持创建工作人员、分配模型权限、重置密码、启停账号；超管操作留审计。 |
| 操作审计 | 「历史」页面存在但从不写入 | 无内容修改、审核、删除、登录与配置变更的审计记录 | 统一审计日志（对象、操作人、时间、动作摘要、来源 IP），后台可按对象/用户查看与筛选。 |
| 评论系统 | 仅单层回复、待审核后展示、有邮箱/昵称 | 公网入口被 405 阻断；无评论通知、无读者编辑/删除自己的评论、无嵌套回复、无 Markdown/表情、无验证码/更细反垃圾、后台不能直接回复 | 先确定公网评论策略；增加评论回复通知与后台回复、单层以上回复或明确不支持、删除/隐藏能力、评论搜索/筛选。 |
| 媒体与素材 | 单张上传转 WebP、列表/详情 | 不支持替换、裁剪、alt/说明字段、批量上传、引用统计、删除前引用检查与磁盘清理；GIF 动画丢失；无 WebP/AVIF 以外格式选项 | 补媒体替换/引用查看/删除保护与磁盘清理；为图片增加 alt/说明；限制/提示动图处理。 |
| 网盘与分享 | 上传、私有下载、7 天分享、撤销 | 分享期限固定 7 天不可选；无文件重命名/替换/文件夹/下载统计/密码；无回收站；资产归档不含 drive 文件 | 支持自定义有效期与批量管理、重命名、下载次数；在后台明确展示「网盘需单独备份」的提示与校验。 |
| 站点备份恢复 | 命令行 `backup_assets`/`restore_assets` 仅媒体+Mongo 统计，恢复目标必须为空 | 无 Web 一键备份/恢复；不包含网盘、数据库、配置；恢复失败提示与校验有限 | 提供后台只读状态页与安全的全量导出入口（至少包含站点配置、文章 Markdown、媒体清单）；将数据库/网盘纳入部署手册的自动脚本。 |
| 内容编辑体验 | Markdown 编辑、预览、发布检查、版本历史、恢复 | 无服务端草稿自动保存/协同冲突提示；无 slug 自动生成；无图片粘贴上传/拖拽上传；无定时发布队列可视化（仅后台卡片）；无文章标签/分类批量编辑；独立页面/站点介绍仍为纯文本域无预览 | 加自动保存草稿（可选本地已存在但无法跨设备）、并发冲突提示、slug 自动生成、粘贴/拖拽上传、`page`/站点介绍使用同一 Markdown 编辑器、批量分类/标签操作。 |
| 搜索 | 内存全量标题/摘要/正文/分类/标签匹配、命中高亮、分页 | 不搜 slug；不搜独立页/项目；无同义词/拼音/分词；大数据量全表加载；搜索热词/无结果推荐缺失 | 至少支持 slug 搜索与按内容类型统一检索；展示搜索词与结果数量；大数据量时加数据库全文索引或缓存。 |
| 统计与运营 | 文章浏览量（SQLite/Mongo）、工作台 14 天趋势 | 热门按标题分组有 bug；无访问来源/阅读完成率/评论转化；无独立统计页；访问统计无防刷（刷新即 +1） | 修正统计口径，增加文章维度明细、简单的去重/防刷与时间范围筛选。 |
| 通知与触达 | 无 | 评论待审/新评论无站内或邮件通知；定时发布无提醒 | 后台待办角标/可选邮件或 Webhook 通知，成本可控。 |
| 首页与工具 | 搜索、快捷导航、便签、待办、番茄钟、文本工具、阅读卡片 | 便签/待办/番茄钟/搜索历史仅本机不同步且无导出；首页模块布局后台配置较隐藏；缺天气/时钟等非必需项（可选） | 将便签/待办/搜索历史纳入个人配置导出；在「我的账号」中说明哪些数据随账号同步、哪些仅本机。 |
| 阅读与学习 | 收藏、最近阅读、续读定位、学习路线勾选 | 普通账号不同步；收藏无搜索/分组；学习路线无笔记/按阶段筛选；阅读进度只在 `#continue-reading` 手动跳转 | 见 B-09；收藏增加筛选/分组；续读可提供自动恢复开关。 |
| 无障碍与国际化 | 有 skip link、aria 标签、减弱动效适配 | 后台通用表格/弹窗键盘细节、SVG 图谱交互（仅 Enter 无 Space）、图谱节点 `<g role=button>` 焦点管理有限；仅中文 | 做一次键盘/读屏走查；补全空格键操作与非中文提示的扩展性规划（若需要）。 |
| 看剧/摸鱼外部依赖 | 固定上游、缓存与降级已实现 | 上游（uapis.cn、各平台、kanju1.com、GitHub raw、mux/unified 流媒体）不可控，无后台健康状态面板；页面只展示失败文案 | 后台增加外部源状态/最近错误时间（只读），便于运维判断是上游故障还是本站问题。 |
| 测试与质量 | 集成测试 12 个左右场景 + 少量单测 | 无前端单测/E2E；无 PostgreSQL 自动化测试；无并发/性能/安全回归；无用户管理、媒体删除、导出/导入、站点设置页面等测试 | 见第五节测试补充建议。 |

---

## 四、下一轮修改要求（可直接作为迭代需求）

### 批次 1：发布阻断与高优缺陷（必须完成后再发版）

1. **【R-01】重新构建与一致性校验**
   - 重新执行 `npm --prefix frontend ci && npm --prefix frontend run build` 与 `mvn "-Djava.version=21" clean verify`；
   - 增加发布前校验脚本或构建检查：`target/alexb-blog.jar`、`frontend/dist` 不得早于任何源码文件，`check` 命令通过，并记录构建产物摘要。
   - 验收：见 R-01。

2. **【B-01】打通或明确下线后台用户/权限管理**
   - 将 `auth user`、`auth group` 注册进后台模型与导航；初始化/升级脚本补齐 auth 权限；后台可创建工作人员、分配/收回权限、重置密码、启停账号；所有新增接口补权限测试。
   - 若本迭代不做，则在 UI/文档删除「通用用户/组」相关残留逻辑并明确说明仅支持超管。
   - 验收：见 B-01。

3. **【B-02】修复代理下限流与真实 IP**
   - 增加可信代理配置（仅回环/白名单代理解析 `X-Forwarded-For`/`X-Real-IP`），限流与登录审计使用真实客户端 IP；注册/登录增加按用户名的第二维度限制；补 FRP 入口双客户端限流测试。
   - 验收：见 B-02。

4. **【B-03】统一公网地址与 Host/CSRF 判定**
   - `allowedHost` 与 `matchesOrigin` 纳入后台保存的公网地址；补单入口反代与多入口 FRP 两组测试。
   - 验收：见 B-03。

5. **【B-04】实现审计写入或移除假入口**
   - 为文章、评论、媒体、站点、网盘、分类/标签/书目/友链/页面/项目的增删改与审核动作写 `django_admin_log`（或新审计表），并校验历史页展示。
   - 验收：见 B-04。

6. **【B-05】媒体删除引用检查与磁盘清理**
   - 删除前列出引用位置并二次确认；清理无引用磁盘文件（调用 `deleteMedia`）；处理 `blog_home_profile.wallpaper`、`blog_home_tools.links[].icon`、页面/站点介绍引用。
   - 验收：见 B-05。

7. **【B-06】修复数学公式解析与降级**
   - 支持单行 `$$...$$`；收紧行内 `$` 规则避免误伤金额文本；解析失败保留原始定界符文本。
   - 验收：见 B-06。

8. **【B-07】渲染进程健壮性与并发**
   - 渲染进程池化/故障后重建执行器；单页多公式合并或限额降级；超时故障注入测试。
   - 验收：见 B-07。

9. **【B-08】明确并修复公网评论策略**
   - 二选一：开放转发端口评论 POST 并完善限流/反垃圾；或在转发入口隐藏表单并说明原因。同步更新 `docs/java-deployment.md`、`docs/navigation.md`。
   - 验收：见 B-08。

### 批次 2：中等缺陷与体验/性能

10. **【M-01】** 修复工作台待审核评论文章标题字段。
11. **【M-02】** 发布前检查补齐 `/map/`、`/random/`、`/moyu/`、`/kanju/` 等合法路由。
12. **【M-03】** 裁剪 `view-data`：列表/首页只下发卡片所需字段，文章页移除重复原始正文；补充页面体积回归检查。
13. **【M-04】** 公开媒体启用可缓存响应（ETag/长期缓存），非公开媒体保持 `no-store`。
14. **【M-05】** 修复后台列表排序类型、状态列排序、`_facets` 空操作、日期层级链接丢筛选、批量状态操作不更新 `updated`。
15. **【M-06】** 编辑并发冲突提示、slug 自动生成、导出/导入元数据对齐。
16. **【M-07】** 首页工具校验失败保留已编辑的 `profile`。
17. **【M-08】** 热门统计按 `post_id` 分组并可跳转；统一转义；番茄钟过期不自动开启下一轮；评估山水首屏控制入口可见性。
18. **【B-09】** 普通读者阅读/学习进度隔离与同步方案落地（至少先隔离本机键并修正文案）。

### 批次 3：功能补齐与质量建设

19. 评论增强：公网策略落地后的回复通知/后台回复/读者删除自身评论/更细反垃圾；列表筛选与批量管理。
20. 媒体管理增强：替换、alt、引用查看、批量上传、动图提示。
21. 网盘增强：自定义分享有效期、重命名、下载统计；后台明确网盘/数据库需独立备份。
22. 内容编辑增强：服务端草稿/跨设备恢复、粘贴上传、独立页与站点介绍使用 Markdown 编辑器、批量编辑分类/标签。
23. 搜索与 SEO：支持 slug 搜索、搜索页展示结果摘要与 `robots.txt`/`sitemap.xml` 补全；评估全文索引。
24. 运维可观测：后台展示外部源健康状态、审计与限流清理任务、构建版本信息。
25. 文档同步：更新 `README.md`、`docs/developer-guide.md`、`docs/migration-verification.md` 中过期的测试数量、目录说明与功能边界（含公网评论限制、普通账号同步边界）。

---

## 五、建议补充的自动化测试

1. **后台用户/权限（对应 B-01）**：超管创建 staff、分配 `view_comment`、验证其访问文章列表 403/评论列表 200；停用后登录失败；重置密码后旧密码失效。
2. **代理/限流/入口（B-02、B-03、B-08）**：带 `X-Forwarded-For` 的转发端口请求限流按真实 IP 隔离；后台设置公网地址后以该 Host 请求首页/表单成功；转发端口评论 POST 按产品策略返回 200/302 或明确提示页。
3. **审计与媒体（B-04、B-05）**：编辑文章后历史页出现记录；删除被正文/壁纸引用的媒体被阻止或列出引用；删除无引用媒体后磁盘文件消失。
4. **公式渲染（B-06）**：`$$E=mc^2$$` 单行块、多行块、行内公式、金额文本、非法公式回退、`<script>` 注入尝试。
5. **发布检查（M-02）**：合法入口全部通过、非法入口报错、`/post/` 别名与锚点失效检测。
6. **渲染可靠性（B-07）**：模拟 Node 超时/退出/慢响应后页面恢复；并发请求下非慢页面延迟可控；公式过多时的降级行为。
7. **导出导入（M-06）**：导出后重新导入保持标题/摘要/类型/分类/标签/置顶/封面；Word 导出 ZIP 的条目名与编码正确。
8. **后台列表（M-05）**：按大小/时间/状态排序断言；日期层级与搜索组合保留查询条件；`_facets` 展示真实计数。
9. **页面模型与缓存（M-03、M-04）**：首页/列表 HTML 不出现完整正文；公开图片响应缓存头正确、非公开仍 `no-store`。
10. **回归测试**：现有 `LegacyDatabaseTest` 在 PostgreSQL 临时库上再跑一遍（Docker/Testcontainers 或脚本），前端至少增加 Vitest/Playwright 冒烟（首页水合、登录/注册、导航同步、文章预览/发布、摸鱼、看剧播放器降级）。

---

## 六、已确认实现较好的部分（避免误改）

- **安全基线**：CSRF 双提交校验、登录后更换会话、PBKDF2 口令散列与旧 Django 密码兼容、`safeNext` 防开放重定向、媒体/网盘下载路径 `toRealPath` 目录边界、上传格式/大小/像素校验、Markdown `escapeHtml` + URL 消毒 + KaTeX `trust:false`、下载附件 `CSP sandbox + nosniff`、后台 `X-Frame-Options`/缓存控制。
- **数据一致性**：文章保存与版本快照同事务；永久删除有确认令牌、版本对照、整批事务回滚、关联表清理（含 `blog_reader_progress`、学习别名、首页专栏章节、Mongo 统计）；标签/别名唯一约束与冲突处理。
- **SSR/水合设计**：同一套 Vue 模型与模板供 Node 渲染与浏览器水合，`vue-pages.js` 用内容哈希版本化，模板标记与原生 `<template>` 恢复配合得当；主题与背景脚本前置减少闪烁。
- **隐私与内容可见性**：`PUBLIC` 条件贯穿公开查询、媒体可见性、feed、sitemap、知识图谱与站内搜索；成员专用导航不在访客视图下发；预览页 `noindex` + `no-store`；网盘分享令牌与有效期校验正确。
- **外部源治理**：热榜与看剧只访问程序登记域名，响应大小/超时/跳转限制、缓存与过期降级、条目 URL 主机校验、缓存时钟可测。
- **已有测试覆盖**：`LegacyDatabaseTest` 对登录/权限、旧密码、编辑器接口、评论审核、永久删除与回滚、公网地址、首页设置与搜索、学习同步、站点渲染有较好的集成覆盖；`TrendBoardsTest`/`WatchCatalogTest` 离线可测。

---

## 七、审查限制声明

1. 本次为静态代码审查，未实际启动服务、未在真实浏览器/手机/FRP 上操作验证；所有「现象/复现」均基于源码逻辑推导，建议修复前按「验收」条目在隔离库与浏览器中复现确认。
2. 未连接 PostgreSQL、MongoDB、GitHub、热榜与看剧上游，相关数据库方言差异、外部源当前可用性未实测。
3. 未审查二进制图片/字体内容与第三方前端库源码（`vue.global.prod.js`、`jquery.min.js` 等）的安全性；`node_modules`、`.maven-cache`、构建产物未逐文件审计。
4. 未对 CSS 做像素级视觉走查与跨浏览器测试，响应式与打印样式仅做了结构层检查。
5. 本报告是本次新增的唯一文件；源码、配置、模板、脚本、测试与构建产物均未修改。
