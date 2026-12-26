"""Cross-reference shared gaps with local recording metadata, never with a private profile."""

import hashlib
import json
import re
import unicodedata
from collections import defaultdict

import duckdb

from dqueue.mobile_research import POOL


def fingerprint(code):
    return hashlib.sha256(f"{POOL}|{code}".encode()).hexdigest()


def normalized(text):
    return " ".join(re.findall(r"\w+", unicodedata.normalize("NFKC", text or "").casefold()))


def same_recording(first, second):
    return all(
        normalized(first[field]) and normalized(first[field]) == normalized(second[field])
        for field in ("title", "artist")
    )


def decide(candidates, sources, links=()):
    linked = {row["mbid"] for row in links if row["mbid"]}
    if len(linked) > 1:
        return None
    evidence = [row for row in sources if row["duration_ms"] and row["duration_ms"] > 0]
    if len(candidates) < 2:
        return None
    if linked and not any(c["mbid"] in linked for c in candidates):
        return None
    if len({row["provider"] for row in links if row["mbid"]}) >= 2:
        candidate = next(c for c in candidates if c["mbid"] in linked)
        if (
            candidate["duration_ms"]
            and evidence
            and all(
                same_recording(candidate, row)
                and (
                    not row["duration_ms"]
                    or abs(row["duration_ms"] - candidate["duration_ms"]) <= 1500
                )
                for row in sources
            )
        ):
            return candidate
    if any(
        not row["duration_ms"] and not any(same_recording(option, row) for option in candidates)
        for row in sources
    ):
        return None
    winners = []
    for row in evidence:
        compatible = [
            option
            for option in candidates
            if same_recording(row, option)
            and option["duration_ms"]
            and abs(option["duration_ms"] - row["duration_ms"]) <= 1500
        ]
        if len(compatible) != 1:
            continue
        winner = compatible[0]
        if any(
            other != winner
            and (not other["duration_ms"] or abs(other["duration_ms"] - row["duration_ms"]) <= 3000)
            for other in candidates
        ):
            continue
        winners.append(winner)
    if not winners or any(w != winners[0] for w in winners):
        return None
    winner = winners[0]
    if linked and winner["mbid"] not in linked:
        return None
    if any(
        abs(row["duration_ms"] - winner["duration_ms"]) > 3000 or not same_recording(winner, row)
        for row in evidence
    ):
        return None
    return winner


def public_codes(db, root, keys):
    raw = root.parent / "raw" / "metadata"
    sources = []
    for name in ("isrc", "ambiguous-isrc"):
        path = root / f"{name}.parquet"
        if path.exists():
            db.read_parquet(str(path)).create_view(name.replace("-", "_"))
            sources.append(f"SELECT isrc, '{name}' origin FROM {name.replace('-', '_')}")
    if any(raw.glob("TalkPlayData-*-Track-Metadata-*.parquet")):
        tracks = db.read_parquet(
            str(raw / "TalkPlayData-*-Track-Metadata-*.parquet"), union_by_name=True, filename=True
        )
        if "duration" not in tracks.columns:
            tracks = tracks.project("*, NULL::INTEGER as duration")
        tracks.create_view("talkplay")
        sources.append("SELECT unnest(ISRC), 'talkplay' FROM talkplay")
    if (raw / "song_extra_info.csv").exists() and (raw / "songs.csv").exists():
        db.read_csv(str(raw / "song_extra_info.csv"), all_varchar=True).create_view("kkbox")
        db.read_csv(str(raw / "songs.csv"), all_varchar=True).create_view("songs")
        sources.append("SELECT isrc, 'kkbox' FROM kkbox")
    if (raw / "independent.csv").exists():
        db.read_csv(str(raw / "independent.csv"), all_varchar=True).create_view("independent")
        sources.append("SELECT upper(replace(trim(isrc),'-','')), 'independent' FROM independent")
    if (raw / "wikidata.csv").exists():
        db.read_csv(str(raw / "wikidata.csv"), all_varchar=True).create_view("wikidata")
        sources.append("SELECT isrc, 'wikidata' FROM wikidata")
    if any((root / "submitted").glob("*.tar.csv")):
        db.read_csv(str(root / "submitted" / "*.tar.csv"), all_varchar=True).create_view(
            "submitted"
        )
        sources.append("SELECT isrc, 'submitted' FROM submitted")
    if not sources:
        return {}
    rows = db.execute(
        f"""
        SELECT DISTINCT code,origin FROM ({" UNION ALL ".join(sources)}) AS codes(code,origin)
        WHERE regexp_full_match(code,'[A-Z]{{2}}[A-Z0-9]{{3}}[0-9]{{7}}')
        AND sha256(? || '|' || code) IN (SELECT unnest(?))
        """,
        [POOL, keys],
    ).fetchall()
    origins = defaultdict(list)
    for code, origin in rows:
        origins[code].append(origin)
    return {code: sorted(names) for code, names in origins.items() if "isrc" not in names}


def metadata(db, root, origins):
    result = {
        code: {"origins": names, "candidates": [], "sources": [], "links": []}
        for code, names in origins.items()
    }
    if not result:
        return result
    if any("wikidata" in names for names in origins.values()):
        rows = db.execute(
            """
            SELECT DISTINCT isrc,item,try_cast(mbid AS UUID) FROM wikidata
            WHERE isrc IN (SELECT unnest(?)) ORDER BY 1,2,3""",
            [list(result)],
        ).fetchall()
        for code, item, mbid in rows:
            if re.fullmatch(r"https?://www.wikidata.org/entity/Q[0-9]+", item or ""):
                result[code]["links"].append(
                    {
                        "mbid": str(mbid) if mbid else None,
                        "provider": "wikidata",
                        "source": item.replace("http:", "https:"),
                    }
                )
    if any("submitted" in names for names in origins.values()):
        rows = db.execute(
            """
            SELECT isrc,try_cast(mbid AS UUID),title,artist,median(try_cast(duration_ms as INTEGER))::INTEGER
            FROM submitted WHERE isrc IN (SELECT unnest(?))
            GROUP BY 1,2,3,4 ORDER BY 1,2,3,4""",
            [list(result)],
        ).fetchall()
        for code, mbid, title, artist, duration in rows:
            if not (mbid and title and artist and duration and duration > 0):
                continue
            source = f"https://acousticbrainz.org/{mbid}"
            result[code]["links"].append(
                {"mbid": str(mbid), "provider": "acousticbrainz", "source": source}
            )
            result[code]["sources"].append(
                {
                    "isrc": code,
                    "title": title,
                    "artist": artist,
                    "duration_ms": duration,
                    "source": source,
                }
            )
    if any("ambiguous-isrc" in names for names in origins.values()):
        db.read_parquet(str(root / "identity.parquet")).create_view("names")
        rows = db.execute(
            """
            SELECT DISTINCT a.isrc,a.mbid,n.title,n.artist,n.duration_ms
            FROM ambiguous_isrc a LEFT JOIN names n USING (mbid)
            WHERE a.isrc IN (SELECT unnest(?)) ORDER BY 1,2""",
            [list(result)],
        ).fetchall()
        for code, mbid, title, artist, duration in rows:
            result[code]["candidates"].append(
                {
                    "isrc": code,
                    "mbid": str(mbid),
                    "title": title,
                    "artist": artist,
                    "duration_ms": duration,
                }
            )
    if any("kkbox" in names for names in origins.values()):
        rows = db.execute(
            """
            SELECT DISTINCT k.isrc,k.name,s.artist_name,try_cast(s.song_length AS INTEGER)
            FROM kkbox k JOIN songs s USING (song_id)
            WHERE k.isrc IN (SELECT unnest(?)) ORDER BY 1,2,3,4""",
            [list(result)],
        ).fetchall()
        for code, title, artist, duration in rows:
            if title and artist and duration and duration > 0:
                result[code]["sources"].append(
                    {
                        "isrc": code,
                        "title": title,
                        "artist": artist,
                        "duration_ms": duration,
                        "source": "https://www.kaggle.com/datasets/bvmadduluri/wsdm-kkbox",
                    }
                )
    if any("talkplay" in names for names in origins.values()):
        rows = db.execute(
            """
            SELECT DISTINCT code,track_name[1],array_to_string(artist_name, ', '),
                try_cast(duration AS INTEGER), filename
            FROM (
                SELECT unnest(ISRC) AS code,track_name,artist_name,duration,filename
                FROM talkplay WHERE len(track_name)=1 AND len(artist_name)>0
            ) WHERE code IN (SELECT unnest(?)) ORDER BY 1,2,3,4,5""",
            [list(result)],
        ).fetchall()
        for code, title, artist, duration, filename in rows:
            dataset = re.search(r"TalkPlayData-[A-Za-z0-9]+-Track-Metadata", filename)[0]
            result[code]["sources"].append(
                {
                    "isrc": code,
                    "title": title,
                    "artist": artist,
                    "duration_ms": duration,
                    "source": f"https://huggingface.co/datasets/talkpl-ai/{dataset}",
                }
            )
    if any("independent" in names for names in origins.values()):
        rows = db.execute(
            """
            SELECT DISTINCT upper(replace(trim(isrc),'-','')) code,title,artist,
                try_cast(duration_ms AS INTEGER),source FROM independent
            WHERE code IN (SELECT unnest(?)) AND starts_with(source,'https://')
            ORDER BY 1,2,3,4,5""",
            [list(result)],
        ).fetchall()
        for code, title, artist, duration, source in rows:
            if title and artist and duration and duration > 0:
                result[code]["sources"].append(
                    {
                        "isrc": code,
                        "title": title,
                        "artist": artist,
                        "duration_ms": duration,
                        "source": source,
                    }
                )
    links = [link for item in result.values() for link in item["links"] if link["mbid"]]
    if links and (root / "redirects.parquet").exists():
        db.read_parquet(str(root / "redirects.parquet")).create_view("redirects")
        canonical = dict(
            db.execute(
                """
            SELECT old_mbid::VARCHAR,mbid::VARCHAR FROM redirects
            WHERE old_mbid IN (SELECT unnest(?::UUID[]))""",
                [sorted({link["mbid"] for link in links})],
            ).fetchall()
        )
        for link in links:
            link["mbid"] = canonical.get(link["mbid"], link["mbid"])
    return result


def identify(reply, root):
    if reply["namespace"] != POOL:
        raise ValueError("Solo se permite el catálogo común")
    keys = [item["key"] for item in reply["items"] if item["coded"]]
    with duckdb.connect(config={"threads": 3, "memory_limit": "1200MB"}) as db:
        origins = public_codes(db, root, keys) if keys else {}
        index = metadata(db, root, origins)
    for item in index.values():
        item["musicbrainz"] = decide(item["candidates"], item["sources"], item["links"])
        if item["candidates"]:
            item["status"] = "resolved" if item["musicbrainz"] else "ambiguous"
        elif not item["sources"]:
            item["status"] = "code_only"
        else:
            first = item["sources"][0]
            lengths = [r["duration_ms"] for r in item["sources"] if r["duration_ms"]]
            conflict = (lengths and max(lengths) - min(lengths) > 3000) or any(
                not same_recording(first, row) for row in item["sources"]
            )
            item["status"] = "conflict" if conflict else "identified"
    return index


def save_index(root, index):
    marker = root / "identity.version"
    version = marker.read_text().strip() if marker.exists() else None
    path = root / "research-identities.json"
    temp = path.with_suffix(".tmp")
    temp.write_text(
        json.dumps({"version": version, "codes": index}, sort_keys=True), encoding="utf8"
    )
    temp.replace(path)


def load_index(root, namespace):
    path = root / "research-identities.json"
    if namespace != POOL or not path.is_file():
        return {}
    marker = root / "identity.version"
    version = marker.read_text().strip() if marker.exists() else None
    index = json.loads(path.read_text(encoding="utf8"))
    if version != index["version"]:
        return {}
    return {fingerprint(code): dict(item, isrc=code) for code, item in index["codes"].items()}
