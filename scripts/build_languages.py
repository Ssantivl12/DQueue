"""Build a conservative MusicBrainz lyric-language index, without network access.

Schema: https://github.com/metabrainz/musicbrainz-server/blob/master/admin/sql/CreateTables.sql
Performance: https://musicbrainz.org/relationship/a3005666-a872-32c3-ad06-98af558e99b0
Instrumental: https://musicbrainz.org/relationship-attribute/c031ed4f-c9bb-4394-8cf5-e8ce4db512ae
An absent row means unknown, not necessarily instrumental or language-free.
"""

import argparse
import tempfile
from pathlib import Path

import duckdb

from scripts.build_catalog import MB, ROOT, extract, verified

TABLES = {
    "work_language": 4, "language": 7, "l_recording_work": 9,
    "link": 11, "link_type": 16, "isrc": 5,
    "link_attribute": 3, "link_attribute_type": 8,
}
PERFORMANCE = "a3005666-a872-32c3-ad06-98af558e99b0"
INSTRUMENTAL = "c031ed4f-c9bb-4394-8cf5-e8ce4db512ae"


def sql_path(path: Path) -> str:
    return str(path.resolve()).replace("\\", "/").replace("'", "''")


def prepare_tables(directory: Path, raw: Path, extract_missing: bool) -> dict[str, Path]:
    paths = {name: directory / name for name in TABLES}
    missing = {name: path for name, path in paths.items() if not path.is_file()}
    if missing:
        if not extract_missing:
            raise FileNotFoundError(f"Missing tables: {', '.join(missing)}; use --extract-missing")
        directory.mkdir(parents=True, exist_ok=True)
        verified(raw / MB, raw / "musicbrainz.sha256")
        # Stage separately so interrupted extraction never looks complete.
        with tempfile.TemporaryDirectory(dir=directory) as temp:
            staged = {name: Path(temp) / name for name in missing}
            extract(raw / MB, staged)
            for name, path in staged.items():
                path.replace(paths[name])
    return paths


def build(paths: dict[str, Path], output: Path) -> int:
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="languages-", dir=output.parent) as temporary:
        temp = Path(temporary)
        con = duckdb.connect(str(temp / "stage.duckdb"))
        try:
            con.execute("SET threads = 2")
            con.execute("SET memory_limit = '1GB'")
            con.execute(f"SET temp_directory = '{sql_path(temp / 'spill')}'")
            for name, count in TABLES.items():
                columns = ", ".join(f"'c{i}': 'VARCHAR'" for i in range(count))
                con.execute(f"""CREATE VIEW {name} AS SELECT * FROM read_csv(
                    '{sql_path(paths[name])}', delim='\t', header=false,
                    columns={{{columns}}}, quote='', escape='', nullstr='\\N')""")
            # Materialize compact, disk-backed tables so the full dump is scanned once.
            con.execute("""
                CREATE TABLE codes AS
                SELECT upper(trim(c2)) AS isrc, min(c1::INTEGER) AS rid
                FROM isrc WHERE regexp_full_match(upper(trim(c2)), '[A-Z]{2}[A-Z0-9]{3}[0-9]{7}')
                GROUP BY 1 HAVING count(DISTINCT c1) = 1
            """)
            con.execute(f"""
                CREATE TABLE performances AS
                SELECT rw.c2::INTEGER AS rid, rw.c3::INTEGER AS wid,
                       rw.c1::INTEGER AS link_id
                FROM l_recording_work rw
                JOIN link l ON l.c0 = rw.c1
                JOIN link_type t ON t.c0 = l.c1
                WHERE t.c3 = '{PERFORMANCE}'
            """)
            con.execute(f"""
                CREATE TABLE instrumental AS
                SELECT DISTINCT a.c0::INTEGER AS link_id
                FROM link_attribute a JOIN link_attribute_type t ON t.c0 = a.c1
                WHERE t.c4 = '{INSTRUMENTAL}'
            """)
            con.execute("""
                CREATE TABLE work_lang AS
                SELECT w.c0::INTEGER AS wid, min(l.c3) AS lang
                FROM work_language w LEFT JOIN language l ON l.c0 = w.c1
                GROUP BY 1
                HAVING count(DISTINCT w.c1) = 1 AND count(l.c3) = count(*)
                   AND regexp_full_match(min(l.c3), '[a-z]{2}')
            """)
            con.execute("""
                CREATE TABLE recording_lang AS
                SELECT p.rid, min(w.lang) AS lang
                FROM performances p LEFT JOIN work_lang w ON p.wid = w.wid
                LEFT JOIN instrumental i ON p.link_id = i.link_id
                GROUP BY p.rid
                HAVING count(w.lang) = count(*) AND count(i.link_id) = 0
                   AND count(DISTINCT w.lang) = 1
            """)
            cursor = con.execute("""
                SELECT c.isrc, r.lang FROM codes c JOIN recording_lang r ON r.rid = c.rid
                ORDER BY c.isrc
            """)
            count = 0
            staging = temp / "languages.bin"
            with staging.open("wb") as stream:
                while rows := cursor.fetchmany(10000):
                    stream.write(b"".join((isrc + lang).encode("ascii") for isrc, lang in rows))
                    count += len(rows)
            staging.replace(output)
            return count
        finally:
            con.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tables", type=Path, default=ROOT / "built/language-tables")
    parser.add_argument("--raw", type=Path, default=ROOT / "raw")
    parser.add_argument("--output", type=Path, default=ROOT / "built/languages.bin")
    parser.add_argument("--extract-missing", action="store_true")
    args = parser.parse_args()
    print(f"Wrote {build(prepare_tables(args.tables, args.raw, args.extract_missing), args.output)} rows to {args.output}")


if __name__ == "__main__":
    main()
