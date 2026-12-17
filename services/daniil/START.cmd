@echo off
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (
  py -3.12 -m venv .venv
  if errorlevel 1 goto error
  .venv\Scripts\python.exe -m pip install -r requirements.txt
  if errorlevel 1 goto error
)
if not exist .env (
  .venv\Scripts\python.exe setup_project.py
  if errorlevel 1 goto error
)
start "Tech local mail" /min .venv\Scripts\python.exe mail_server.py
start "Tech notifications" /min .venv\Scripts\python.exe worker.py
start "Tech web" /min .venv\Scripts\python.exe app.py
findstr /r "^TELEGRAM_TOKEN=." .env >nul
if not errorlevel 1 start "Tech Telegram" /min .venv\Scripts\python.exe bot.py
start "" http://127.0.0.1:8093
exit /b
:error
echo Setup failed. Read README.txt. Python 3.12 and PostgreSQL are required.
pause
