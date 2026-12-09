"""Convert an independent CSV of recordings into a DQueue playlist with coverage."""

import argparse
import csv
import json
import os
import re
import time
import unicodedata
from pathlib import Path
from uuid import UUID

import httpx

from dqueue.catalog import read_features

MOODS = ("acoustic", "aggressive", "electronic", "happy", "party", "relaxed", "sad")


def acoustic_features(client: httpx.Client, mbid: str) -> dict:
    base = f"https://acousticbrainz.org/api/v1/{mbid}"
    output = {}
    for kind in ("low-level", "high-level"):
        response = client.get(f"{base}/{kind}")
        if response.status_code == 404:
            continue
        response.raise_for_status()
        payload = response.json()
        if kind == "low-level":
            tempo = payload.get("rhythm", {}).get("bpm")
            if isinstance(tempo, (float, int)) and 0 < tempo <= 500:
                output["tempo"] = round(tempo, 1)
        else:
            high = payload.get("highlevel", {})
            labels = [
                f"mood_{mood}"
                for mood in MOODS
                if high.get(f"mood_{mood}", {}).get("all", {}).get(mood, 0) >= 0.75
            ]
            if labels:
                output["tags"] = labels
    if output:
        output["source_url"] = f"https://acousticbrainz.org/{mbid}"
    return output


def find_mbid(client: httpx.Client, isrc: str) -> tuple[str | None, str]:
    time.sleep(1.05)
    response = client.get(f"https://musicbrainz.org/ws/2/isrc/{isrc}", params={"fmt": "json"})
    if response.status_code == 404:
        return None, "unmatched"
    response.raise_for_status()
    ids = {item["id"] for item in response.json().get("recordings", [])}
    return (
        (ids.pop(), "unique_isrc") if len(ids) == 1 else (None, "ambiguous" if ids else "unmatched")
    )


def normalized(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def find_title(client: httpx.Client, title: str, artist: str) -> tuple[str | None, str]:
    def escaped(value: str) -> str:
        return value.replace(chr(92), chr(92) * 2).replace('"', chr(92) + '"')

    time.sleep(1.05)
    response = client.get(
        "https://musicbrainz.org/ws/2/recording",
        params={
            "query": f'recording:"{escaped(title)}" AND artist:"{escaped(artist)}"',
            "limit": 50,
            "fmt": "json",
        },
    )
    response.raise_for_status()
    data = response.json()
    recordings = data.get("recordings", [])
    matches = set()
    for entry in recordings:
        credit = "".join(
            part.get("name", "") + part.get("joinphrase", "")
            for part in entry.get("artist-credit", [])
        )
        if normalized(entry.get("title", "")) == normalized(title) and normalized(
            credit
        ) == normalized(artist):
            matches.add(entry["id"])
    if len(matches) == 1 and data.get("count", 0) <= len(recordings):
        return matches.pop(), "unique_title_artist"
    return None, "ambiguous" if matches else "unmatched"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="CSV with title, artist, optional mbid or isrc")
    parser.add_argument("output", type=Path, help="JSON imported by DQueue")
    parser.add_argument("--title", default="Mi playlist")
    parser.add_argument(
        "--match-titles",
        action="store_true",
        help="Try exact title/artist matches where there is no MBID/ISRC.",
    )
    args = parser.parse_args()
    contact = os.environ.get("DQUEUE_DATA_CONTACT", "")
    with args.input.open(encoding="utf-8-sig", newline="") as csv_file:
        rows = list(csv.DictReader(csv_file))
    if not rows or not {"title", "artist"} <= rows[0].keys():
        parser.error("CSV must contain at least one row with title and artist columns.")

    def code(row: dict) -> str:
        return row.get("isrc", "").strip().upper().replace("-", "")

    supplied_mbids = []
    for row in rows:
        try:
            supplied_mbids.append(str(UUID(row.get("mbid", "").strip())))
        except ValueError:
            pass
    bulk = read_features(isrcs=[code(row) for row in rows], mbids=supplied_mbids)

    tracks, audit = [], []
    identities: dict[str, tuple[str | None, str]] = {}
    cache: dict[str, dict] = {}
    titles: dict[tuple[str, str], tuple[str | None, str]] = {}
    with httpx.Client(
        headers={"User-Agent": f"DQueue/0.1 ({contact or 'independent demo'})"},
        follow_redirects=True,
        timeout=20,
    ) as client:
        for i, row in enumerate(rows, start=1):
            track = {"title": row["title"].strip(), "artist": row["artist"].strip()}
            if not all(track.values()):
                parser.error(f"Row {i} needs both title and artist.")
            mbid, isrc = (row.get(key, "").strip() for key in ("mbid", "isrc"))
            status = "provided_mbid" if mbid else "missing_identifier"
            try:
                local_ref = str(UUID(mbid)) if mbid else code(row)
            except ValueError:
                local_ref = ""
            if local_ref in bulk:
                track.update(bulk[local_ref])
                track["recording_id"] = code(row) or track["recording_id"]
                if row.get("spotify_uri"):
                    track["spotify_uri"] = row["spotify_uri"].strip()
                tracks.append(track)
                audit.append({"row": i, "identity": "local_catalog", "has_features": True})
                continue
            try:
                if mbid:
                    mbid = str(UUID(mbid))
                elif isrc and contact:
                    isrc = isrc.replace("-", "").upper()
                    if not re.fullmatch(r"[A-Z]{2}[A-Z0-9]{3}[0-9]{7}", isrc):
                        raise ValueError("Invalid ISRC")
                    if isrc not in identities:
                        identities[isrc] = find_mbid(client, isrc)
                    mbid, status = identities[isrc]
                elif args.match_titles and contact:
                    key = (track["title"], track["artist"])
                    if key not in titles:
                        titles[key] = find_title(client, *key)
                    mbid, status = titles[key]
                if row.get("spotify_uri"):
                    track["spotify_uri"] = row["spotify_uri"].strip()
                if mbid:
                    if mbid not in cache:
                        cache[mbid] = acoustic_features(client, mbid)
                    track.update(cache[mbid])
                    track["recording_id"] = isrc or mbid
            except ValueError:
                status = "invalid_identifier"
            except httpx.HTTPError as error:
                status = "request_failed"
                print(f"Row {i}: {type(error).__name__}", flush=True)
            tracks.append(track)
            audit.append({"row": i, "identity": status, "has_features": "source_url" in track})
    result = {"title": args.title, "tracks": tracks, "coverage": audit}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(f"{sum(row['has_features'] for row in audit)}/{len(audit)} recordings with features.")
    if not contact and any(row["identity"] == "missing_identifier" for row in audit):
        print("Optional MusicBrainz lookups require DQUEUE_DATA_CONTACT.")


if __name__ == "__main__":
    main()
