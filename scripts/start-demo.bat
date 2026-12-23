@echo off
setlocal
cd /d "%~dp0.."

where cmake >nul 2>nul
if errorlevel 1 (
    echo CMake is required. Install CMake and a C++ compiler, then try again.
    pause
    exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
    echo Node.js 18 or newer is required. Install Node.js, then try again.
    pause
    exit /b 1
)

cmake -S backend\catalog-service -B build\catalog-service
if errorlevel 1 (
    pause
    exit /b 1
)

cmake --build build\catalog-service --config Release
if errorlevel 1 (
    pause
    exit /b 1
)

set "catalog_executable=%CD%\build\catalog-service\catalog-service.exe"
if exist "%CD%\build\catalog-service\Release\catalog-service.exe" set "catalog_executable=%CD%\build\catalog-service\Release\catalog-service.exe"
if not exist "%catalog_executable%" (
    echo C++ service executable was not found after the build.
    pause
    exit /b 1
)

start "TechMarket Catalog" /D "%CD%" cmd /k ""%catalog_executable%""
start "TechMarket Orders" /D "%CD%" cmd /k "node backend\order-service\server.js"
start "TechMarket Web" /D "%CD%" cmd /k "node frontend\serve.js"
timeout /t 3 >nul
start "" http://localhost:5173/web/
