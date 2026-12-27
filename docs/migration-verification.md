# 重构迁移清单与验收

保留 Spring Boot 与 Vue 服务端渲染的发布结构。数据库继续保留历史表名、主键和已有账号的密码格式。手册中的 MySQL 建表专用规约未用于 PostgreSQL 和 SQLite。应用新增的数据库结构维护命令为显式操作，普通启动继续读取当前配置。

| 原功能 | 新实现 | 验证方式和结果 |
| --- | --- | --- |
| 站点启动、桌面与局域网入口、FRP 转发入口 | Java 批处理入口、Spring Boot 和 Tomcat 连接器 | 用旧库副本运行 Windows 启动检查，验证 SSR；后续版本已开放公网账号、个人导航及授权后台。自动化测试验证本机、局域网和转发入口的登录与请求处理。未用真实外网和手机复验 |
| 数据库创建与馆藏迁移 | `DatabaseSetup` 及 SQLite、PostgreSQL 初始化 SQL；`init_db`、`upgrade_db` | SQLite 空库和隔离 PostgreSQL 空库初始化通过；57 篇的旧 SQLite 副本连续升级两次仍为 57 篇，`integrity_check` 返回 `ok`；隔离 PostgreSQL 的现有结构重复检查通过。生产 PostgreSQL 账号与真实数据库未参与 |
| 首页、文章、栏目、归档、知识库、学习路线、馆藏、搜索、独立页面、项目和友链 | `CatalogPages`、`ReaderPages`、`BlogContent` 与共享 Vue 模板 | 浏览器验证首页、文章、阅读列表、学习进度、移动菜单、12 张背景切换与持久化。测试覆盖历史文章、旧别名、定时可见性。未穷举所有页面尺寸和旧数据组合 |
| 站点导航、首页搜索、快捷按钮 | `HomeTools`、`HomeToolsPages` 与原有 Vue 页面 | 自动化测试验证后台权限、保存、按钮顺序、危险协议拒绝，以及 Google 和百度跳转参数 |
| 登录、账号权限、CSRF、评论限流 | `SessionGate`、`Studio` | 实际登录旧密码格式的隔离账号；测试验证未授权入口、模型浏览权限、CSRF、评论待审和通过后可见。已登录的旧框架会话需要重新登录 |
| 文章编辑、发布前检查、Markdown 上传预览、馆藏上传发布、版本对比与恢复 | `EditorialPages`、`PostEditing`、`Markdown`、Vue 编辑器 | 浏览器走通馆藏上传、草稿预览、发布、二次修改、版本恢复和 Markdown 单篇导出。断言定时内容到期才可见；预览接口校验标题、公式和失效链接。未穷举不同的代码高亮、数学语法及 ZIP 导出边界 |
| 媒体库、评论、网盘分享 | `AssetStore`、`ReaderPages`、`StudioModels`、`StudioLists` | 浏览器走通图片上传与读取、评论审核、网盘上传、分享下载与撤销。未穷举图片编解码、超大附件和分享过期后的各类文件路径 |
| RSS、JSON Feed、站点地图、robots | `ReaderPages` | 自动化测试检查 JSON Feed 中的公开内容和不可见草稿；未逐字对照所有 RSS/XML 字段 |
| 管理员初始化、知识库导入、限流与会话清理 | `Maintenance` | 隔离 PostgreSQL 创建管理员、导入 52 篇知识条目，再次导入为 0；SQLite 清理实际过期计数与旧会话 |
| 媒体及 MongoDB 统计归档 | `Analytics`、`AssetArchive` | 隔离目录完成旧格式 ZIP 媒体归档和恢复，恢复文件 SHA-256 全部一致。没有连接可写的隔离 MongoDB，统计归档留待实机复验 |
| GitHub 项目同步 | `Projects.sync` 与 Java 维护命令，端点和字段沿用原约定 | 在隔离 PostgreSQL 同步了 spring-projects/spring-boot，确认写入了同步时间和 Java 语言字段 |
| 构建和部署 | Vue 3、TypeScript、Vite 和 Maven；Docker 分阶段构建 | 隔离目录从锁文件执行 npm ci、TypeScript 检查、Vite 双产物、Maven 清洁打包、7 项测试、JAR 启动均通过。未构建 Docker 镜像，本机没有 Docker |
| 定时任务 | 发布状态按查询时刻计算，无独立发布调度进程；清理命令由运行方按需调度 | 自动化测试同时检查未来和已到期文章；没有修改机器上的任务计划 |

## 构建与启动

按 [部署说明](java-deployment.md) 执行。测试及试运行使用隔离数据库，站点本身无需 Python。

~~~powershell
npm --prefix frontend ci
npm --prefix frontend run build
mvn "-Djava.version=21" clean verify
.\启动.bat --check
.\启动.bat
~~~

## 复验与尚存差异

- 用独立 MongoDB 设置 `MONGO_URI` 与 `MONGO_DB`。访问文章后检查工作台趋势。用 `backup_assets` 生成统计 ZIP，再对空集合运行 `restore_assets`，复核统计记录。关系数据库和网盘目录分别执行备份与恢复演练。
- 站点现有项目的 GitHub 配置未改动。需要同步时可为该项目填写公开仓库并执行 Java 同步命令。
- 在装有 Docker 的环境运行部署说明中的容器命令，使用数据库及上传目录的副本。再从真实同一 Wi-Fi 和 FRP 外网网络分别检查后台访问边界。
- 已有 Java 密码强度规则与 Django 的常用密码表、属性相似度算法仍有差异。后台系统表单、代码高亮、公式 HTML 与历史输出也还有未逐项对照的细节。业务接口兼容验证覆盖上表列出的用例。
- Java 类、构造方法和方法已补中文职责说明和适用的 Javadoc 标记。局部变量、部分参数释义，以及 Vue 模板与浏览器脚本的逐项注释还没有全覆盖。部分浏览器交互脚本仍为 JavaScript，已统一由 Vite 打包。第三方代码和构建产物排除在手工注释范围外。


