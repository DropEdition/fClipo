@echo off
chcp 65001 >nul
title fClipo - установщик
cd /d "%~dp0"
if not exist "dist\fClipo\fClipo.exe" (
  echo Сначала соберите программу: build.bat
  pause & exit /b 1
)
set "ISCC="
for %%P in ("%ProgramFiles(x86)%\Inno Setup 7\ISCC.exe" "%ProgramFiles%\Inno Setup 7\ISCC.exe" "%LocalAppData%\Programs\Inno Setup 7\ISCC.exe" "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" "%ProgramFiles%\Inno Setup 6\ISCC.exe" "%LocalAppData%\Programs\Inno Setup 6\ISCC.exe") do (
  if exist %%P set "ISCC=%%~P"
)
if not defined ISCC for /f "delims=" %%I in ('where ISCC.exe 2^>nul') do set "ISCC=%%I"
if not defined ISCC (
  echo [!] Inno Setup не найден. Установите: https://jrsoftware.org/isdl.php
  pause & exit /b 1
)
echo Собираю установщик: %ISCC%
"%ISCC%" installer.iss || (echo [!] Ошибка Inno Setup & pause & exit /b 1)
echo.
echo  Готово: dist\fClipo_Setup_1.0.0.exe
start "" explorer "dist"
pause
