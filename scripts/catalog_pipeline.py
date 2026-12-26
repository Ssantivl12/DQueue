"""Rebuild independent music tables and report verified coverage by source."""

import argparse
import json
import shutil
import time
from datetime import UTC, datetime
from pathlib import Path

import duckdb
import httpx

from scripts import build_catalog as core
from scripts import build_genre_research as genre
from scripts import build_moods as moods
from scripts import fetch_catalog as files
from scripts import reference_datasets as research


def write_status(out, state, **updates):
    state.update(updates, updated_utc=datetime.now(UTC).isoformat())
    temp = out / "pipeline.next.json"
    temp.write_text(json.dumps(state, indent=2), encoding="utf-8")
    temp.replace(out / "pipeline.json")
    print(state["stage"], state.get("status"), flush=True)


def await_files(paths, timeout=3600):
    progress = None
    while True:
        remaining = [p for p in paths if not p.is_file()]
        if not remaining:
            return
        sizes = []
        for path in remaining:
            try:
                sizes.append(path.with_name(path.name + ".part").stat().st_size)
            except FileNotFoundError:
                sizes.append(0)
        if sizes != progress:
            progress, last = sizes, time.monotonic()
        elif time.monotonic() - last > timeout:
            raise TimeoutError(f"Download stalled. Resume with the normal pipeline: {remaining[0]}")
        time.sleep(15)


def run(root: Path, scope="full", offline=False, follow=False):
    raw, out = root / "raw", root / "built"
    out.mkdir(parents=True, exist_ok=True)
    state = {"scope": scope, "status": "running", "verified": [], "high_shards": 0}

    def step(name):
        write_status(out, state, stage=name)

    def acquire(group):
        step("verify_" + group)
        if follow:
            with httpx.Client(timeout=60) as client:
                await_files([p for _, p, _ in files.sources(client, raw, group)])
        files.download(root, group, offline=offline or follow)
        state["verified"].append(group)

    try:
        step("references")
        research.run(root, offline=offline or follow)
        state["verified"].append("references")
        acquire("sample")
        step("mood_sample")
        if (
            (out / "moods.parquet").exists()
            and not (out / "sample-moods.parquet").exists()
            and not (out / "mood-report.json").exists()
        ):
            shutil.copyfile(out / "moods.parquet", out / "sample-moods.parquet")
        core.build(root, "sample")
        acquire("genre")
        step("genres")
        genre.build(root)
        if scope in ("core", "full"):
            acquire("acoustic")
            step("acoustic")
            core.build(root, "features")
            step("genre_cross")
            genre.build(root)
            acquire("identity")
            step("identity")
            release = (raw / "musicbrainz.version").read_text().strip()
            state["musicbrainz"] = release
            marker = out / "identity.version"
            if not (
                marker.exists()
                and marker.read_text() == release
                and all(
                    (out / f"{n}.parquet").exists()
                    for n in ("isrc", "redirects", "identity", "ambiguous-isrc")
                )
            ):
                core.build(root, "identity")
                marker.write_text(release)
            else:
                core.build(root, "features")
        if scope == "full":
            if not follow:
                acquire("high")
            shards = []
            for path in moods.archives(root):
                step("high_" + path.name)
                if follow:
                    await_files([path], timeout=7200)
                shards.append(moods.stage(root, path))
                state["high_shards"] = len(shards)
            if follow:
                acquire("high")
            step("aggregate_moods")
            moods.consolidate(root, shards)
            core.build(root, "features")
            step("final_cross")
            genre.build(root)
        step("validate")
        verify(out)
    except Exception as exc:
        write_status(out, state, status="failed", error=type(exc).__name__)
        raise
    write_status(out, state, status="complete", stage="published")
    return state


def verify(out: Path):
    metrics = json.loads((out / "report.json").read_text())
    genre_metrics = json.loads((out / "genre-research.json").read_text())
    with duckdb.connect(config={"threads": 2, "memory_limit": "1200MB"}) as db:
        for table, expected in [
            ("features", metrics["recordings_with_features"]),
            ("genre-annotations", genre_metrics["recordings_with_genre_annotations"]),
            ("genre-research", genre_metrics["recordings_matched_to_acousticbrainz"]),
        ]:
            count = db.execute(
                "SELECT count(DISTINCT mbid) FROM read_parquet(?)", [str(out / f"{table}.parquet")]
            ).fetchone()[0]
            if not count or count != expected:
                raise ValueError(f"Inconsistent {table} report: {count} != {expected}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope", default="full", choices=["starter", "core", "full"])
    parser.add_argument("--root", type=Path, default=core.ROOT)
    kind = parser.add_mutually_exclusive_group()
    kind.add_argument("--offline", action="store_true", help="Use verified files on disk only")
    kind.add_argument(
        "--follow", action="store_true", help="Wait for separately launched downloads"
    )
    opts = parser.parse_args()
    run(opts.root.resolve(), opts.scope, opts.offline, opts.follow)
