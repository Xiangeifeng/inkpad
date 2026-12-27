@echo off
rem InkPad desktop launcher (pywebview native window, no browser needed)
cd /d "%~dp0"
where pythonw >nul 2>nul
if errorlevel 1 (
  echo Python not found. Install Python 3.10+ and add it to PATH.
  pause
  exit /b 1
)
start "" pythonw "%~dp0webview_app.py"
exit
