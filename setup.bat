@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\windows\quickstart.ps1" -Action Setup
if errorlevel 1 (
  echo.
  echo Setup failed. Read the message above, fix the reported requirement, then run setup.bat again.
  pause
  exit /b 1
)
echo.
echo Setup finished. Save the admin password shown above before closing this window.
pause
endlocal
