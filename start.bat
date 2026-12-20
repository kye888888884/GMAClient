@echo off
setlocal
cd /d "%~dp0"
set "STUDIO_PORT="
for /f %%p in ('node --input-type=module -e "import { localPort } from './project/localConfig.js'; console.log(localPort)"') do set "STUDIO_PORT=%%p"
if not defined STUDIO_PORT exit /b 1

powershell -NoProfile -NonInteractive -Command "try { $c=New-Object Net.Sockets.TcpClient; $task=$c.BeginConnect('127.0.0.1',%STUDIO_PORT%,$null,$null); if (-not $task.AsyncWaitHandle.WaitOne(500,$false)) { $c.Close(); exit 1 }; $c.EndConnect($task); $c.Close(); exit 0 } catch { exit 1 }" >nul 2>&1
if %errorlevel%==0 (
    start "" "http://127.0.0.1:%STUDIO_PORT%"
    exit /b 0
)

start "" /b powershell -NoProfile -NonInteractive -Command "try { for($i=0; $i -lt 60; $i++) { $c=$null; try { $c=New-Object Net.Sockets.TcpClient; $task=$c.BeginConnect('127.0.0.1',%STUDIO_PORT%,$null,$null); if ($task.AsyncWaitHandle.WaitOne(500,$false)) { $c.EndConnect($task); $c.Close(); Start-Process 'http://127.0.0.1:%STUDIO_PORT%'; exit 0 } } catch {} finally { if ($c) { $c.Close() } }; Start-Sleep -Milliseconds 500 } } catch { exit 1 }" >nul 2>&1

call npm run build
if errorlevel 1 exit /b 1
call npm run server
