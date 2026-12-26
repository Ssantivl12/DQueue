"""Join verified MetaBrainz releases without installing a MusicBrainz server."""

import argparse
import bz2
import csv
import hashlib
import json
import re
import shutil
import tarfile
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

import duckdb
import zstandard

ROOT = Path(__file__).resolve().parents[1] / "data/catalog"
AB = "acousticbrainz-lowlevel-features-20220623"
SAMPLE = "acousticbrainz-highlevel-sample-json-20220623-0.tar.zst"
MB = "mbdump.tar.bz2"
PARTS = {
    "rhythm": """case when bpm between 35 and 260 then round(bpm, 2) end as tempo,
                 case when onset_rate >= 0 and isfinite(onset_rate)
                 then round(onset_rate, 3) end as onset_rate,
                 case when danceability >= 0 and isfinite(danceability)
                 then round(danceability, 3) end as ab_danceability""",
    "lowlevel": """case when average_loudness between 0 and 1
                   then round(average_loudness, 5) end as ab_loudness,
                   case when dynamic_complexity >= 0 and isfinite(dynamic_complexity)
                   then round(dynamic_complexity, 3) end as dynamic_complexity""",
    "tonal": """case when key_key in ('A','A#','B','C','C#','D','D#','E','F','F#','G','G#')
                then key_key end as musical_key,
                case when key_scale in ('major','minor') then key_scale end as scale""",
}
MOODS = ("acoustic", "aggressive", "electronic", "happy", "party", "relaxed", "sad")
ISO = re.compile(r"[A-Z]{2}[A-Z0-9]{3}[0-9]{7}")


@contextmanager
def members(path: Path):
    decoder = zstandard.open if path.suffix == ".zst" else bz2.open
    with (
        decoder(path, "rb") as stream,
        tarfile.open(fileobj=stream, mode="r|", bufsize=128 * 1024) as archive,
    ):
        yield archive


def verified(path: Path, sums: Path) -> str:
    expected = {
        name.lstrip("*"): checksum
        for checksum, name in (line.split(maxsplit=1) for line in sums.read_text().splitlines())
    }[path.name]
    with path.open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if actual != expected:
        raise ValueError(f"Invalid SHA256 for {path}")
    return actual


def extract(path: Path, targets: dict[str, Path]) -> None:
    hits = set()
    with members(path) as archive:
        for member in archive:
            name = Path(member.name).name
            if member.isfile() and name in targets:
                with archive.extractfile(member) as original, targets[name].open("wb") as copy:
                    shutil.copyfileobj(original, copy, 1024 * 1024)
                hits.add(name)
                if hits == targets.keys():
                    break
    if hits != targets.keys():
        raise ValueError(f"Missing files {targets.keys() - hits} in {path}")


def stage_features(con, raw: Path, out: Path, name: str) -> int:
    source = raw / f"{AB}-{name}.tar.zst"
    csv_path = out / f"{AB}-{name}.csv"
    output = out / f"{name}.parquet"
    counts = out / f"{name}-rows.csv"
    staging = out / f"{name}.next.parquet"
    rows = f"read_csv('{csv_path}', header=true, nullstr=['','nan','None'], sample_size=120000)"
    if not (output.is_file() and counts.is_file()):
        verified(source, raw / "acousticbrainz.sha256")
        extract(source, {csv_path.name: csv_path})
        con.execute(f"""
            COPY (SELECT try_cast(mbid AS UUID) AS mbid, {PARTS[name]}
            FROM {rows}
            WHERE submission_offset = 0 AND try_cast(mbid AS UUID) IS NOT NULL)
            TO '{staging}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """)
        con.execute(f"COPY (SELECT count(*) AS submissions FROM {rows}) TO '{counts}' (HEADER)")
        staging.replace(output)
        csv_path.unlink()
    with counts.open() as stream:
        return int(next(csv.DictReader(stream))["submissions"])


def sample_moods(con, raw: Path, out: Path) -> None:
    source = raw / SAMPLE
    verified(source, raw / "acousticbrainz-sample.sha256")
    output = out / "sample.csv"
    staging = out / "moods.next.parquet"
    with output.open("w", newline="", encoding="utf-8") as stream, members(source) as archive:
        writer = csv.writer(stream)
        writer.writerow(["mbid", "title", "artist", "isrc", *MOODS])
        for member in archive:
            archive.members.clear()
            if not member.isfile() or not member.name.endswith("-0.json"):
                continue
            item = json.load(archive.extractfile(member))
            tags = (item.get("metadata") or {}).get("tags") or {}
            high = item.get("highlevel") or {}

            def tag(name: str, tags: dict = tags) -> str:
                values = tags.get(name, [])
                return values[0] if values and isinstance(values[0], str) else ""

            isrc = tag("isrc").replace("-", "").strip().upper()
            writer.writerow(
                [
                    Path(member.name).name[:-7],
                    tag("title"),
                    tag("artist"),
                    isrc if ISO.fullmatch(isrc) else "",
                    *(
                        (((high.get(f"mood_{mood}") or {}).get("all")) or {}).get(mood)
                        for mood in MOODS
                    ),
                ]
            )
    con.execute(f"""
        COPY (SELECT try_cast(mbid AS UUID) AS mbid, title, artist, isrc AS submitted_isrc,
                     {",".join(f"case when try_cast({mood} AS DOUBLE) between 0 and 1 then {mood}::DOUBLE end AS {mood}" for mood in MOODS)}
        FROM read_csv('{output}', header=true, all_varchar=true)
        WHERE try_cast(mbid AS UUID) IS NOT NULL)
        TO '{staging}' (FORMAT PARQUET, COMPRESSION ZSTD)
    """)
    staging.replace(out / "sample-moods.parquet")
    shutil.copyfile(out / "sample-moods.parquet", staging)
    staging.replace(out / "moods.parquet")
    output.unlink()


def core_identity(con, raw: Path, out: Path) -> None:
    verified(raw / MB, raw / "musicbrainz.sha256")
    with TemporaryDirectory(dir=out) as stage_dir:
        names = ("recording", "artist_credit", "isrc", "recording_gid_redirect")
        paths = {name: Path(stage_dir) / f"{name}.tsv" for name in names}
        extract(raw / MB, paths)
        materialize_identity(con, paths, out)


def materialize_identity(con, paths: dict[str, Path], out: Path) -> None:
    def tsv(name: str) -> str:
        with paths[name].open("rb") as stream:
            count = stream.readline().count(b"\t") + 1
        names = [f"column{i}" for i in range(count)]
        return (
            f"read_csv('{paths[name]}', delim='\t', names={names}, header=false, all_varchar=true, "
            f"quote='', escape='', nullstr='\\N', sample_size=100000)"
        )

    con.execute(f"""
        CREATE TABLE recordings AS
        SELECT column0::INTEGER AS rid, column1::UUID AS mbid,
               column2 AS title, column3::INTEGER AS credit,
               try_cast(column4 AS INTEGER) AS duration_ms
        FROM {tsv("recording")};
        CREATE TABLE redirects AS
        SELECT column0::UUID AS mbid, column1::INTEGER AS rid FROM {tsv("recording_gid_redirect")};
        CREATE TABLE credits AS
        SELECT column0::INTEGER AS id, column1 AS artist FROM {tsv("artist_credit")};
        CREATE TABLE codes AS
        SELECT column1::INTEGER AS rid, upper(replace(trim(column2), '-', '')) AS isrc FROM {tsv("isrc")};
    """)
    con.execute(f"""
        COPY (
            WITH unique_isrcs AS (
                SELECT isrc, min(rid) AS rid FROM codes
                WHERE regexp_full_match(isrc, '[A-Z]{{2}}[A-Z0-9]{{3}}[0-9]{{7}}')
                GROUP BY isrc HAVING min(rid) = max(rid)
            )
            SELECT isrc, r.mbid FROM unique_isrcs JOIN recordings r USING (rid) ORDER BY isrc
        ) TO '{out / "isrc.next.parquet"}' (FORMAT PARQUET, COMPRESSION ZSTD);
        COPY (
            WITH ambiguous AS (
                SELECT isrc FROM codes
                WHERE regexp_full_match(isrc, '[A-Z]{{2}}[A-Z0-9]{{3}}[0-9]{{7}}')
                GROUP BY isrc HAVING min(rid) <> max(rid)
            )
            SELECT DISTINCT c.isrc, r.mbid FROM codes c
            JOIN ambiguous USING (isrc) JOIN recordings r USING (rid)
            ORDER BY c.isrc, r.mbid
        ) TO '{out / "ambiguous-isrc.next.parquet"}' (FORMAT PARQUET, COMPRESSION ZSTD);
        COPY (
            SELECT r.mbid, r.title, c.artist, r.duration_ms
            FROM recordings r LEFT JOIN credits c ON r.credit=c.id ORDER BY r.mbid
        ) TO '{out / "identity.next.parquet"}' (FORMAT PARQUET, COMPRESSION ZSTD);
        COPY (
            SELECT d.mbid AS old_mbid,r.mbid FROM redirects d JOIN recordings r USING (rid)
            ORDER BY d.mbid
        ) TO '{out / "redirects.next.parquet"}' (FORMAT PARQUET, COMPRESSION ZSTD);
    """)
    for name in ("identity", "redirects", "ambiguous-isrc", "isrc"):
        (out / f"{name}.next.parquet").replace(out / f"{name}.parquet")


def build(root: Path, phase: str) -> None:
    raw, out = root / "raw", root / "built"
    out.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect()
    con.execute("SET threads=2; SET memory_limit='1700MB'; SET preserve_insertion_order=false")
    sums = {}
    if phase == "identity" or (
        phase == "all" and (raw / MB).is_file() and not (out / "isrc.parquet").is_file()
    ):
        with (
            TemporaryDirectory(dir=out) as database_dir,
            duckdb.connect(str(Path(database_dir) / "catalog.duckdb")) as identity,
        ):
            identity.execute(
                "SET threads=2; SET memory_limit='2100MB'; SET preserve_insertion_order=false"
            )
            core_identity(identity, raw, out)
    if phase == "identity":
        if not (out / "features.parquet").exists():
            return
        phase = "features"
    if phase in {"sample", "all"} and not (out / "moods.parquet").exists():
        sample_moods(con, raw, out)
    for part in PARTS:
        source = raw / f"{AB}-{part}.tar.zst"
        if source.is_file() and phase in {"features", "all"}:
            sums[part] = stage_features(con, raw, out, part)
    available = [part for part in PARTS if (out / f"{part}.parquet").exists()]
    for part in available:
        if part not in sums:
            with (out / f"{part}-rows.csv").open() as stream:
                sums[part] = int(next(csv.DictReader(stream))["submissions"])
    keys = [*available]
    if (out / "moods.parquet").exists():
        keys.append("moods")
    if not keys:
        raise ValueError("No complete archives available.")
    schemas = {key: con.read_parquet(str(out / f"{key}.parquet")).columns[1:] for key in keys}
    output = out / "features.next.parquet"
    with TemporaryDirectory(dir=out) as partitions:
        for index in range(16):
            lower = UUID(int=index << 124)
            upper = UUID(int=((index + 1) << 124) - 1)
            relations = []
            for name in keys:
                columns = ",".join(
                    f"case when min({column}) = max({column}) then min({column}) end as {column}"
                    for column in schemas[name]
                )
                relations.append(
                    f"(SELECT mbid, {columns} FROM read_parquet('{out / f'{name}.parquet'}') "
                    f"WHERE mbid BETWEEN '{lower}'::UUID AND '{upper}'::UUID GROUP BY mbid) {name}"
                )
            sources = " FULL OUTER JOIN ".join(
                [relations[0], *(f"{rel} USING (mbid)" for rel in relations[1:])]
            )
            path = Path(partitions) / f"{index:02}.parquet"
            con.execute(f"""
                COPY (SELECT * FROM {sources} ORDER BY mbid) TO '{path}'
                (FORMAT PARQUET, COMPRESSION ZSTD)
            """)
        con.execute(f"""
            COPY (SELECT * FROM read_parquet('{partitions}/*.parquet')) TO '{output}'
            (FORMAT PARQUET, COMPRESSION ZSTD)
        """)
    report = read_report(con, out, output, keys, sums)
    if (out / "mood-report.json").exists():
        report["mood_aggregation"] = json.loads((out / "mood-report.json").read_text())
    if (out / "redirects.parquet").is_file():
        report["additional_recordings_with_features_and_isrc"] = write_feature_redirects(
            con, out, output
        )
    output.replace(out / "features.parquet")
    save_report(out, report)
    con.close()


def save_report(out: Path, report: dict) -> None:
    temporary = out / "report.next.json"
    temporary.write_text(json.dumps(report, indent=2) + "\n")
    temporary.replace(out / "report.json")
    print(json.dumps(report, indent=2))


def write_feature_redirects(con, out: Path, features: Path) -> int:
    staging = out / "feature-redirects.next.parquet"
    con.execute(f"""
        COPY (
            SELECT r.mbid, min(r.old_mbid) AS old_mbid FROM read_parquet('{out / "redirects.parquet"}') r
            SEMI JOIN read_parquet('{features}') f ON r.old_mbid = f.mbid
            ANTI JOIN read_parquet('{features}') d USING (mbid)
            GROUP BY r.mbid HAVING min(r.old_mbid) = max(r.old_mbid)
            ORDER BY r.mbid
        ) TO '{staging}' (FORMAT PARQUET, COMPRESSION ZSTD)
    """)
    linked = con.execute(
        "SELECT count(*) FROM read_parquet(?) SEMI JOIN read_parquet(?) USING (mbid)",
        [str(staging), str(out / "isrc.parquet")],
    ).fetchone()[0]
    staging.replace(out / "feature-redirects.parquet")
    return linked


def read_report(con, out, features, keys, sums):
    columns = [
        row[0]
        for row in con.execute("DESCRIBE SELECT * FROM read_parquet(?)", [str(features)]).fetchall()
    ]
    metrics = [
        "tempo",
        "onset_rate",
        "ab_danceability",
        "ab_loudness",
        "dynamic_complexity",
        "musical_key",
        *MOODS,
    ]
    names = [value for value in metrics if value in columns]
    aggregations = ["count(*)", "count(DISTINCT mbid)", *(f"count({name})" for name in names)]
    counts = con.execute(
        f"SELECT {','.join(aggregations)} FROM read_parquet(?)",
        [str(features)],
    ).fetchone()
    if counts[0] != counts[1]:
        raise ValueError("The joined catalog contains duplicate recording MBIDs.")
    identities, isrcs, with_isrc, with_identity = None, None, None, None
    if (out / "identity.parquet").exists():
        identities = con.execute(
            "SELECT count(*) FROM read_parquet(?)", [str(out / "identity.parquet")]
        ).fetchone()[0]
        isrcs, with_isrc = con.execute(
            """
            SELECT count(*), count(DISTINCT i.mbid) FILTER (WHERE f.mbid IS NOT NULL)
            FROM read_parquet(?) i LEFT JOIN read_parquet(?) f USING (mbid)
        """,
            [str(out / "isrc.parquet"), str(features)],
        ).fetchone()
        with_identity = con.execute(
            "SELECT count(*) FROM read_parquet(?) JOIN read_parquet(?) USING (mbid)",
            [str(out / "identity.parquet"), str(features)],
        ).fetchone()[0]
    return {
        "recordings_with_features": counts[0],
        "sources_joined": keys,
        "submissions_per_archive": sums,
        "field_coverage": dict(zip(names, counts[2:], strict=True)),
        "identity_recordings": identities,
        "unambiguous_isrc_codes": isrcs,
        "recordings_with_features_and_isrc": with_isrc,
        "recordings_with_features_and_identity": with_identity,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--phase", choices=("sample", "features", "identity", "all"), default="all")
    options = parser.parse_args()
    build(options.root.resolve(), options.phase)
