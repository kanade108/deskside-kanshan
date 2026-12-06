@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" if not exist "..\liu-kanshan-desktop\node_modules\electron\dist\electron.exe" (
    where npm.cmd >nul 2>nul
    if errorlevel 1 (
        echo Install Node.js 24 and npm, then reopen this launcher.
        pause
        exit /b 1
    )
    call npm.cmd ci --no-audit --no-fund
    if errorlevel 1 goto failed
    call node_modules\.bin\electron.cmd --version
    if not exist "node_modules\electron\dist\electron.exe" goto failed
)
powershell.exe -NoProfile -NonInteractive -Command "& ([scriptblock]::Create((Get-Content -LiteralPath 'launch.ps1' -Raw)))"
if errorlevel 1 goto failed
exit /b 0

:failed
echo Could not prepare Electron. See the error above.
pause
exit /b 1
