@echo off
rem Start the local development JAR in desktop mode, or validate it with --check.
setlocal
cd /d "%~dp0"
if errorlevel 1 exit /b 1

where java.exe >nul 2>&1
if errorlevel 1 (
  echo [!] Install Java 25 for the default build, or Java 21+ for a Java 21 build.
  if /I not "%~1"=="--check" pause
  exit /b 1
)
if not defined BLOG_NODE if exist ".blog-node" (
  set /p BLOG_NODE=<".blog-node"
  call :checkNodePath
)
if not exist "target\alexb-blog.jar" (
  echo [!] Build first with: mvn clean verify
  if /I not "%~1"=="--check" pause
  exit /b 1
)
if /I "%~1"=="--check" (
  java --enable-native-access=ALL-UNNAMED -jar target\alexb-blog.jar --blog.command=check --blog.multiple-listeners=true
  exit /b
)
java --enable-native-access=ALL-UNNAMED -jar target\alexb-blog.jar --blog.multiple-listeners=true %*
set "ALEXB_EXIT=%ERRORLEVEL%"
if not "%ALEXB_EXIT%"=="0" pause
exit /b %ALEXB_EXIT%

:checkNodePath
rem A stale per-machine override should fall back to the Node.js executable on PATH.
if defined BLOG_NODE if not exist "%BLOG_NODE%" set "BLOG_NODE="
exit /b 0
