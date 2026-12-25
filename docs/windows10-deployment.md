# AlexB导航 Windows 10 部署手册

本手册适用于 Windows 10 x64。发布包中已包含编译好的 Spring Boot JAR、浏览器资源、Vue 服务端渲染脚本和项目源码。运行机仍须安装 Java 和 Node.js。下文命令在 PowerShell 中执行。

## 本次交付方式 · 新机器建空站

**交给新机器上的 Codex** 可以直接使用下面这段话。

> 请先阅读部署包的 `docs/windows10-deployment.md`。在这台 Windows 电脑上用包内成品 JAR 建立全新空站，使用 JDK 21、Node.js 22.12 以上和 PostgreSQL 专用空库。核对 SHA-256、环境变量和端口。保留已有服务和数据库，不导入旧站数据或知识库，不使用 MySQL。仅对确认属于本次新站的空库执行 init_db，引导我在本机终端设置管理员密码。先用 start.cmd --local 启动，确认文章数为 0，检查首页、后台、图书馆和网盘。请把实际启动和停止方法、访问地址及未验证事项告诉我。不要在聊天里输出密码或令牌。

1. 在新电脑准备**空目录**，示例为 `C:\AlexBBlog`。程序 ZIP 和 `SHA256SUMS.txt` 放在同一个文件夹。先核对校验值，再解压。切勿覆盖已有部署目录。
2. 按第 2 节安装运行软件。直接使用成品时跳过第 3 节的编译步骤。程序包已包含 `config\blog.env`，原机的口令、机器路径和 FRP 配置未随程序分发。
3. 直接跳至**第 4 节 C** 创建 PostgreSQL 专用账号和新空库，在目标机填写连接信息。按**第 5 节**初始化并创建管理员。包内未提供任何预设账号或密码。无需找回原机数据库，也无需执行知识库导入。
4. 从部署根目录运行 `.\start.cmd --check`，确认显示 PostgreSQL 和 **0 篇文章**，再用 `.\start.cmd --local` 仅在本机试运行。通过后按需选择第 6 节的局域网和公网转发模式。

下面的命令在压缩包所在文件夹执行。程序包不含原站数据库、网盘文件、上传媒体、浏览器本地数据、历史备份、构建缓存或运行时安装包。

```powershell
$ErrorActionPreference = 'Stop'
$deployRoot = 'C:\AlexBBlog'
$zips = @(Get-ChildItem -File -Filter 'AlexB-*-Windows-x64-*.zip')
if ($zips.Count -ne 1) { throw '请在目录中只保留这一版程序 ZIP' }
$checks = @{}
foreach ($line in Get-Content -LiteralPath '.\SHA256SUMS.txt' -Encoding UTF8) {
  if ($line -match '^([0-9a-fA-F]{64})  (.+)$') { $checks[$Matches[2]] = $Matches[1] }
}
$file = $zips[0]
if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $checks[$file.Name]) {
  throw "校验失败或缺少校验记录 $($file.Name)"
}
if ((Test-Path -LiteralPath $deployRoot) -and (Get-ChildItem -LiteralPath $deployRoot -Force)) {
  throw '目录已有文件，请改用新的空目录'
}
Expand-Archive -LiteralPath $zips[0].FullName -DestinationPath $deployRoot
Get-Item "$deployRoot\start.cmd","$deployRoot\app\target\alexb-blog.jar","$deployRoot\config\blog.env"
```

程序包的 `source\` 放置本次构建所用源码和测试，`docs\` 放置手册。升级时请使用新的部署目录，保留原来的 `data\` 和 `config\` 备份。解压后的 `start.cmd` 固定读取本目录的配置和数据，直接双击 `app\启动.bat` 则不会自动定位这两个同级目录。

## 1. 先选数据库和迁移方式

本次按新建 PostgreSQL 空站操作。下表保留日后迁机或调整数据库时的选择。程序包使用的数据库驱动已内置，包括 PostgreSQL JDBC 42.7.11。新机器仍需要一个可用的 PostgreSQL 服务。

| 情况 | 操作 |
| --- | --- |
| 当前站点直接搬到 Windows 10，保留原有内容 | 带走 SQLite 数据库、`media` 和 `drive`。按第 4 节 A |
| 原站本来就用 PostgreSQL，现要迁机器 | 同大版本备份恢复，并带走上传目录。按第 4 节 B |
| 使用 PostgreSQL 新建站点 | 安装数据库、创建应用专用账号和空库。按第 4 节 C |
| 使用内置 SQLite 新建站点 | 仅在明确选择 SQLite 时，按第 4 节 A 的配置将 `POSTGRES_HOST` 设为空，确保环境变量也为空。然后在空数据目录按第 5 节操作 |
| 当前 SQLite 历史内容要迁入 PostgreSQL | 仓库没有跨库导入命令。改 `POSTGRES_HOST` 或执行 `init_db` 不会迁移历史内容。需先独立转换数据库副本，核对账号、文章、评论、馆藏、设置、附件记录和自增序列，再切换 |

正式环境若要求使用 PostgreSQL，同时还要保留当前 SQLite 内容，先完成跨库转换。第 4 节 A 可用于 Windows 10 上复验已有站点。

## 2. 软件版本与安装

| 软件 | 推荐版本 | 安装位置 |
| --- | --- | --- |
| Windows 10 | x64。输入 `winver` 核对版本，确认仍有适用的安全更新 | 运行机 |
| JDK | **Java 21 x64**，例如 Eclipse Temurin 21。编译目标为 Java 21，JDK 8、11、17 不满足要求 | 打包机和运行机 |
| Node.js | **22.x x64，至少 22.12**。本项目也实测过 Node.js 24。安装后确保命令行可找到 `node.exe` | 打包机和运行机。运行时由 Java 拉起 Vue 服务端渲染进程 |
| Apache Maven 与 npm | Maven **3.9.x**，npm 可使用 Node.js 22 附带的 **10.x** | 只在重编译源码时使用 |
| SQLite | 驱动 **sqlite-jdbc 3.50.3.0** 已打入 JAR，无需另装数据库服务 | 可选的文件数据库方案 |
| PostgreSQL | 本次空站使用 **19.x x64**，已在 **19.0** 独立测试库验证。已有 PostgreSQL 站点沿用原大版本。请核对目标系统与安装包的兼容性 | 新建 PostgreSQL 站点或恢复 PostgreSQL 库时安装 |
| MongoDB | 仅在原站启用 MongoDB 日访问统计并需保留该统计时，准备相应的服务和备份 | 默认禁用 |
| FRP 客户端 | 沿用现有公网服务器支持的客户端版本及配置 | 仅需要公网转发时安装 |

**代码版本**由 `source\pom.xml` 和 `source\frontend\package.json` 锁定。后端为 Spring Boot 3.5.16 和 JDBC。源码默认目标为 Java 25，本手册生成 Windows 包时显式指定 Java 21 兼容目标。前端为 Vue 3.5.26、TypeScript 5.9.3、Vite 7.3.1，使用 KaTeX 0.16.38 和 Lucide 0.468.0。Vue、Vite、TypeScript 及数据库驱动无需在运行机全局安装。静态资源和服务端渲染脚本已打入同一个 JAR，无需另开前端开发服务器。

[Temurin 21 下载](https://adoptium.net/temurin/releases/?version=21)、[JDK Windows 安装说明](https://adoptium.net/installation/windows)、[Node.js 下载](https://nodejs.org/en/download)、[Node.js 22 平台说明](https://github.com/nodejs/node/blob/v22.x/BUILDING.md)、[Vite 7 版本要求](https://v7.vite.dev/guide/)、[Maven 安装说明](https://maven.apache.org/install.html)、[PostgreSQL Windows 安装包](https://www.postgresql.org/download/windows/)、[PostgreSQL 维护周期](https://www.postgresql.org/support/versioning/)。

Windows 10 22H2 常规支持于 2025 年 10 月 14 日结束。ESU 和 LTSC 有各自的生命周期，准备长期公网运行时请确认实际机器仍持续收到安全更新。参见 [Microsoft Windows 生命周期](https://learn.microsoft.com/en-us/lifecycle/faq/windows) 和 [Node.js 的平台支持条件](https://github.com/nodejs/node/blob/v22.x/BUILDING.md#platform-list)。[PostgreSQL Windows 安装包测试平台](https://www.postgresql.org/download/windows/)未列出 PostgreSQL 19 与 Windows 10 的组合。这里的 19.x 用于复现开发机验证过的数据库版本，目标机仍需安装验收。若目标机不支持该安装包，可在另一台受支持的主机上部署 PostgreSQL 并配置相应连接参数。

1. 安装 Temurin 时启用设置 `JAVA_HOME` 和添加到 `Path`。手动配置时，`JAVA_HOME` 指向 JDK 根目录，`Path` 加入 `%JAVA_HOME%\bin`。
2. 安装 Node.js MSI 并加入 `Path`。新开 PowerShell，用 `where.exe node` 排查较旧版本是否在前。
3. 如果本机打包，将 Maven 解压到例如 `C:\Tools`，把实际解压目录的 `bin` 加入 `Path`。首次构建需能访问 Maven Central 和 npm 注册中心。
4. 磁盘预留部署数据、上传文件增长和至少一份完整备份的空间。长期运行的机器应核对电源与睡眠策略。
5. 搬站前确认旧站的数据库类型、实际数据目录、现有后台账号、访问地址和可选的 FRP 或 MongoDB 配置。准备可登录 Windows 的部署账号和相应的安装权限，再安排旧站停止写入的时间。

```powershell
winver
[Environment]::Is64BitOperatingSystem
where.exe java
where.exe node
java -version
node.exe -v

# 打包机另外检查
javac -version
npm.cmd -v
mvn.cmd -v

# 识别已经占用默认端口的程序
Get-NetTCPConnection -State Listen |
  Where-Object { $_.LocalPort -in 8198, 8197, 5432 } |
  Select-Object LocalAddress, LocalPort, OwningProcess
```

只运行已打包 JAR 的机器无需安装 Maven、npm、Python、MySQL、Docker 或 IDE。

## 3. 构建和复制应用

**使用成品直接跳至第 4 节。** 只有需要重新编译时才在项目根目录或解压后的 `C:\AlexBBlog\source` 依次执行。前端先生成浏览器和 SSR 文件，Maven 再将它们装入 JAR。请在独立构建环境运行测试，清除指向业务库的 `POSTGRES_HOST` 等部署环境变量。

```powershell
npm.cmd --prefix frontend ci
if ($LASTEXITCODE -ne 0) { throw 'npm ci 失败' }
npm.cmd --prefix frontend run build
if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
mvn.cmd "-Djava.version=21" clean verify
if ($LASTEXITCODE -ne 0) { throw 'Maven 构建或测试失败' }
Get-FileHash .\target\alexb-blog.jar -Algorithm SHA256
```

自行构建后可按以下步骤复制到全新的目标目录。已经解压的程序包无需重复执行。目标机可复算 SHA-256，与打包机比较。

```powershell
$deployRoot = 'C:\AlexBBlog'
New-Item -ItemType Directory -Force "$deployRoot\app\target", "$deployRoot\config",
  "$deployRoot\data", "$deployRoot\backups" | Out-Null

# 在源码目录运行。跨机器时将同一组文件复制到对应位置。
Copy-Item -LiteralPath '.\启动.bat', '.\启动-Java.bat' -Destination "$deployRoot\app"
Copy-Item -LiteralPath '.\target\alexb-blog.jar' -Destination "$deployRoot\app\target"
Copy-Item -LiteralPath '.\deploy\windows\start.cmd' -Destination $deployRoot
Copy-Item -LiteralPath '.\deploy\windows\blog.env.example' -Destination "$deployRoot\config\blog.env"
Get-FileHash "$deployRoot\app\target\alexb-blog.jar" -Algorithm SHA256
```

```text
C:\AlexBBlog\
  start.cmd
  app\
    启动.bat
    启动-Java.bat
    target\alexb-blog.jar
  config\blog.env
  data\
    blog.sqlite3         只在 SQLite 方案有此文件
    media\
    drive\
  backups\
```

运行账户需要读取应用和配置，并能写入 `data` 与 Windows 临时目录。通过文件属性「安全」限制 `blog.env` 的读取权限。配置和备份请放在受控目录。部署机使用自己安装的 Node.js 路径，旧机器的 `.blog-node` 文件通常无需复制。

## 4. 准备数据库和上传目录

编辑 `C:\AlexBBlog\config\blog.env`，保存为 UTF-8 无 BOM。配置格式为 `KEY=VALUE`，注释放在独立行。路径优先写成 `C:/...`。密码含反斜线时，配置文件按 Java Properties 规则用双反斜线转义，或通过运行账户的 `POSTGRES_PASSWORD` 环境变量提供字面值。进程环境同名设置优先于文件，尤其要核对 `POSTGRES_HOST` 与 `POSTGRES_PASSWORD` 是否来自旧环境。

### A. 原样迁移 SQLite

1. 停止原站写入并关闭服务。备份整个旧数据目录，包括数据库、`media`、`drive`。如果仍存在 `blog.sqlite3-wal` 或 `blog.sqlite3-shm`，连同数据库一起保留和复制，或用 SQLite 在线备份工具取得一致的数据库文件。
2. 将备份复制到目标机 `C:\AlexBBlog\data`，保留目录层级。管理员记录随库迁移，上线后重新登录。
3. 使用下列配置。确认运行环境没有非空的 `POSTGRES_HOST` 覆盖这项配置。

如果备份已复制到目标机 `D:\AlexBBackup\data`，而目标数据目录为空，可按下面的命令还原。`-Force` 用于列出备份内的隐藏文件，包括可能存在的数据库附属文件。

```powershell
if (Get-ChildItem 'C:\AlexBBlog\data' -Force) { throw '目标数据目录应为空' }
Get-ChildItem 'D:\AlexBBackup\data' -Force |
  Copy-Item -Destination 'C:\AlexBBlog\data' -Recurse
Test-Path 'C:\AlexBBlog\data\blog.sqlite3' -PathType Leaf
```

```ini
POSTGRES_HOST=
BLOG_TIME_ZONE=Asia/Shanghai
MONGO_ENABLED=0
DJANGO_TUNNEL_URL=
```

### B. 恢复已有 PostgreSQL

以下示例假定 PostgreSQL 的 `bin` 已加入 `Path`。也可使用第 C 节中的 `$pgTools` 绝对路径方式。先停止原站写入，把命令中的三个 `ORIGINAL_*` 换成原站参数，端口以原站实际值为准。

```powershell
pg_dump.exe -h ORIGINAL_HOST -p 5432 -U ORIGINAL_USER -W -Fc -f C:\AlexBBlog\backups\alexb.dump ORIGINAL_DB
if ($LASTEXITCODE -ne 0) { throw '数据库备份失败' }
Get-FileHash C:\AlexBBlog\backups\alexb.dump -Algorithm SHA256
```

按第 C 节创建应用角色与空库，先跳过 `init_db`。把备份复制到目标机，核对哈希。随后以应用角色恢复，可保留原站账号和内容。`media`、`drive` 两个目录另行复制。

```powershell
pg_restore.exe -h 127.0.0.1 -p 5432 -U alexb_app -W --dbname=alexb_blog --no-owner --no-privileges --single-transaction C:\AlexBBlog\backups\alexb.dump
if ($LASTEXITCODE -ne 0) { throw '数据库恢复失败' }
```

目标库须为空。数据库已有更高大版本时，保持同一大版本迁移，避免将新版本的备份恢复到较低版本。[pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html)、[pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html)。

### C. 安装 PostgreSQL 并创建专用库

安装向导选择 PostgreSQL Server 和 Command Line Tools，pgAdmin 可选。保留默认端口 5432 或记下实际端口，设置独立的 `postgres` 管理账号密码。如果机器已经安装 PostgreSQL，先核对版本和服务，无需重装。项目使用专用应用账号，即使本机已经有 `root` 管理账号也只用于数据库管理。

```powershell
Get-Service -Name 'postgresql*'
Test-NetConnection 127.0.0.1 -Port 5432
$pgTools = 'C:\Program Files\PostgreSQL\19\bin'
& "$pgTools\psql.exe" -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U postgres -W -d postgres
```

将安装目录换成目标机器实际版本。进入 `psql` 后执行以下命令，应用角色密码用 `\password` 交互式录入。角色和库名应使用未被其他系统占用的名称。

```sql
SELECT version();
CREATE ROLE alexb_app LOGIN;
\password alexb_app
CREATE DATABASE alexb_blog WITH OWNER alexb_app ENCODING 'UTF8' TEMPLATE template0;
\q
```

用应用账号测试连接。新建空库的 `public` 架构应没有业务表。如果已存在表，先确认连接的实例、账号和目标库，勿清空已有数据。

```powershell
& "$pgTools\psql.exe" -X -h 127.0.0.1 -p 5432 -U alexb_app -W -d alexb_blog -c "SELECT current_database(), current_user;"
& "$pgTools\psql.exe" -X -h 127.0.0.1 -p 5432 -U alexb_app -W -d alexb_blog -c "SELECT count(*) FROM pg_tables WHERE schemaname='public';"
```

B、C 两种 PostgreSQL 方案均使用如下 `blog.env`。密码和值按目标机器替换。MongoDB 可选，仅已有 MongoDB 访问统计时需要额外迁移和验证其数据。

```ini
POSTGRES_HOST=127.0.0.1
POSTGRES_PORT=5432
POSTGRES_DB=alexb_blog
POSTGRES_USER=alexb_app
POSTGRES_PASSWORD=替换为应用角色密码
BLOG_TIME_ZONE=Asia/Shanghai
MONGO_ENABLED=0
DJANGO_TUNNEL_URL=
```

## 5. 初始化、启动检查与正式运行

在启动服务的 PowerShell 中设置配置、数据和 Node.js 路径。

```powershell
Set-Location C:\AlexBBlog\app
$env:BLOG_CONFIG = 'C:\AlexBBlog\config\blog.env'
$env:BLOG_DATA = 'C:\AlexBBlog\data'
$env:BLOG_NODE = (Get-Command node.exe -ErrorAction Stop).Source
& $env:BLOG_NODE --version
```

**仅对新建的空库执行一次** `init_db`。如果数据库中已有表或账号，先确认数据库来源。应用会拒绝初始化非空库。请勿删除已有表来绕过检查。

新库管理员密码由 `bootstrap_admin` 在终端内提示输入两次。使用自己的用户名，密码与数据库口令分开设置。若环境中已设置 `BLOG_ADMIN_PASSWORD`，该变量会代替交互式输入。重新对已有超级管理员执行此命令会修改其密码。请勿在聊天或脚本中写入真实密码。

```powershell
java.exe --enable-native-access=ALL-UNNAMED -jar .\target\alexb-blog.jar --blog.command=init_db
if ($LASTEXITCODE -ne 0) { throw '初始化失败' }
$env:BLOG_ADMIN_USERNAME = Read-Host '请输入新站后台用户名'
if ([string]::IsNullOrWhiteSpace($env:BLOG_ADMIN_USERNAME)) { throw '请输入非空用户名' }
if ($env:BLOG_ADMIN_PASSWORD) { throw '请先核对并清除当前终端中已有的 BLOG_ADMIN_PASSWORD' }
java.exe --enable-native-access=ALL-UNNAMED -jar .\target\alexb-blog.jar --blog.command=bootstrap_admin
if ($LASTEXITCODE -ne 0) { throw '管理员创建失败' }
```

为保持空站，**跳过** `import_knowledge`。知识库、文章、笔记、馆藏及网盘应为空。首页的默认布局、背景和快捷站点属于程序内置资源。

**旧库升级**会补齐缺少的馆藏字段并移除旧站内媒体表和关联数据，不删除文章、项目、网盘记录或磁盘文件。先备份数据库、媒体与网盘，对副本执行 `java.exe -jar .\target\alexb-blog.jar --blog.command=upgrade_db`，核对范围见 [Java 部署说明](java-deployment.md#初始化和升级)。

**启动检查**会读取数据库并验证 Vue 渲染。程序包的启动脚本每次都会设置配置和数据目录，重新打开 PowerShell 后也可使用。端口监听结果以正式启动后为准。

```powershell
Set-Location C:\AlexBBlog
.\start.cmd --check
if ($LASTEXITCODE -ne 0) { throw '启动检查失败' }
.\start.cmd --local
```

打开 [本机首页](http://127.0.0.1:8198/) 和 [写作后台](http://127.0.0.1:8198/admin/)。按 `Ctrl+C` 停止。仅本机使用时继续运行 `.\start.cmd --local`。要恢复原站的多入口模式，先关闭本机试运行进程，再运行 `.\start.cmd`。在同一机器并行试运行时，请使用独立数据副本，从部署根目录执行以下命令并按实际目录调整路径。

```powershell
java.exe --enable-native-access=ALL-UNNAMED -jar .\app\target\alexb-blog.jar --server.address=127.0.0.1 --server.port=18248 --blog.multiple-listeners=false --blog.config=C:/AlexBBlog/config/blog.env --blog.data=C:/AlexBBlog/test-data
```

## 6. 局域网、FRP 与开机运行

**手机局域网。** 从启动日志获取服务器 IPv4，手机连同一 Wi-Fi 后打开 `http://实际局域网IPv4:8198/`。有多张网卡导致地址选错时，在 `blog.env` 配置 `ALEXB_LAN_IPV4=192.168.1.20/24`，替换成正确网卡地址和前缀。若防火墙阻止手机访问，在可信的网络配置为 `Private` 的前提下，用管理员 PowerShell 添加以下规则。

```powershell
$blogJava = (Get-Command java.exe -ErrorAction Stop).Source
$lanRule = @{
  DisplayName = 'AlexB Blog LAN 8198'
  Direction = 'Inbound'
  Action = 'Allow'
  Protocol = 'TCP'
  LocalPort = 8198
  Profile = 'Private'
  RemoteAddress = 'LocalSubnet'
  Program = $blogJava
}
New-NetFirewallRule @lanRule
```

[Microsoft 防火墙命令说明](https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule?view=win10-ps)。

**网站公网地址和网盘分享**

1. 保持博客在本机运行，使用部署根目录的 `start.cmd` 启动多入口模式。用 `http://localhost:8198/admin/` 或 `http://127.0.0.1:8198/admin/` 登录。已有局域网入口继续可用。
2. 若使用 FRP，将公网域名或端口转发至 **127.0.0.1:8197**。该入口可浏览公开内容、注册账号、登录、同步个人导航并访问写作后台。请为公网入口配置 HTTPS，并让公网地址或 DJANGO_TUNNEL_URL 与浏览器使用的协议、主机和端口一致。后台操作仍须工作人员权限。不要把数据库端口转发到公网。
3. 打开「站点设置 → 网站公网地址」或「网盘 → 网站公网地址」，填写可用的根地址，例如 `https://blog.example.com` 或 `http://203.0.113.10:52860`。示例地址须换成自己的。不要附加 `/admin/`、文件路径或参数。只有具有站点修改权限的账号能保存。保存不会启动 FRP、改变监听地址或验证公网是否可达。
4. 保存后，刷新页面即可使用新地址生成网盘外链、文章链接、订阅内容、分享卡片及站点地图。清空并保存可恢复默认选择，依次取多入口模式的 `DJANGO_TUNNEL_URL`、`BLOG_SITE_URL`、`SITE_URL` 或当前访问地址。若显示的是本机或内网地址，外网收件人无法直接使用。
5. 在网盘勾选文件，执行「生成或更新分享外链（7 天有效）」，点击「复制外链」。换域名时，有效分享只需刷新列表重新复制，不会延长到期时间。重新生成会使旧令牌失效。「撤销分享外链」立即停止该文件的分享。私有下载仍要求后台权限。

设置保存在站点数据库的 `blog_public_address` 单行表中，随数据库备份。回退旧程序时保留该表即可，旧版不读取它。公网首页也打不开时，先核对转发是否在线及目标端口。首页可访问而分享返回 404 时，检查链接有效期、是否已撤销、文件是否仍在网盘目录中。

**开机自动启动。** 手动运行和验收通过后，在 Windows「任务计划程序」创建任务。触发器选「启动时」，延迟约 30–60 秒，给 PostgreSQL 服务启动时间。使用能读配置、能写数据目录的部署账号，选择「无论用户是否登录都运行」。在「操作」里填写 Java 可执行文件的绝对路径，起始于 `C:\AlexBBlog\app`，参数如下。Node 路径按实际替换。

```text
--enable-native-access=ALL-UNNAMED -jar target\alexb-blog.jar --blog.multiple-listeners=true --blog.config=C:/AlexBBlog/config/blog.env --blog.data=C:/AlexBBlog/data "--BLOG_NODE=C:/Program Files/nodejs/node.exe"
```

关闭固定运行时限，开启失败重试。「如果任务已在运行」选择「不启动新实例」。先手动运行任务，确认首页可打开，再重启机器验证无人登录时的启动行为。

## 7. 上线验收、备份和排错

### 上线验收

- 新站先确认启动检查显示 PostgreSQL 和 0 篇文章，打开首页、图书馆、知识库和文章列表。空列表应有正常的空状态。旧站迁移时另外核对历史文章、图片和网盘文件。
- 登录后台，用临时草稿验收 Markdown 预览、保存及编辑；用测试文件验收分享和撤销。验收后清理临时内容。
- 手机同一 Wi-Fi 验证局域网入口。配置 FRP 后，用手机数据网络分别检查匿名阅读与热榜、读者登录与导航同步、工作人员后台登录。确认普通注册账号无法进入工作台。
- 重启后再登录，确认上传文件和站点设置持久化。

```powershell
curl.exe -sS -o NUL -w "%{http_code}" http://127.0.0.1:8198/
curl.exe -sS -o NUL -w "%{http_code}" http://127.0.0.1:8198/admin/login/
```

### 备份与更新

SQLite 停站后备份整个数据目录。PostgreSQL 用 `pg_dump` 备份数据库，同时备份 `media`、`drive` 和运行配置。使用 MongoDB 统计的站点另外备份统计库。保留与数据备份对应的 JAR，更新前先在副本验收。需要回滚时停止新版，恢复原 JAR 和升级前的数据备份。

### 常见问题

| 现象 | 检查 |
| --- | --- |
| Java 或 Node 版本不对 | 新开窗口，检查 `where.exe java`、`where.exe node` 和 `JAVA_HOME` |
| 找不到 `vue/render.cjs` 或前端资源 | 先运行前端构建，再打包 Maven JAR，重新复制完整的 `target/alexb-blog.jar` |
| Vue 渲染进程无法启动 | 核对 `BLOG_NODE` 指向现有可执行文件，检查运行账户的临时目录权限 |
| 找不到数据库，或显示 SQLite 而预期 PostgreSQL | 检查 `BLOG_CONFIG`、`BLOG_DATA`，以及非空 `POSTGRES_HOST` 是否生效 |
| PostgreSQL 认证失败 | 用 `psql.exe` 测试同一个主机、端口、库和角色。检查环境变量覆盖和应用账号密码 |
| 端口已占用 | 用 `Get-NetTCPConnection` 查找 PID，再用 `Get-Process -Id 实际PID` 识别旧服务 |
| 本机能打开，手机打不开 | 核对同一 Wi-Fi、服务器 IPv4、防火墙网络类型以及路由器的客户端隔离设置 |
| 后台登录提交返回 403 | 检查 Cookie 是否启用。公网使用的协议、域名和端口需与站点配置一致 |

### 验收范围

本次在 Windows 11 x64 使用 JDK 21.0.13.1、Node.js 22.24.0、npm 10.9.9、Maven 3.9.11 独立构建，12 项自动化测试通过。目标机器仍需实测本地运行、数据库服务权限、端口占用、后台登录和重启。局域网、FRP、防火墙、MongoDB 和计划任务按需单独验证。

更多数据库和功能验证记录见 [迁移验收记录](migration-verification.md)。
