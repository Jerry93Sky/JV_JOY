@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\windows\quickstart.ps1" -Action Stop
if errorlevel 1 (
  echo.
  echo Stop failed. Read the message above.
  pause
  exit /b 1
)
endlocal
