@echo off
title ZeroForce - Stop Server
color 0C

echo.
echo  Stopping ZeroForce server...
echo.

taskkill /f /im node.exe 2>nul

echo.
echo  ✅ Server stopped!
echo.
pause