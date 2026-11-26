@echo off
setlocal
title Karupatti POS - push to GitHub
REM Pushes this whole folder to https://github.com/nivetha2429/Karupatti_Coffee (main).
REM Never pushes .env / .env.local / node_modules / .next / backups.
REM The current GitHub main is first saved as branch "backup-before-update-2026-11-26".

set "REPO=https://github.com/nivetha2429/Karupatti_Coffee.git"
set "SRC=%~dp0"
set "SRC=%SRC:~0,-1%"
set "W=%TEMP%\kc_push"

where git >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Git is not installed. Install it from https://git-scm.com/download/win and run this again.
  pause & exit /b 1
)

echo.
echo [1/5] Downloading the GitHub copy...
if exist "%W%" rmdir /s /q "%W%"
git clone "%REPO%" "%W%"
if errorlevel 1 ( echo  Clone failed. & pause & exit /b 1 )

echo.
echo [2/5] Saving the old GitHub version as a backup branch...
git -C "%W%" push origin main:refs/heads/backup-before-update-2026-11-26
if errorlevel 1 ( echo  Could not push - log in as nivetha2429 when the GitHub window opens. & pause & exit /b 1 )

echo.
echo [3/5] Copying this folder over it...
for /d %%D in ("%W%\*") do if /i not "%%~nxD"==".git" rmdir /s /q "%%D"
del /q /a "%W%\*.*" >nul 2>nul
robocopy "%SRC%" "%W%" /E /XD node_modules .next backups .git .claude /XF .env .env.local *.log /NFL /NDL /NJH /NJS /NP
if errorlevel 8 ( echo  Copy failed. & pause & exit /b 1 )

echo.
echo [4/5] Checking nothing secret is included...
git -C "%W%" add -A
git -C "%W%" diff --cached --name-only | findstr /i /r "\.env$ \.env\.local$ serviceAccountKey" >nul
if not errorlevel 1 ( echo  STOPPED: a .env / key file was about to be pushed. Nothing was pushed. & pause & exit /b 1 )

git -C "%W%" config user.name >nul 2>nul || git -C "%W%" config user.name "nivetha2429"
git -C "%W%" config user.email >nul 2>nul || git -C "%W%" config user.email "nivetha2429@users.noreply.github.com"
git -C "%W%" commit -q -m "POS update: all data in MongoDB, auto product photos, Excel sync, category subs, held bills, backups" -m "Removes ImageKit/Firebase and committed node_modules. Old version kept on branch backup-before-update-2026-11-26." -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -m "Claude-Session: https://claude.ai/code/session_01GhoQBEhiFN2hjHiUhoUEqi"
if errorlevel 1 ( echo  Nothing new to push. & pause & exit /b 0 )

echo.
echo [5/5] Pushing to GitHub main...
git -C "%W%" push origin main
if errorlevel 1 ( echo  Push failed. & pause & exit /b 1 )

echo.
echo  DONE - https://github.com/nivetha2429/Karupatti_Coffee
pause
