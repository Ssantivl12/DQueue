@echo off
setlocal
for %%P in (pwsh.exe) do set "PWSH=%%~$PATH:P"
if not defined PWSH if exist "%ProgramFiles%\PowerShell\7\pwsh.exe" set "PWSH=%ProgramFiles%\PowerShell\7\pwsh.exe"
if not defined PWSH if exist "%LOCALAPPDATA%\DQueueBuild\bin\pwsh.exe" set "PWSH=%LOCALAPPDATA%\DQueueBuild\bin\pwsh.exe"
if not defined PWSH (
    echo Se necesita PowerShell 7.4 o posterior. Ejecuta:
    echo winget install --id Microsoft.PowerShell --source winget
    echo Abre otra terminal y vuelve a ejecutar PublicarAndroid.cmd.
    exit /b 1
)
"%PWSH%" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\publish_android.ps1" %*
exit /b %errorlevel%
