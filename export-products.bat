@echo off
cd /d "%~dp0Backend"
echo Exporting all products from the live database to Excel...
node scripts\export-excel.js
if errorlevel 1 (
  echo Export failed - send the error above to Claude.
) else (
  echo.
  echo Done: Karupatti_Products_LIVE.xlsx is in the Karupatti_Coffee-main folder. Tell Claude.
)
pause
