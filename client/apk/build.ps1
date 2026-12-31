#requires -Version 7.4
param([switch]$SkipWeb, [switch]$RequireOriginalSignature, [switch]$Audit, [switch]$UnsignedAudit)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$tools = Join-Path $env:LOCALAPPDATA 'DQueueBuild'
$sdk = $env:ANDROID_HOME ?? "$tools\sdk"
if (!$env:JAVA_HOME) { $env:JAVA_HOME = "$tools\jdk" }
$env:Path = "$env:JAVA_HOME\bin;$env:Path;$tools\bin"
$bt = Join-Path $sdk 'build-tools\37.0.0'
$platform = Join-Path $sdk 'platforms\android-37\android.jar'
$keys = Join-Path $env:LOCALAPPDATA 'DQueue\signing'
$store = Join-Path $keys 'android.p12'
$password = Join-Path $keys 'password.dpapi'
if ($UnsignedAudit -and ($RequireOriginalSignature -or $Audit)) {
    throw 'La auditoría sin firma no se puede combinar con la firma de distribución.'
}
if ($RequireOriginalSignature) {
    Get-Item -LiteralPath $store, $password | Out-Null
}
$out = Join-Path $PSScriptRoot 'out'
$work = Join-Path $out ([guid]::NewGuid().ToString('N'))
if (!$UnsignedAudit) { New-Item -ItemType Directory -Force -Path $keys | Out-Null }
New-Item -ItemType Directory -Force -Path $work | Out-Null

Push-Location $PSScriptRoot
try {
    if (!$SkipWeb) {
        npm.cmd --prefix .. run typecheck
        npm.cmd --prefix .. run build:web
    }
    Copy-Item -Recurse -LiteralPath ..\dist -Destination "$work\assets"
    if (!(Test-Path -LiteralPath "$work\assets\assets\languages-20261210.bin")) {
        throw 'Falta el índice de idiomas. Ejecuta python -m scripts.build_languages --extract-missing y recompila la web.'
    }
    $catalog = Join-Path $out 'catalog-va.bin'
    if (!(Test-Path $catalog)) {
        Push-Location ..\..
        try { uv run --locked python -m scripts.mobile_catalog $catalog }
        finally { Pop-Location }
    }
    if ((Get-Item $catalog).Length -lt 21 -or (Get-Item $catalog).Length % 21) {
        throw 'Catálogo móvil incompleto.'
    }
    Copy-Item -LiteralPath $catalog -Destination "$work\assets\catalog.bin"
    & "$bt\aapt2.exe" compile --dir res -o "$work\res.zip"
    & "$bt\aapt2.exe" link -I $platform --manifest AndroidManifest.xml -o "$work\unsigned.apk" "$work\res.zip"
    javac.exe --release 8 -encoding UTF-8 -classpath $platform -d $work `
        MainActivity.java LocalPlayback.java
    $classes = Get-ChildItem -LiteralPath "$work\dev" -Filter *.class -Recurse
    & "$bt\d8.bat" --min-api 26 --lib $platform --output $work $classes.FullName
    Push-Location $work
    try {
        & "$bt\dexdump.exe" -c classes.dex
        $assets = @(Get-ChildItem -File -Recurse -LiteralPath assets | ForEach-Object {
            [IO.Path]::GetRelativePath($work,$_.FullName).Replace('\','/')
        })
        & "$bt\aapt.exe" add unsigned.apk classes.dex $assets
    } finally { Pop-Location }
    & "$bt\zipalign.exe" -f 4 "$work\unsigned.apk" "$work\aligned.apk"

    if ($UnsignedAudit) {
        $destination = Join-Path $out 'DQueue-unsigned-audit.apk'
        & "$bt\zipalign.exe" -c 4 "$work\aligned.apk"
        & "$bt\aapt2.exe" dump badging "$work\aligned.apk" | Select-String "^package:|^sdkVersion:"
        Copy-Item -LiteralPath "$work\aligned.apk" -Destination $destination
        Get-FileHash $destination
        return
    }
    if (!$RequireOriginalSignature -and !(Test-Path $password) -and !(Test-Path $store)) {
        $random = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
        ConvertTo-SecureString ([Convert]::ToBase64String($random)) -AsPlainText -Force |
            ConvertFrom-SecureString | Set-Content $password
    }
    $secure = Get-Content $password | ConvertTo-SecureString
    $env:DQUEUE_APK_PASS = [Net.NetworkCredential]::new('', $secure).Password
    if (!$RequireOriginalSignature -and !(Test-Path $store)) {
        keytool.exe -genkeypair -keystore $store -storetype PKCS12 -storepass:env DQUEUE_APK_PASS `
            -alias dqueue -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=DQueue'
    }
    & "$bt\apksigner.bat" sign --ks $store --ks-pass env:DQUEUE_APK_PASS --v4-signing-enabled false `
        --out "$work\DQueue.apk" "$work\aligned.apk"
    $verified = & "$bt\apksigner.bat" verify --verbose --print-certs "$work\DQueue.apk"
    if (!($verified -match 'certificate SHA-256 digest: df0022df0e30e3c5a0757c57f5423263a5444b390ee9ba5479682ac7cfced8ea$')) {
        throw 'La firma no permite actualizar la APK publicada.'
    }
    $verified | Select-String 'scheme|certificate SHA-256'
    $info = & "$bt\aapt2.exe" dump badging "$work\DQueue.apk"
    if (!$info[0].StartsWith("package: name='dev.dqueue.app' ")) { throw 'Paquete inesperado.' }
    $info[0]
    & "$bt\zipalign.exe" -c 4 "$work\DQueue.apk"
    $entries = & "$bt\aapt.exe" list "$work\DQueue.apk"
    if (!($entries -match '^assets/_expo/static/js/web/.+\.js$') -or ($entries -match '\\')) {
        throw 'Rutas de recursos incorrectas.'
    }
    foreach ($entry in @('AndroidManifest.xml','resources.arsc','classes.dex','assets/catalog.bin','assets/index.html') + $assets) {
        if ($entries -cnotcontains $entry) { throw "Falta $entry en el paquete." }
    }
    $destination = Join-Path $out ($Audit ? 'DQueue-audit.apk' : 'DQueue.apk')
    Copy-Item -LiteralPath "$work\DQueue.apk" -Destination $destination
    Get-FileHash $destination
} finally {
    Remove-Item Env:DQUEUE_APK_PASS -ErrorAction SilentlyContinue
    Pop-Location
    if ((Resolve-Path $work).Path -eq $work -and (Split-Path $work) -eq $out) {
        Remove-Item -Recurse -Force -LiteralPath $work
    }
}
