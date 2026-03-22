@echo off
title ZeroForce Server
color 0A

echo.
echo  Starting ZeroForce Server...
echo.

start /B cmd /c "node start.js"
timeout /t 5 /nobreak >nul

echo  Creating public URL...
echo.

lt --port 3000 --subdomain zeroforce

pause