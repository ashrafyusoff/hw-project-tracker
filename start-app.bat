@echo off
cd /d "%~dp0"
netstat -ano | findstr ":3001 " | findstr "LISTENING" >nul
if errorlevel 1 (
  start "" /min cmd /c "node server.mjs"
  timeout /t 2 /nobreak >nul
)
start "" "http://localhost:3001"
