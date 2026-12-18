@echo off
setlocal
rem 项目根目录的 Windows 入口，用 UTF-8 调用 Java 启动脚本并转发参数。
chcp 65001 >nul
call "%~dp0启动-Java.bat" %*
exit /b %ERRORLEVEL%

