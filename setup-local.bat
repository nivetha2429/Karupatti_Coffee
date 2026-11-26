@echo off
setlocal
title Karupatti Coffee POS - Setup
cd /d "%~dp0"
echo ==============================================
echo   Karupatti Coffee POS - local setup and start
echo ==============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and run this again.
  start https://nodejs.org
  pause
  exit /b 1
)
node -e "process.exit(+process.versions.node.split('.')[0] < 18 ? 1 : 0)"
if errorlevel 1 (
  echo Node.js 18 or newer is needed. Update from https://nodejs.org and run this again.
  pause
  exit /b 1
)

echo [1/6] Installing backend packages...
cd /d "%~dp0Backend"
call npm install --no-audit --no-fund
if errorlevel 1 goto failed

echo.
echo [2/6] Preparing Backend\.env ...
node scripts\prepare-env.js --local
if errorlevel 2 (
  echo.
  echo  Notepad will open Backend\.env
  echo  Paste your MongoDB Atlas link after MONGODB_URI=  then SAVE and CLOSE Notepad.
  echo.
  notepad .env
  node scripts\prepare-env.js --local
  if errorlevel 2 (
    echo MONGODB_URI is still empty. Fill it in Backend\.env and run setup-local.bat again.
    pause
    exit /b 1
  )
)
if errorlevel 1 goto failed

echo.
echo [3/6] Checking MongoDB login and taking a full BACKUP first...
node scripts\find-db.js
if errorlevel 1 goto failed
node scripts\backup-db.js
if errorlevel 1 (
  echo Backup failed - nothing was changed. Stopping here to keep your data safe.
  goto failed
)
node scripts\create-admin.js
if errorlevel 1 goto failed

echo.
echo [4/6] Installing frontend packages...
cd /d "%~dp0Frontend"
if not exist .env.local (
  > .env.local echo NEXT_PUBLIC_API_BASE=http://localhost:5001
  echo Created Frontend\.env.local
)
call npm install --no-audit --no-fund
if errorlevel 1 goto failed

echo.
echo [5/6] Starting the POS (two new windows - keep them open)...
start "Karupatti API (backend)" cmd /k "cd /d "%~dp0Backend" && npm run dev"
start "Karupatti POS (frontend)" cmd /k "cd /d "%~dp0Frontend" && npm run dev"

echo.
echo [6/6] Loading products from Karupatti_Products.xlsx (only into an empty database)...
cd /d "%~dp0Backend"
if exist "%~dp0Karupatti_Products.xlsx" (
  node scripts\sync-excel.js "%~dp0Karupatti_Products.xlsx" --only-if-empty
)

echo.
echo Waiting 2 minutes for photos to move into MongoDB, then checking storage...
timeout /t 120 /nobreak >nul
call npm run check-storage

start http://localhost:3000
echo.
echo ==============================================
echo  Done. POS: http://localhost:3000
echo  Next time just run start-pos.bat
echo ==============================================
pause
exit /b 0

:failed
echo.
echo Something failed above. Copy the red error text and send it to Claude.
pause
exit /b 1
