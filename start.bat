@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\windows\quickstart.ps1" -Action Start
if errorlevel 1 (
  echo.
  echo Start failed. Run setup.bat first or read the message above.
  pause
  exit /b 1
)
endlocal
