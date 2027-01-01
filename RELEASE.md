# AlexB 与 AlexNote v2.4.1

## 二次开发资料

发行后，`main` 分支补充了中文源码注释和[项目解读与二次开发手册](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/main/docs/项目解读与二次开发手册.md)。你可以在 Windows 上启动带模拟数据的临时博客，跟着三个练习调整样式、核对接口数据和修改栏目说明。手册也列出了后台发布、在线阅读和笔记本同步的源码入口。

[查看带注释的源码](https://github.com/xblazhao/AlexB_Navigation_and_Boke/tree/main) · [博客开发指南](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/main/docs/developer-guide.md) · [笔记本开发索引](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/main/docs/alexnote-development.md)

本次文档补充无需升级程序或迁移数据库。下方安装包和校验文件保持不变，GitHub 自动生成的 Source code 压缩包仍对应 `v2.4.1` 标签。

## v2.4.1 功能更新

- **Windows 笔记本**支持离线 Markdown 写作、分类投稿、定时发布和冲突处理。后台可以管理配对设备、请求同步并查看回执。
- **个人待办**可在首页和 AlexNote 之间双向同步，支持截止日期、优先级和完成状态。两端分别开启后生效。修复注销账号时服务端遗留个人待办的问题。
- **图书馆**支持上传 TXT、EPUB、PDF、MOBI、AZW3、FB2、Markdown、HTML 和 DOCX，并按章节或页码在线阅读、续读。
- **列表操作**支持点击状态发布、撤回、恢复草稿、置顶和审核。批量操作随选择内容调整，保留跨页选择。
- **内容迁移**将旧知识库条目归入文章，保留原地址、分类和历史版本。移除默认外站快捷网址，导航可自行配置。权限模型与后台历史迁入博客表。

## 下载和升级

| 文件 | 用途 |
| --- | --- |
| AlexB-Navigation-Windows-x64-v2.4.1.zip | Windows 博客整包，含前端、Java 后端、启动脚本、源码和手册 |
| alexb-blog.jar 和 alexb-frontend-v2.4.1.zip | 分开部署后端和前端时配套使用 |
| AlexNote-Windows-x64-2.4.1.zip | Windows 10/11 x64 笔记本，解压后运行 AlexNote.exe |
| SHA256SUMS.txt | 核对各文件的 SHA-256 摘要 |

已有站点先备份 PostgreSQL、配置、历史图片和网盘。在独立副本上执行 `java -jar alexb-blog.jar --blog.command=upgrade_db` 和 `java -jar alexb-blog.jar --blog.command=check`。升级会清理旧知识条目和相关版本中的 Markdown 超链接、旧会话和迁移表。核对原文章地址和账户权限后再切换正式服务。完整部署前端目录，包括签名清单、更新包与 PDF 阅读资源。

升级 AlexNote 时先退出旧版并备份整个 `data` 目录。首次安装或从 2.3.1 及更早版本升级，请使用完整便携包。

## 验证

89 项 Java 测试、90 项笔记本测试、28 项隔离全栈场景通过。另用 Windows 正式包完成配对、投稿、原文修改和前台核对，并通过博客与笔记本待办界面的双向操作测试。

[部署手册](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/v2.4.1/docs/java-deployment.md) · [迁移说明](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/v2.4.1/docs/library-and-catalog.md) · [客户端使用说明](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/v2.4.1/UpNote本地笔记本/使用说明.md) · [对比 v2.0.0](https://github.com/xblazhao/AlexB_Navigation_and_Boke/compare/v2.0.0...v2.4.1)
