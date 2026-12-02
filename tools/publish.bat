@echo off
setlocal
cd /d "%~dp0.."
call npm ci || exit /b 1
cargo tauri build --bundles nsis
exit /b %errorlevel%
