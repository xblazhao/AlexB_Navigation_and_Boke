@echo off
setlocal
chcp 65001 >nul
rem 启动或检查解压后的 Windows 发布包，从当前发布目录定位配置、可写数据和应用。
cd /d "%~dp0"
if errorlevel 1 exit /b 1
set "BLOG_CONFIG=%~dp0config\blog.env"
set "BLOG_DATA=%~dp0data"
if not exist "%BLOG_CONFIG%" (
  echo [!] 缺少 config\blog.env，请按 docs\windows10-deployment.md 检查部署目录。
  exit /b 1
)
if not exist "app\target\alexb-blog.jar" (
  echo [!] 缺少 app\target\alexb-blog.jar，请先完整解压程序包。
  exit /b 1
)
where.exe java.exe >nul 2>&1
if errorlevel 1 (
  echo [!] 请安装 JDK 21 并将其 bin 目录加入 Path。
  exit /b 1
)
if not defined BLOG_NODE set "BLOG_NODE=node.exe"
"%BLOG_NODE%" -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)"
if errorlevel 1 (
  echo [!] 请安装 Node.js 22.12 或更高版本，或设置 BLOG_NODE 为 node.exe 的完整路径。
  exit /b 1
)
rem 使用原启动脚本支持的桌面模式。只有显式选择 --local 时才仅监听本机。
if /i "%~1"=="--local" (
  java.exe --enable-native-access=ALL-UNNAMED -jar "app\target\alexb-blog.jar" --server.address=127.0.0.1 --blog.multiple-listeners=false
  exit /b
)
if not "%~1"=="" if /i not "%~1"=="--check" (
  echo Usage: start.cmd [--check ^| --local]
  exit /b 1
)
call "%~dp0app\启动.bat" %1
exit /b %ERRORLEVEL%
