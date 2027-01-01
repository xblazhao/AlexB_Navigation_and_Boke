@echo off
setlocal
cd /d "%~dp0"
pwsh.exe -NoProfile -File "desktop\publish-interactive.ps1"
if errorlevel 1 echo Release failed. No deployment was started.
pause
