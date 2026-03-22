@echo off
title ZeroForce Server + ngrok
color 0A

echo.
echo  ========================================
echo   ⚡ ZeroForce Server + Public URL
echo  ========================================
echo.
echo  Step 1: Starting server...
echo.

start /B cmd /c "node start.js"

echo  Waiting for server to start...
timeout /t 5 /nobreak >nul

echo.
echo  Step 2: Creating public URL with ngrok...
echo.
echo  ========================================
echo.
echo   GIVE THIS URL TO USERS:
echo   (Check the ngrok window for the URL)
echo.
echo   It will look like:
echo   https://abc123.ngrok-free.app
echo.
echo  ========================================
echo.

ngrok http 3000

pause