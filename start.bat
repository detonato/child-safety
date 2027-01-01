@echo off
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title child-safety

echo ============================================
echo    نظام حماية الطفل - تشغيل السيرفر
echo ============================================
echo.

rem ---------- 1) كلمة السر من ملف .env ----------
if not exist ".env" (
  echo [خطأ] مفيش ملف .env في نفس مجلد start.bat.
  echo.
  echo اعمل ملف جديد اسمه بالظبط:  .env
  echo وحط جواه سطر واحد بس بالشكل ده:
  echo.
  echo     DASH_PASSWORD=اكتب-هنا-كلمة-سر-قوية
  echo.
  echo وبعدها شغل start.bat تاني.
  echo.
  pause
  exit /b 1
)

set "DASH_PASSWORD="
for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do (
  if /i "%%A"=="DASH_PASSWORD" set "DASH_PASSWORD=%%B"
)
if not defined DASH_PASSWORD (
  echo [خطأ] ملف .env موجود بس مفيش جواه سطر DASH_PASSWORD=...
  echo افتح .env وحط سطر زي ده:
  echo.
  echo     DASH_PASSWORD=اكتب-هنا-كلمة-سر-قوية
  echo.
  pause
  exit /b 1
)

rem ---------- 2) البورت والرابط ----------
if not defined PORT set "PORT=3000"
if not defined NGROK_DOMAIN set "NGROK_DOMAIN=olive-unaligned-crisping.ngrok-free.dev"

rem ---------- 3) هل البورت مشغول؟ ----------
set "BUSY_PID="
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":%PORT% .*LISTENING"') do set "BUSY_PID=%%P"
if defined BUSY_PID (
  echo [خطأ] البورت %PORT% مشغول بالفعل. رقم العملية: !BUSY_PID!
  echo.
  echo الحل الأول: اقفل البرنامج اللي شغال على البورت ده، أو نفذ:
  echo     taskkill /PID !BUSY_PID! /F
  echo.
  echo الحل التاني: افتح .env وزود سطر PORT=3001 وبعدها شغل start.bat تاني.
  echo.
  pause
  exit /b 1
)

rem ---------- 4) ngrok موجود؟ ----------
set "NGROK=ngrok"
where ngrok >nul 2>nul
if errorlevel 1 (
  if exist "%~dp0ngrok.exe" (
    set "NGROK=%~dp0ngrok.exe"
  ) else (
    echo [خطأ] مش لاقي ngrok.
    echo نزّله من https://ngrok.com/download وحطه في نفس المجلد باسم ngrok.exe،
    echo أو ثبته وخليه متاح في PATH.
    echo.
    pause
    exit /b 1
  )
)

rem ---------- 5) تشغيل السيرفر ثم النفق ----------
echo [1/2] تشغيل السيرفر على البورت %PORT% ...
start "" /b cmd /c "node index.js"
timeout /t 3 /nobreak >nul

echo [2/2] تشغيل نفق ngrok على الدومين الثابت ...
echo.
echo     الرابط: https://%NGROK_DOMAIN%
echo     سيب النافذة دي مفتوحة. لما تقفلها السيرفر والنفق بيقفوا.
echo.
"%NGROK%" http --url=%NGROK_DOMAIN% %PORT%

echo.
echo اتقفل النفق. بوقف السيرفر...
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":%PORT% .*LISTENING"') do taskkill /F /PID %%P >nul 2>nul
echo تم.
pause
