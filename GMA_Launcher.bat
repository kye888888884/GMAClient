@echo off
setlocal EnableExtensions DisableDelayedExpansion
if /i "%~1"=="--project" (
    if "%~2"=="" exit /b 1
    set "GM_PROJECT_DIR=%~f2"
    set "GM_PROJECT_PATH=%~f2"
)
setlocal EnableDelayedExpansion
chcp 65001 >nul
title GameMaker Assistant Launcher

:: ============================================================
:: [사용자 설정] 본인 GitHub 저장소와 Release 파일명에 맞게 수정
:: ============================================================
set "GITHUB_REPO=kye888888884/GMAClient"
set "ASSET_NAME=gma-client-win-x64.zip"
set "NODE_VERSION=v22.20.0"
set "PORT=5176"
set "SERVER_ENTRY=localServer.js"
:: ============================================================

set "BASE_DIR=%LOCALAPPDATA%\GMAssistant"
set "RUNTIME_DIR=%BASE_DIR%\runtime"
set "NODE_DIR=%RUNTIME_DIR%\node-%NODE_VERSION%-win-x64"
set "NODE_EXE=%NODE_DIR%\node.exe"
set "APP_DIR=%BASE_DIR%\local-client"
set "VERSION_FILE=%APP_DIR%\.gma_release_tag"
set "GMA_DATA_DIR=%BASE_DIR%"

if not exist "%BASE_DIR%" mkdir "%BASE_DIR%"
if not exist "%RUNTIME_DIR%" mkdir "%RUNTIME_DIR%"

echo ========================================================
echo   GameMaker Assistant (GMA) 무설치 런처
echo ========================================================
echo.

:: ------------------------------------------------------------
:: 1. 포터블 Node.js 확인 및 자동 다운로드
:: ------------------------------------------------------------
if not exist "%NODE_EXE%" (
    echo [1/3] 포터블 Node.js ^(%NODE_VERSION%^)를 다운로드하는 중...
    curl.exe -fL "https://nodejs.org/dist/%NODE_VERSION%/node-%NODE_VERSION%-win-x64.zip" -o "%RUNTIME_DIR%\node.zip"
    if errorlevel 1 (
        echo [오류] Node.js 다운로드에 실패했습니다.
        pause
        exit /b 1
    )

    echo [1/3] Node.js 압축 해제 중...
    tar.exe -xf "%RUNTIME_DIR%\node.zip" -C "%RUNTIME_DIR%"
    if errorlevel 1 (
        echo [오류] Node.js 압축 해제에 실패했습니다.
        del /f /q "%RUNTIME_DIR%\node.zip" >nul 2>&1
        pause
        exit /b 1
    )

    del /f /q "%RUNTIME_DIR%\node.zip" >nul 2>&1
    echo [1/3] 포터블 Node.js 준비 완료.
) else (
    echo [1/3] 포터블 Node.js 확인 완료.
)

:: ------------------------------------------------------------
:: 2. 로컬 앱 모드 vs GitHub Release 자동 다운로드/업데이트
:: ------------------------------------------------------------
if exist "%~dp0localServer.js" if exist "%~dp0dist\index.html" (
    echo [2/3] 로컬 빌드 감지 - 현재 폴더에서 바로 실행합니다.
    set "RUN_DIR=%~dp0"
    goto :START_SERVER
)

if "%GITHUB_REPO%"=="OWNER/REPO" (
    echo [설정 필요] GITHUB_REPO=OWNER/REPO 를 본인 GitHub 저장소로 변경해 주세요.
    pause
    exit /b 1
)

echo [2/3] 최신 Release 확인 중 ^(%GITHUB_REPO%^)...
set "META_TMP=%BASE_DIR%\.release_meta.tmp"
del /f /q "%META_TMP%" >nul 2>&1

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; " ^
  "try { " ^
  "  $r = Invoke-RestMethod -Uri 'https://api.github.com/repos/%GITHUB_REPO%/releases/latest' -Headers @{ 'User-Agent' = 'GMA-Launcher' }; " ^
  "  $a = $r.assets | Where-Object { $_.name -eq '%ASSET_NAME%' } | Select-Object -First 1; " ^
  "  if (-not $a) { exit 2 }; " ^
  "  Write-Output ('TAG=' + $r.tag_name); " ^
  "  Write-Output ('URL=' + $a.browser_download_url); " ^
  "} catch { exit 1 }" > "%META_TMP%"

if errorlevel 1 (
    if exist "%APP_DIR%" (
        echo [경고] 최신 버전 확인 실패 - 기존 설치 버전으로 실행을 시도합니다.
        goto :RESOLVE_RUN_DIR
    )
    echo [오류] GitHub Release 정보를 가져올 수 없습니다.
    del /f /q "%META_TMP%" >nul 2>&1
    pause
    exit /b 1
)

set "LATEST_TAG="
set "ASSET_URL="
for /f "usebackq tokens=1,* delims==" %%A in ("%META_TMP%") do (
    if "%%A"=="TAG" set "LATEST_TAG=%%B"
    if "%%A"=="URL" set "ASSET_URL=%%B"
)
del /f /q "%META_TMP%" >nul 2>&1

set "INSTALLED_TAG="
if exist "%VERSION_FILE%" set /p INSTALLED_TAG=<"%VERSION_FILE%"

if not "%LATEST_TAG%"=="%INSTALLED_TAG%" goto :DOWNLOAD_APP
if not exist "%APP_DIR%" goto :DOWNLOAD_APP

echo [2/3] 이미 최신 버전 ^(%INSTALLED_TAG%^)이 설치되어 있습니다.
goto :RESOLVE_RUN_DIR

:DOWNLOAD_APP
echo [2/3] 새 버전 ^(%LATEST_TAG%^) 다운로드 중...
set "APP_ZIP=%BASE_DIR%\app_release.zip"
curl.exe -fL "%ASSET_URL%" -o "%APP_ZIP%"
if errorlevel 1 (
    echo [오류] Release ZIP 다운로드에 실패했습니다.
    pause
    exit /b 1
)

echo [2/3] 클라이언트 압축 해제 중...
set "STAGING=%BASE_DIR%\incoming-%RANDOM%-%RANDOM%"
mkdir "%STAGING%" || exit /b 1
tar.exe -xf "%APP_ZIP%" -C "%STAGING%"
if errorlevel 1 (
    echo [오류] Release ZIP 압축 해제에 실패했습니다.
    del /f /q "%APP_ZIP%" >nul 2>&1
    pause
    exit /b 1
)
del /f /q "%APP_ZIP%" >nul 2>&1
for %%F in (localServer.js package.json dist\index.html node_modules\express\package.json) do (
    if not exist "%STAGING%\%%F" (
        echo [오류] 로컬 브릿지 전용 Release가 필요합니다. 기존 설치를 유지합니다.
        exit /b 1
    )
)
if exist "%APP_DIR%" (
    move "%APP_DIR%" "%BASE_DIR%\previous-%RANDOM%-%RANDOM%" >nul || exit /b 1
)
move "%STAGING%" "%APP_DIR%" >nul || exit /b 1
> "%VERSION_FILE%" echo %LATEST_TAG%
echo [2/3] 버전 %LATEST_TAG% 설치 완료.

:: ------------------------------------------------------------
:: 2-5. package.json 실제 위치 자동 탐색 (하위 폴더 감싸짐 대응)
:: ------------------------------------------------------------
:RESOLVE_RUN_DIR
set "RUN_DIR="
if exist "%APP_DIR%\package.json" (
    set "RUN_DIR=%APP_DIR%"
) else (
    for /d %%D in ("%APP_DIR%\*") do (
        if not defined RUN_DIR if exist "%%~fD\package.json" set "RUN_DIR=%%~fD"
        if not defined RUN_DIR (
            for /d %%S in ("%%~fD\*") do (
                if not defined RUN_DIR if exist "%%~fS\package.json" set "RUN_DIR=%%~fS"
            )
        )
    )
)

if not defined RUN_DIR (
    echo.
    echo [오류] 압축 해제된 폴더에서 package.json을 찾을 수 없습니다.
    echo 확인 경로: %APP_DIR%
    dir /b "%APP_DIR%"
    echo.
    echo Release ZIP 안에 package.json이 포함되어 있는지 확인해 주세요.
    pause
    exit /b 1
)

echo       실행 경로: %RUN_DIR%

:: ------------------------------------------------------------
:: 3. 로컬 전용 패키지 검사 후 브릿지 실행
:: ------------------------------------------------------------
:START_SERVER
set "PATH=%NODE_DIR%;%PATH%"
set "PORT=%PORT%"

pushd "%RUN_DIR%"

for %%F in (localServer.js dist\index.html node_modules\express\package.json) do (
    if not exist "%%F" (
        echo [오류] 로컬 전용 패키지가 불완전합니다. 최신 Release를 확인하세요.
        popd
        exit /b 1
    )
)

echo [3/3] GMA 서버를 시작합니다 ^(http://localhost:%PORT%^)...
echo       종료하려면 이 창을 닫거나 Ctrl+C 를 누르세요.
echo.

start "" /b powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "for ($i=0; $i -lt 60; $i++) { Start-Sleep -Milliseconds 500; try { $c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', %PORT%); $c.Close(); Start-Process 'http://localhost:%PORT%'; break } catch {} }"

"%NODE_EXE%" --no-warnings=ExperimentalWarning --experimental-sqlite --experimental-strip-types "%SERVER_ENTRY%"
set "EXIT_CODE=%errorlevel%"
popd

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [오류] 서버가 비정상 종료되었습니다 ^(코드: %EXIT_CODE%^).
    pause
)
endlocal