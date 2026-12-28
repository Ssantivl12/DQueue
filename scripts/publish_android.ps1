#requires -Version 7.4
# Run from the Windows account that signed the installed APK.
param([switch]$ReuseBuiltApk)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$sshOptions = @('-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10')
$site = 'https://dqueue.salguerosantiago.dev'
$id = [guid]::NewGuid().ToString('N')
$remoteStage = "/srv/apps/dqueue/run/android-publish-$id"
$stage = Join-Path ([IO.Path]::GetTempPath()) "dqueue-release-$id"
$remoteScript = (Get-Content -Raw "$PSScriptRoot/publish_android_remote.sh").Replace([string][char]13,'')
$files = @('DQueue.apk.sha256','index.html','version.json')

function Get-ReleaseHash($file) {
    (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Invoke-RemotePublisher($command) {
    # The final comment absorbs the CRLF added by the Windows native pipeline.
    ($remoteScript + [char]10 + '# end') | ssh.exe @sshOptions homelab "bash -s -- $command"
}

function Update-DownloadPage($html) {
    $sizePattern = '(APK v' + [regex]::Escape($old.version) + ' &nbsp;·&nbsp; )[\d.,]+ MB'
    if (!$html.Contains("href=""/$oldName""") -or !$html.Contains($oldHash) -or
        [regex]::Matches($html,$sizePattern).Count -ne 1) {
        throw 'La página de descarga no corresponde a la versión anterior.'
    }
    $html = $html -replace $sizePattern,('${1}' + "$size MB")
    $html.Replace($oldName,$name).Replace($oldHash,$hash).Replace("APK v$($old.version)","APK v$version")
}

Push-Location (Split-Path $PSScriptRoot)
try {
    $tools = Join-Path $env:LOCALAPPDATA 'DQueueBuild'
    $env:Path += ";$tools\bin;$env:USERPROFILE\.local\bin"
    if (!$env:JAVA_HOME) { $env:JAVA_HOME = "$tools\jdk" }
    $sdk = $env:ANDROID_HOME ?? "$tools\sdk"
    $bt = Join-Path $sdk 'build-tools/37.0.0'
    Get-Command npm.cmd,uv.exe,node.exe,ssh.exe,scp.exe | Out-Null
    $old = Get-Content -Raw download/version.json | ConvertFrom-Json
    $oldHash = (Get-Content -Raw download/DQueue.apk.sha256).Split(' ')[0]
    [xml]$manifest = Get-Content -Raw client/apk/AndroidManifest.xml
    $version = $manifest.manifest.GetAttribute('versionName','http://schemas.android.com/apk/res/android')
    $code = [int]$manifest.manifest.GetAttribute('versionCode','http://schemas.android.com/apk/res/android')
    if ($version -notmatch '^\d+\.\d+\.\d+$' -or $old.version -notmatch '^\d+\.\d+\.\d+$' -or
        $code -le $old.code -or [version]$version -le [version]$old.version -or
        $oldHash -cnotmatch '^[0-9a-f]{64}$') {
        throw 'Revisa la versión de Android y la última descarga publicada.'
    }
    $client = Get-Content -Raw client/androidSpotify.ts
    if (!$client.Contains("version = '$version'") -or !$client.Contains("info.code>$code ?")) {
        throw 'La versión del cliente no coincide con el manifiesto.'
    }
    $name = "DQueue-$version.apk"
    $oldName = "DQueue-$($old.version).apk"
    $live = Invoke-RestMethod "$site/version.json?check=$id" -TimeoutSec 20
    if ($live.code -ne $old.code -or $live.version -ne $old.version) {
        throw 'La versión pública difiere de download/version.json. Reconcilia ambos antes de continuar.'
    }

    $remoteArgs = "$id $oldName $oldHash"
    $metadata = Invoke-RemotePublisher "inspect $remoteArgs"
    if ($metadata -cnotmatch '^/srv/apps/dqueue/releases/[A-Za-z0-9_-]+/download$' -or $metadata -isnot [string]) {
        throw 'No se pudo comprobar el directorio de metadatos servido por Nginx.'
    }
    New-Item -ItemType Directory -Path $stage | Out-Null
    $sources = @($files | ForEach-Object { "homelab:$metadata/$_" })
    scp.exe @sshOptions @sources $stage
    $before = @($files | ForEach-Object { Get-ReleaseHash "$stage/$_" })
    $remote = Get-Content -Raw "$stage/version.json" | ConvertFrom-Json
    if ($remote.code -ne $old.code -or $remote.version -ne $old.version -or
        (Get-Content -Raw "$stage/DQueue.apk.sha256").TrimEnd() -cne "$oldHash  DQueue.apk") {
        throw 'Los metadatos en homelab difieren de la publicación anterior.'
    }

    if (!$ReuseBuiltApk) {
        & ./client/apk/build.ps1 -RequireOriginalSignature
    }
    $apk = Get-Item client/apk/out/DQueue.apk
    # Check the actual artifact, including on a retry using an existing build.
    $verified = & "$bt/apksigner.bat" verify --verbose --print-certs $apk.FullName
    if (!($verified -match 'certificate SHA-256 digest: df0022df0e30e3c5a0757c57f5423263a5444b390ee9ba5479682ac7cfced8ea$') -or
        $verified -notcontains 'Number of signers: 1') { throw 'El APK no tiene la firma original de DQueue.' }
    $info = & "$bt/aapt2.exe" dump badging $apk.FullName
    if (!$info[0].StartsWith("package: name='dev.dqueue.app' versionCode='$code' versionName='$version' ")) {
        throw 'El APK firmado no coincide con el paquete y la versión esperados.'
    }
    $hash = Get-ReleaseHash $apk.FullName
    if ($hash -eq $oldHash) { throw 'El APK coincide con la descarga anterior.' }
    node.exe scripts/check_emotion.mjs
    node.exe scripts/check_spotify_api.mjs
    uv.exe run --locked pytest -q
    uv.exe run --locked --with playwright==1.66.0 python -m scripts.check_apk
    if ((Get-ReleaseHash $apk.FullName) -ne $hash) { throw 'El APK cambió durante las pruebas.' }
    $size = ($apk.Length / 1000000).ToString('F1',[cultureinfo]'es-ES')

    Set-Content "$stage/index.html" (Update-DownloadPage (Get-Content -Raw "$stage/index.html")) -NoNewline -Encoding utf8
    $localHtml = Update-DownloadPage (Get-Content -Raw download/index.html)
    Set-Content "$stage/DQueue.apk.sha256" ("$hash  DQueue.apk" + [char]10) -NoNewline -Encoding ascii
    $json = [ordered]@{code=$code;version=$version} | ConvertTo-Json -Compress
    Set-Content "$stage/version.json" ($json + [char]10) -NoNewline -Encoding utf8
    Copy-Item -LiteralPath $apk.FullName -Destination "$stage/$name"

    ssh.exe @sshOptions homelab "mkdir -m 700 -- $remoteStage"
    $upload = @("$stage/$name") + @($files | ForEach-Object { "$stage/$_" })
    scp.exe @sshOptions @upload "homelab:$remoteStage/"
    Invoke-RemotePublisher "publish $remoteArgs $name $hash $metadata $($before -join ' ')"

    Copy-Item -LiteralPath "$stage/DQueue.apk.sha256","$stage/version.json" -Destination download/
    Set-Content download/index.html $localHtml -NoNewline -Encoding utf8
    Invoke-WebRequest "$site/$name" -OutFile "$stage/public.apk" -TimeoutSec 180
    if ((Get-ReleaseHash "$stage/public.apk") -ne $hash) { throw 'La descarga desde Windows difiere del APK publicado.' }
    Write-Host "Publicación verificada desde Windows en $site/$name con SHA-256 $hash"
} finally {
    Pop-Location
    if ((Test-Path -LiteralPath $stage -PathType Container) -and (Resolve-Path -LiteralPath $stage).Path -eq $stage) {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
