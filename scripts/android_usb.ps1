#requires -Version 7.4
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$sdk = $env:ANDROID_HOME ?? "$env:LOCALAPPDATA\DQueueBuild\sdk"
$adb = Join-Path $sdk 'platform-tools\adb.exe'
if (!(Test-Path $adb)) { $adb = (Get-Command adb.exe).Source }
Push-Location (Split-Path $PSScriptRoot)
try {
    & $adb -d reverse --no-rebind tcp:8000 tcp:8000
    try {
        Write-Host 'Abre http://127.0.0.1:8000/ en el navegador del teléfono para probar la web. Ctrl+C para salir.'
        uv run --locked uvicorn dqueue.main:app --host 127.0.0.1 --port 8000 --no-access-log
    } finally {
        & $adb -d reverse --remove tcp:8000
    }
} finally {
    Pop-Location
}
