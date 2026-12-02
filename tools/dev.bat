@echo off
setlocal
cd /d "%~dp0.."
if not exist node_modules\.bin\vite.cmd (
  call npm ci || exit /b 1
)
if /i "%~1"=="browser" (
  call npm run dev
  exit /b
)
cargo tauri dev
exit /b %errorlevel%
