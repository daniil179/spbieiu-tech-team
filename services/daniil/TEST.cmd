@echo off
cd /d "%~dp0"
setlocal
set RATE_WRITE_LIMIT=500
set RATE_LOGIN_LIMIT=100
if not exist .venv\Scripts\python.exe (
  echo Run START.cmd setup first.
  pause
  exit /b 1
)
.venv\Scripts\python.exe -m pytest tests -v --junitxml=docs/tests.xml
pause
endlocal
