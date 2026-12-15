@echo off
setlocal DisableDelayedExpansion
pushd "%~dp0."
if errorlevel 1 exit /b 1
chcp 65001 >nul
if not exist ".\windlane.exe" (
    echo Please extract the entire ZIP before starting Windlane.
    popd
    pause
    exit /b 1
)
echo If your browser does not open, visit http://127.0.0.1:9999/
echo Keep this window open while using Windlane. Press Ctrl+C to stop.
".\windlane.exe"
set "windlane_exit=%errorlevel%"
popd
if not "%windlane_exit%"=="0" (
    echo.
    echo Windlane exited with error %windlane_exit%.
    pause
)
exit /b %windlane_exit%
