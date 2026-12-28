#!/usr/bin/env bash
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }

app=/srv/apps/dqueue
public=$app/public
site=https://dqueue.salguerosantiago.dev
action=$1 id=$2 old_name=$3 old_hash=$4
[[ $id =~ ^[a-f0-9]{32}$ && $old_name =~ ^DQueue-[0-9]+\.[0-9]+\.[0-9]+\.apk$ &&
   $old_hash =~ ^[a-f0-9]{64}$ ]] || fail 'Identificador o versión anterior inválidos.'

# Nginx pins the download page to a release even when the web client is elsewhere.
version_file=$(awk '
    $1 == "location" { version = ($2 == "=" && $3 == "/version.json") }
    version && $1 == "alias" { sub(/;$/, "", $2); print $2 }
' "$app/scripts/nginx.conf")
[[ $version_file =~ ^/srv/apps/dqueue/(current|releases/[A-Za-z0-9_-]+)/download/version\.json$ ]] ||
    fail 'No se encontró el alias de version.json en el Nginx de DQueue.'
metadata=$(realpath -e -- "$(dirname "$version_file")")
[[ $metadata =~ ^/srv/apps/dqueue/releases/[A-Za-z0-9_-]+/download$ &&
   -w $metadata && -w $public ]] || fail 'El destino de las descargas no es escribible.'

verify() { printf '%s  %s\n' "$1" "$2" | sha256sum --check --status; }
verify "$old_hash" "$public/$old_name" && verify "$old_hash" "$public/DQueue.apk" ||
    fail 'El APK anterior o el alias DQueue.apk difieren del SHA-256 esperado.'

if [[ $action == inspect ]]; then
    printf '%s\n' "$metadata"
    exit 0
fi
[[ $action == publish && $# == 10 ]] || fail 'Acción de publicación inválida.'
shift 4
name=$1 hash=$2 expected_metadata=$3
[[ $name =~ ^DQueue-[0-9]+\.[0-9]+\.[0-9]+\.apk$ && $name != "$old_name" &&
   $hash =~ ^[a-f0-9]{64}$ && $hash != "$old_hash" &&
   $metadata == "$expected_metadata" ]] || fail 'Cambió el destino o la versión de publicación.'
stage=$app/run/android-publish-$id
files=(DQueue.apk.sha256 index.html version.json)
exec 9>"$app/run/android-publish.lock"
flock -n 9 || fail 'Ya hay una publicación Android en curso.'
[[ -d $stage && ! -L $stage ]] || fail 'Falta el directorio temporal del APK.'
device=$(stat -c %d "$stage")
[[ $(stat -c %d "$metadata") == "$device" && $(stat -c %d "$public") == "$device" ]] ||
    fail 'El directorio temporal, los binarios y los metadatos deben estar en el mismo sistema de archivos.'

verify "$old_hash" "$public/DQueue.apk" || fail 'Cambió el APK anunciado durante la compilación.'
shift 3
for file in "${files[@]}"; do
    verify "$1" "$metadata/$file" || fail "Cambió $file durante la compilación."
    shift
done
verify "$hash" "$stage/$name" || fail 'El SHA-256 del APK recibido no coincide.'
printf '%s  DQueue.apk\n' "$hash" | cmp -s - "$stage/DQueue.apk.sha256" ||
    fail 'El archivo de suma no corresponde al APK recibido.'
grep -Fq "href=\"/$name\"" "$stage/index.html" && grep -Fq "$hash" "$stage/index.html" ||
    fail 'La página preparada no apunta al APK recibido.'

public_hash() {
    curl --fail --silent --show-error --max-time 180 "$site/$1?release=$id" | sha256sum | cut -d ' ' -f 1
}

advertising=0
created=0
rollback() {
    result=$?
    trap - EXIT HUP INT TERM
    if ((result == 0)); then return; fi
    if ((advertising)); then
        for file in version.json index.html DQueue.apk.sha256; do
            mv -Tf -- "$stage/previous-$file" "$metadata/$file" || true
        done
        mv -Tf -- "$stage/previous-DQueue.apk" "$public/DQueue.apk" || true
        echo "Falló la verificación final. Se intentó restaurar la publicación anterior. Revisa $stage." >&2
    elif ((created)); then
        rm -f -- "$public/$name"
    fi
    exit "$result"
}
trap rollback EXIT
trap 'exit 1' HUP INT TERM

chmod 640 "$stage/$name"
if ln -T -- "$stage/$name" "$public/$name"; then
    created=1
else
    verify "$hash" "$public/$name" || fail "Ya existe $name con otro SHA-256."
fi
[[ $(public_hash "$name") == "$hash" ]] ||
    fail 'La descarga pública versionada no coincide. Revisa la ruta de Nginx.'

ln -T -- "$public/DQueue.apk" "$stage/previous-DQueue.apk"
ln -T -- "$public/$name" "$stage/DQueue.apk"
for file in "${files[@]}"; do
    ln -T -- "$metadata/$file" "$stage/previous-$file"
    chmod 640 "$stage/$file"
done

# Announce only after verifying the versioned download. version.json is the update signal.
advertising=1
mv -Tf -- "$stage/DQueue.apk" "$public/DQueue.apk"
mv -Tf -- "$stage/DQueue.apk.sha256" "$metadata/DQueue.apk.sha256"
mv -Tf -- "$stage/index.html" "$metadata/index.html"
mv -Tf -- "$stage/version.json" "$metadata/version.json"
[[ $(public_hash DQueue.apk) == "$hash" ]] || fail 'El alias público del APK no coincide.'
for file in "${files[@]}"; do
    route=$file
    if [[ $file == index.html ]]; then route=; fi
    [[ $(public_hash "$route") == "$(sha256sum "$metadata/$file" | cut -d ' ' -f 1)" ]] ||
        fail "El contenido devuelto por HTTPS no coincide con $file."
done

trap - EXIT HUP INT TERM
rm -rf -- "$stage"
printf 'APK verificado en %s/%s con SHA-256 %s\n' "$site" "$name" "$hash"
