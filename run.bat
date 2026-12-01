@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Сначала запустите build.bat - он подготовит окружение.
  pause & exit /b 1
)
".venv\Scripts\python.exe" app.py %*
