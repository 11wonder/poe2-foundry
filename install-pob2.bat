@echo off
chcp 65001 >nul
cd /d "%~dp0"
where python >nul 2>nul || (
  echo Python 3.9+ x64 is required. https://www.python.org/downloads/
  pause
  exit /b 1
)
python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>nul
if %errorlevel% neq 0 (
  echo Python 3.9 or newer is required. Please upgrade Python from https://www.python.org/downloads/
  pause
  exit /b 1
)
if "%~1"=="" (
  if exist "cache\pob2-v0.26.0\manifest.xml" (
    python -B -X utf8 tools\install_pob2.py --check
    goto done
  )
  echo This optional setup uses configured verified mirrors first, then the official GitHub source.
  echo It installs locally in cache\pob2-v0.26.0 and does not replace an existing installation.
  choice /M "Continue"
  if errorlevel 2 exit /b 1
)
python -B -X utf8 tools\install_pob2.py %*
:done
set "INSTALL_EXIT=%ERRORLEVEL%"
pause
exit /b %INSTALL_EXIT%
