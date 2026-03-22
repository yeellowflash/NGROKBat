@echo off
title ZeroForce - Open Port
color 0E

echo.
echo  ========================================
echo   Opening Port 3000 in Windows Firewall
echo  ========================================
echo.

netsh advfirewall firewall add rule name="ZeroForce Server" dir=in action=allow protocol=TCP localport=3000

echo.
echo  ✅ Port 3000 opened!
echo.
echo  Now run start-server.bat to start server.
echo.
pause