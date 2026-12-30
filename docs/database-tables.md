# PostgreSQL 表用途核查

核查范围为当前建表脚本、生产 MyBatis XML、Java 动态表注册和本机迁移后的 PostgreSQL 实例。建表脚本创建 23 张基础表，启动时各模块按需补齐 23 张，实际核对共 46 张。下表的入口为主要读写位置，Mapper 文件位于 [映射目录](../src/main/resources/mapper)。部分模型通过通用 insertRow、updateRow 和后台注册表访问。

## 账号与权限

| 表 | 用途 | 主要入口 |
| --- | --- | --- |
| auth_user | 用户、凭据与账号状态 | SessionGate、AccountCenter |
| auth_group | 后台权限组 | StudioModels |
| auth_permission | 模型操作权限定义 | AdminRoles |
| auth_group_permissions | 角色授权 | SessionGate、StudioModels |
| auth_user_groups | 用户所属角色 | SessionGate、StudioModels |
| auth_user_user_permissions | 用户单独授权 | SessionGate、StudioModels |
| django_content_type | 权限和历史记录对应的模型 | AdminRoles、StudioModels |
| django_admin_log | 旧站对象历史记录，后台仍读取 | StudioModels |
| blog_account_profile | 昵称、介绍和头像 | AccountCenter |
| blog_login_device | 登录设备、续期及撤销 | AccountDevices |
| blog_login_failure | 登录失败窗口和锁定状态 | LoginGuard |
| blog_totp_step | 已使用的动态验证码时间步 | LoginGuard |
| blog_ratebucket | 接口短时请求计数 | SessionGate |
| blog_account_token | 邮箱验证和重置凭据 | AccountMail |
| blog_verified_contact | 验证后的邮箱与账号绑定 | AccountMail |
| blog_audit_event | 操作、安全事件及清理记录 | AuditTrail、Operations |

## 文章、阅读和文件

| 表 | 用途 | 主要入口 |
| --- | --- | --- |
| blog_post | 文章、笔记、知识条目和馆藏正文 | BlogContent、PostEditing |
| blog_postslug | 当前文章地址和历史别名 | ReaderPages、ReadingMap |
| blog_category | 文章分类 | BlogContent、StudioModels |
| blog_tag | 标签定义 | BlogContent、StudioModels |
| blog_post_tags | 文章标签关联 | PostEditing |
| blog_librarybook | 书目信息和阅读状态 | CatalogPages |
| blog_version | 文章版本快照 | PostEditing |
| blog_editor_draft | 作者工作副本和修订号 | PostDrafts |
| blog_post_preview | 可撤销的限时文章预览 | SharedPostPreview |
| blog_comment | 文章评论、审核和回复关系 | CommentThreads |
| blog_comment_owner | 评论归属和撤回状态 | CommentThreads |
| blog_reader_progress | 收藏、稍后读、专栏订阅与阅读进度 | ReaderSync |
| blog_drivefile | 网盘元数据、分享标识和有效期，文件本体在 drive | ReaderPages、StudioModels |
| blog_visit | 未启用 MongoDB 时的每日访问量 | Analytics |
| blog_post_visit_cleanup | 外部统计删除失败后的补偿任务 | PostDeletion |
| blog_inbox_preferences | 回复和新文章通知偏好 | ReaderSubscriptions |
| blog_newsletter_subscription | 经验证的邮件订阅及退订标识 | ReaderSubscriptions |
| blog_newsletter_outbox | 投递队列、领取、重试与完成状态 | NewsletterDelivery |

## 站点与导航

| 表 | 用途 | 主要入口 |
| --- | --- | --- |
| blog_site | 名称、介绍、导航、页脚 | BlogContent |
| blog_site_presentation | 公告、搜索元数据、维护模式 | SitePresentation |
| blog_public_address | 对外分享和订阅的站点根地址 | PublicAddress |
| blog_site_category_binding | 阅读栏目所关联的分类 | CatalogPages、StudioModels |
| blog_page | 独立页面 | CatalogPages |
| blog_project | 项目及仓库同步快照 | Projects、BlogContent |
| blog_link | 友链及排序 | CatalogPages |
| blog_slug_redirect | 分类、标签、专栏等历史地址 | StudioModels、HomeToolsPages |
| blog_home_tools | 公共快捷链接和搜索设置 | HomeTools |
| blog_home_profile | 布局、模块、轮换与专栏 | HomeTools |
| blog_user_navigation | 账号个人导航及同步版本 | HomeAccounts |
| blog_app_migration | 记录已执行的一次性默认值迁移 | HomeTools |

## 历史数据处理

- `django_migrations` 仅记录旧框架的迁移历史。新库使用初始化和升级命令，停止创建此表。
- `django_session` 保存旧会话。当前会话由 Servlet 管理，新库停止创建此表。旧库存在该表时仍可执行 clearsessions。
- `blog_media` 属于退役的旧媒体库。升级流程处理历史引用及其权限。迁移前先核实旧媒体文件和站点引用。
- `sqlite_sequence` 是原文件数据库的内部计数表。迁移后按已导入的主键设置 PostgreSQL 标识列序列。

空表也可能承担登录、限流、邮件、审核及清理职责。迁移和升级前需先核实具体部署的写入路径。此处未对其他服务器上的自定义表作判断。
