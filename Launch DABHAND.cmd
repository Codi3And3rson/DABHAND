@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
cd /d "%~dp0"
node "%~dp0scripts\launch.mjs"
if errorlevel 1 pause
