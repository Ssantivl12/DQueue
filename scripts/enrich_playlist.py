"""Convert an independent CSV of recordings into a DQueue playlist with coverage."""

import argparse
import csv
import json
import os
import re
import time
import unicodedata
from math import isfinite
from pathlib import Path
from statistics import median
from uuid import UUID

import httpx

from dqueue.catalog import ISRC, MOODS, read_features
from dqueue.sequence import Track


def acoustic_features(client: httpx.Client, mbid: str, samples: int = 4) -> dict:
    """Aggregate up to four submissions of the same independent recording."""
    query = ";".join(f"{mbid}:{offset}" for offset in range(samples))
    values = {}
    errors = []

    def collect(key, value, minimum, maximum):
        if isinstance(value, (int, float)) and isfinite(value) and minimum <= value <= maximum:
            values.setdefault(key, []).append(value)

    for kind in ("low-level", "high-level"):
        try:
            response = client.get(
                f"https://acousticbrainz.org/api/v1/{kind}", params={"recording_ids": query}
            )
            if response.status_code == 404:
                continue
            response.raise_for_status()
        except httpx.HTTPError as exc:
            errors.append(exc)
            continue
        for entry in response.json().get(mbid, {}).values():
            rhythm = entry.get("rhythm") or {}
            collect("tempo", rhythm.get("bpm"), 35, 260)
            collect("onset_rate", rhythm.get("onset_rate"), 0, float("inf"))
            collect("ab_loudness", (entry.get("lowlevel") or {}).get("average_loudness"), 0, 1)
            for mood in MOODS:
                data = (entry.get("highlevel") or {}).get(f"mood_{mood}") or {}
                collect(mood, (data.get("all") or {}).get(mood), 0, 1)
    if not values and errors:
        raise errors[0]
    output = {k: round(median(v), 5) for k, v in values.items() if k not in MOODS}
    labels = [f"mood_{m}" for m in MOODS if m in values and median(values[m]) >= 0.75]
    if labels:
        output["tags"] = labels
    if output:
        output["source_url"] = f"https://acousticbrainz.org/{mbid}"
    output["analysis"] = {
        "mbid": mbid,
        "aggregation": "median",
        "requested": samples,
        "counts": {key: len(v) for key, v in values.items()},
        "moods": {m: round(median(values[m]), 5) for m in MOODS if m in values},
        "disputed": [m for m in MOODS if m in values and min(values[m]) < 0.75 <= max(values[m])],
        "partial_failure": bool(errors),
    }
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
    parser.add_argument("--samples", type=int, choices=range(1, 5), default=4)
    parser.add_argument(
        "--offline", action="store_true", help="Only use verified local catalog data."
    )
    parser.add_argument(
        "--complete-local",
        action="store_true",
        help="Fetch independent AcousticBrainz data for local rows missing tags.",
    )
    args = parser.parse_args()
    with args.input.open(encoding="utf-8-sig", newline="") as csv_file:
        rows = [
            {
                key: " ".join(unicodedata.normalize("NFC", value or "").split())
                for key, value in row.items()
                if key is not None
            }
            for row in csv.DictReader(csv_file)
        ]
    if not rows or not {"title", "artist"} <= rows[0].keys():
        parser.error("CSV must contain at least one row with title and artist columns.")
    offline = args.offline or any(row.get("spotify_uri") for row in rows)
    contact = "" if offline else os.environ.get("DQUEUE_DATA_CONTACT", "")
    if args.input.resolve() == args.output.resolve():
        parser.error("Choose a JSON output separate from the source CSV.")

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
            if not all(track.values()) or any(len(v) > 300 for v in track.values()):
                audit.append(
                    {"row": i, "identity": "rejected_missing_or_long_text", "has_features": False}
                )
                continue
            styles = list(
                dict.fromkeys(
                    s.strip().casefold() for s in row.get("styles", "").split("|") if s.strip()
                )
            )
            if styles:
                track["styles"] = styles[:64]
            mbid, isrc = (row.get(key, "").strip() for key in ("mbid", "isrc"))
            status = "provided_mbid" if mbid else "missing_identifier"
            try:
                local_ref = str(UUID(mbid)) if mbid else code(row)
            except ValueError:
                local_ref = ""
            if row.get("spotify_uri") and not re.fullmatch(
                "spotify:track:[a-zA-Z0-9]{22}", row["spotify_uri"]
            ):
                audit.append({"row": i, "identity": "rejected_playback_uri", "has_features": False})
                continue
            if row.get("spotify_uri"):
                track["spotify_uri"] = row["spotify_uri"].strip()
            resolved = bulk.get(local_ref, {}).get("recording_id", local_ref)
            if mbid and isrc and code(row) in bulk and bulk[code(row)]["recording_id"] != resolved:
                tracks.append(track)
                audit.append(
                    {"row": i, "identity": "conflicting_identifiers", "has_features": False}
                )
                continue
            if isrc and not ISRC.fullmatch(code(row)):
                tracks.append(track)
                audit.append({"row": i, "identity": "invalid_identifier", "has_features": False})
                continue
            if isrc and not mbid and not contact:
                track["recording_id"] = code(row)
                status = "provided_isrc"
            if local_ref in bulk:
                track.update(bulk[local_ref])
                if styles:
                    track["styles"] = styles[:64]
                track["recording_id"] = code(row) or track["recording_id"]
                status = "local_catalog"
                mbid = bulk[local_ref]["recording_id"]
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
                if mbid and status != "unique_title_artist":
                    track["recording_id"] = code(row) or mbid
                if (
                    not offline
                    and mbid
                    and (local_ref not in bulk or (args.complete_local and not track.get("tags")))
                ):
                    if mbid not in cache:
                        cache[mbid] = acoustic_features(client, mbid, args.samples)
                    for key, value in cache[mbid].items():
                        if track.get(key) in (None, []):
                            track[key] = value
            except ValueError:
                status = "invalid_identifier"
            except httpx.HTTPError as error:
                status = "request_failed"
                print(f"Row {i}: {type(error).__name__}", flush=True)
            tracks.append(track)
            audit.append(
                {
                    "row": i,
                    "identity": status,
                    "has_features": "source_url" in track,
                    "analysis": track.pop("analysis", None),
                }
            )
    if not tracks:
        parser.error("No usable tracks. Check title, artist and playback URI.")
    if len(tracks) > 10_000 or not 0 < len(args.title) <= 200:
        parser.error("DQueue supports up to 10,000 occurrences and a title of 1 to 200 characters.")
    for track in tracks:
        Track.model_validate(track)
    result = {
        "title": args.title,
        "tracks": tracks,
        "coverage": audit,
        "summary": {
            "input_rows": len(rows),
            "accepted": len(tracks),
            "rejected": len(rows) - len(tracks),
            "offline": offline,
            "with_styles": sum(bool(t.get("styles")) for t in tracks),
        },
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    staging = args.output.with_name(args.output.name + ".next")
    staging.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    staging.replace(args.output)
    print(f"{sum(row['has_features'] for row in audit)}/{len(audit)} rows with catalog features.")
    if (
        not offline
        and not contact
        and any(row["identity"] in ("missing_identifier", "provided_isrc") for row in audit)
    ):
        print("Optional MusicBrainz lookups require DQUEUE_DATA_CONTACT.")


if __name__ == "__main__":
    main()
