# AlexNote 2.4

[笔记本和同步入门](../docs/项目解读与二次开发手册.md#笔记本和同步) · [桌面端与本地服务源码索引](../docs/alexnote-development.md) · [随博客发布与回滚说明](../docs/alexnote-updates.md)

正式入口为 **AlexNote.exe**。见[使用说明](使用说明.md)。Windows 主窗口用 WPF 和 AvalonEdit 管理导航、笔记列表、Markdown 编辑、分类投稿和文件阅读。图谱、同步、属性、模板和后台管理通过 WebView2 在同一个主窗口显示对应工具，桌面入口是 `public/desktop.html`。Markdown 文件保存在 data/Markdown，SQLite 负责内容恢复、标签、历史、索引和博客同步。现有配对与笔记无需重建。

## 源码构建

在 Windows x64 使用 PowerShell 7、Node.js 24、npm 和系统 .NET Framework。先执行 `npm ci`，再运行 `npm run desktop` 或 `npm run release`。后者输出 `发行包/AlexNote-Windows-x64.zip`。构建脚本从锁定版本的 NuGet 包提取组件并验证摘要，图标从 Lucide 本地生成。运行包无须开发工具。

旧版 BAT 仍可用于独立后台服务。如果旧服务正在运行，先保存旧版编辑，再运行 `停止笔记本.bat` 后打开 EXE。

### 常用参数

- `启动笔记本.bat --background`（或 `--no-window`）：只启动后台服务与同步，不打开浏览器窗口。
- `node src/server.js --port=27350`：指定启动端口（仅直接运行 server.js 时有效）。
- `UPNOTE_DATA_DIR=D:\my-notes`：通过环境变量自定义数据目录（默认是软件目录下的 `data/`）。

## 配对博客账号

在主窗口左下角打开「同步与配对」，可用下列方式绑定博客。

1. **账号密码自动配对**：输入博客工作人员账号、密码（如有两步验证再填动态验证码）。后端仅内存中携带 Cookie/CSRF 登录 `/admin/login/`，换取以本设备命名的专用同步令牌（`abn_...`），**密码用完立即丢弃，绝不写入 config.json、日志或 SQLite**。令牌使用 Windows DPAPI 加密保存（失败时回退 AES-256-GCM 本机密钥加密）。
2. **导入配对文件**：在博客后台“本地笔记本同步”页面创建令牌并下载 `upnote-pairing.json`，在本地选择导入。本地会同步采用配对文件中的 `deviceId` 并写入 `data/config.json`，使博客顶部“同步笔记本”按钮能精确确认到这台设备。
3. **直接粘贴 Token**：验证 `/session` 工作人员权限通过后加密保存。

解除配对（`/local-api/sync/unpair`）只删除本地加密令牌并停止实时同步连接，**绝不清空本地笔记**。

## 本地笔记与博客笔记的边界

- `remoteType === null`（纯本地笔记）：默认新建、网页剪藏、文件导入（除非显式勾选同步）、模板默认均为纯本地笔记，**永远不会进入上传队列**。
- 点「上传到博客」或按 Ctrl+Shift+P 可在编辑器内暂存投稿选项。GET /local-api/publication 只返回可用的远端分类、书目和当前权限。POST /local-api/publication/categories 接收分类名并返回博客确认的分类编号。
- POST /local-api/notes/:id/upload?wait=1 接收 kind、categoryId、libraryBookId、status、publishAt、slug、excerpt、pinned、allowComments、expectedLocalRev 和 expectedRemoteVersion。新稿默认存草稿。类型为 article、note 或 library。旧版 reference 在本机并入 article，不会由迁移触发上传。
- 已发布、定时文章的正文和标题改动先存本机。sync_outbox.review_required 标识待作者确认的修改。自动同步和全量手动同步会跳过这些记录。单篇提交只发送本次确认的版本，保留原文编号与重试标识。已上传草稿继续跟随同步设置。
- 从博客拉下来的文章、独立页面（`page`）、关于我（`site.introduction`，本地固定标题“关于我”）属于双向镜像笔记。
- **纯本地外观/管理属性不上传**：本地书签（bookmarked）、本地收藏（favorite）、本地归档（archived）、单篇密码锁（locked）、本地多笔记本归属（notebooks 多对多）只保存在本机。置顶（pinned）与博客公开置顶一一对应。

## 同步安全与冲突保护（重要）

### 本地优先保存 + 上传不符主动报错

功能、栏目分类、`kind`、`series`、标签与 `outbound_ids` / 别名链接规则均与博客对齐；但在**同步冲突与上传策略**上坚持：**本地修改先落本地 SQLite，绝不被同步自动覆盖或挪走；上传遇到“与博客不符”主动报错，绝不自动覆盖线上、绝不丢弃本地**。

- **正常回写**通过博客版本号核对变更。只有收到有效的博客回执才会清理对应的上传记录。待确认的公开和定时稿保存在本地，可从「待提交修改」查看。
- **并发分叉（`VERSION_CONFLICT`）或拉取到远端并发修改且本地有未上传修改**：
  - 本地笔记的**正文、标题、标签、UUID 与所在位置原样保留**（绝不移动到“冲突保留副本”笔记本、不自动另存副本笔记）；
  - 写入/更新未解决 `conflicts` 行（含 `code`、`message`、基准 `base_json`、最新本地 `local_json`、博客最新 `remote_json` 与 `remote_version`），`note` 标 `dirty=1, conflict=1`；
  - outbox 行保留且 `base_version` 不前进，但该主题被排除出自动 push（连跑多轮同步也不会偷偷重推覆盖博客）；
  - 同步状态置 `state='error'`，`errorCount`/`conflictCount` 与 `uploadErrors` 摘要同步更新，`message` 明确提示“上传失败：N 篇内容与博客不一致或未通过博客校验（本地修改已全部保留，未覆盖博客）”，绝不显示“已同步”。后续 pull 到更新的远端版本只会刷新冲突里的 `remote_json`，不碰本地正文。
- **其它上传“不符”错误**：`VALIDATION_ERROR`（如 slug 被占用、字段超长、栏目/书目/定时规则不符等）、`FORBIDDEN`（缺少对应模型权限）、`NOT_FOUND`（远端对象已不存在）同样写入 `conflicts`（保存服务端具体中文原因）并暂停该项自动重推，主动报错给用户。网络不可达/离线不是内容不符：继续走离线队列联网自动重试，无错误项时状态为 `offline`；401/403 令牌全局失效走已有的暂停重试并提示重新配对。
- **改好字段自动重传**：对 `VALIDATION_ERROR` 冲突，用户编辑该笔记（`PUT /notes/:id`）会自动清除该条校验冲突、清 `conflict` 标记并解除 outbox 阻塞，下一轮同步自动重传（若仍不合规会再次带新原因报错）；对 `VERSION_CONFLICT`/`NOT_FOUND` 单纯打字只更新冲突里的 `local_json`，不会绕过基线检查。
- **远端删除**：
  - 远端被**永久硬删除**且本地有未上传修改：不删本地笔记、不挪位置、不改正文、不转回收站、绝不自动新建复活远端；笔记原样留在原列表（`conflict=1`），写入 `code='NOT_FOUND'` 冲突提示。
  - 远端被**永久硬删除**且本地**无修改**：自动解除远端关联转为纯本地笔记原地保留完整内容与归属（不进回收站、不复活远端，并记录快照备份）。
  - 远端 `status='trash'` 属于软删除：正常同步到本地回收站；对博客回收站执行“恢复”会恢复为**草稿**（不会直接发布）。
- **显式单篇上传接口**：`POST /local-api/notes/:id/sync` 或 `POST /local-api/notes/:id/upload`，传 query `?wait=1` 或 body `{wait:true}` 时同步执行并等待结果：成功干净返回 **200** 完整 note；冲突按类型返回 **`VERSION_CONFLICT`/`NOT_FOUND` → 409、`VALIDATION_ERROR` → 422、`FORBIDDEN` → 403**，JSON 带 `{message, code, conflictId, note, remote}`；网络不可达（outbox 仍在）返回 **503** `{message, code:'OFFLINE', note}`；超时仍在同步中返回 **202** `{started:true, pending:true, note}`。不传 `wait` 时兼容旧行为立即返回当前 note 并后台触发同步。
- **手动冲突处理**（`POST /local-api/conflicts/:id/resolve` 传 `strategy`，只有用户显式点击才执行，失败会主动抛错）：
  - `local`：以当前最新本地内容覆盖博客（采用冲突中最新 `remote_version` 作新 `baseVersion`，无远端版本号则先报错）；立即同步并检查结果，成功返回 `{ok:true, note}`，若再次冲突/校验失败则重建 conflict 并抛 409/422 错误（带最新原因）。
  - `remote`：采用博客版本。**覆盖前先把当前本地笔记完整快照写入本地历史 `note_history`（`source='before-remote-apply'`）**，再把远端数据应用到原笔记为干净状态，写处理日志（`user-chose-remote`）。
  - `merged`：把用户合并后的内容写回本地并立即以冲突 `remote_version` 推送，失败重建冲突并主动报错，成功写日志。
  - `reupload`：不动原博客文章，保留本地标题/正文/标签另发为一篇**新博客草稿**（状态 `draft`），`client_key` 与提交时的 `clientKey` 都生成**全新 UUID**（避免命中服务端 `client_map` 旧映射到死循环），成功写日志（`user-reupload-new-draft`）。
  - `deleteLocal`：解除同步关联并保留为纯本地笔记（`remoteType=null, syncEnabled=false, noteType='local'`），**正文、标题、标签全部原地保留不删、不进回收站**。
  - “最近已处理”（`recentResolved`）只记录这些用户主动选择后的处理历史，不记录系统自动行为。

### 数据不丢机制

- 所有多步数据库写入包裹事务（嵌套自动使用 SAVEPOINT），SQLite 开启 WAL 与外键约束。
- `sync_outbox` 以本地稳定 UUID 为主键主题、持久化 `mutationId` 与 `clientKey`；推送中合并的新编辑不会误删，网络超时后沿用同一 `mutationId` 重试，新建用 `clientKey` 在服务端去重。
- 本地每次修改先落 SQLite 再返回 HTTP 响应，断网时照常编辑、搜索和导出。
- 同步循环使用 Promise 互斥锁，任意时刻最多一个同步周期；SSE 只是唤醒信号，断线重连用指数退避，另有 5 秒增量轮询与 15 秒心跳兜底。

## 与博客结构对齐的视图和链接

- 视图支持：`all/local/blog/trash/notebook/tag/space/kind/status/todo/pinned/bookmarked/favorites/syncPending/about/reading/library/book/series/category/uncategorized`。
- `blogMeta`（`GET /bootstrap` 顶层字段）：`readingCategoryId`（来自 About 站点数据的 `reading_category_id`）、类型与状态中文标签。`view=reading` 严格按绑定阅读分类且排除 `kind='library'`。
- 书目 `view=book` 要求 `kind='library'` 并匹配 `library_book_id`；当给非 library 笔记传非空 `libraryBookId` 且未显式指定其它 kind 时，本地会自动把 `kind` 切为 `library`。
- 专栏 `view=series` 默认严格按 `home_tools.data.series` 中 `post_ids` 的配置顺序返回（含草稿章节；传 `publicOnly=1` 只看公开章节）。
- 链接与反链：当笔记正文与远端基线一致且远端提供 `data.outbound_ids` 时，直接使用博客服务端解析的精确引用关系重建链接（与博客 `/map/` 图谱一致）；本地刚修改正文时走临时链接解析（支持 `/post/<slug>/`、历史 slug 别名 `aliases`、完整本站 URL、`upnote://note/<uuid>`、`[[标题]]`，跳过代码块、图片与外链）。详情接口额外返回 `columns`（专栏内序号、总章数、前后章导航、公开视角前后章）和 `publicColumns`。关系图谱接口：`GET /local-api/graph?scope=public|all`。

## 备份、恢复与自动备份

- `POST /local-api/backup`：在 `data/backups/` 同时生成：
  - 自描述 JSON 全量备份（空间/笔记本/标签/笔记/记录/历史/附件元数据与 ≤2MB 小附件 base64；超过 2MB 的附件只记录元数据并在恢复报告中标注 `skipped`）；
  - `VACUUM INTO` 生成的 `.db` SQLite 快照。
- 只保留最近 **10 组**备份；`GET /local-api/backups` 列出全部 JSON 备份。
- 恢复：`POST /local-api/backup/restore` `{name, mode:'merge'|'replace', confirm:true}`。恢复前**必定先自动备份当前库**；`merge` 模式为纯本地笔记分配新 UUID 避免覆盖现有笔记，已有远端镜像仅在本地未修改时更新。文件名严格校验只允许 `data/backups/` 下的 `.json` 文件（防路径穿越）。
- 自动备份：正常启动服务后（非每次重启）若最近备份已超过 24 小时会自动执行一次，此后每 6 小时检查一次。
- 导入本软件备份 JSON（`POST /local-api/import` 且含 `app:'upnote-local-backup'` 或完整备份结构）走 merge 合并恢复逻辑。

## 数据目录结构

运行后自动生成 `data/`（已在 `.gitignore` 忽略，**绝不会打进便携 ZIP**）：

```
data/
  notebook.sqlite        # SQLite 主库（WAL）
  config.json            # 非秘密配置：serverUrl, deviceId, deviceName, 轮询间隔等
  .runtime.json          # 当前端口、pid、临时停止令牌（仅停止脚本用，不写入日志）
  secret-token.json      # DPAPI / AES-GCM 加密后的同步令牌
  attachments/<id>       # 本地附件二进制本体
  backups/               # 全量 JSON + .db 快照
  logs/server.log        # 运行日志（不记录 token 或密码）
```

`config.example.json` 是非秘密配置示例，可复制参考。

## 导出与导入

支持离线导出 Markdown（带 JSON frontmatter）、TXT、HTML、PDF（调本机 Edge/Chrome 无头打印）、Word `.docx` 和 ZIP。多篇默认自动打包 ZIP，`saveToFolder:true` 写入本地目录时逐文件校验不越出目标目录。导入支持 Markdown/TXT/HTML/DOC/DOCX/ENEX/ZIP 与本软件备份 JSON；网页剪藏 `/local-api/clip` 默认只创建纯本地笔记。

## 开机启动与后台运行

详见 [后台运行与开机启动说明.md](后台运行与开机启动说明.md)。

## 开发与测试

```bash
npm test          # 等价于 node --test test/*.test.js
npm start         # 等价于 node src/server.js
npm run release   # 生成 Windows x64 EXE 和便携 ZIP（不含 data/）
```
