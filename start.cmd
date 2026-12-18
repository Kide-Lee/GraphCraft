@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules (
  echo Installing dependencies, please wait...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo npm install failed. Please check Node.js 20.19+ and your network.
    pause
    exit /b 1
  )
)
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:5173"
echo Starting Recipe Loom at http://127.0.0.1:5173 ...
call npm run dev
endlocal
