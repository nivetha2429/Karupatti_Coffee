@echo off
cd /d "%~dp0Backend"
echo Checking where the POS data is stored...
call npm run check-storage
pause
