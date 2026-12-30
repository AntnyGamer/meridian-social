@echo off
setlocal
cd /d "%~dp0"

set "NODE_ENV=development"
set "HOST=127.0.0.1"
set "PORT=4100"
set "DISABLE_AUTH=true"
set "COOKIE_SECURE=false"
set "DATA_DIR=%~dp0data"
set "APP_URL=http://127.0.0.1:4100"

if not exist "node_modules" (
  echo Installing dependencies...
  call npm.cmd install
  if errorlevel 1 exit /b 1
)

if not exist "dist\web\index.html" (
  echo Building TMC Social...
  call npm.cmd run build
  if errorlevel 1 exit /b 1
)

if not exist "dist\server\index.js" (
  echo Building TMC Social server...
  call npm.cmd run build:server
  if errorlevel 1 exit /b 1
)

node -e "fetch('http://127.0.0.1:4100/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >nul 2>&1
if errorlevel 1 (
  start "TMC Social Server" /min cmd /c "node dist\server\index.js"
  node -e "(async()=>{for(let i=0;i<20;i++){try{const r=await fetch('http://127.0.0.1:4100/api/health');if(r.ok)process.exit(0);}catch{}await new Promise(s=>setTimeout(s,400));}process.exit(1);})()"
)

set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
set "EDGE64=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"

if exist "%EDGE%" (
  start "" "%EDGE%" --app=%APP_URL%
) else if exist "%EDGE64%" (
  start "" "%EDGE64%" --app=%APP_URL%
) else if exist "%CHROME%" (
  start "" "%CHROME%" --app=%APP_URL%
) else (
  start "" "%APP_URL%"
)
