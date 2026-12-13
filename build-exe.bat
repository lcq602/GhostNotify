@echo off
setlocal
cd /d "%~dp0"
where.exe cargo.exe >nul 2>nul
if errorlevel 1 call :local_toolchain
where.exe cargo.exe >nul 2>nul
if errorlevel 1 (
  echo Rust is required. See README.md for Windows build instructions.
  exit /b 1
)
if not exist node_modules\.bin\tauri.cmd (
  call npm ci
  if errorlevel 1 exit /b 1
)
echo Please close GhostDisplay if the executable is locked.
call npm run build:portable
if errorlevel 1 exit /b 1
echo Portable files are in %~dp0release
exit /b 0

:local_toolchain
set "TOOLS=%~dp0src-tauri\target\tools"
set "RUSTUP_HOME=%TOOLS%\toolchain"
set "CARGO_HOME=%TOOLS%\cargo"
set "RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-gnu"
set "PATH=%TOOLS%\mingw64\bin;%RUSTUP_HOME%\toolchains\%RUSTUP_TOOLCHAIN%\bin;%PATH%"
exit /b 0
