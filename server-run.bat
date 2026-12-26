@echo off
title Van Phong AI 3D v2.0.38 Phase 7 - server (thu nho o nen)
cd /d "%~dp0"
echo Van Phong AI 3D v2.0.38 dang chay o http://localhost:4877
echo Cua so nay thu nho o nen, khong can mo len.
echo Muon tat app: bam nut Tat app trong giao dien.
echo Nhat ky loi: nhat-ky-app.txt trong thu muc app.
echo.
set OPEN_BROWSER=0
set /a RESTARTS=0
:run_server
node server.js >> nhat-ky-app.txt 2>&1
set EXITCODE=%ERRORLEVEL%
if "%EXITCODE%"=="42" goto stopped_intentionally
if "%EXITCODE%"=="0" goto stopped_intentionally
set /a RESTARTS+=1
echo [%date% %time%] Server dung bat thuong ma %EXITCODE%, tu khoi dong lai lan %RESTARTS%...>> nhat-ky-app.txt
if %RESTARTS% GEQ 20 goto give_up
timeout /t 2 /nobreak >nul
goto run_server
:give_up
echo Server dung lien tuc 20 lan. Mo nhat-ky-app.txt, chup 30 dong cuoi gui Muse.
echo Server dung lien tuc 20 lan.>> nhat-ky-app.txt
pause
exit /b 1
:stopped_intentionally
echo Server da dung. Mo lai bang Mo-Van-Phong-AI-3D.bat.
exit /b 0
