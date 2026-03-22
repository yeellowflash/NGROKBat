@echo off
title ZeroForce Server
color 0A

echo.
echo  ========================================
echo   ⚡ ZeroForce Server Launcher
echo  ========================================
echo.
echo  Finding your IP address...
echo.

REM Get local IP
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do (
    set "LOCAL_IP=%%a"
    goto :found_local
)
:found_local
set LOCAL_IP=%LOCAL_IP: =%

echo  ----------------------------------------
echo   Your LOCAL IP:  %LOCAL_IP%:3000
echo  ----------------------------------------
echo.
echo  Getting your PUBLIC IP...

REM Get public IP
for /f "delims=" %%i in ('powershell -command "(Invoke-WebRequest -Uri 'https://api.ipify.org' -UseBasicParsing).Content"') do set PUBLIC_IP=%%i

echo.
echo  ========================================
echo.
echo   GIVE THIS TO USERS:
echo.
echo   Same WiFi:  http://%LOCAL_IP%:3000
echo   Internet:   http://%PUBLIC_IP%:3000
echo.
echo  ========================================
echo.
echo  NOTE: For internet access, open port 3000
echo  in your router settings!
echo.
echo  Starting server...
echo  (Keep this window open!)
echo  (Close this window to stop server)
echo.
echo  ========================================
echo.

node start.js

pause