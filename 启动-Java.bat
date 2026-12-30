@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if errorlevel 1 exit /b 1
rem 本地 Node 路径可由运行环境覆盖。
if not defined BLOG_NODE if exist ".blog-node" set /p BLOG_NODE=<".blog-node"
if defined BLOG_NODE if not exist "%BLOG_NODE%" set "BLOG_NODE="
if not defined BLOG_NODE set "BLOG_NODE=node.exe"
if not exist "target\alexb-blog.jar" (
  echo 请先执行 Maven package。
  exit /b 1
)
if not exist "frontend\dist\index.html" (
  echo 请先执行 npm.cmd --prefix frontend run build。
  exit /b 1
)
"%BLOG_NODE%" frontend\server\desktop.js %*
exit /b %ERRORLEVEL%
