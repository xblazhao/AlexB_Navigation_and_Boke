# AlexB 导航与个人博客 v1.1.0

这一版把写作后台的 17 个管理入口收进左侧导航。桌面端可以收起侧栏专心写作，手机端从左上角打开菜单。首页改为按置顶时间展示内容，并在项目下方增加友链。

> **v1.0.0 用户请先备份数据库和图片。** 本版的 `upgrade_db` 会删除旧媒体表及相关字段。请在旧库中保留图片 UUID 与源文件的映射，完成图片迁移后再升级。

## 下载与运行

| 附件 | 用途 |
| --- | --- |
| `alexb-blog.jar` | 包含前端资源和 Vue 服务端渲染脚本，适合从终端运行 |
| `AlexB-Navigation-Windows-x64-v1.1.0.zip` | Windows x64 空站包，内含 JAR、启动脚本、配置样例、手册和对应版本源码 |
| `SHA256SUMS.txt` | 核对上面两个文件的 SHA-256 摘要 |

运行环境为 Java 21+ 和 Node.js 22.12+。单文件版默认可使用 SQLite，Windows 包的配置样例预选 PostgreSQL。首次部署请按[安装步骤](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/v1.1.0/README.md#首次部署)建库并创建自己的管理员账号。

## 本版变化

- **写作后台**　按内容管理、站点管理、账号与运维分组。菜单按权限显示，支持键盘操作和浅深色切换。窄屏下，列表改用带字段名的分行布局，审计记录和浏览趋势图适配手机。
- **置顶与续读**　首页按最近一次置顶时间倒序展示已公开的文章、笔记、知识条目和馆藏文章。编辑正文保留原置顶时间，取消后重新置顶会更新时间。
- **友链与项目**　首页项目下方展示前两条有效友链。在 `/links/` 可复制本站名片。项目后台可分别填写、替换或清空 GitHub 仓库和使用链接，公开静态站也保留项目入口。
- **账号与管理**　默认登录有效期调整为 30 天，设备活跃时续期。后台支持项目公开状态和书目阅读状态批量修改，网盘详情可管理分享链接。
- **部署与备份**　站内旧媒体库退役。站点内容包可以在后台校验，网盘文件、数据库和部署配置需单独备份。

## 从 v1.0.0 升级

1. 停止写入，保存原程序、数据库、配置、网盘和原媒体文件。先用独立副本演练。
2. 将仍需原 `/media/<UUID>/` 链接的正文图片按原 UUID 保存为 `legacy-article-media/<UUID>.webp`，放在目标数据目录内。该步骤需要在删除旧表前完成。
3. 用新版程序指向副本，依次执行 `--blog.command=upgrade_db` 与 `--blog.command=check`。迁移会移除旧媒体库、封面及头像关联，补齐置顶时间和缺失的馆藏字段。旧记录缺少置顶时间时，以最后更新时间回填。
4. 核对首页、后台登录、文章、旧图片、项目和网盘，再切换正式站点。旧版内置学习路线文章的永久清理由独立命令 `retire_learning_route` 控制。

[完整升级步骤](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/v1.1.0/README.md#旧站升级) · [备份与恢复](https://github.com/xblazhao/AlexB_Navigation_and_Boke/blob/v1.1.0/docs/account-and-backups.md) · [对比 v1.0.0](https://github.com/xblazhao/AlexB_Navigation_and_Boke/compare/v1.0.0...v1.1.0)
