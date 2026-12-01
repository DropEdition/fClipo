@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
title fClipo - сборка
cd /d "%~dp0"

echo.
echo  ==========================================
echo     fClipo - сборка EXE и установщика
echo  ==========================================
echo.

rem ---------- 1. Python
set "PY="
for %%V in (3.12 3.11) do (
  if not defined PY (
    py -%%V -c "import sys" >nul 2>&1 && set "PY=py -%%V"
  )
)
if not defined PY (
  python -c "import sys; assert (3,10)<=sys.version_info[:2]<=(3,12)" >nul 2>&1 && set "PY=python"
)
if not defined PY (
  echo [!] Нужен Python 3.11 или 3.12: https://www.python.org/downloads/
  echo     При установке отметьте "Add python.exe to PATH".
  pause & exit /b 1
)
echo [1/6] Python: %PY%

rem ---------- 2. venv
if not exist ".venv\Scripts\python.exe" (
  echo [2/6] Создаю окружение .venv ...
  %PY% -m venv .venv || (echo [!] Не удалось создать venv & pause & exit /b 1)
) else (
  echo [2/6] Окружение .venv уже есть
)
set "VPY=.venv\Scripts\python.exe"

rem ---------- 3. packages
echo [3/6] Устанавливаю зависимости ...
"%VPY%" -m pip install --upgrade pip >nul
"%VPY%" -m pip install --prefer-binary -r requirements.txt pyinstaller || (echo [!] Ошибка установки пакетов & pause & exit /b 1)

set "WANTCUDA=0"
if /i "%~1"=="cuda" set "WANTCUDA=1"
where nvidia-smi >nul 2>&1 && set "WANTCUDA=1"
if "%WANTCUDA%"=="1" (
  echo       + NVIDIA найдена: ставлю CUDA для быстрого распознавания речи ^(~1 ГБ, один раз^) ...
  "%VPY%" -m pip install --prefer-binary nvidia-cublas-cu12 "nvidia-cudnn-cu12>=9,<10" || echo       [!] CUDA не поставилась - речь будет распознаваться на процессоре
)

rem ---------- 4. FFmpeg
if not exist "bin\ffmpeg.exe" (
  echo [4/6] Скачиваю FFmpeg ^(gyan.dev, release essentials^) ...
  powershell -NoProfile -ExecutionPolicy Bypass -File "tools\get_ffmpeg.ps1"
  if not exist "bin\ffmpeg.exe" (
    echo [!] Не удалось скачать FFmpeg. Положите ffmpeg.exe и ffprobe.exe в папку bin и запустите снова.
    pause & exit /b 1
  )
) else (
  echo [4/6] FFmpeg уже в папке bin
)

rem ---------- 5. PyInstaller
rem старая копия fClipo держит файлы в dist - закрываем её
tasklist /fi "imagename eq fClipo.exe" 2>nul | find /i "fClipo.exe" >nul && (
  echo       Закрываю запущенный fClipo ...
  taskkill /im fClipo.exe /f >nul 2>&1
  timeout /t 2 /nobreak >nul
)
echo [5/6] Собираю fClipo.exe ...
"%VPY%" -m PyInstaller fClipo.spec --noconfirm --clean || (echo [!] Ошибка PyInstaller & pause & exit /b 1)

rem ---------- 6. Installer
set "ISCC="
for %%P in ("%ProgramFiles(x86)%\Inno Setup 7\ISCC.exe" "%ProgramFiles%\Inno Setup 7\ISCC.exe" "%LocalAppData%\Programs\Inno Setup 7\ISCC.exe" "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" "%ProgramFiles%\Inno Setup 6\ISCC.exe" "%LocalAppData%\Programs\Inno Setup 6\ISCC.exe") do (
  if exist %%P set "ISCC=%%~P"
)
if not defined ISCC for /f "delims=" %%I in ('where ISCC.exe 2^>nul') do set "ISCC=%%I"
if defined ISCC (
  echo [6/6] Собираю установщик ...
  "%ISCC%" /Q installer.iss && (
    echo.
    echo  Готово!  Установщик: dist\fClipo_Setup_*.exe
  )
) else (
  echo [6/6] Inno Setup 6 не найден - пропускаю установщик.
  echo       Скачать: https://jrsoftware.org/isdl.php  ^(потом запустите build.bat ещё раз^)
)
echo.
echo  Программа без установки: dist\fClipo\fClipo.exe
echo.
start "" explorer "dist"
pause
