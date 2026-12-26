"""Retain just the submitted identifiers and durations from verified AcousticBrainz releases."""

import csv
from uuid import UUID

from pydantic_core import from_json

from scripts.build_catalog import ISO, ROOT, members, verified
from scripts.build_moods import archives


def submission(data):
    if b'"isrc"' not in data:
        return None
    try:
        obj = from_json(data, allow_inf_nan=True)["metadata"]
        tags = obj["tags"]
        if len(tags["isrc"]) != 1:
            return None
        code = tags["isrc"][0].strip().upper().replace("-", "")
        mbid = str(UUID(tags["musicbrainz_recordingid"][0]))
        duration = round(obj["audio_properties"]["length"] * 1000)
        title, artist = tags["title"][0], tags["artist"][0]
        if ISO.fullmatch(code) and title and artist and duration > 0:
            return code, mbid, title, artist, duration
    except (KeyError, ValueError, IndexError, TypeError, AttributeError, OverflowError):
        return None


def build(root=ROOT):
    out = root / "built" / "submitted"
    out.mkdir(parents=True, exist_ok=True)
    for path in archives(root):
        dest = out / (path.stem + ".csv")
        if dest.exists():
            continue
        verified(path, root / "raw" / "acousticbrainz-high.sha256")
        stage = dest.with_suffix(".tmp")
        with members(path) as archive, stage.open("w", newline="", encoding="utf8") as output:
            writer = csv.writer(output)
            writer.writerow(["isrc", "mbid", "title", "artist", "duration_ms"])
            for member in archive:
                archive.members.clear()
                if not member.isfile() or not member.name.endswith(".json"):
                    continue
                if row := submission(archive.extractfile(member).read()):
                    writer.writerow(row)
        stage.replace(dest)


if __name__ == "__main__":
    build()
