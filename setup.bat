@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "scripts\windows\quickstart.ps1" -Action Setup -OpenBrowser
set "JV_EXIT=%ERRORLEVEL%"
pause
exit /b %JV_EXIT%
