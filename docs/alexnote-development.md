# AlexNote 笔记本开发索引

从[博客开发指南](developer-guide.md)返回服务端入口。笔记本源码位于 [UpNote本地笔记本](../UpNote本地笔记本/)。WPF 主窗口与浏览器界面都通过本地 Node 服务读写 SQLite。远端同步走[博客同步协议](notebook-sync-contract.md)。

排查投稿时，先核对界面选择的类型与分类，再查 publication.js 的目标校验和 sync-engine.js 的提交回执。排查待办时，先区分笔记正文的复选框与独立待办，再检查账号和修订号。

## 运行与配置

| 文件 | 维护内容 |
| --- | --- |
| [README.md](../UpNote本地笔记本/README.md)、[使用说明.md](../UpNote本地笔记本/使用说明.md) | 安装、首次使用和笔记操作。 |
| [后台运行与开机启动说明.md](../UpNote本地笔记本/后台运行与开机启动说明.md)、[启动笔记本.bat](../UpNote本地笔记本/启动笔记本.bat)、[停止笔记本.bat](../UpNote本地笔记本/停止笔记本.bat) | 本地服务的启动入口、停止方式和使用说明。 |
| [安装开机启动.bat](../UpNote本地笔记本/安装开机启动.bat)、[停止开机启动.bat](../UpNote本地笔记本/停止开机启动.bat)、[scripts/service-ctl.mjs](../UpNote本地笔记本/scripts/service-ctl.mjs) | 注册和取消开机启动，管理后台服务。 |
| [config.example.json](../UpNote本地笔记本/config.example.json)、[.gitignore](../UpNote本地笔记本/.gitignore) | 提供配置样例，排除个人数据、构建缓存和本机产物。 |
| [package.json](../UpNote本地笔记本/package.json)、[package-lock.json](../UpNote本地笔记本/package-lock.json) | Node 版本、构建脚本与锁定的依赖。 |
| [scripts/package-portable.mjs](../UpNote本地笔记本/scripts/package-portable.mjs) | 按文件白名单打包便携版并复查归档内容。 |

## Windows 桌面端

| 文件 | 维护内容 |
| --- | --- |
| [Desk.cs](../UpNote本地笔记本/desktop/Desk.cs)、[Workspace.cs](../UpNote本地笔记本/desktop/Workspace.cs) | 主窗口启动、编辑保存、工作区布局与主题。Desk 的各个 partial 文件共享窗口状态。 |
| [Navigation.cs](../UpNote本地笔记本/desktop/Navigation.cs)、[BlogCatalog.cs](../UpNote本地笔记本/desktop/BlogCatalog.cs) | 笔记本树、前进后退、博客分类与书目分页。切换目录后丢弃旧请求。 |
| [Commands.cs](../UpNote本地笔记本/desktop/Commands.cs)、[Batch.cs](../UpNote本地笔记本/desktop/Batch.cs) | 快捷键、文件操作、多选与批量操作。 |
| [Preferences.cs](../UpNote本地笔记本/desktop/Preferences.cs) | 设置窗口、选项变更与笔记本选择。 |
| [Writer.cs](../UpNote本地笔记本/desktop/Writer.cs)、[Readers.cs](../UpNote本地笔记本/desktop/Readers.cs) | Markdown 源码编辑、专注写作和附件预览。 |
| [Publishing.cs](../UpNote本地笔记本/desktop/Publishing.cs)、[PublicationForm.cs](../UpNote本地笔记本/desktop/PublicationForm.cs) | 投稿入口、类型与分类选择、目标确认及上传。 |
| [ToolPane.cs](../UpNote本地笔记本/desktop/ToolPane.cs)、[WorkspaceTools.cs](../UpNote本地笔记本/desktop/WorkspaceTools.cs) | WebView2 宿主、工具面板切换和主窗口消息。 |
| [Service.cs](../UpNote本地笔记本/desktop/Service.cs) | 本地服务进程、接口调用与错误处理。 |
| [Smoke.cs](../UpNote本地笔记本/desktop/Smoke.cs) | 测试构建使用的窗口、目录和工具面板检查。 |
| [Updates.cs](../UpNote本地笔记本/desktop/Updates.cs)、[ReleaseFeed.cs](../UpNote本地笔记本/desktop/ReleaseFeed.cs)、[updater/Apply.cs](../UpNote本地笔记本/desktop/updater/Apply.cs) | 检查更新、验证签名和版本，再由独立程序替换安装文件。 |
| [app.manifest](../UpNote本地笔记本/desktop/app.manifest)、[assets.mjs](../UpNote本地笔记本/desktop/assets.mjs) | 窗口清单和多尺寸图标生成。 |
| [build.ps1](../UpNote本地笔记本/desktop/build.ps1) | 编译 WPF、更新器和运行时，按参数生成测试程序或发行 ZIP。 |
| [publish.ps1](../UpNote本地笔记本/desktop/publish.ps1)、[publish-interactive.ps1](../UpNote本地笔记本/desktop/publish-interactive.ps1)、[release-notes.txt](../UpNote本地笔记本/desktop/release-notes.txt) | 版本、更新说明、签名和交互发布流程，详见[更新手册](alexnote-updates.md)。 |

[发布新版笔记本.cmd](../UpNote本地笔记本/发布新版笔记本.cmd) 是 Windows 交互发布入口。常规检查只需构建测试副本，签名私钥由发布机保管。

## 本地服务和数据

| 文件 | 维护内容 |
| --- | --- |
| [server.js](../UpNote本地笔记本/src/server.js)、[config.js](../UpNote本地笔记本/src/config.js) | 本机 HTTP 路由、应用锁、静态资源和配置读写。 |
| [db.js](../UpNote本地笔记本/src/db.js)、[repository.js](../UpNote本地笔记本/src/repository.js) | SQLite 连接、建表、事务、笔记、附件和本地操作记录。 |
| [secrets.js](../UpNote本地笔记本/src/secrets.js) | 按平台保护本机保存的令牌。 |
| [sync-actions.js](../UpNote本地笔记本/src/sync-actions.js)、[sync-http.js](../UpNote本地笔记本/src/sync-http.js) | 配对、令牌维护、网关路径兼容与网络错误分类。 |
| [sync-engine.js](../UpNote本地笔记本/src/sync-engine.js)、[publication.js](../UpNote本地笔记本/src/publication.js) | 拉取和提交变更、冲突处理、投稿校验和确认结果。 |
| [personal-tasks.js](../UpNote本地笔记本/src/personal-tasks.js)、[task-list.js](../UpNote本地笔记本/src/task-list.js) | 独立待办的存储和三方合并。修改[博客共用实现](../frontend/src/task-list.js)后同步到这里，桌面构建也会复制该文件。 |
| [markdown.js](../UpNote本地笔记本/src/markdown.js)、[md-local.js](../UpNote本地笔记本/src/md-local.js) | 完整 Markdown 解析和模块不可用时的基础解析。 |
| [markdown-folder.js](../UpNote本地笔记本/src/markdown-folder.js) | 协调笔记与外部 Markdown 目录的变化。 |
| [templates.js](../UpNote本地笔记本/src/templates.js)、[util.js](../UpNote本地笔记本/src/util.js) | 内置模板、文件名处理、时间和文本差异工具。 |
| [importers.js](../UpNote本地笔记本/src/importers.js)、[exports.js](../UpNote本地笔记本/src/exports.js) | 识别导入文件，组织导出正文和附件。 |
| [docx.js](../UpNote本地笔记本/src/docx.js)、[pdf.js](../UpNote本地笔记本/src/pdf.js)、[slides.js](../UpNote本地笔记本/src/slides.js) | 生成 Word 文档和 PDF，缺少系统预览器时提取旧版演示文稿文字。 |
| [zip.js](../UpNote本地笔记本/src/zip.js) | 读写归档并校验条目路径及解压限制。 |

## 浏览器与嵌入式面板

| 文件 | 维护内容 |
| --- | --- |
| [index.html](../UpNote本地笔记本/public/index.html)、[desktop.html](../UpNote本地笔记本/public/desktop.html)、[app.js](../UpNote本地笔记本/public/app.js) | 浏览器和桌面面板入口，共用应用初始化及事件分发。 |
| [styles.css](../UpNote本地笔记本/public/styles.css)、[workspace.css](../UpNote本地笔记本/public/workspace.css)、[desktop.css](../UpNote本地笔记本/public/desktop.css) | 基础样式、工作区布局与桌面嵌入样式。 |
| [mark.svg](../UpNote本地笔记本/public/mark.svg)、[lake.svg](../UpNote本地笔记本/public/lake.svg)、[icons.svg](../UpNote本地笔记本/public/icons.svg) | 应用标记、背景图与图标集合。 |
| [js/error-hook.js](../UpNote本地笔记本/public/js/error-hook.js)、[js/api.js](../UpNote本地笔记本/public/js/api.js) | 记录启动异常，处理本地 API 请求、锁定状态和文件传输。 |
| [js/state.js](../UpNote本地笔记本/public/js/state.js)、[js/utils.js](../UpNote本地笔记本/public/js/utils.js)、[js/icons.js](../UpNote本地笔记本/public/js/icons.js) | 记录类型和显示状态、转义与格式化、图标按钮。 |
| [js/desktop-panel.js](../UpNote本地笔记本/public/js/desktop-panel.js)、[js/panel-controller.js](../UpNote本地笔记本/public/js/panel-controller.js) | 与 WPF 交换消息，处理面板动作、表单和草稿保护。 |
| [js/markdown-ui.js](../UpNote本地笔记本/public/js/markdown-ui.js)、[js/sticky.js](../UpNote本地笔记本/public/js/sticky.js) | 正文预览与便签窗口。 |
| [js/views/editor.js](../UpNote本地笔记本/public/js/views/editor.js)、[js/views/list.js](../UpNote本地笔记本/public/js/views/list.js)、[js/views/sidebar.js](../UpNote本地笔记本/public/js/views/sidebar.js) | 笔记编辑区、卡片列表和导航树。 |
| [js/views/modals.js](../UpNote本地笔记本/public/js/views/modals.js)、[js/views/panels.js](../UpNote本地笔记本/public/js/views/panels.js) | 对话框、导入导出、模板和冲突处理。 |
| [js/views/records.js](../UpNote本地笔记本/public/js/views/records.js)、[js/views/tasks.js](../UpNote本地笔记本/public/js/views/tasks.js) | 博客记录表单、独立待办和正文任务。 |

## 测试

| 文件 | 维护内容 |
| --- | --- |
| [repository.test.js](../UpNote本地笔记本/test/repository.test.js)、[server.test.js](../UpNote本地笔记本/test/server.test.js) | 验证本地存储、HTTP 接口、应用锁与附件。 |
| [formats.test.js](../UpNote本地笔记本/test/formats.test.js)、[markdown-folder.test.js](../UpNote本地笔记本/test/markdown-folder.test.js) | 验证导入导出格式及外部 Markdown 目录同步。 |
| [mock-blog.mjs](../UpNote本地笔记本/test/mock-blog.mjs)、[sync.test.js](../UpNote本地笔记本/test/sync.test.js) | 用模拟博客验证双向变更、断线重试与冲突。 |
| [tasks.test.js](../UpNote本地笔记本/test/tasks.test.js)、[portal-tasks.mjs](../UpNote本地笔记本/test/portal-tasks.mjs) | 验证待办合并规则，再用隔离博客核对首页与笔记本。 |
| [authoring-ui.mjs](../UpNote本地笔记本/test/authoring-ui.mjs)、[desktop-catalog.mjs](../UpNote本地笔记本/test/desktop-catalog.mjs) | 浏览器投稿行为和桌面目录导航。 |
| [release-authoring.mjs](../UpNote本地笔记本/test/release-authoring.mjs)、[ReleaseAuthoring.cs](../UpNote本地笔记本/test/ReleaseAuthoring.cs) | 解包比对关键文件，从实际桌面窗口投稿并核验公开页面。 |
| [update-exercise.mjs](../UpNote本地笔记本/test/update-exercise.mjs)、[UpdateExercise.cs](../UpNote本地笔记本/test/UpdateExercise.cs) | 在测试安装目录演练更新。 |

在笔记本目录执行 `npm ci` 和 `npm test` 运行单元测试。跨端联调需先构建博客前端和可执行 JAR，再从仓库根目录执行 `node scripts/run-e2e-all.mjs`。桌面验收需 Windows 和 WebView2，用隔离副本构建，避免覆盖日常使用的程序。

## 第三方资源和许可

| 文件 | 维护内容 |
| --- | --- |
| [vendor/katex/katex.min.js](../UpNote本地笔记本/vendor/katex/katex.min.js)、[vendor/katex/LICENSE](../UpNote本地笔记本/vendor/katex/LICENSE) | 公式排版及许可。 |
| [public/Lucide-LICENSE.txt](../UpNote本地笔记本/public/Lucide-LICENSE.txt) | 图标许可。 |
| [desktop/licenses/avalon-license.txt](../UpNote本地笔记本/desktop/licenses/avalon-license.txt)、[desktop/licenses/excel-license.txt](../UpNote本地笔记本/desktop/licenses/excel-license.txt)、[desktop/licenses/pdfium-license.txt](../UpNote本地笔记本/desktop/licenses/pdfium-license.txt) | 编辑器、电子表格读取器和 PDF 渲染库许可。 |
