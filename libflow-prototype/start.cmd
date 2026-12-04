@echo off
setlocal
title LibFlow
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
 echo Install Node.js 24.7 or newer: https://nodejs.org/
 pause
 exit /b 1
)
node -e "process.exit(typeof require('node:crypto').argon2 === 'function' ? 0 : 1)"
if errorlevel 1 (
 echo Node.js 24.7 or newer is required.
 pause
 exit /b 1
)
if not exist "node_modules\@electric-sql\pglite\package.json" (
 call npm.cmd ci --offline=false
 if errorlevel 1 (
  pause
  exit /b 1
 )
)
if not defined PORT set "PORT=3000"
powershell.exe -NoProfile -Command "try { $s = Invoke-RestMethod ('http://127.0.0.1:' + $env:PORT + '/api/health') -TimeoutSec 2; if ($s.version -eq '1.0.0') { exit 0 } } catch {}; try { Invoke-WebRequest ('http://127.0.0.1:' + $env:PORT + '/api/state') -TimeoutSec 2 -UseBasicParsing | Out-Null; exit 2 } catch {}; exit 1" >nul 2>nul
if errorlevel 2 (
 echo An older server is running. Close its window and start LibFlow again.
 pause
 exit /b 1
)
if not errorlevel 1 (
 start "" "http://127.0.0.1:%PORT%"
 exit /b 0
)
node cli.mjs setup
if errorlevel 1 (
 pause
 exit /b 1
)
echo Keep this window open. Ctrl+C stops LibFlow.
start "" /b powershell.exe -NoProfile -WindowStyle Hidden -Command "$url = 'http://127.0.0.1:' + $env:PORT; for ($i = 0; $i -lt 60; $i++) { try { $s = Invoke-RestMethod ($url + '/api/health') -TimeoutSec 1; if ($s.version -eq '1.0.0') { Start-Process $url; exit } } catch {}; Start-Sleep -Milliseconds 500 }"
node server.mjs
pause
