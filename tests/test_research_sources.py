import json

import duckdb
import pytest

from dqueue.mobile_research import POOL
from scripts.research import resolve
from scripts.research_sources import decide, fingerprint, identify, save_index
from scripts.research_submissions import submission

A = "USUAN2100030"
B = "USUAN2100031"
C = "USUAN2100032"


def pending(*codes):
    return {
        "namespace": POOL,
        "items": [
            {
                "key": fingerprint(code),
                "coded": True,
                "missing": ["tempo"],
                "days": 1,
                "previous": 0,
            }
            for code in codes
        ],
    }


def recording(duration, title="Song", artist="Singer"):
    return {"title": title, "artist": artist, "duration_ms": duration}


def test_disagreement_near_tie_and_missing_length_are_not_decisive():
    first = recording(210000)
    second = recording(218000)
    external = recording(210500, "SONG", "singer")
    assert decide([first, second], [external]) == first
    for other in (recording(None), recording(213500), recording(210000, "Song (live)")):
        assert decide([first, other], [external]) is None
    for conflict in (second, recording(210100, "Song - remix"), recording(210100, artist="Cover")):
        assert decide([first, second], [external, conflict]) is None
    assert decide([first, second], [recording(None)]) is None


def test_near_tie_requires_agreeing_direct_links():
    options = [dict(recording(210000), mbid="a"), dict(recording(210500), mbid="b")]
    evidence = [recording(210100)]
    link = {"provider": "wikidata", "mbid": "a"}
    second = {"provider": "acousticbrainz", "mbid": "a"}
    assert decide(options, evidence, [link, link]) is None
    assert decide(options, evidence, [link, second]) == options[0]
    assert decide(options, evidence, [link, dict(second, mbid="b")]) is None
    assert decide(options, [recording(210100, "Song (live)")], [link, second]) is None


def test_submissions_drop_unrelated_tags_and_multivalued_isrc():
    mbid = "20000000-1234-1234-1234-123456789abc"
    tags = {
        "title": ["Song"],
        "artist": ["Singer"],
        "file_name": ["private"],
        "isrc": [A],
        "musicbrainz_recordingid": [mbid],
    }
    item = {"metadata": {"tags": tags, "audio_properties": {"length": 211.752}}}
    assert submission(json.dumps(item).encode()) == (A, mbid, "Song", "Singer", 211752)
    tags["isrc"].append(B)
    assert submission(json.dumps(item).encode()) is None


def test_supplement_is_local_and_shared_only(tmp_path):
    root = tmp_path / "built"
    root.mkdir()
    raw = tmp_path / "raw" / "metadata"
    raw.mkdir(parents=True)
    (root / "identity.version").write_text("first")
    with duckdb.connect() as db:
        for view, rows in {
            "isrc": f"SELECT '{A}' isrc, 1 mbid",
            "ambiguous-isrc": f"SELECT '{B}' isrc, unnest([2,3]) mbid",
            "identity": "SELECT unnest([1,2,3]) mbid,'Song' title,'Singer' artist,unnest([220000,210000,218000]) duration_ms",
        }.items():
            db.execute(f"COPY ({rows}) TO '{root / (view + '.parquet')}' (FORMAT PARQUET)")
        db.execute(f"""COPY (SELECT ['{C}'] ISRC, ['Name'] track_name, ['Artist'] artist_name, 'sensitive' track_id)
                    TO '{raw / "TalkPlayData-Extra-Track-Metadata-0.parquet"}' (FORMAT PARQUET)""")
    (raw / "independent.csv").write_text(
        "isrc,title,artist,duration_ms,source,account\n"
        f"{A},Song,Singer,220000,https://example.org/a,sensitive\n"
        "us-uan-21-00031,Song,Singer,210100,https://example.org/b,sensitive\n"
    )
    reply = pending(A, B, C)
    index = identify(reply, root)
    assert set(index) == {B, C}
    assert index[B]["status"] == "resolved"
    assert index[C]["status"] == "identified"
    save_index(root, index)
    text = (root / "research-identities.json").read_text()
    assert "sensitive" not in text and fingerprint(B) not in text
    rows = resolve(reply, root, 0, 20)["items"]
    assert [r["musicbrainz"]["mbid"] if r["musicbrainz"] else None for r in rows] == [
        "1",
        "2",
        None,
    ]
    assert "research" not in rows[0]
    assert "sensitive" not in json.dumps(rows)
    private = dict(reply, namespace="0" * 64)
    with pytest.raises(ValueError):
        identify(private, root)
    assert all("research" not in row for row in resolve(private, root, 0, 10)["items"])
    reply["items"][1]["coded"] = False
    assert "research" not in resolve(reply, root, 0, 10)["items"][1]
    (root / "identity.version").write_text("second")
    assert "research" not in resolve(reply, root, 0, 10)["items"][2]
