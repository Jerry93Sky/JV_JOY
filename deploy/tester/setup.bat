@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Action Setup -OpenBrowser
set "JV_EXIT=%ERRORLEVEL%"
pause
exit /b %JV_EXIT%
