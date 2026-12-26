"""Download public metadata releases, resuming interrupted archives before verifying them."""

import argparse
import hashlib
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx

from scripts.build_catalog import AB, MB, PARTS, ROOT, SAMPLE
from scripts.build_genre_research import CHECKSUMS

BASE = "https://data.metabrainz.org/pub/musicbrainz"
ACOUSTIC = BASE + "/acousticbrainz/dumps"
MUSIC = BASE + "/data/fullexport"
GENRE = "https://zenodo.org/records/2553414/files"
HIGH = "acousticbrainz-highlevel-json-20220623"


def digest(path: Path, expected: str) -> bool:
    with path.open("rb") as stream:
        return (
            hashlib.file_digest(stream, "sha256" if len(expected) == 64 else "md5").hexdigest()
            == expected
        )


def fetch(client, url: str, dest: Path, checksum: str) -> None:
    dest.parent.mkdir(exist_ok=True, parents=True)
    if dest.is_file():
        if not digest(dest, checksum):
            raise ValueError(
                f"Checksum mismatch in existing file {dest}. Quarantine it before retrying."
            )
        return
    temp = dest.with_name(dest.name + ".part")
    for attempt in range(5):
        offset = temp.stat().st_size if temp.exists() else 0
        if offset and digest(temp, checksum):
            break
        try:
            headers = {"Range": f"bytes={offset}-"} if offset else {}
            with client.stream("GET", url, headers=headers) as response:
                response.raise_for_status()
                partial = response.status_code == 206
                if partial and not response.headers.get("Content-Range", "").startswith(
                    f"bytes {offset}-"
                ):
                    raise ValueError(f"Bad range at {offset} for {url}")
                with temp.open("ab" if partial else "wb") as stream:
                    for block in response.iter_bytes(1024 * 1024):
                        stream.write(block)
            if digest(temp, checksum):
                break
            raise ValueError(f"Bad checksum: {temp}. Quarantine the incomplete file and retry.")
        except httpx.HTTPError as exc:
            print(f"{dest.name}: {exc}", flush=True)
            if attempt == 4:
                raise
            time.sleep(2**attempt)
    temp.replace(dest)
    print(f"Verified {dest.name} ({dest.stat().st_size:,} bytes)", flush=True)


def manifest(client, url: str, dest: Path, pattern: str) -> dict:
    data = (
        dest.read_text(encoding="ascii")
        if dest.exists()
        else client.get(url).raise_for_status().text
    )
    files = {}
    for line in data.splitlines():
        if not line.strip():
            continue
        checksum, name = line.split(maxsplit=1)
        name = name.lstrip("*")
        if re.fullmatch(pattern, name) and re.fullmatch("[0-9a-f]{64}", checksum):
            files[name] = checksum
    if not files:
        raise ValueError(f"No eligible files in {url}")
    if not dest.exists():
        dest.write_text(data, encoding="ascii")
    return files


def sources(client, raw: Path, group: str):
    if group == "genre":
        for (source, split), checksum in CHECKSUMS.items():
            name = f"acousticbrainz-mediaeval-{source}-{split}.tsv.bz2"
            yield f"{GENRE}/{name}?download=1", raw / "genre" / name, checksum
        return
    if group == "identity":
        pin = raw / "musicbrainz.version"
        if not pin.exists() and any(raw.glob("mbdump.tar.bz2*")):
            raise ValueError("Missing MusicBrainz release pin for existing archives")
        release = (
            pin.read_text()
            if pin.exists()
            else client.get(f"{MUSIC}/LATEST").raise_for_status().text
        ).strip()
        if not re.fullmatch(r"\d{8}-\d{6}", release):
            raise ValueError("Invalid MusicBrainz release")
        if not pin.exists():
            pin.write_text(release + "\n", encoding="ascii")
        base = f"{MUSIC}/{release}"
        files = manifest(client, f"{base}/SHA256SUMS", raw / "musicbrainz.sha256", re.escape(MB))
        yield f"{base}/{MB}", raw / MB, files[MB]
        return
    key, directory, pattern = {
        "acoustic": ("acousticbrainz", AB, rf"{AB}-(rhythm|tonal|lowlevel)\.tar\.zst"),
        "sample": (
            "acousticbrainz-sample",
            "acousticbrainz-sample-json-20220623",
            re.escape(SAMPLE),
        ),
        "high": ("acousticbrainz-high", HIGH, rf"{HIGH}-[0-9]+\.tar\.zst"),
    }[group]
    base = f"{ACOUSTIC}/{directory}"
    files = manifest(client, f"{base}/sha256sums", raw / f"{key}.sha256", pattern)
    if group == "acoustic" and len(files) != len(PARTS):
        raise ValueError("Incomplete acoustic manifest")
    if group == "high" and len(files) != 30:
        raise ValueError("Incomplete high-level manifest for 20220623")
    for name, checksum in sorted(files.items(), key=lambda f: (len(f[0]), f[0])):
        yield f"{base}/{name}", raw / name, checksum


def download(root: Path, group: str, jobs=2, offline=False):
    raw = root / "raw"
    raw.mkdir(parents=True, exist_ok=True)

    def missing(request):
        raise FileNotFoundError(f"Missing offline source {request.url}")

    with httpx.Client(
        timeout=100,
        follow_redirects=True,
        headers={"Accept-Encoding": "identity"},
        transport=httpx.MockTransport(missing) if offline else None,
    ) as client:
        files = list(sources(client, raw, group))
        with ThreadPoolExecutor(jobs) as pool:
            tasks = [
                pool.submit(fetch, client, url, dest, checksum) for url, dest, checksum in files
            ]
            for task in tasks:
                task.result()
    receipt = [
        {
            "url": url,
            "path": str(dest.relative_to(raw)),
            "checksum": checksum,
            "bytes": dest.stat().st_size,
        }
        for url, dest, checksum in files
    ]
    (raw / f"{group}.json").write_text(json.dumps(receipt, indent=2), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("group", choices=["genre", "sample", "acoustic", "identity", "high"])
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--jobs", type=int, choices=range(1, 5), default=2)
    options = parser.parse_args()
    download(options.root, options.group, options.jobs)
