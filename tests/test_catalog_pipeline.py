import bz2
import hashlib
import io
import json
import tarfile

import duckdb
import httpx
import pytest
import zstandard

from dqueue.catalog import enrich_tracks, read_features
from dqueue.sequence import Action, Track, apply, make_session
from scripts import build_catalog as core
from scripts import build_genre_research as genres
from scripts import build_moods as moods
from scripts import catalog_pipeline as pipeline
from scripts import fetch_catalog as fetch

A = "20000000-1234-1234-1234-123456789abc"
B = "30000000-1234-1234-1234-123456789abc"
C = "40000000-1234-1234-1234-123456789abc"
VALID = "USUAN2100030"
AMBIGUOUS = "USUAN2100031"


def archive(path, entries, sums):
    encoder = zstandard.open if path.suffix == ".zst" else bz2.open
    with encoder(path, "wb") as output, tarfile.open(mode="w|", fileobj=output) as tar:
        for name, value in entries.items():
            member = tarfile.TarInfo(f"dump/{name}")
            content = value.encode()
            member.size = len(content)
            tar.addfile(member, io.BytesIO(content))
    with (path.parent / sums).open("a") as manifest:
        manifest.write(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n")


def test_resume_checked_and_wrong_range_refused(tmp_path):
    dest = tmp_path / "source"
    temp = tmp_path / "source.part"
    temp.write_bytes(b"abc")
    expected = hashlib.sha256(b"abcdef").hexdigest()

    def get(request):
        assert request.headers["Range"] == "bytes=3-"
        return httpx.Response(206, headers={"Content-Range": "bytes 3-5/6"}, content=b"def")

    with httpx.Client(transport=httpx.MockTransport(get)) as client:
        fetch.fetch(client, "https://example.test/archive", dest, expected)
        assert dest.read_bytes() == b"abcdef"
        with pytest.raises(ValueError, match="Checksum mismatch"):
            fetch.fetch(client, "https://example.test/archive", dest, "0" * 64)
    (tmp_path / "source2.part").write_bytes(b"abc")
    with (
        httpx.Client(
            transport=httpx.MockTransport(
                lambda r: httpx.Response(
                    206, headers={"Content-Range": "bytes 1-3/6"}, content=b"bcd"
                )
            )
        ) as client,
        pytest.raises(ValueError, match="Bad range"),
    ):
        fetch.fetch(client, "https://example.test/other", tmp_path / "source2", expected)
    assert dest.read_bytes() == b"abcdef"


def test_full_catalog_roundtrip(tmp_path, monkeypatch):
    raw = tmp_path / "raw"
    (raw / "genre").mkdir(parents=True)
    (raw / "musicbrainz.version").write_text("20261210-162346")
    archive(
        raw / core.MB,
        {
            "recording": f"1\t{A}\tName\t2\t223000\n2\t{B}\tLive\t2\t243000\n",
            "isrc": f"1\t1\tus-uan-21-00030\n2\t1\t{AMBIGUOUS}\n3\t2\t{AMBIGUOUS}\n",
            "artist_credit": "2\tArtist\n",
            "recording_gid_redirect": f"{C}\t1\n",
        },
        "musicbrainz.sha256",
    )
    for part, csv in {
        "rhythm": f"mbid,submission_offset,bpm,onset_rate,danceability\n{A},0,110,3,1\n{A},1,500,0,2\n{C},0,600,-1,-2\n",
        "lowlevel": f"mbid,submission_offset,average_loudness,dynamic_complexity\n{A},0,0.6,2\n{C},0,2,1\n",
        "tonal": f"mbid,submission_offset,key_key,key_scale\n{A},0,C,major\n{C},0,Q,bad\n",
    }.items():
        prefix = f"{core.AB}-{part}"
        archive(raw / f"{prefix}.tar.zst", {prefix + ".csv": csv}, "acousticbrainz.sha256")

    def mood(score):
        return json.dumps({"highlevel": {"mood_relaxed": {"all": {"relaxed": score}}}})

    archive(raw / core.SAMPLE, {f"{A}-0.json": mood(0.99)}, "acousticbrainz-sample.sha256")
    for i, value in enumerate([0.98, 0.20, 0.22]):
        archive(
            raw / f"{fetch.HIGH}-{i}.tar.zst",
            {f"{A}-{i}.json": mood(value)},
            "acousticbrainz-high.sha256",
        )
    rows = (
        f"recordingmbid\tgroup\tlabels\n{A}\tx\t  REGGAETON\treggaeton\nbad\tx\tpop\n{B}\ty\tpop\n"
    )
    data = bz2.compress(rows.encode())
    (raw / "genre/acousticbrainz-mediaeval-lastfm-train.tsv.bz2").write_bytes(data)
    monkeypatch.setattr(genres, "CHECKSUMS", {("lastfm", "train"): hashlib.md5(data).hexdigest()})
    monkeypatch.setattr(pipeline.research, "run", lambda *a, **kw: None)
    monkeypatch.setattr(moods, "archives", lambda root: sorted(raw.glob(f"{fetch.HIGH}*.zst")))
    monkeypatch.setattr(pipeline.files, "download", lambda *a, **kw: None)
    root = tmp_path / "built"
    for _ in range(2):
        assert pipeline.run(tmp_path, offline=True)["status"] == "complete"
        result = read_features(isrcs=[VALID, AMBIGUOUS], mbids=[A, B, C], root=root)
        assert AMBIGUOUS not in result and C not in result
        assert duckdb.sql(
            f"SELECT isrc, mbid::VARCHAR FROM read_parquet('{root / 'ambiguous-isrc.parquet'}') ORDER BY mbid"
        ).fetchall() == [(AMBIGUOUS, A), (AMBIGUOUS, B)]
        assert result[VALID]["tempo"] == 110 and result[A]["tags"] == []
        assert result[A]["styles"] == ["reggaeton"] and result[B]["styles"] == ["pop"]
        assert json.loads((root / "genre-research.json").read_text())["rows"]["rejected"] == 1
        with duckdb.connect() as db:
            val, disputed = db.execute(
                "SELECT relaxed,disputed FROM read_parquet(?)", [str(root / "moods.parquet")]
            ).fetchone()
            assert val == pytest.approx(0.22) and disputed
    monkeypatch.setenv("DQUEUE_CATALOG", str(root))
    track = Track(title="Song", artist="Test", recording_id=A, styles=["Personal"], tempo=111)
    enriched = enrich_tracks([track, track])
    assert len(enriched) == 2 and enriched[0].styles == ["Personal"] and enriched[0].tempo == 111
    assert enriched[0].ab_loudness == 0.6
    assert (
        enrich_tracks([Track(title="File", artist="Test", recording_id=VALID)])[0].recording_id == A
    )


def test_style_distinguishes_danceable_tracks_while_transport_is_neutral():
    def song(artist, style, remote):
        return Track(
            title="Test",
            artist=artist,
            tags=["mood_party"],
            tempo=105,
            styles=[style],
            spotify_uri="spotify:track:" + "x" * 22 if remote else None,
            audio_url=None if remote else "/media/demo.mp3",
        )

    for remote in [False, True]:
        entries = [
            song("Daddy Yankee", "reggaeton", remote),
            song("Black Eyed Peas", "dance pop", remote),
            song("Other", "Reggaeton", not remote),
        ]
        s = make_session("id", "Mix", entries)
        apply(s, Action(kind="play", id=1, revision=0))
        assert s.upcoming == [3, 2]
        apply(s, Action(kind="queue", id=2, revision=1))
        assert s.manual_queue == [2] and s.upcoming == [3]
