# AlexB 本地笔记本与博客实时同步契约

协议版本为 `1`。本页记录博客 Java 后端、AlexNote 本地服务和两端界面的接口。

### v2.4.1 兼容说明

- 已发布和定时文章的本机改稿要经作者确认后才会提交。同步草稿可自动上传。旧版 `reference` 类型按 `article` 处理。
- 工作人员的同步会话通过 `capabilities.personalTasks` 声明待办支持。桌面端使用 `/api/notebook-sync/v1/tasks`，网页端使用 `/account/tasks/`。GET 返回字符串形式的 `owner`、`revision` 和任务数组 `items`。POST 提交同结构，成功返回新修订号，409 表示需要重新读取、核对账号并合并。任务字段与启用规则见[待办同步](alexnote-updates.md#待办同步)。
- 网关在成功的同步会话响应中通过 `X-AlexNote-Version` 提示可用版本。桌面端下载后验证签名和摘要，用户确认后安装。

## 1. 总体原则

1. **本地优先**：本地笔记本在 `127.0.0.1` 启动独立进程，数据写入本机 SQLite（Node 内置 `node:sqlite`），不依赖博客在线才能读写、搜索、导出。断网修改进入本地 `sync_outbox`，联网后自动推送。
2. **本地笔记**的 `notes.remote_type IS NULL`，仅在用户点击「上传到博客」后建立远端关联。默认提交为草稿，后续按发布状态和账号设置决定是否自动回写。
3. **SSE 只是唤醒信号**：所有实体数据以 `/snapshot` 和 `/changes` 拉取结果为准，SSE 丢失不丢数据。客户端 SSE 断线时用带 `Authorization: Bearer` 的 `fetch` 流重连（浏览器原生 `EventSource` 不能带自定义请求头，因此本地 Node 后端连博客 SSE，再向本地 UI 提供同源 SSE）。本地另有 5 秒兜底增量轮询与 15 秒心跳。
4. **博客按钮语义**　服务端登记工作人员账号和可选目标设备，随后通知对应笔记本。设备完成同步后回传请求序号、待同步数和冲突数。管理页分别展示设备回执和同步结果。
5. **权限与秘密**：笔记本同步是工作人员功能。Bearer 令牌表存 SHA-256 摘要，原文形如 `abn_<43位base64url>`，仅创建时返回一次。令牌关联 `auth_user`，要求用户当前 `is_active=true AND is_staff=true`，权限按账号当前模型权限实时判断；支持撤销和过期。令牌不写日志、不进仓库；本地用 Windows DPAPI（失败时退回本机 key 文件 AES-256-GCM）加密保存。密码只在一次性换取令牌时驻留内存，不落盘。
6. **公网路径**：公开入口 `http://wv3m3q.ccwu.cc:23232` 是 Node 网关。Node 网关会把 `/api/<x>` 剥成 `/<x>` 转发到 Spring，非 `/api` 的非页面响应原样透传。因此本地客户端请求 `${serverUrl}/api/notebook-sync/v1/...`；博客浏览器同源请求 `/notebook-sync/web/...`（不带 `/api`）。所有成功与错误响应都不带 `X-Blog-View`。

## 2. 服务端数据库基础设施

新包统一使用 `cn.alexb.blog.sync`（全小写包段，满足 `SourceConventionsTest`），Mapper 放 `src/main/resources/mapper/NotebookSyncMapper.xml`，namespace `NotebookSyncMapper`。DDL 每条语句单独一个 `<update>`，不要在单个参数化 PreparedStatement 中拼接多条命令。所有 Java 文件严格遵守 `SourceConventionsTest`（类/字段/方法/构造器/record 组件 Javadoc、`@author`、创建日期 `2026-12-30`、`@param/@return/@throws`、单行 ≤120 字符、空格缩进）。

### 2.1 自建表（启动构造函数中幂等创建）

- `blog_sync_token`：`id varchar(36) PK`, `owner_id bigint not null references auth_user(id) on delete cascade`, `name varchar(80) not null`, `device_id varchar(80) not null`, `token_hash varchar(64) not null unique`, `token_hint varchar(16) not null`, `scopes varchar(120) not null default 'notebook'`, `created_at timestamptz not null`, `last_used_at timestamptz`, `expires_at timestamptz`, `revoked_at timestamptz`。
- `blog_sync_entity_state`：`entity_type varchar(32) not null`, `entity_id varchar(120) not null`, `version bigint not null default 1`, `deleted boolean not null default false`, `updated_at timestamptz not null default now()`, PK `(entity_type, entity_id)`。行永不物理删除，充当永久删除墓碑与单调版本。
- `blog_sync_change`：`seq bigserial primary key`, `xid bigint not null`, `entity_type varchar(32) not null`, `entity_id varchar(120) not null`, `entity_version bigint not null`, `operation varchar(16) not null`, `origin varchar(120) not null default 'server'`, `changed_at timestamptz not null default now()`；索引 `(xid, entity_type, entity_id, seq)`。保留 180 天；清理时在 `blog_sync_meta(key varchar(80) PK, value text not null)` 写入 `pruned_before_xid`。
- `blog_sync_meta(key varchar(80) PK, value text not null)`。
  `server_id` 在建表时生成一次，保存当前博客数据库的稳定 UUID。更换访问域名会继续使用同一身份。
- `blog_sync_mutation`：`mutation_id varchar(64) PK`, `owner_id bigint not null`, `entity_type varchar(32) not null`, `entity_id varchar(120) not null`, `result text not null`, `created_at timestamptz not null default now()`。只保存非秘密结果 JSON，用于请求幂等。
- `blog_sync_client_map`：`owner_id bigint not null`, `entity_type varchar(32) not null`, `client_key varchar(64) not null`, `remote_id varchar(120) not null`, `created_at timestamptz not null default now()`, PK `(owner_id, entity_type, client_key)`。即使客户端超时后换 mutationId 重试同一 `clientKey` 的新建，也不会重复建博客记录。
- `blog_sync_signal`：单行 `id integer primary key check(id=1)`, `seq bigint not null default 0`, `kind varchar(32) not null default 'manual-sync'`, `origin varchar(120) not null default ''`, `post_id bigint`, `changed_at timestamptz`；初始化插入 `(1,0,'manual-sync','',null,null)`。
- `blog_sync_request` 保存每次手动请求的序号、发起账号、目标设备及时间。目标设备为空时投递给该账号的全部设备。`blog_sync_reply_receipt` 在同一事务内保存评论回复的重试编号、请求内容摘要和回复主键。
- `blog_sync_device`：`device_id varchar(80) primary key`, `owner_id bigint not null`, `label varchar(120) not null default ''`, `last_seen_at timestamptz`, `last_sync_at timestamptz`, `cursor text not null default '0'`, `state varchar(32) not null default 'idle'`, `message varchar(300) not null default ''`, `pending_count integer not null default 0`, `conflict_count integer not null default 0`, `signal_seq bigint not null default 0`。

### 2.2 触发器与防漏游标（不使用全局 advisory 锁）

`AFTER INSERT OR UPDATE OR DELETE` 触发器在事务内调用公共 SQL 函数 `blog_sync_record(p_type text, p_id text, p_op text)`：
- `v_op = 'delete'`（业务行物理 DELETE 时；软删除 `status='trash'` 是普通 upsert）或 `'upsert'`；
- `INSERT INTO blog_sync_entity_state ... ON CONFLICT (entity_type,entity_id) DO UPDATE SET version = blog_sync_entity_state.version + 1, deleted = excluded.deleted, updated_at = now() RETURNING version` 得到 `v_version`；
- `INSERT INTO blog_sync_change(xid, entity_type, entity_id, entity_version, operation, origin) VALUES (pg_current_xact_id()::text::bigint, p_type, p_id, v_version, v_op, coalesce(nullif(current_setting('blog.sync_origin', true), ''), 'server'))`。

业务触发器映射（删除父表时子表级联触发器可能随后再记一条 upsert，拉取端以“权威业务行当前是否存在”为准判定最终 `deleted`，所以不会把已删文章复活）：

| 触发器所在表 | entity_type | 主键列（多列用冒号 `:` 拼接值） | 操作映射 |
| --- | --- | --- | --- |
| `blog_post` | `post` | `id` | INSERT/UPDATE→upsert，DELETE→delete |
| `blog_postslug` | `post` | `post_id` | 一律 upsert 父文章 |
| `blog_post_tags` | `post` | `post_id` | 一律 upsert 父文章 |
| `blog_category` | `category` | `id` | 标准 |
| `blog_tag` | `tag` | `id` | 标准 |
| `blog_librarybook` | `library_book` | `id` | 标准 |
| `blog_page` | `page` | `id` | 标准 |
| `blog_project` | `project` | `id` | 标准 |
| `blog_link` | `link` | `id` | 标准 |
| `blog_site` | `site` | `id` | 标准 |
| `blog_site_presentation` | `site_presentation` | `id` | 标准 |
| `blog_home_tools` | `home_tools` | 固定 `'1'` | 一律 upsert |
| `blog_home_profile` | `home_tools` | 固定 `'1'` | 一律 upsert |
| `blog_user_navigation` | `navigation` | `owner_id` | 标准 |
| `blog_comment` | `comment` | `id` | 标准 |
| `blog_comment_owner` | `comment` | `comment_id` | 一律 upsert 父评论 |
| `blog_reader_progress` | `reader_progress` | `owner_id,item`（拼成 `1:star:12`） | 标准 |
| `blog_editor_draft` | `editor_draft` | `owner_id,post_key`（拼成 `1:12`） | 标准 |
| `blog_version` | `version` | `id` | INSERT→upsert，DELETE→delete |
| `blog_drivefile` | `drive_file` | `id` | 标准 |
| `blog_slug_redirect` | `redirect` | `model,old_slug` | 标准 |

实现一个 `blog_sync_install_trigger(tbl text, typ text, cols text, fixed_id text, parent_mode boolean)` PL/pgSQL 函数，先检查 `to_regclass('public.' || tbl) IS NOT NULL`，不存在则直接返回，存在则 `DROP TRIGGER IF EXISTS ...` 后动态 `EXECUTE` 建触发器（动态标识符用 `quote_ident`）。安装函数放在 Spring `ApplicationReadyEvent` 监听中执行（确保 `HomeTools`、`PostDrafts`、`CommentThreads`、`HomeAccounts` 等构造器建表已完成），构造函数只建上述自建表。随后执行幂等 `backfill`：对所有现存业务实体 `INSERT ... ON CONFLICT DO NOTHING` 初始化 `blog_sync_entity_state(version=1)`（包含 `home_tools:'1'`、`site:'1'`、`series` 不单独建实体），不插入 change 行、不触发业务写入。

**为什么游标用 `xid` 重叠窗口**：序列号 `seq` 会预分配，小 seq 的大事务可能后提交，直接用 `seq > cursor` 会永久漏数据。改为：
- 请求 `GET /changes?after=<token>&limit=200&pageToken=<opaque>`：
  - 纯数字 `after` 是上一轮捕获的安全水位 `sinceXid`（兼容字符串或数字，客户端按字符串保存）。
  - 若是新一轮（无 `pageToken`），服务端读取当前 `SELECT pg_snapshot_xmin(pg_current_snapshot())::text::bigint` 作为本轮固定 `toXid`。`xid < toXid` 的事务在本轮开始前已经全部结束；仍在执行的事务其 `xid >= toXid`，它们之后提交的变更下一轮用 `xid >= toXid`（含等号）一定重新拉到。
  - 本轮按实体分组查询 `WHERE xid >= sinceXid AND (entity_type, entity_id) > (lastType, lastId)`，`GROUP BY entity_type, entity_id ORDER BY entity_type, entity_id LIMIT limit+1`，每组取 `max(seq)` 对应的最新一条 change 作为代表（只扫描 `xid >= sinceXid`）。这样同一实体只出现在一页。
  - 若还有下一页，返回 `nextCursor` 为 `base64url(JSON{sinceXid,toXid,lastType,lastId})`，`hasMore:true`；客户端原样回传 `pageToken` 或 `after=<nextCursor>` 继续本轮（兼容最简单实现：`nextCursor` 直接返回该 opaque 字符串，客户端下一轮循环把它传回 `after` 参数，服务端识别非纯数字即以它续页）。最后一页返回 `nextCursor = String(toXid)`，`hasMore:false`。客户端可以每页应用 item 并保存当前 `nextCursor`：崩溃恢复时若 token 是 opaque，服务端继续剩余实体，最后推进到 `toXid`，不丢数据。
  - 把本轮每个代表 `(entity_type, entity_id)` 转为**当前权威状态的 `SyncItem`**（不是历史 payload）：若业务行当前不存在（且账号有权知道该类型删除），`deleted=true, data=null`；否则 `deleted=false, data=当前最新完整字段`。同一实体页内多轮循环最多重拉 `xid` 落在重叠窗内已见过的项，客户端按 `version` 与内容幂等处理。
  - 若纯数字 `after` 小于 `blog_sync_meta.pruned_before_xid`，返回 `{resetRequired:true, items:[], nextCursor: String(toXid), hasMore:false}`，客户端重做 snapshot。

## 3. 同步信封、类型与权限

### 3.1 `SyncItem` 结构

```json
{
  "type": "post",
  "id": "12",
  "version": 4,
  "deleted": false,
  "seq": 987,
  "origin": "device:device-uuid 或 server",
  "data": { }
}
```
`id` 永远是字符串，等于 2.2 表中的键；`data` 中业务主键 `id` 保持数字（除固定字符串外）。时间字段用 UTC ISO-8601 字符串（如 `2026-12-30T08:00:00Z`）或 `null`。`version` 取 `blog_sync_entity_state.version`，`seq/origin` 取代表 change 行；snapshot 中没有 change 时 `seq:0, origin:"snapshot"`。

类型集合（**没有单独 `series` 类型**，专栏包含在 `home_tools` 中，避免交叉版本冲突）：
`post, category, tag, library_book, page, project, link, site, site_presentation, home_tools, navigation, comment, reader_progress, editor_draft, version, drive_file, redirect`。

### 3.2 各类型 `data` 字段

旧版 `reference` 输入按 `article` 处理。书目同步只传资料，电子书原件由博客后台维护。

- `post`：`id,title,slug,excerpt,body,kind,status,pinned,pinned_at,allow_comments,publish_at,updated,category_id,library_book_id,tag_ids`(数字数组，升序)`tags`(`[{id,name,slug}]`)`category`(`{id,name,slug}|null`)`library_book`(`{id,title,slug}|null`)`aliases`(当前及全部 `blog_postslug` slug 字符串数组)`outbound_ids`(按博客 `Markdown.references` + `blog_postslug` 规则解析出的被引用远端文章 ID 数字数组，排除自引用，规则同 `ReadingMap.edges`)。`kind ∈ article|note|library`；`status ∈ draft|published|scheduled|trash`。**栏目真实语义**：`/articles/` 对应 `kind='article'`，`/notes/` 对应 `kind='note'`，`/library/` 对应 `kind='library'` 且通过 `library_book_id` 归属书目（`library_book_id` 非空时博客强制 `kind='library'`），`/reading/` 对应 **`category_id == reading_category_id` 且 `kind != 'library'`**（跨 kind 的分类栏目，绝不等于 library）。
  `outbound_slugs` 记录 Markdown 正文所引用的本站文章地址，包括尚未创建的目标。客户端可以依据当前文章和历史别名重新解析这些链接。
- `category`：`id,name,slug`。
- `tag`：`id,name,slug`。
- `library_book`：`id,title,slug,author,reading_status,recommendation`（`reading_status ∈ planned|reading|finished`）。
- `page`：`id,title,slug,description,body,public,updated`。
- `project`：`id,name,description,repository,demo_url,technology,order,public,github`(对象)`synced`。
- `link`：`id,name,url,description,order`。
- `site`：`id,name,author,description,introduction,navigation`(解析后的数组)`social`(解析后的数组)`footer,reading_category_id`(Long 或 null，来自 `blog_site_category_binding` 中 `binding='reading'` 的 `category_id`；该表变动也触发 `site` 同步，`site` mutation 支持可选更新 `reading_category_id`)。
- `site_presentation`：原始列 `id,title_template,description,notice,maintenance`（`maintenance` 布尔）。仅 `superuser` 可读/写/出现在 snapshot 与 changes（他人即便游标跨过也直接跳过该 item）。
- `home_tools`：`{links:[{label,url,group,members,health}], search_mode:'all|both|google|baidu|off'（兼容 HomeTools.Mode.key，若保存进旧 search_mode 列注意映射）, default_engine:'baidu|google|bing|github|site', layout, modules, rotation, series:[{name,slug,intro,post_ids:[数字...]}], profile:{layout,modules,rotation,series}}`。读取用 `HomeTools.read()` 或数据库行组装，确保包含空专栏和草稿章节；写时保留 `layout/modules/rotation`（若 data 显式提供则校验更新），用 `HomeTools.save(new Settings(...))` 或等价事务同时写两张表。为专栏 slug 改名写 `blog_slug_redirect(model='series', old_slug, target)`（按名称或位置匹配旧项）。
- `navigation`：`{owner_id,revision,preferences}`，`preferences` 为解析后的对象；只能读写当前账号自己的行，写时 `revision` 单调加一（`where owner_id and revision = 旧 revision` CAS，同时受同步 `version` 检查保护）。
- `comment`：`{id,post_id,parent_id,name,email,body,status,created,withdrawn,owner_id}`（`email/owner_id` 只对 `view_comment` 工作人员给真实值，普通读者永不接收他人邮箱）。`withdrawn` 来自 `blog_comment_owner.withdrawn`（无 owner 行且正文/署名为匿名占位可按 false 或结合 owner withdrawn 判断，保持与现有查询一致）。
- `reader_progress`：`{owner_id,item,changed,payload}`，`payload` 为解析后的 JSON 值（对象或布尔），写入 JSON 文本不超过 4096 字节。
- `editor_draft`：`{owner_id,post_key,revision,base_updated,saved_at,fields}`，`fields` 为对象。只能访问 `owner_id == 当前用户`。
- `version`：`{id,post_id,created,snapshot}`，`snapshot` 为解析后的对象（含 `tags` 数字 ID 数组等 `PostEditing.VERSION_FIELDS`）。只读（客户端恢复版本通过普通 `post` upsert，复用 `PostEditing.save` 自动生成新快照）。
- `drive_file`：`{id,name,blob,size,created,share_token,share_until,download_url}`，`download_url` 为同步下载路径 `/api/notebook-sync/v1/drive/<id>/content`。
- `redirect`：`{model,old_slug,target}`（`model ∈ category|tag|librarybook|page|series`；**`target` 是完整站内路径**，如 `/categories/new-slug/`、`/tags/new-slug/`、`/library/new-slug/`、`/page/new-slug/`、`/series/new-slug/`，不是裸 slug；改名时必须同时删除 `old_slug = newSlug` 的旧重定向防止循环，规则完全对齐 `StudioModels.save` 与 `HomeToolsPages.saveSeriesRedirects`）。

### 3.3 可见性（工作人员内部仍按模型权限细分）

同步入口仅允许 `account.staff()`（否则 403）。在此基础上：
- 读 `post` 要求 `view_post`（或 `change_post`）；新建要求 `add_post`；更新要求 `change_post`；永久删除要求 `delete_post` 且请求明确 `confirm:true`。
- `category/tag/library_book/page/project/link/comment/drive_file` 分别映射博客权限模型名 `category/tag/librarybook/page/project/link/comment/drivefile`，读要求 `account.view(model)`，写要求 `can('add_'+model / 'change_'+model)`，删除要求 `can('delete_'+model)`。`comment` 另支持新建评论（登录且可公开评论文章 → pending）和本人撤回。
- `site`、`home_tools` 读要求 `view_site`（或 `view_post` 对 home_tools 只读公开链接也可以，但回写必须 `change_site`），写要求 `change_site`。
- `site_presentation` 仅 `superuser`；`version` 读要求 `account.can('change_post')`（与博客版本页一致）；`redirect` 读要求 `view_post` 或 `view_site`，写仅 `change_site`。
- `navigation`、`reader_progress`、`editor_draft` 只同步 `owner_id == account.id()` 的行（`editor_draft` 另要求相关 `add_post/change_post` 权限）。

## 4. 博客 Java HTTP 接口

### 4.1 Bearer 认证与 `SessionGate` 修改

- `SessionGate` 保持现有构造器签名不变（测试直接 new）。`user(HttpServletRequest)` 在检查 session 前先看 `Authorization: Bearer ...`：仅接受以 `abn_` 开头、长度合理的令牌，SHA-256 hex 查 `blog_sync_token` 联查 `auth_user`，校验未撤销、未过期、`is_active AND is_staff`，加载与现有 session 相同的 `blog/auth` 权限集合，构造 `Account` 并设置请求属性 `alexb.sync.token`（token id）、`alexb.sync.origin = "device:" + device_id`（来自 token 行 `device_id`）。对 `last_used_at` 做 5 分钟节流的异步/同事务外更新，更新失败不影响认证。
- `doFilterInternal`：
  - `syncPath = path.startsWith("/notebook-sync/")`（`normalizedPath` 去掉尾斜杠与否都已覆盖）。
  - `forwarded` 写限制放行 `syncPath`。
  - 非安全方法若 `syncPath` 且请求带 `Authorization: Bearer` 头则**豁免 CSRF**（Bearer 不会被浏览器跨站自动携带），其余 `/notebook-sync/` 请求照常要求双重提交 CSRF 与 Origin。
  - `syncPath` 在通过上述检查后强制：必须有有效 `user(request).staff()`（session 或 Bearer），否则返回 `401`（无身份）或 `403`（非 staff）JSON `{"message":"..."}`，不跳登录 HTML；加 `X-Robots-Tag: noindex` 和 `Cache-Control: no-store`。
  - 维护模式判断处把 `syncPath` 当作已豁免路径（且 staff 本来就豁免）。
  - `/admin/blog/notebook-sync/` 是普通后台路径，走原有 admin staff 门禁与 CSRF。

### 4.2 客户端接口（前缀 Spring `/notebook-sync/v1`，外部经网关 `${serverUrl}/api/notebook-sync/v1`）

认证支持 Bearer 或 staff session（POST 无 Bearer 时仍需 CSRF）。所有返回 JSON 的方法用 `ResponseEntity<?>` 或普通 `@RestController` 对象返回，不加 `X-Blog-View`。统一 `@RestControllerAdvice(basePackages="cn.alexb.blog.sync")` 将参数错误→400、权限→403、找不到→404、冲突→409、其他→500，输出 `{"message": "中文可读信息"}`。

- `GET /session` → `{apiVersion:1, serverId, deviceId, idempotentActions, serverTime, user, capabilities, cursorHighWater}`。`serverId` 和 `user.id` 用于确认同步数据来源。`deviceId` 是 Bearer 令牌的设备标识，网页登录时为空。`cursorHighWater` 为数字字符串。`idempotentActions` 当前包含 `commentReply`。
- `GET /snapshot?afterType=&afterId=&limit=200&highWater=<首次返回的字符串>` → 从 `blog_sync_entity_state` 按 `(entity_type, entity_id)` keyset 分页（包括 `deleted=true` 的墓碑行，跳过当前账号无权限的类型/行），逐行调用 `loadItem(type,id)`。第一页若 `highWater` 未传，服务端取当前 snapshot xmin 字符串作为本轮 `highWater`。返回 `{items:[SyncItem], nextType, nextId, done:boolean, highWater}`。客户端按 `(type,id)` keyset 传 `afterType/afterId` 拉完 `done=true`，然后立刻执行 `/changes?after=<highWater>`，即可覆盖 snapshot 期间发生的任何新写入或删除。对被墓碑且账号已无权查看的项返回通用 `{type,id,version,deleted:true,seq:0,origin:'tombstone',data:null}`（仅限工作人员；`site_presentation` 非超管直接跳过）。
- `GET /changes?after=0&limit=200` → 按 2.2 的 xid 重叠窗口算法返回 `{items:[SyncItem], nextCursor, hasMore, resetRequired}`。`limit` 限制实体组数 1 到 500。快照和增量的每一页都在一致的数据库读取事务中组装。权限过滤后可能出现空的中间页，应继续按 `done` 或 `hasMore` 翻页。游标超过当前数据库水位或早于保留范围时，服务端返回 `resetRequired:true`。
- `POST /mutations` 请求：
  ```json
  {
    "deviceId": "设备 UUID",
    "mutations": [
      {
        "mutationId": "UUID",
        "clientKey": "本地稳定 UUID（新建幂等）",
        "type": "post",
        "id": "123 或 0 或空字符串（新建）",
        "op": "upsert | delete | withdraw",
        "baseVersion": 4,
        "confirm": false,
        "data": { }
      }
    ]
  }
  ```
  - 每批最多 50 项；每个 mutation **独立 `db.transaction`**，单项业务失败回滚该项不影响其余项；对 PostgreSQL 死锁/序列化失败（SQLState `40P01/40001`）最多自动重试 2 次（短退避）。
  - 事务内 `db.optional("NotebookSyncMapper.setOrigin", "device:" + deviceId)`（SQL `select set_config('blog.sync_origin', #{args[0]}, true)`）设置本事务 origin，使触发器 change 行 `origin` 为该设备。
  - 幂等与新建映射：先按 `mutation_id` 查 `blog_sync_mutation`（并核对 `owner_id`），命中直接返回已存 result；若 `clientKey` 非空，查 `blog_sync_client_map(owner_id,type,clientKey)`，若已映射 `remote_id` 且本次为新建（`id` 为 0/空/local:），视为重复新建：返回当前 canonical item 且 `duplicate:true`（不要拿旧 body 覆盖后续新改动，也不要因 `baseVersion=0` 报冲突），同时写 `mutation_id` 结果。首次成功后在同一事务写 `client_map`（`ON CONFLICT DO NOTHING`）。
  - 版本 CAS（**先锁业务行，再读 state version，不要先锁 state 行**）：
    - 已存在对象：在本事务先对对应业务主表执行 `SELECT ... WHERE id=? FOR UPDATE`（`site`/`home_tools`/`series` 锁 `blog_site` id=1；`home_tools` 另锁对应配置行，必要时用固定顺序先 `blog_site` 后 `blog_home_profile`；`navigation/reader_progress/editor_draft` 锁各自复合主键行）以阻塞同对象写者。由于其它写者的 state version 加一只发生在持有业务行锁的事务提交前的触发器里，我们持有业务行锁后普通读取 `blog_sync_entity_state.version` 就是稳定最新值。若 `version != baseVersion`，抛内部冲突信号（事务回滚），返回 `{ok:false, code:'VERSION_CONFLICT', currentVersion, currentItem}`（`currentItem` 由事务外重新读取）。
    - 新建：`baseVersion` 必须为 0（允许省略当 0），目标远端 ID 不存在。
  - 写后重新读取 canonical `SyncItem` 作为结果 `item`，写入 `blog_sync_mutation(mutation_id,owner_id,type,item.id,json,now)`。响应 HTTP 200：
    `{results:[{mutationId, clientKey, ok:true, item, duplicate?:false}, {mutationId, clientKey, ok:false, code:'VERSION_CONFLICT'|'VALIDATION_ERROR'|'NOT_FOUND'|'FORBIDDEN', message, currentVersion?, currentItem?}]}`。
  - 各类型写语义（字段白名单，绝不整 map 直接 update）：
    - `post`：构造白名单字段 `title,slug,excerpt,body,kind,status,pinned,allow_comments,category_id,library_book_id,publish_at(Instant),tag_ids`；`publish_at` 兼容 ISO 字符串转 `Instant`；`tag_names` 数组额外按名称匹配已有 `blog_tag`，不存在且 `account.can('add_tag')` 时创建（slug 用 `PostEditing.slugify`，冲突加短随机后缀），合并去重成 `tag_ids`。用 `PostEditing.validate(data, errors, id)` 校验，错误非空抛 `IllegalArgumentException`；调用 `PostEditing.save(id, data)`（嵌套 `db.transaction` 自动复用外层事务，自动写历史 slug、去重版本快照）。更新前可在本事务先调用 `editing.snapshot(id)` 或直接交给 `PostEditing.save`（它自身会保存前后快照）。`op='delete'` 且 `confirm=true`：校验 `delete_post` 后用当前 `updated` 调 `PostDeletion.deletePermanently`（`trashOnly=false`，因为博客详情页允许确认后永久删除任意文章；本地 UI 默认只把回收站内容传到这里）。从 `trash` 不能直接到 `published/scheduled` 的校验已由 `PostEditing.validate` 保证。
    - `category`：字段 `name(≤50 必填), slug(≤70, 可自动 slugify)`；唯一冲突给可读中文错；新建 `db.insert`，更新 `db.update`，改名 slug 时 upsert `blog_slug_redirect(model='category',old_slug,target=newSlug)`。删除前对关联文章调用 `editing.snapshot(postId)`（博客原逻辑），再删除分类行（外键 `ON DELETE SET NULL` 保留文章并触发文章变更）。
    - `tag`：`name(≤50),slug(≤70)`；同名冲突若新建则返回已存在 tag item（视为合并），slug 冲突不同名则报错；删除前给相关文章 snapshot。
    - `library_book`：`title(≤140),slug(≤100),author(≤100),reading_status(枚举),recommendation(≤600)`；删除前给相关文章 snapshot；slug 改名写 `redirect(model='librarybook')`。
    - `page`：`title(≤100 必填),slug(≤80,可生成),description(≤220),body(≤200000),public(boolean)`；校验 slug 不与现有 page/redirect 冲突，改名写 `redirect(model='page')`，更新 `updated=Instant.now()`。
    - `project`：`name(≤90),description(≤300),repository(规范化 Projects.normalizeRepository，空或非合法 owner/repo 处理规则与 Projects.validRepository 对齐),demo_url(Projects.validUsageUrl),technology(≤120),order(≥0),public`；GitHub 字段不允许客户端伪造覆盖（保持服务端原值）。
    - `link`：`name(≤70 必填),url(必须 HomeTools.validUrl 且长度≤200),description(≤180),order(≥0)`。
    - `site`：`name(≤28),author(≤50),description(≤220),introduction(≤200000),navigation,social,footer(≤130)`；数组转 JSON 存库，逐项校验链接 URL（与 `StudioModels` 对 `link-rows` 的规则一致，允许站内 `/` 开头链接）。更新 `blog_site` id=1。
    - `site_presentation`：仅 superuser，白名单 `title_template,description,notice,maintenance`，走 `SitePresentation` 服务若有公开保存方法，否则按表列更新并确保缓存失效（查看 `SitePresentation` 实现，优先调用其方法）。
    - `home_tools`：`links`（≤30，字段校验复用 HomeTools 规则）、`search_mode`（兼容 `all`→`Mode.ALL`、`both`→`Mode.BOTH` 等 `Mode.from`）、`default_engine`（`Engine.from`；`all` 映射存库值按 HomeTools.save 既有规则），以及 `series:[{name,slug,intro,post_ids}]` 和可选 `layout,modules,rotation`；用当前 `HomeTools.read()` 保留未传字段，构建 `HomeTools.Series`（注意 `posts` 元素转 `Long`，并过滤/拒绝不存在文章？`Profile.valid` 只要求正整数，尽量与后台一致），`homeTools.save(new Settings(...))`，并写 slug 变更的 `redirect`。
    - `navigation`：当前用户 `preferences` 对象，`revision` 条件递增 upsert（可参考 `HomeAccounts`）。
    - `comment`：新建（`id=0/空`，`baseVersion=0`）：校验目标公开文章 `allow_comments`（有 `view_comment` 的工作人员也允许对公开文章发评论）、可选 `parent_id` 必须为同文章已通过顶级评论（复用 `CommentThreads.canUseParent`，必要时改成 public），`body` 1..1500、`name` ≤40（默认当前用户名，`email` 取 `auth_user.email`），状态 `pending`（除非调用专门的 staff reply action），插入 `blog_comment` 并绑定 `comment_owner`（可参考 `CommentThreads.remember`，改 public 或等价 SQL）。已有评论 upsert 仅允许改 `status`（`pending|approved|rejected`），要求 `change_comment`，调用 `CommentThreads.moderate`（改为 public）保持父子约束。`op='withdraw'` 调 `withdraw`（改 public，按当前用户本人撤回）。`op='delete'` 要求 `delete_comment` 且 `confirm=true`，删除评论及子回复树（利用外键级联或先删子后删父），触发器写墓碑。
    - `reader_progress`：只写当前用户；`item` 允许 `(read|star|later):[0-9]+` 或 `series:<slug>`；文章必须存在（对 staff 可含非公开文章），`series:` payload 为 boolean 且专栏 slug 存在；`payload` 序列化 ≤4096；服务端 `changed = max(System.currentTimeMillis(), oldChanged+1)`；upsert SQL 带 `on conflict(owner_id,item) do update ... where blog_reader_progress.changed <= excluded.changed`（修复乱序覆盖）并返回最新 canonical。`op='delete'` 物理删除该用户该 item（触发器记 delete）或写取消墓碑 payload（推荐 status 取消用 payload 0，保留现有语义）。
    - `editor_draft`：只允许当前用户；调用 `PostDrafts.save`（`revision` CAS 与 `base_updated` 校验）或在 `op='delete'` 调 `PostDrafts.finish`；`PostDrafts.StaleArticle` 映射为 `VERSION_CONFLICT`。
    - `drive_file`：文件内容不能经 JSON 改；已有元数据只读，`share/revoke` 用 actions，`delete` 要求 `delete_drivefile,confirm:true`，在同一事务删 DB 行后调用/事务后调用 `AssetStore.deleteDrive(blob)` 清理磁盘文件（失败仅记录不影响已提交墓碑，与博客一致）。`version`、`redirect` 中 `version` 只读；`redirect` 可 upsert/delete 需 `change_site`。

- `POST /actions`（JSON `{action, ...}`，返回 JSON 或文件；权限同上）支持：
  - `markdown` `{body}` → `{html, headings}`（用 `Markdown.render`，要求 `add_post` 或 `change_post` 或 `view_site`）。
  - `precheck` `{body,excerpt,slug,status,publish_at,post_id}` → `{issues:[{field,message,target?}]}`。优先把 `EditorialPages.check` 的核心校验提取/复用（可以最小重构 `EditorialPages` 增加一个 package/public 方法或传入参数映射），不要伪造永远无问题。
  - `references` `{q,current}` → `{items:[{id,title,slug,url}]}`（同博客引用搜索规则）。
  - `sharePreviewList` `{postId}` → `{items:[{id,expires,created?}]}`（不含秘密 digest/token；`change_post`）。
  - `sharePreviewCreate` `{postId,duration}` → `{id, url, expiresAt}`，`duration ∈ 900|3600|86400`，url 为完整公开 `/preview/post/#...` 或博客实际使用的 fragment 形式（阅读 `SharedPostPreview` 源码严格保持一致），原始 token 只在本次响应返回。
  - `sharePreviewRevoke` `{postId,id}` → `{ok:true}`。
  - `projectSync` `{id}` → `{item}`（调用 `Projects.sync`）。
  - `driveShare` `{id,revoke:boolean}` → `{item, shareUrl?}`（7 天有效或撤销，逻辑同 `StudioModels.shareDrivefile`）。
  - `commentReply` `{commentId,body,requestId?}` → `{item}`。要求 `add_comment` 和 `view_comment` 权限。提交到已审核且可回复的顶级评论，正文限 1 到 1500 字。带 `requestId` 的请求按账号去重，重试需沿用原有编号及内容。
  - `commentWithdraw` `{postId,commentId}` → `{ok:true}`（本人撤回规则）。
  - `importServerDocument` 不必做（本地离线导入更全）。

- 文件与导出端点（前缀同上，支持 Bearer，因此不走带页面模型的控制器）：
  - `GET /drive/{id}/content`：要求 `view_drivefile`，从 `${settings.data()}/drive/<blob>` 流式返回文件字节，校验路径 normalize 后仍在 drive 目录内且无符号链接越界，设置正确 `Content-Type`（`Files.probeContentType` 回退 octet-stream）、`Content-Length`、`Content-Disposition: attachment; filename*=UTF-8''<编码>` 和 ETag。
  - `POST /drive`：`multipart/form-data` 字段名 `file`，要求 `add_drivefile`，调 `AssetStore.addDrive(file)`，返回 `{item: <canonical drive_file SyncItem>}`。
  - `GET /export/post/{id}/{format}`：`format ∈ markdown|html|docx|notion`，要求 `view_post`，调用现有导出逻辑（阅读 `EditorialPages` 与 `ContentExports` 的公开方法）返回对应字节、`Content-Type` 与 RFC5987 文件名；同步接口路径本身不要带 `/admin` 以便 Bearer 可用。

### 4.3 SSE、心跳与网页按钮接口（staff）

- SSE 广播器每秒检查新增变更和同步请求。实际数据变更会唤醒所有连接，手动请求只通知对应账号和设备。`event: change` 携带 `{maxSeq, signalSeq}`，其中 `signalSeq` 对应本连接能接收的最新请求。每 15 秒发送 `: ping` 保活。令牌撤销会结束与该令牌相关的现有连接。
- `GET /notebook-sync/v1/events?deviceId=<id>&label=<name>`（staff session 或 Bearer）→ `SseEmitter`；连接时 upsert `blog_sync_device`（`last_seen_at=now()`，`owner_id=当前用户`）并立即发一个 `event: hello` data `{serverTime, signalSeq}`，促使客户端连接即同步。设备 heartbeat 只更新归属自己的 device 行。
- `POST /notebook-sync/v1/heartbeat` 接收 `{deviceId, label?, cursor?, state?, message?, pendingCount?, conflictCount?, lastSyncAt?, signalSeq?}`。设备登记和在线时间只由所属账号更新。回传 `{ok, serverTime, signalSeq, online}`，其中 `signalSeq` 是该设备可接收的最新请求。客户端在完成对应同步周期后确认。服务端保留已经确认的最大序号，忽略超过当前请求的回执。
- 网页同源接口（`/notebook-sync/web/...`，**全部要求 staff session**，POST 走正常 CSRF）：
  - `GET /notebook-sync/web/status?includeTokens=false` 返回 `{serverTime, onlineCount, devices, signal, tokens}`。`devices` 包含最后一次心跳、最后同步、待同步数、冲突数、已确认序号 `signalSeq`、待确认请求 `requestedSignalSeq` 和凭据状态 `credential`。近期 35 秒内报告心跳且凭据仍有效的设备显示在线。状态只涉及当前账号。仅管理页请求令牌列表。
  - `POST /notebook-sync/web/tokens` JSON `{name, deviceId?, expiresDays?}`（`name` 默认“本地笔记本”，≤80；`expiresDays` 可空表示不过期，否则 1..3650）→ 限流 `access.rate(req, "sync-token-create", 20, 3600)`；生成 token，只返回一次 `{token: "<原文>", id, deviceId, name, pairing:{serverUrl: "<当前请求 origin>", token: "<原文>", deviceId, name}}`。`serverUrl` 使用配置 `SITE_URL`（若非空）或 `settings.origin(req)`，确保本地拿到公网可访问地址而不是 `127.0.0.1`。
  - `POST /notebook-sync/web/tokens/revoke` JSON `{id}` → 撤销当前用户自己的 token（superuser 可撤销任意 staff token），设 `revoked_at=now()`，返回 `{ok:true}`。
  - `POST /notebook-sync/web/request` JSON `{postId?, targetDeviceId?}` → 返回 `{ok, signalSeq, onlineCount, onlineTargetCount, targetDeviceIds}`。由 `blog_sync_signal` 分配序号，在同一语句登记请求和账号。指定设备必须属于当前账号。未指定时，返回本次等待回执的在线设备名单。离线设备可以在重新连接后收到请求。
  - `GET /notebook-sync/web/events` → 与 v1 events 共用广播器的 `SseEmitter`（浏览器原生 EventSource 用 Cookie 连接）。
- 后台页面入口：`GET /admin/blog/notebook-sync/`，要求 staff，调用 `studio.view(req, "notebook_sync", map("title","本地笔记本同步","crumb_model","本地笔记本同步","crumb_url","/admin/blog/notebook-sync/","server_url", 公网地址))`。在 `Studio.navigation` 中给所有 `account.staff()` 用户加一项 `List.of("本地笔记本", "/admin/blog/notebook-sync/", path.startsWith("/admin/blog/notebook-sync/"))`。

## 5. 博客前端按钮与页面契约（供博客前端实现者）

- 新建可复用组件 `frontend/src/components/notebook-sync-button.vue`，在 `vue-model.js` 中全局注册 `'notebook-sync-button'`（像 `nav-icon` 一样 `app.component`），无 props 或可选 `post-id` prop。用 SFC 自己的 `<script setup>` 或普通 `setup()`（参考仓库其它 SFC 写法），**所有 `window/document/EventSource` 访问必须放在 `onMounted` 或事件回调内**，保证 Node SSR `renderToString` 不报错且初始 HTML 确定性。
- 位置：
  1. `blog-base.vue` 的 `.header-tools` 中、主题按钮前：`<notebook-sync-button v-if="has_permission"></notebook-sync-button>`。
  2. `admin-header.vue` 的 `.studio-utilities` 中、查看前台前：`<notebook-sync-button v-if="has_permission"></notebook-sync-button>`。
  3. `blog-post.vue` 的 `.reader-actions`（`!preview`）里可加 `<notebook-sync-button v-if="has_permission" :post-id="post.id || post.pk" compact></notebook-sync-button>`（若 `has_permission` 非 staff 含义请先核对 `Pages`，确保仅 staff 显示）。
- 样式：按钮简洁，文案“同步笔记本”，状态点颜色区分（在线绿/离线灰/同步中蓝/冲突橙），点击打开一个小 popover/panel（纯 Vue 状态切换，不改现有全局布局）：
  - 显示本地客户端在线台数、最近同步时间、待同步/冲突数、服务端游标或消息；
  - “立即同步”发送请求后开始查询设备回执，20 秒后仍有未确认设备时显示已确认数量。设备最后一次同步的时间只用于展示。回执存在而队列或冲突非空时，页面直接提示处理状态。
  - SSE 连接 `/notebook-sync/web/events`（`onMounted` 创建，收到 `change` 或 `hello` 时节流 500ms 拉一次 `/status`；`onUnmounted` 关闭 EventSource 与 timer），popover 关闭时低频轮询（如 20 秒）保活状态点；
  - 链接“配对与管理” `/admin/blog/notebook-sync/`；若有本地运行地址也可提供普通说明文字，不依赖浏览器跨域访问 localhost。
- 后台页 `frontend/src/views/admin-notebook_sync.vue`：
  - 简洁工具页（不追求视觉设计），说明“本地优先：笔记本离线可用，联网自动双向同步；点击顶部按钮可立即触发已在线客户端同步”；
  - 设备在线状态表（自动刷新），手动“立即通知全部本地笔记本同步”；
  - 创建令牌表单（名称、有效天数可空）→ 调 `/notebook-sync/web/tokens`；成功后展示一次性 token（带复制按钮）和“下载配对文件”按钮（生成 Blob JSON：`{serverUrl, token, deviceId, name}`，文件名 `upnote-pairing.json`，点击触发下载；提示仅显示一次、请妥善保存）；
  - 已有令牌列表与“撤销”按钮（调 revoke 后刷新）；绝不显示 token_hash。
  - 显示本机客户端快捷使用步骤：下载/解压本地笔记本 → 双击 `启动笔记本.bat` → 在“同步设置”里导入 `upnote-pairing.json`（或在本地直接输入博客账号密码自动配对）。
- `studio-navigation.js` 的 `groups` 若按显式清单分组，请把“本地笔记本”加进合适分组（如“内容与写作”或“工具”），确保侧栏图标 `RefreshCw` 或 `Laptop`（`nav-icon` 支持的名称需在 `icons.js` 核对，不确定用现有已支持图标）。
- CSS 少量加到现有 `frontend/public/static/blog/portal-admin.css` 或 `site.css`（根据类名前缀 `nb-sync-` 隔离），不改动他人视觉风格；构建 `npm --prefix frontend run build` 必须通过。

## 6. 本地笔记本 Node 服务 API（`/local-api`，供本地前端使用）

本地 Node 服务零 npm 运行依赖（仅 Node 内置模块，Node ≥22.12，`node:sqlite` 不可直接 require 时启动脚本自动加 `--experimental-sqlite` 重启）。所有代码放根目录显眼文件夹 `UpNote本地笔记本/`：

```
UpNote本地笔记本/
  package.json              # type: module, scripts start/test，无第三方 dependencies
  启动笔记本.bat             # 启动本地服务（已运行则复用），优先用 Edge/Chrome --app= 打开独立窗口
  停止笔记本.bat             # 读取 data/.runtime.json 的 runtimeToken 调本机 shutdown
  后台运行与开机启动说明.md
  README.md
  config.example.json
  src/                      # 后端/核心逻辑（外观 AI 不应修改）
    server.js               # HTTP 服务、路由、静态文件、安全头、会话 Cookie
    db.js                   # SQLite schema、迁移、仓储事务
    repository.js           # notes/notebooks/tags/spaces/records/todos/links/history 等业务 API 实现
    sync-engine.js          # 博客 HTTP、SSE fetch 流、outbox、pull/push、冲突检测与三路合并
    sync-actions.js         # 在线 actions、远端导出、网盘上传/下载、配对登录换 token
    secrets.js              # Windows DPAPI 加密存储（powershell.exe stdin 传输，避免明文进命令行）+ AES-GCM 回退
    markdown.js             # 纯 ESM、零 node:* 导入！浏览器也可 import：renderMarkdown, markdownToPlainText, htmlToMarkdown, extractTasks, extractLinks, exportHtmlDocument
    exports.js              # md/txt/html/pdf/docx/zip 导出（单篇/多篇/合并/导出文件夹 Files 附件目录）
    importers.js            # md/txt/html/docx/zip/enex/JSON 导入与网页剪藏抓取
    zip.js                  # 纯 Node ZIP 读写（CRC32、store/deflate、Zip Slip 与解压体积限制）
    docx.js                 # 生成真实 OOXML .docx（段落、标题、列表、表格、粗斜体/代码/链接、可嵌入本地 PNG/JPEG 图片）与解析 .docx 为 Markdown
    pdf.js                  # 调用本机 Edge/Chrome headless --print-to-pdf（带 --virtual-time-budget），经临时随机 token 的本机回环 URL 渲染 KaTeX/样式
    templates.js            # 内置模板种子
  public/                   # 前端全部文件只在这里！外观 AI 只改这里
    index.html
    app.js                  # 原生 ESM 或拆多个 public/js/*.js 模块（浏览器直接加载，不经 Vite）
    styles.css
    ...其它静态资源/组件
  vendor/                   # 本地离线第三方资源（如从博客仓库复制的 KaTeX JS/CSS/fonts 与 LICENSE；若字体文件不齐也可只用 katex.min.js 自带的 CSS 内联或简化公式样式）
  test/                     # node:test 核心、导出、同步协议集成测试
  scripts/                  # package-portable.mjs 等打包脚本
  data/                     # 运行后生成，gitignore，绝不打进发行 ZIP（数据库、附件、加密令牌、自动备份）
```

### 6.1 本地服务安全要求

- 只监听 `127.0.0.1`，默认端口 `27345`（占用时在 27345..27380 中找空闲；写入 `data/.runtime.json` `{port,pid,runtimeToken,startedAt}`）。
- `GET /`（非 API）给浏览器签发 `HttpOnly; SameSite=Strict` 的 `nb_session` Cookie（内存 session Map，30 天滑动）。`/local-api/**` 和附件原始字节接口要求有效 `nb_session` Cookie；所有非 GET/HEAD 请求校验 `Origin`（若存在）等于本地 origin 且要求自定义头 `X-Requested-With: XMLHttpRequest`（前端所有请求都带该头），拒绝表单 CSRF。验证 Host 为 `127.0.0.1:<port>` 或 `localhost:<port>`。启动器首次打开 URL 可不带任何秘密（Cookie 在本地回环 top-level GET 自动签发即可）。
- 响应头：`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、CSP `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; connect-src 'self'; font-src 'self' data:`（KaTeX/本地脚本均同源文件，不用 inline script；少量 markdown 预览渲染脚本若是外部 JS 文件也能运行）。除受控预览/导出临时 token 外接口加 `Cache-Control: no-store`。
- 静态路径防目录穿越（resolve 后必须在 public/vendor 根内）。上传附件大小 ≤50MB，导入请求体 ≤30MB，JSON 普通请求体 ≤2MB（`/api/sync` 内部不经过本地 HTTP 也可直接调模块）。

### 6.2 本地 UI 接口一览（全部 `/local-api` 前缀，JSON 请求前端统一带 `Content-Type: application/json` 与 `X-Requested-With: XMLHttpRequest`）

- `GET /bootstrap` →
  ```json
  {
    "spaces": [], "notebooks": [], "tags": [], "counts": {},
    "settings": {"theme":"system","fontSize":15,"editorMode":"split","typewriter":false,"historyLimit":50,"autoSyncNewLocal":false,"moveCompletedTodos":false,"pageWidth":"normal","sort":"updated_desc"},
    "sync": {"configured":false,"serverUrl":"http://wv3m3q.ccwu.cc:23232","deviceId":"...","deviceName":"...","online":false,"state":"offline|idle|syncing|error|conflict|synced","message":"","lastSyncAt":null,"cursor":"0","pendingCount":0,"conflictCount":0,"actionPending":0},
    "capabilities": {"loaded":false,"userName":"","staff":false,"superuser":false,"permissions":[],"canEditPosts":false,"canPublish":false,"canDeletePosts":false,"canModerateComments":false,"canEditSite":false},
    "app": {"name":"UpNote 本地笔记本","version":"1.0.0","port":27345,"defaultServerUrl":"http://wv3m3q.ccwu.cc:23232"}
  }
  ```
  `notebooks[]` 项：`{id,spaceId,parentId,name,slug,color,icon,sortOrder,collapsed,hidden,source:'local|category',remoteCategoryId,noteCount}`。`counts` 至少包含 `all, local, blog, articles, notes, references, library, pages, todo, pinned, bookmarked, favorites, later, trash, syncPending, conflicts`。
- 笔记：
  - `GET /notes?view=all|notebook|tag|space|kind|status|trash|todo|bookmarked|pinned|favorites|later|recent|syncPending&value=<id或枚举值>&q=<搜索表达式>&sort=updated_desc|updated_asc|created_desc|title_asc&limit=200&offset=0` → `{items:[NoteSummary], total}`。`NoteSummary` 字段：`id,remoteType,remoteId,syncEnabled,noteType,kind,title,excerpt,preview,status,categoryId,categoryName,libraryBookId,pinned,bookmarked,favorite,locked,archived,trashed,hasTodo,tagIds,tagNames,notebookIds,wordCount,createdAt,updatedAt,dirty,conflict,publicUrl`。`trash` view 同时返回博客 `status='trash'` 的文章和本地 `trashed=1` 的本地笔记；其他普通 view 排除两者。
  - `GET /notes/:id` → `{note:{...摘要字段, body, slug, excerpt, publishAt, allowComments, public, data, remoteVersion, localRev, lockHashExists, series:[{slug,name}]}, backlinks:[{id,title,preview}], outgoing:[{id,title,slug}], comments:[评论 remote_records 展开对象]}`。若 `locked=1` 且当前 session 未通过密码解锁，返回 `{note:{id,locked:true,title:"已锁定笔记"}, locked:true}`（不泄露正文）。
  - `POST /notes` body `{title?, body?, notebookId?, kind?, spaceId?, syncToBlog?:false, status?:'draft'}` → 完整 `note` 对象（同详情中的 note 或包含 body 的完整对象，前后端约定 POST/PUT 都直接返回完整 note 平铺对象，为统一简便：**所有返回单条笔记的 mutation 接口直接返回完整 note 平铺对象**，详情接口才是 `{note,backlinks,...}`）。默认新建为 `remoteType:null, syncEnabled:false` 本地笔记；`syncToBlog:true` 或放进带 `remoteCategoryId` 的笔记本且调用方传 `syncToBlog:true` 时，创建为 `remoteType:'post', syncEnabled:true` 并自动入 outbox。`kind` 默认 `'note'`（可选 article/note/library）。
  - `PUT /notes/:id` body 可传任意子集 `{title,body,excerpt,slug,kind,status,publishAt,categoryId,libraryBookId,pinned,bookmarked,favorite,allowComments,tagIds,notebookIds,syncToBlog,archived,locked,public,expectedLocalRev}` → 直接返回更新后的完整 note 平铺对象。`tagIds` 是本地 tag UUID 数组；`notebookIds` 是本地 notebook UUID 数组（额外本地归属，不覆盖 category 自动归属）。`expectedLocalRev` 不匹配返回 409 `{message,note}`。同步中的远端笔记编辑自动 debounce 入 outbox（如 800ms，频繁输入合并），本地 `local_rev` 与保存立即生效（HTTP 返回时已经落 SQLite）。
  - `POST /notes/:id/sync` `{status?, kind?}`：将纯本地笔记绑定为博客 `post` 并立即触发一次后台同步（不阻塞等待网络超时可先返回更新后的 note，返回头或字段不变），或已有远端 ID 立即排队 push；返回完整 note 平铺对象。
  - `POST /notes/:id/detach`：把远端笔记转成独立纯本地副本（保留当前标题正文标签，清 `remoteId/remoteType` 设 `syncEnabled=false`，清掉该 note 的 outbox），返回完整 note。
  - `POST /notes/:id/duplicate`：复制为纯本地新笔记（slug 清空），返回完整 note。
  - `POST /notes/batch` `{ids:[], action, value?, confirm?:boolean}`：`pin|unpin|bookmark|unbookmark|favorite|unfavorite|trash|restore|publish|withdrawToDraft|schedule|archive|unarchive|addTag|removeTag|setNotebook|setCategory|enableSync|deleteForever` → `{okCount, failed:[{id,message}]}`。规则：远端文章 `trash` = `status:'trash'`，`restore` = `status:'draft'`；`publish` 对 `trash` 状态失败并提示先恢复（博客规则），`schedule` 用 `value` ISO 时间并置 `status='scheduled'`（无时间报错）；`deleteForever` 必须 `confirm===true`：本地未同步笔记立即物理删除，远端文章排队 `op:'delete',confirm:true`（本地先标记 `pendingDelete` 或保留至远端墓碑确认，避免网络失败后本地丢失而服务端未删；推荐保留并显示“待删除”，同步成功后墓碑移除）。
- Todo：
  - `GET /todos` → `{items:[{noteId,noteTitle,line,text,checked}]}`（跳过 fenced code block 中的复选框）。
  - `POST /todos/toggle` `{noteId,line,checked}` → `{note:<完整 note>}`，并遵守 `moveCompletedTodos` 设置（勾选完成移到该列表底部可选实现，至少状态可靠写回对应行）。
- 空间与笔记本：
  - `POST /spaces` `{name,icon?}` → space；`PUT /spaces/:id`；`DELETE /spaces/:id`（其下笔记和笔记本移到默认空间，不允许删最后一个空间）。
  - `POST /notebooks` `{name,spaceId?,parentId?,color?,icon?,slug?,blogCategory?:boolean}` → notebook。`blogCategory:true` 时同时创建本地 `category` 记录（dirty，待 push 到博客 `blog_category`），创建后返回的 notebook 可先带本地映射标识，内部关联以 `remote_record` 本地 UUID 存于 notebook 扩展字段 `categoryRecordId`（或轮询后补齐 `remoteCategoryId`）。
  - `PUT /notebooks/:id` `{name,parentId,spaceId,color,icon,sortOrder,collapsed,hidden,slug}` → notebook。防父级循环。若 `source==='category'` 且改 `name/slug`，同步更新关联 category 的 `data_json` 并入 outbox（有权限时）；只改颜色/折叠/排序等纯本地外观属性不入 outbox。
  - `DELETE /notebooks/:id` body `{deleteBlogCategory?:boolean}` → `{ok:true}`。默认只删除本地归属并解除本地关联，不删笔记；若 `deleteBlogCategory:true` 且关联远端分类，则同时排队远端 category delete（博客端保留文章、清空分类）。
- 标签：
  - `POST /tags` `{name,slug?}` → `{id,remoteId,name,slug,noteCount,...}`。
  - `PUT /tags/:id` `{name,slug,syncRemote?:boolean}` → tag。
  - `DELETE /tags/:id` `{deleteRemote?:boolean}` → `{ok:true}`。`deleteRemote:true` 时若存在 `remoteId` 入 tag delete outbox。
- 通用远端/非笔记记录（分类、书目、专栏与首页工具、项目、友链、站点配置、独立页面辅助、评论、网盘元数据、版本等）：
  - `GET /records?type=<type>&limit=500&offset=0` → `{items:[{id, type, remoteId, remoteVersion, data, dirty, deleted, updatedAt}], total}`。`type` 为契约同步类型（除 `post/page/site` 外其余全在这里；`tag` 也可在此查到镜像但 UI 优先用 `/tags`）。`home_tools` 的 `data.series` 即专栏数组，每个元素 `{name,slug,intro,post_ids}`。
  - `POST /records` `{type, data, syncNow?:boolean}` → 创建一条本地新记录（生成 `id` UUID，`remoteId:null, remoteVersion:0`）并入 outbox（`op:'upsert'`, `baseVersion:0, clientKey:id`），返回 `{id,type,remoteId,remoteVersion,data,dirty,...}`。适用 `category,library_book,project,link,comment` 等（新建 post/page 用 `/notes`；`site` 用现有 About 站点记录，不新建）。
  - `PUT /records/:id` `{data, ...具体字段}`（接受 `{data:{...完整合并后的对象}}` 最简单）→ 合并入 `data_json`、递增 `local_rev`、dirty=1、入 outbox（同 subject 合并，刷新 mutationId/payload/base 不变），立即返回记录对象。`type='tag'` 的记录若来自 `/tags` 也兼容路由或前端统一用 `/tags` 后刷新。
  - `POST /records/:id/delete` `{confirm?:boolean}` → 本地无远端 ID 的直接删除；有远端 ID 的入 `op:'delete'`（文章之外默认要求 `confirm:true`），返回 `{ok:true, queued:boolean}`。
- 站内链接与反向链接：
  - `GET /link-suggestions?q=` → `{items:[{id,title,slug,remoteId}]}`（最多 20）。
  - `POST /links/resolve` `{target}` → `{noteId}` 或 404（支持 `upnote://note/<uuid>`、`/post/<slug>/`、完整公网文章 URL、`/page/<slug>/`、历史 alias slug 或笔记标题精确匹配）。
- 历史与冲突：
  - `GET /notes/:id/history` → `{local:[{id,noteId,title,createdAt,source,preview}], remote:[{id,remoteId,postId,created,data,snapshot}]}`（`remote` 来自 `remote_records` type `version` 且 `data.post_id == note.remoteId`）。
  - `GET /history/:historyId` → `{id,noteId,title,body,createdAt,diff:[{type:'same|add|del',text}]}`（diff 对当前笔记正文，上限 1000 行）。
  - `POST /history/:historyId/restore` → 先给当前状态存一条历史快照，再把历史字段写回 note（远端笔记保留当前 `status/publishAt`，标签用快照 tags），返回完整 note 平铺对象。
  - `POST /notes/:id/remote-version/restore` `{recordId}` → 从本地镜像的远端版本快照离线恢复（同上规则），返回完整 note。
  - `GET /conflicts` → `{items:[{id,subjectKey,type,title,base,local,remote,remoteVersion,createdAt}]}`。
  - `POST /conflicts/:id/resolve` `{strategy:'local'|'remote'|'merged', data?}` → `{ok:true}`（冲突存在期间**暂停该 subject 的 outbox 上传**，本地仍可保存编辑到 SQLite；解决后按所选版本与新 baseVersion 重新排队或清除 outbox）。
- 在线动作（博客服务端 actions）：
  - `POST /online-action` `{action, ...参数}` → 在线时直接请求博客 `/actions` 返回其结果（例如 `{html,headings}`、`{issues}`、`{item}`、`{items}`、`{url,expiresAt}`）；网络不可达且请求声明 `queueIfOffline:true` 时写入本地 `action_queue` 并返回 `{queued:true}`，否则 HTTP 502 `{message}`。用于：Markdown 服务端精确预览（本地仍优先用本地 markdown.js 保证离线）、发布预检 `precheck`、站内引用 `references`、限时预览 `sharePreviewList/sharePreviewCreate/sharePreviewRevoke`（创建结果存入 `action_results` 便于回看链接）、`projectSync`、`driveShare`、`commentReply`、`commentWithdraw`。限时预览创建返回的原始 URL 同时通过本地响应直接展示给 UI（`window.prompt` 或模态复制框）。
  - `GET /action-results?limit=20` → 最近完成的队列动作结果。
  - `GET /records` 中评论可直接读取/提交 `POST /records {type:'comment'}` 与 `PUT /records/:id {data:{status}}` 离线排队审核/发表；撤回评论调 `online-action` `commentWithdraw`。
- 导出（UpNote 对齐，**全部离线可用**）：
  - `POST /export` body：
    ```json
    {
      "format": "md | pdf | docx | txt | html | zip",
      "noteIds": ["可选具体笔记 UUID 数组"],
      "notebookId": "可选笔记本 UUID",
      "view": "可选同 GET /notes 的 view",
      "q": "可选搜索",
      "combine": false,
      "includeMetadata": true,
      "includeAttachments": true,
      "saveToFolder": false,
      "outputDir": "可选本地目录绝对路径，默认 <应用>/导出/<时间戳>"
    }
    ```
    - 默认 `saveToFolder:false` 时：单篇或 `combine:true` 直接返回对应文件二进制流（带正确 Content-Type 与 UTF-8 `Content-Disposition`）；多篇且 `combine:false` 自动打成 ZIP 返回（内部 `.md/.html/.txt/.docx/.pdf` 文件按类型；md/html 在 ZIP 内也建 `Files/` 放被引用的本地附件并把 Markdown/HTML 链接改成相对 `Files/文件名`，pdf/docx 嵌入可支持的图片）。
    - `saveToFolder:true` 时写入本地目录（`combine:true` 一个文件，`false` 分文件；md/html 附件放 `Files/`），返回 JSON `{directory, files:[绝对路径...], count}`。
    - `format:'zip'` 或“完整备份导出”时生成包含 Markdown 文件（带 JSON frontmatter 或 YAML 头，含标题/标签/分类/kind/status 等）+ `Files/` 附件 + `manifest.json` 的 ZIP。
    - `md` 导出带 JSON frontmatter（兼容博客 `PostEditing.export` 风格 `---\n{json}\n---\n\n正文`），导入时识别 JSON 或简单 YAML frontmatter；`includeMetadata:false` 时只输出正文。
- 导入与剪藏：
  - `POST /import` JSON `{filename, contentBase64, format?:'auto|md|txt|html|docx|zip|enex|json', notebookId?, syncEnabled?:false}`（默认导入为纯本地笔记，不自动上传！）→ `{imported:[{id,title}], count, skipped:[{name,reason}]}`。支持多 `.md` ZIP、HTML、DOCX、ENEX、TXT、Markdown 和本软件备份 JSON。
  - `POST /clip` `{url, title?, html?, selection?, notebookId?, tags?:string[]}` → 若未给 html/selection 且 url 为公网 http(s) 地址，后端带超时 10s、最多 5MB、禁止 URL 内嵌账密地抓取网页并抽取正文转 Markdown；生成含来源链接的纯本地笔记（默认不上传博客），返回完整 note 平铺对象。
- 附件：
  - `POST /attachments?name=<编码文件名>&noteId=<可选>` 原始二进制 body（`Content-Type` 即文件 MIME，前端 `fetch` 直接传 `File` 对象）→ `{attachment:{id,name,mime,size,sha256,remoteDriveId,url}, markdown:"![...](attachment://...)" 或 "[...](attachment://...)"}`。
  - `GET /attachments` → `{items:[{id,name,mime,size,sha256,remoteDriveId,noteId,createdAt}]}`。
  - `GET /attachments/:id/raw` → 返回二进制内容（Cookie 认证、正确 MIME、inline 安全类型，其它 attachment），供 `<img src="/local-api/attachments/.../raw">` 或下载使用；`attachment://<id>` 链接在前端渲染时改写为该 URL。
  - `DELETE /attachments/:id` → `{ok:true}`（删除文件与记录；正文中残留链接保留由用户处理）。
  - `POST /attachments/:id/upload-drive` `{share?:boolean}` → 在线上传至博客网盘（调远端 multipart `/drive`），需要时创建 7 天分享，返回 `{remoteDriveId, shareUrl, shareExpiresAt}` 并更新本地附件 `remoteDriveId`；离线返回 502 `{message}`，附件本身仍在本地不丢。
  - 远端网盘下载缓存：`POST /drive/:remoteId/cache` → 通过同步客户端 Bearer 下载远端 `/drive/<remoteId>/content` 保存为本地附件（同名同 sha256 去重），返回 `{attachment}`。
- 模板、设置、锁定、备份：
  - `GET /templates`、`POST /templates`、`PUT /templates/:id`、`DELETE /templates/:id` → 模板 `{id,name,title,body,kind,syncToBlog,builtin}`。
  - `GET /settings` / `PUT /settings`（白名单合并）→ 当前 settings 对象。
  - `GET /lock/status` → `{enabled, unlocked}`；`POST /lock/setup` `{passcode, currentPasscode?}`（首次设置或修改密码）；`POST /lock/unlock` `{passcode}` → 成功后当前 `nb_session` 标记 unlocked（30 分钟滑动），返回 `{ok:true,unlocked:true}`；`POST /lock/lock` 立即锁定当前 session；`POST /lock/enable` `{enabled, passcode}` 开关应用启动锁。错误密码返回 401（带简单内存限速防暴力尝试）。`nb_session` 若启用应用锁且未解锁，除 `/lock/status`、`/lock/unlock`、`/bootstrap`（只回锁状态壳）外其它数据 API 返回 423 `{locked:true,message}`；静态页面与 lock 界面正常加载。
  - `POST /backup` → 在 `data/backups/` 生成 JSON 全量本地备份（含空间/笔记本/标签/笔记/records/历史/附件元数据与小型附件 base64；含 app 版本与时间），并同时用 `VACUUM INTO` 生成一份 `.db` 快照（路径仅程序内部生成），返回 `{files:[...], createdAt}`；保留最近 10 组。`GET /backups` → `{items:[{name,size,createdAt}]}`；`POST /backup/restore` `{name, mode:'merge'|'replace', confirm:true}` 从 `data/backups` 白名单文件名恢复本地库（恢复前自动做一次安全备份），返回 `{ok:true}`。
  - `POST /shutdown` → 需要有效 session 或 `X-Runtime-Token`（停止脚本用后者），响应 `{ok:true}` 后延迟 200ms 关闭 HTTP server 和 SQLite 并退出进程。
- 本地 SSE 给 UI 实时刷新状态/他窗口改动：
  - `GET /local-api/events`（Cookie 认证）→ 本地 SSE，事件 `sync`（data 为最新 `sync` 状态对象）、`library`（data `{reason}`，本地 API 修改后广播给其它打开窗口，发起窗口也可幂等刷新）。前端注意避免收到自己正在输入笔记的 `library` 事件时覆盖未发送草稿：只有当前编辑器非 dirty 或未打开该笔记时才重载，或比较 `localRev` 大于本地已见值再更新。

## 7. 本地同步引擎规则（供本地后端与测试实现）

1. **配置与配对**：`data/config.json`（非秘密）默认 `serverUrl="http://wv3m3q.ccwu.cc:23232"`, `deviceId`（首次随机 UUID，固定不变）, `deviceName=os.hostname()`, `autoSync:true`, `pollIntervalMs:5000`, `pushDebounceMs:800`。本地 API 提供同步设置读写接口 `GET /sync/settings` 与 `PUT /sync/settings`（改 serverUrl/autoSync 等）以及配对接口：
   - `POST /sync/pair` `{serverUrl, token?, username?, password?, code?}`：若给 `token` 直接验证（调 `/session`）后加密保存；否则用账号密码调远端 `/admin/login/`（维护 Cookie jar，先 GET 登录页拿 csrftoken，再 POST 表单带 `csrfmiddlewaretoken/X-CSRFToken/Origin`，支持 TOTP `code`），登录成功拿到 session Cookie 后调 `/notebook-sync/web/tokens` 创建以本设备命名的令牌，**立即丢弃内存中的密码和 Cookie**，只保存加密 Bearer token。成功后立即后台启动一次完整同步，返回 `{ok:true, user}`。
   - `POST /sync/pairing-file`（或直接 `/sync/pair` 接受 `{pairing:{serverUrl,token,deviceId}}`）：导入博客管理页下载的 `upnote-pairing.json`。若导入的 pairing 带 `deviceId`，本地保留原 `deviceId` 或更新 `data/config.json` 为该 `deviceId`（博客按钮确认按设备对应更准，建议采用配对文件 deviceId）。
   - `POST /sync/unpair`：删除本地加密 token，停止实时连接，**绝不清空本地笔记**。
   - `POST /sync/now`：立即触发一次完整 push+pull 周期（正在执行则合并为一次尾随运行），立即返回 `{started:true}`（UI 通过 `/sync/status` 或 SSE 看进度）或提供 `?wait=1` 等待最多 20 秒返回完成状态，方便测试。
   - `GET /sync/status` → 同 `/bootstrap.sync` 加上 `remoteDevices`（可选）与 `lastError`。
2. **push（先于 pull，但只推 outbox 中有权限且无未解决冲突的项）**：
   - 批大小 20（服务端上限 50），按 `created_at` 顺序；payload 从**最新本地实体状态**构造（不是陈旧快照），保留最初创建时的 `baseVersion`/`clientKey`（若该 outbox 项尚未更新 baseVersion）；每个 outbox 行持久化 `mutation_id`（新建 outbox 或更新 payload 时可保留同一个未发送 mutationId；一旦收到响应或网络结果不明，重试沿用原 mutationId 以利用幂等）。
   - 发送期间本地又编辑同一实体：比较响应里的 `mutationId` 与当前 outbox 行是否一致，并比较 `localRev`：
     * 响应 ok 且当前 outbox 未变：删除 outbox；若当前实体 `local_rev == outbox.local_rev` 则 `dirty=0` 并应用服务端返回 canonical `item` 作为 `base_json/data_json`（写 `remote_id`、映射回本地 UUID，例如新建 post 的 `note.id` 不变只填 `remote_id`），若 `local_rev` 已变则保留本地最新字段 dirty=1，并把 outbox 的 `base_version` 更新为 `item.version`（新 mutationId 或保留均可，因本地基于刚成功的版本继续改）。
     * 响应 ok 但 outbox 已被新编辑替换：只把当前 outbox `base_version` 更新为返回 `item.version`（这是我们的上一次写入导致的版本前进，不是他人冲突），绝不删除新 outbox。
     * `VERSION_CONFLICT`：不删本地修改；若远端变化与我们本地语义完全相同（序列化后规范化比较相等）则可自动视为已同步并清理 outbox；否则写入 `conflicts` 表并删除/冻结该 subject 的原 outbox（冲突存在期间暂停上传），`state` 计入 `conflictCount`，保留 `base/local/remote` 三方内容供用户一键选择本地/远端/合并。
     * `VALIDATION_ERROR / FORBIDDEN / NOT_FOUND`：保留 outbox（或标记 `blocked` 并写 `last_error` 显示在同步面板，不要每个 5 秒死循环猛刷：设置较长退避如 60 秒，用户修改该实体后重置 `blocked` 立即可重试）；`NOT_FOUND` 对 update 表示远端被硬删，生成冲突让用户选择“重新作为新文章发布（清 remoteId 新建）”或“放弃本地删除本地副本”。
     * 网络错误：指数退避（2s,5s,15s,30s，封顶 60s），标 `online:false, state:'offline'`，绝不影响本地编辑。HTTP 401/403（令牌被撤销或密码账号权限变更）：停止 Bearer 重试风暴，状态 `state:'error'`，message 明确提示“同步令牌已失效或被撤销，请在同步设置重新配对”，保留全部本地数据与 outbox。
3. **pull**：
   - 首次或收到 `resetRequired`：分页拉 `/snapshot` 完成全部页后应用，再用返回的 `highWater` 调 `/changes` 直到 `hasMore:false` 并保存最终 `nextCursor`。断网中断 snapshot 时不破坏已有本地库（在事务/暂存或逐页 upsert 均可，因游标只在全部完成后推进；若逐页写入后崩溃重来会幂等重做 snapshot，本地 dirty 项不被覆盖，安全）。
   - 普通 `/changes`：循环拉页（每页应用并保存 `nextCursor`；若 `nextCursor` 是 opaque token 原样存库并在下次请求作为 `after` 传回，直到拿到非 opaque 的最终纯数字水位且 `hasMore:false`；服务端需兼容 `after=<opaque token>` 直接续页，不要求额外 `pageToken` 参数）。
   - 应用单个 `SyncItem`：
     * 先按 `(type, remote_id)` 找本地实体（`notes` 中 `remote_type/type` 匹配，或 `tags.remote_id`，或 `remote_records`）。`id` 与 `remoteId` 都是字符串。
     * `type='site'` → 映射到 About 笔记（`notes.remote_type='site', remote_id='1'`，`note_type='about'`, `title='关于我'`, `body=data.introduction`）；没有则自动创建。`tag` → 映射 `tags` 表。其余非 `post/page` 类型 → `remote_records`。`post` → `notes`（`remote_type='post'`，`note_type='post'`），`page` → `notes`（`remote_type='page'`，`note_type='page'`，`title=data.title, excerpt=data.description, body=data.body`）。
     * 若 item `deleted=true`：且该本地实体无未推送本地修改（不在 outbox、不 dirty），则从本地镜像移除（post/page/site/tag/record；移除 note 前可留一条本地历史快照或进本地墓碑表，避免误丢用户正在看的笔记——从普通列表消失即可，另外可以把 `remote_records.deleted=1` 保留或真删；本地笔记若因远端硬删被移除，建议把删除前完整内容归档进 `deleted_backups` 表可恢复或插入一条本地回收站副本，记录写明“远端已永久删除的本地备份副本”，这样双向同步绝不丢字）。若有未推送本地修改：生成冲突（远端已删除 vs 本地已修改），用户可选重新上传为新实体或确认删除本地。
     * 远端 `post` 的 `data.status='trash'` 是 `deleted:false`：正常更新本地 note，note 出现在回收站视图而非物理消失。
     * 干净实体：若 `item.version >= local.remote_version`（或内容不同）应用远端 `data_json`，重建 `note_tags`（按远端 `tag_ids` 找到/创建本地 tags 行）、`notebooks` 分类关联（按 `category_id` 找到或自动创建 `source='category'` 的本地 notebook，name 取 `data.category.name`），解析 Markdown 链接重建 `note_links`（按 `/post/<slug>/`、历史 alias、page slug 或 `upnote://note/...` 解析到本地 note UUID），并记录一条远端来源本地历史（若正文或标题确实变化且距上一条快照超过阈值或直接保留可配置条数，默认最多 `historyLimit` 50）。
     * dirty/outbox 中的实体：若 incoming `item.version == outbox.base_version` 或内容与 outbox payload 一致（说明只是我们自己的写入回声或无关子表触发），只更新 `remote_version`/`base_json`（不回覆盖本地当前编辑字段）；若远端相对 `base_json` 发生了实质字段变化（有人在线上或其它设备改了），尝试**三路合并**（对 `body` 做基于行的简单 LCS diff3：两边改不同行可自动合并；同一行两边不同修改则产生冲突；title/其它标量两边都改且不同则冲突，tags/category 可集合合并）。自动合并成功且无冲突行时：把合并结果写回本地 note（保留本地未推送字段）并更新 outbox 为新合并 payload、`base_version=item.version`；否则写 `conflicts` 并暂停该实体 outbox。
   - 应用 `category` 镜像时同步创建/重命名对应 `notebooks`（`source='category'`, `remote_category_id=String(data.id)`, `name=data.name`），`category` 删除时把对应 notebook 改为 `source='local', remote_category_id=null`（保留笔记）。category 被本地新建尚未有 `remoteCategoryId` 时，对应 notebook 以 `category_record_id` 关联该 `remote_records` 本地 UUID；当 push 成功拿到真实 `remoteId` 后回填 `notebooks.remote_category_id` 和 `source='category'`。
   - `home_tools` 只存一条 `remote_records(type='home_tools', remote_id='1')`（首次没有则 pull 插入），专栏界面读写它 `data.series`；`navigation` 按远端 envelope id 存 remote_records。
4. **版本比较防回声**：每次本地编辑递增 `local_rev`；远端应用时写库但不触发 outbox 排队（仓储层显式参数 `fromSync:true`），且应用远端导致的 SQLite 更新不能再次标 dirty。同步引擎在内存用 `syncing` Promise 锁保证同一时刻只有一个同步周期，避免并发 push/pull 交错。
5. **附件同步**：本地附件默认只存本机（离线可用）。远端 `drive_file` 元数据进 `remote_records`，本地用户点“下载到本地”调 `/drive/:remoteId/cache` 缓存文件本体。同步引擎可在 pull 完成后后台自动下载正文中引用的本站 `/media/<uuid>/` 旧图（可选，遇到失败静默跳过不阻塞同步）。

## 8. UpNote 核心功能核对清单（本地软件必须具备）

- 三栏主布局（左：空间/快捷入口/嵌套笔记本树/标签/博客管理入口；中：笔记列表、搜索过滤、排序、多选批量操作；右：编辑器与信息侧栏）。界面只需干净可用、结构语义化，把配色与视觉精修留给后续外观 AI。
- Spaces（空间隔离）、嵌套笔记本（防循环）、一篇笔记归属多个本地笔记本（博客主分类 `category_id` 单独字段）、标签（正文 `#标签` 可提示一键添加）、置顶（本地置顶区分还是博客置顶？`notes.pinned` 映射博客 `pinned` 以便一一对应，UI 标注“公开置顶”）、Quick Access/书签（本地 `bookmarked`，不上传）、收藏（博客 `reader_progress star` 与本地 `favorite` 区分展示，本地收藏 `favorite` 默认本机，提供一键同步收藏到博客读者收藏）、Todo 侧边栏聚合所有未完成 `- [ ]` 并点击勾选写回 Markdown。
- Markdown 编辑器：工具栏（标题、粗体、斜体、删除线、高亮 `==...==`、引用、有序/无序/任务列表、行内代码、代码块、链接、图片/附件上传、表格、分割线、可折叠区块 `:::details 标题 ... :::`、日期时间插入）、快捷键（Ctrl/Cmd+B/I/K/S、Ctrl+` 代码、Tab 缩进、Enter 自动延续列表和任务项）、实时预览/纯编辑/分屏三种模式、预览中任务复选框可直接点击切换、粘贴/拖拽图片文件自动上传为本地附件并插入 Markdown、`[[` 触发内部笔记链接补全、字数/字符数/预计阅读时长、大纲（headings）点击滚动定位。
- 专注模式（隐藏左右栏）、打字机模式（滚动保持光标行居中，JS 在输入/点击后滚动对应位置）、夜间/跟随系统主题（简单实现 CSS 变量即可）、本地笔记密码锁/应用锁、悬浮速记小窗（优先 Document Picture-in-Picture API，回退 `window.open` 小窗口）。
- 内部链接（支持 `upnote://note/<id>`、`[[笔记标题]]` 语法在渲染时解析或插入标准 Markdown 链接）、反向链接面板、自动发现正文中的博客 `/post/slug/` 并链接到本地对应笔记。
- 本地版本历史（默认每篇保留 50 版，可设置上限）、与博客历史版本 `blog_version` 对比查看与离线恢复、历史 diff 高亮。
- 回收站（本地删除与博客 `status='trash'` 区分展示清楚）、恢复为草稿、显式确认后永久删除；归档（本地归档不影响博客发布状态）。
- 导入：Markdown 文件夹/ZIP、TXT、HTML、DOCX、ENEX、本软件备份 JSON。导出：单篇/选中多篇/当前笔记本/全部笔记，支持分文件或合并一份，支持 **Markdown、PDF、Word(.docx)**、HTML、TXT、ZIP，附件放 `Files/` 目录或嵌入文档，保存到本地文件夹或直接浏览器下载。
- 自动本地备份（启动后每日一次 + 手动立即备份，保留最近 10 份）、备份恢复；网页剪藏（粘贴 URL 抓取或选区书签工具，剪藏结果默认只存本地）。
- 与博客一一对应的领域对象均有本地入口（可放在左栏“博客镜像”折叠分组或设置旁的管理页签中）：
  - 文章/笔记/馆藏三类与四种发布状态、分类、标签、书目（书名/作者/待读在读已读/推荐语）、专栏（有序章节列表，支持上移/下移/添加/移除章节、名称/slug/简介编辑）、独立页面（含公开/私有）、关于我（`site.introduction` 作为一篇固定 Markdown 笔记编辑）、项目（完整结构化字段 + GitHub 同步按钮 + stars/language 等只读信息）、友链（名称/URL/简介/排序）、网盘（上传、下载/缓存到本地、生成/撤销 7 天分享链接、删除，显示大小与有效期）、评论（列表、按状态筛选、审核通过/拒绝/回待审、回复、撤回本人评论、永久删除）、读者状态（收藏 star、稍后读 later、最近阅读 read 位置与专栏订阅 `series:slug` 的查看/修改/取消，账户隔离）、个人导航 `navigation`、首页快捷链接与搜索引擎配置（`home_tools` 中的 links/search_mode/default_engine）、站点设置（名称/作者/简介/导航/社交/页脚，复用 About 记录非正文字段）与站点公告/维护模式（超管 `site_presentation`）、slug 重定向表只读查看。
  - 不适合离线编辑或含服务端秘密/安全边界的博客后台能力（用户与角色权限、密码哈希、登录设备撤销、TOTP/找回密码、邮件订阅投递队列、访问统计写入、审计日志写入、整站灾难恢复覆盖数据库）不复制成本地笔记；在本地“在线后台工具”面板提供直达博客对应页面的链接（`/admin/auth/`、`/admin/operations/audit/`、`/admin/operations/backup/`、`/admin/operations/presentation/`（也已镜像可改）、`/account/center/`、`/account/subscriptions/` 等），用默认浏览器打开（提示需在浏览器登录博客）。这样既不泄露 `password/opt_out_key` 等秘密，又能在笔记本里一键到达全部博客管理功能。

## 9. 最高优先级补充：本地优先保存、上传主动报错 与博客分类/关联规则

本节为最新最终规则，覆盖前文 §7 中所有“自动三路合并写回 / 自动博客覆盖本地 / 自动另存冲突副本笔记”的默认行为。用户明确原则：**“本地 APP 保存本地为主，上传的时候如果和博客不符要主动报错”**。功能、类别体系与业务规则仍完全对标博客（见 9.2 与全文）。

### 9.1 本地优先保存与上传主动报错（最终冲突与同步规则）

1. **本地保存本地为主**：本地编辑先落本机 SQLite。凡本地 note 有未上传修改（在 `sync_outbox` 或 `dirty=1`），pull 远端变化或 push 失败时**绝不自动用远端正文/标题/标签覆盖本地字段，也不自动把本地 note 挪进别的笔记本或转换成别的副本**。本地 note 的原 UUID、位置、正文完全不变，只标记 `dirty=1, conflict=1` 并展示错误信息。纯本地 `remote_type IS NULL` 笔记绝不自动上传；用户显式“上传到博客”才默认以 `draft` 新建。
2. **正常无分叉上传**：已同步笔记的修改若 `base_version` 与服务端当前 version 一致（CAS 通过），经博客 `PostEditing.save` 及全部业务规则校验回写，成功后以服务端返回 canonical 更新本地为干净状态（`dirty=0`、清 outbox）。
3. **上传“不符”四类的主动报错**（`VERSION_CONFLICT` 版本不一致、`VALIDATION_ERROR` 博客业务规则校验不过、`FORBIDDEN` 权限不足、`NOT_FOUND` 远端已删）：
   - 全部按 `subject_key` upsert 到 `conflicts` 表（`code`、`message` 列持久化；`message` 优先用服务端具体中文原因，`remote_json` 取 `currentItem.data` 若有，`local_json` 为用户当前最新本地 data，`base_json` 为原基准），**暂停该 subject 自动 push**（outbox 行保留、`base_version` 保持旧值不前进、`last_error` 记录原因），note `dirty=1, conflict=1`。
   - 同步状态 `errorCount = conflictCount = 未解决 conflicts 行数`，有错误时 `state='error'`，`sync.message` 明确写“上传失败：N 篇与博客不一致或未通过校验（本地修改已保留，未覆盖博客）”，并提供 `uploadErrors:[{id,subjectKey,noteId,title,code,message}]`；SSE `sync` 与 `/bootstrap.sync` 同步体现。博客网页按钮通过 heartbeat 的 `conflictCount` 也能看到这些未上传冲突数。
   - 本地再次编辑该 note 时：若冲突 `code='VALIDATION_ERROR'`，自动清除这条校验冲突并解除 outbox 阻塞（用户改对字段后自动重传；仍不合规会再次报错）；若为 `VERSION_CONFLICT/NOT_FOUND`，保留未解决冲突并只更新其 `local_json`。
4. **pull 遇到 dirty 笔记与硬删除**：
   - 本地干净笔记照常应用远端更新；本地 dirty 笔记若 incoming 是己方刚推送确认的回声（内容语义一致）正常收敛清 outbox，否则**不改本地 note 任何内容**，刷新/新建 `code='VERSION_CONFLICT'` 冲突项（后续 pull 可刷新该项的 `remote_json/remote_version` 让用户看到最新线上版）。
   - 远端 `deleted=true` 撞本地 dirty note：不复活远端、不删本地 note、不挪位置，本地原样保留，写 `code='NOT_FOUND'` conflict 并暂停 push；干净无修改 note 遇远端硬删可转纯本地副本解除关联（绝不回传复活远端）。
5. **单篇显式上传接口（主动返回 HTTP 错误）**：`POST /local-api/notes/:id/sync?wait=1`（body 也可带 `{wait:true}`）及别名 `POST /local-api/notes/:id/upload?wait=1`：
   - 等待一轮同步完成后检查该 subject：
     * 成功干净（`remote_id` 非空、`dirty=0`、无 outbox、无 conflict）→ **HTTP 200** 完整 note 平铺对象；
     * 有 conflict → 按 code 返回 **409**（`VERSION_CONFLICT`/`NOT_FOUND`）、**422**（`VALIDATION_ERROR`）、**403**（`FORBIDDEN`），JSON `{message, code, conflictId, note:<当前本地完整 note>, remote}`；
     * 离线未推成 → **503** `{message, code:'OFFLINE', note}`；仍在同步中超时 → **202** `{pending:true,...}`（前端继续轮询确认，不得谎报成功）。
6. **手动 `resolveConflict(id, strategy, data)`（仅用户显式点击，结果失败同样报错）**：
   - `'local'`：以 `conflict.remote_version` 为新 base_version 推**当前本地最新内容**（博客旧版由博客自身历史版本留存），立即 push；成功 `{ok:true}` 并记 `conflict_log('user-force-local')`，失败重建最新 conflict 并返回 409/422 `{message,code,conflictId,note}`。
   - `'remote'`：覆盖本地前**先把当前本地 note 存进 `note_history`**，再应用 `conflict.remote` 为干净状态、删 outbox/conflict，记 `conflict_log('user-chose-remote')`。
   - `'merged'`：应用用户合并后的 `data` 到新 base_version 上传，失败同样报错。
   - `'reupload'`：保留本地正文另发为新博客草稿（`status='draft'`、`remote_id=null`、base_version=0，**必须更换全新的 `clientKey`** 防止服务端 `client_map` 映射回已删除旧 ID），立即 push 并报错检查。
   - `'deleteLocal'`：**解除同步关联并完整保留为纯本地笔记**（`remote_type=null, remote_id=null, sync_enabled=0`，不删除本地正文）。
   - `GET /local-api/conflicts` 返回 `{items:[{id,subjectKey,noteId,type,title,base,local,remote,remoteVersion,code,message,createdAt}], recentResolved:[用户主动处理记录]}`。
7. **`blogMeta` 保留**：`/bootstrap.blogMeta` 仍包含 `{readingCategoryId, serverUrl, kindLabels, statusLabels}`，用于按博客口径显示分类/栏目中文标签与 `/reading/` 规则。

### 9.2 博客栏目与文章关系的精确定义（与博客源码逐项对齐）

- `article` → `/articles/`；`note` → `/notes/`；`library` → `/library/`（经 `library_book_id` 关联 `blog_librarybook` 书目容器，`library_book_id` 非空强制 `kind='library'`；选书目时本地 UI 自动把 kind 设为 library，切离 library kind 时清空 libraryBookId）。
- `/reading/` → **`category_id = reading_category_id` 且 `kind != 'library'`**（由 `blog_site_category_binding(binding='reading')` 决定，跨 kind，不是 library）。
- 本地 `GET /notes` 新增/明确以下 view：
  - `view=reading`（上述绑定分类且非 library）；`view=book&value=<library_book remoteId>`（kind='library' 且 library_book_id 匹配，默认 `publish_at desc, id desc`）；`view=category&value=<远端分类ID或本地分类笔记本UUID>`；`view=uncategorized`（post 且 category_id 为 null）。
  - `view=series&value=<专栏 slug>`：按 `home_tools.data.series` 中该专栏 `post_ids` **原始数组顺序**返回本地对应 post（默认包含草稿/未发布章节并显示 status 徽章，`publicOnly=1` 时只含 `status in('published','scheduled')` 且 `publish_at<=now` 的公开章节）；默认忽略 `updated_desc` 保持专栏章节顺序（支持显式 `sort=series`），可附 `seriesMeta`。
- **文章互链精确规则（`ReadingMap.edges`）**：只计 Markdown 普通链接节点（排除图片与代码块），以当前文章 `/post/<slug>/` 为 base resolve 相对 URL，目标 authority 必须是本站 origin 或 publicAddress origin，`path` 匹配 `/post/[^/]+/?`（query/hash 忽略），slug 经 **`blog_postslug`（含全部历史别名）** 映射到 `post_id`，排除自引用并去重。
  - 服务端 canonical `post.data.outbound_ids` 给出权威目标远端 post ID 数组。当本地 body 与 `base_json.body` 一致时直接用 `outbound_ids` 建本地 `note_links`；本地刚改正文未同步时用同规则的本地链接提取做临时关系，push 后以博客 canonical `outbound_ids` 收敛。
  - `GET /notes/:id` 在 `series` 之外返回 `columns`：每个所属专栏 `{slug,name,intro,url:'/series/'+slug+'/',position,total,previous,next,publicPrevious,publicNext}`（`previous/next` 含草稿章节方便写作，`publicPrevious/publicNext` 只按公开章节计算，元素 `{id:本地UUID或null,remoteId,title}`）。
  - `GET /local-api/graph?scope=public|all` → `{nodes:[{id,remoteId,title,slug,kind,categoryName,category,url,public}], edges:[{source,target,sourceRemoteId,targetRemoteId}], series, columns}`（`series` 与 `columns` 同数组）：`scope=public`（默认）严格与博客 `/map/` 一致（只含当前公开 post 节点与两端均公开的边、只含公开章节非空的专栏且 chapters 只列公开章节并保持配置顺序）；`scope=all` 供工作人员查看含草稿和空专栏的完整工作关系（节点标 `public` 布尔）。`edges.source/target` 是**本地笔记 UUID**，方便前端点击直接 `openNote(id)`。
