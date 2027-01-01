@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"
if "%~1"=="" if exist "%~dp0AlexNote.exe" (
  start "" "%~dp0AlexNote.exe"
  exit /b 0
)

set "NODE_EXE="
for /f "delims=" %%I in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%I"
if not defined NODE_EXE (
  if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
  if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
  if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
)
if not defined NODE_EXE (
  echo [UpNote] Node.js 22.12+ not found. Download: https://nodejs.org/
  if not "%~1"=="--background" if not "%~1"=="--no-window" pause
  exit /b 1
)

"%NODE_EXE%" -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)" >nul 2>nul
if errorlevel 1 (
  echo [UpNote] Node.js 22.12+ is required. Download: https://nodejs.org/
  if not "%~1"=="--background" if not "%~1"=="--no-window" pause
  exit /b 1
)

set "SQLFLAG="
"%NODE_EXE%" -e "require('node:sqlite')" >nul 2>nul
if errorlevel 1 set "SQLFLAG=--experimental-sqlite"

set "BG=0"
if /i "%~1"=="--background" set "BG=1"
if /i "%~1"=="--no-window" set "BG=1"
if /i "%~2"=="--background" set "BG=1"
if /i "%~2"=="--no-window" set "BG=1"
if /i "%~1"=="--browser" set "BROWSER_FLAG=--browser"

set "UPNOTE_CTL_NODE=%NODE_EXE%"
set "UPNOTE_CTL_CWD=%CD%"
set "UPNOTE_CTL_ARGS=src\server.js --quiet"
if defined SQLFLAG set "UPNOTE_CTL_ARGS=%SQLFLAG% src\server.js --quiet"

"%NODE_EXE%" scripts\service-ctl.mjs is-running >nul 2>nul
if errorlevel 1 (
  echo Starting UpNote Local Notebook service...
  powershell.exe -NoProfile -NonInteractive -Command "Start-Process -FilePath $env:UPNOTE_CTL_NODE -ArgumentList $env:UPNOTE_CTL_ARGS -WorkingDirectory $env:UPNOTE_CTL_CWD -WindowStyle Hidden"
  "%NODE_EXE%" scripts\service-ctl.mjs wait-ready
  if errorlevel 1 (
    echo [UpNote] Startup timed out. Check data\logs\server.log
    if "%BG%"=="0" pause
    exit /b 1
  )
) else (
  echo UpNote Local Notebook is already running.
)

if "%BG%"=="1" exit /b 0
"%NODE_EXE%" scripts\service-ctl.mjs open %BROWSER_FLAG%
exit /b 0
