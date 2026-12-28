#!/usr/bin/env bash
# Run on Linux. The publisher executes against a temporary deployment and a fake HTTPS origin.
set -euo pipefail

publisher=$(dirname "$(realpath "$0")")/../scripts/publish_android_remote.sh
fixture=$(mktemp -d /tmp/dqueue-android-test-XXXXXXXX)
trap 'rm -rf -- "$fixture"' EXIT
tr -d '\r' < "$publisher" | sed "s@/srv/apps/dqueue@$fixture@g" > "$fixture/publish.sh"
cd "$fixture"

metadata=$fixture/releases/test/download
id=11111111111111111111111111111111
stage=$fixture/run/android-publish-$id
mkdir -p "$metadata" "$stage" public scripts bin
printf 'location = /version.json {\n    alias %s/version.json;\n}\n' "$metadata" > scripts/nginx.conf
printf old > public/DQueue-0.15.0.apk
cp public/DQueue-0.15.0.apk public/DQueue.apk
old_hash=$(sha256sum public/DQueue.apk | cut -d ' ' -f 1)
printf '%s  DQueue.apk\n' "$old_hash" > "$metadata/DQueue.apk.sha256"
printf '<a href="/DQueue-0.15.0.apk">%s</a>\n' "$old_hash" > "$metadata/index.html"
printf '{"code":19,"version":"0.15.0"}\n' > "$metadata/version.json"
sha256sum public/* "$metadata/"* > before
mapfile -t guards < <(cd "$metadata" && sha256sum DQueue.apk.sha256 index.html version.json | cut -d ' ' -f 1)
[[ $(bash publish.sh inspect "$id" DQueue-0.15.0.apk "$old_hash") == "$metadata" ]]

export FIXTURE="$fixture" METADATA="$metadata"
cat > bin/curl <<'SH'
#!/usr/bin/env bash
url=${!#}
path=${url#https://dqueue.salguerosantiago.dev/}
path=${path%%\?*}
case $path in
    DQueue.apk) cat "$FIXTURE/alias.apk";;
    DQueue-*.apk)
        grep -q '"code":19' "$METADATA/version.json" || exit 1
        cat "$FIXTURE/public/$path";;
    *) cat "$METADATA/${path:-index.html}";;
esac
SH
chmod +x bin/curl
export PATH="$fixture/bin:$PATH"

name=DQueue-0.15.1.apk
hash=$(printf good | sha256sum | cut -d ' ' -f 1)
run_publisher() {
    bash publish.sh publish "$id" DQueue-0.15.0.apk "$old_hash" "$name" "$hash" "$metadata" "${guards[@]}"
}
prepare() {
    printf good > "$stage/$name"
    printf '%s  DQueue.apk\n' "$hash" > "$stage/DQueue.apk.sha256"
    printf '<a href="/%s">%s</a>\n' "$name" "$hash" > "$stage/index.html"
    printf '{"code":20,"version":"0.15.1"}\n' > "$stage/version.json"
}
expect_failure() {
    if run_publisher > log 2>&1; then
        echo "Se esperaba el error: $1" >&2
        exit 1
    fi
    grep -F -- "$1" log
}

prepare
printf corrupt > "$stage/$name"
expect_failure 'El SHA-256 del APK recibido no coincide.'
test ! -e "public/$name"
sha256sum -c before

prepare
printf wrong > "public/$name"
expect_failure "Ya existe $name con otro SHA-256."
test "$(cat "public/$name")" = wrong
rm "public/$name"

printf 'bad alias' > alias.apk
expect_failure 'El alias público del APK no coincide.'
test "$(cat "public/$name")" = good
sha256sum -c before

rm -r -- "$stage"
mkdir "$stage"
prepare
# Resolve the alias afresh after the publisher replaces it.
rm alias.apk
ln -s public/DQueue.apk alias.apk
run_publisher
cmp "$metadata/DQueue.apk.sha256" <(printf '%s  DQueue.apk\n' "$hash")
cmp "$metadata/version.json" <(printf '{"code":20,"version":"0.15.1"}\n')
cmp "public/$name" public/DQueue.apk
test ! -e "$stage"
