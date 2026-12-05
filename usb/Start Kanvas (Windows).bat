@echo off
rem Starts Kanvas from this folder (a USB drive works). Data is kept in the "data" folder next to this file.
setlocal
cd /d "%~dp0"
title Kanvas
set "DATA_DIR=%~dp0data"
set "NODE=%~dp0runtime\win-x64\node.exe"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" if exist "%~dp0runtime\win-arm64\node.exe" set "NODE=%~dp0runtime\win-arm64\node.exe"
if exist "%NODE%" goto run
where node >nul 2>nul
if errorlevel 1 (
  echo Kanvas needs Node.js, and there's no copy in the "runtime" folder.
  echo Rebuild the drive with scripts\build-usb.mjs, or install Node.js 20 or newer from https://nodejs.org
  pause
  exit /b 1
)
set "NODE=node"
:run
"%NODE%" "%~dp0app\server.js" --open %*
if errorlevel 1 pause
