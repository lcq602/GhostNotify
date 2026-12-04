@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo [1/3] Closing running datacard.exe if active...
taskkill /F /IM datacard.exe >nul 2>&1

echo [2/3] Running Vite + Tauri release build (--no-bundle)...
call npx tauri build --no-bundle
if errorlevel 1 (
  echo.
  echo [FAILED] Build failed with exit code %errorlevel%.
  pause
  exit /b %errorlevel%
)

echo.
echo [3/3] Build succeeded!
if defined CARGO_TARGET_DIR (
  echo Output: %CARGO_TARGET_DIR%\release\datacard.exe
) else (
  echo Output: %~dp0src-tauri\target\release\datacard.exe
)
pause
