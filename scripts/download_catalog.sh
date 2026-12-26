#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
raw=data/catalog/raw
acoustic=https://data.metabrainz.org/pub/musicbrainz/acousticbrainz/dumps
musicbrainz=https://data.metabrainz.org/pub/musicbrainz/data/fullexport
zenodo=https://zenodo.org/records/2553414/files

fetch() {
    local url=$1 path=$2
    if [[ ! -f "$path" ]]; then
        curl -fLsS --retry 4 --continue-at - "$url" -o "$path.part"
        mv "$path.part" "$path"
    fi
}

mkdir -p "$raw" "$raw/genre"
case "${1:-}" in
    acoustic)
        features=acousticbrainz-lowlevel-features-20220623
        sample=acousticbrainz-highlevel-sample-json-20220623-0.tar.zst
        fetch "$acoustic/$features/sha256sums" "$raw/acousticbrainz.sha256"
        fetch "$acoustic/acousticbrainz-sample-json-20220623/sha256sums" \
            "$raw/acousticbrainz-sample.sha256"
        fetch "$acoustic/acousticbrainz-sample-json-20220623/$sample" "$raw/$sample"
        for part in rhythm lowlevel tonal; do
            fetch "$acoustic/$features/$features-$part.tar.zst" "$raw/$features-$part.tar.zst"
        done
        ;;
    identity)
        version="$raw/musicbrainz.version"
        if [[ -f "$raw/mbdump.tar.bz2" && -f "$raw/musicbrainz.sha256" ]]; then
            exit 0
        fi
        if [[ ! -f "$version" ]]; then
            if [[ -e "$raw/mbdump.tar.bz2.part" || -e "$raw/musicbrainz.sha256" || -e "$raw/mbdump.tar.bz2" ]]; then
                echo 'Existing unversioned MusicBrainz files. Verify their release before resuming.' >&2
                exit 1
            fi
            release=$(curl -fsSL --retry 4 "$musicbrainz/LATEST")
            [[ "$release" =~ ^[0-9]{8}-[0-9]{6}$ ]] || exit 1
            printf '%s\n' "$release" > "$version"
        fi
        release=$(<"$version")
        [[ "$release" =~ ^[0-9]{8}-[0-9]{6}$ ]] || exit 1
        fetch "$musicbrainz/$release/SHA256SUMS" "$raw/musicbrainz.sha256"
        fetch "$musicbrainz/$release/mbdump.tar.bz2" "$raw/mbdump.tar.bz2"
        ;;
    genres)
        for source in discogs lastfm tagtraum; do
            for split in train validation; do
                name="acousticbrainz-mediaeval-$source-$split.tsv.bz2"
                fetch "$zenodo/$name?download=1" "$raw/genre/$name"
            done
        done
        ;;
    *)
        echo 'Usage: bash scripts/download_catalog.sh acoustic|identity|genres' >&2
        exit 2
        ;;
esac
