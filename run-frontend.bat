@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\windows\quickstart.ps1" -Action Frontend
if errorlevel 1 pause
