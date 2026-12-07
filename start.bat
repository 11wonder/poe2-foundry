@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ==========================================
echo   P2F - PoE2 Foundry Starting...
echo ==========================================

where python >nul 2>nul
if %errorlevel% neq 0 (
  echo [Error] Python 3.9+ not found. Please install from https://www.python.org/downloads/
  pause
  exit /b 1
)

python -u web_ui.py
pause
