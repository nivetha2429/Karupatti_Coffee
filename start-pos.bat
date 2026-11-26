@echo off
cd /d "%~dp0"
start "Karupatti API (backend)" cmd /k "cd /d "%~dp0Backend" && npm run dev"
start "Karupatti POS (frontend)" cmd /k "cd /d "%~dp0Frontend" && npm run dev"
timeout /t 15 /nobreak >nul
start http://localhost:3000
