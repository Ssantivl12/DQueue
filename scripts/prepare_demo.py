"""Download creator catalog and licensed recordings. Prepare 32-second demo excerpts."""

import hashlib
import json
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

import httpx

ROOT = Path(__file__).resolve().parents[1] / "data"
SOURCE = "https://incompetech.com/music/royalty-free"
ISRC = (
    "USUAN2100030",
    "USUAN1100634",
    "USUAN1100843",
    "USUAN1900030",
    "USUAN1100375",
    "USUAN1100185",
    "USUAN1100020",
    "USUAN1300012",
    "USUAN1100772",
    "USUAN1400011",
    "USUAN2100029",
    "USUAN2200001",
    "USUAN2500003",
    "USUAN1400039",
    "USUAN1300025",
    "USUAN1100655",
)


def download(url: str, path: Path) -> None:
    if path.exists():
        return
    for attempt in range(3):
        try:
            response = httpx.get(url, follow_redirects=True, timeout=45)
            response.raise_for_status()
            temporary = path.with_suffix(".part")
            temporary.write_bytes(response.content)
            temporary.replace(path)
            return
        except httpx.HTTPError:
            if attempt == 2:
                raise


def prepare(track: dict) -> dict:
    isrc = track["isrc"]
    filename = track["filename"]
    url = f"{SOURCE}/mp3-royaltyfree/{quote(filename, safe='')}"
    raw = ROOT / "upstream" / f"{isrc}.mp3"
    output = ROOT / "media" / f"{isrc}.mp3"
    webpage = f"{SOURCE}/index.html?isrc={isrc}"
    download(url, raw)
    # Measure the exact excerpt served in the app. Mean volume is a signal,
    # not a genre, energy or mood label.
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-y",
            "-ss",
            "10",
            "-i",
            str(raw),
            "-t",
            "32",
            "-map_metadata",
            "-1",
            "-vn",
            "-b:a",
            "96k",
            str(output),
        ],
        check=True,
    )
    stats = subprocess.run(
        ["ffmpeg", "-nostdin", "-i", str(output), "-af", "volumedetect", "-f", "null", "-"],
        capture_output=True,
        text=True,
        check=True,
    ).stderr
    volume = re.search(r"mean_volume: (-?[\d.]+) dB", stats)
    return {
        "recording_id": isrc,
        "title": track["title"],
        "artist": "Kevin MacLeod",
        "tags": [
            tag.strip().lower() for tag in (track.get("feel") or "").split(",") if tag.strip()
        ],
        "tempo": float(track["bpm"])
        if str(track.get("bpm", "")).isdigit() and int(track["bpm"])
        else None,
        "loudness": float(volume.group(1)) if volume else None,
        "source_url": webpage,
        "audio_url": f"/media/{output.name}",
        "seconds": 32,
        "license": "CC BY 4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "download_url": url,
        "sha256": hashlib.sha256(raw.read_bytes()).hexdigest(),
    }


def main() -> None:
    for folder in ("upstream", "media"):
        (ROOT / folder).mkdir(parents=True, exist_ok=True)
    catalog = ROOT / "upstream" / "incompetech.json"
    download(f"{SOURCE}/pieces.json", catalog)
    rows = json.loads(catalog.read_text())
    indexed = {row["isrc"]: row for row in rows}
    with ThreadPoolExecutor(max_workers=4) as pool:
        tracks = list(pool.map(prepare, (indexed[isrc] for isrc in ISRC)))
    manifest = {"title": "Contrastes", "catalog_rows": len(rows), "tracks": tracks}
    (ROOT / "demo.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    print(f"{len(rows)} fichas descargadas, {len(tracks)} pistas preparadas.")


if __name__ == "__main__":
    main()
