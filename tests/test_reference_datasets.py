import hashlib
from zipfile import ZipFile

import duckdb
import httpx
import pytest

from scripts import reference_datasets as datasets


def test_verification_rejects_corrupted_cache_and_retries_download(tmp_path):
    valid = b"publisher's file"
    artifact = datasets.Artifact(
        "test.tsv", "https://example.org/file", hashlib.sha256(valid).hexdigest()
    )
    path = tmp_path / artifact.name
    path.write_bytes(b"wrong data")

    with httpx.Client(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, content=valid))
    ) as client:
        with pytest.raises(ValueError, match="cached digest"):
            datasets.obtain(client, tmp_path, artifact, offline=True)
        assert datasets.obtain(client, tmp_path, artifact, offline=False).read_bytes() == valid

    with httpx.Client(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, content=b"bad"))
    ) as client:
        path.unlink()
        with pytest.raises(ValueError, match="Unexpected SHA256"):
            datasets.obtain(client, tmp_path, artifact, offline=False)
    assert not path.exists()


def test_published_layout_sanitizes_annotations_and_matches_only_with_source_ids(
    tmp_path, monkeypatch
):
    raw = tmp_path / "raw" / "references"
    raw.mkdir(parents=True)
    (raw / datasets.JAMENDO_METADATA.name).write_text(
        "TRACK_ID\tARTIST_ID\tALBUM_ID\tTRACK_NAME\tARTIST_NAME\tALBUM_NAME\tRELEASEDATE\tURL\n"
        "track_01\tartist_1\talbum_1\tPrélude\tSinger\tEP\t2022-01-01\t\n"
        "track_02\tartist_9\talbum_1\tPrélude\tSinger\tEP\t2022-01-01\t\n",
        encoding="utf-8",
    )
    labels = (
        "TRACK_ID\tARTIST_ID\tALBUM_ID\tPATH\tDURATION\tTAGS\n"
        "track_01\tartist_1\talbum_1\t01.mp3\t30.5\tgenre---Jazz\tgenre---jazz\tmood/theme---Calm\n"
        "track_02\tartist_1\talbum_1\t02.mp3\tinf\tgenre---Pop\n"
        "track_03\tartist_1\talbum_1\t03.mp3\t35\tgenre---Pop\n"
        "track_03\tartist_1\talbum_1\t03.mp3\t35\tgenre---Jazz\n"
        "bad-id\tartist_1\talbum_1\t04.mp3\t31\tinstrument---piano\n"
    )
    (raw / datasets.JAMENDO_ANNOTATIONS.name).write_text(labels, encoding="utf-8")
    with ZipFile(raw / datasets.DEAM_METADATA.name, "w") as archive:
        archive.writestr("metadata/metadata_2013.csv", "id,file,artist,title,start,end,genre\n")
        archive.writestr(
            "metadata/metadata_2014.csv",
            "id,artist,album,title,genre,start,end,labels\n1,Singer,EP,Prélude,Jazz,0,10,calm\n",
        )
        archive.writestr(
            "metadata/metadata_2015.csv",
            "id,file,title,artist,album,genre,\n2,file,title,artist,album,genre,unexpected,value\n",
        )
    with ZipFile(raw / datasets.DEAM_ANNOTATIONS.name, "w") as archive:
        for name, body in {
            "1_2000": "1,2.5,0.3,4.2,0.5\n",
            "2000_2058": "2,4,0.7,6,0.3\n3,11,0.1,7,0.4\n",
        }.items():
            archive.writestr(
                f"{datasets.DEAM_AVERAGES}/song_level/static_annotations_averaged_songs_{name}.csv",
                "song_id, valence_mean, valence_std, arousal_mean, arousal_std\n" + body,
            )
        for dimension in ("arousal", "valence"):
            archive.writestr(
                f"{datasets.DEAM_AVERAGES}/dynamic (per second annotations)/{dimension}.csv",
                "song_id,sample_15000ms,sample_15500ms\n1,0.4\n2,nan,-0.4\n",
            )
    monkeypatch.setattr(
        datasets,
        "ARTIFACTS",
        tuple(
            datasets.Artifact(p.name, "unused", hashlib.sha256(p.read_bytes()).hexdigest())
            for p in raw.iterdir()
        ),
    )
    report = datasets.run(tmp_path, offline=True)
    assert report["jamendo"]["recordings"] == 2
    assert report["jamendo"]["annotations"]["conflicting_rows"] == 2
    assert report["jamendo"]["annotations"]["metadata_id_disagreements"] == 1
    assert report["deam"]["static"]["recordings"] == 2
    assert report["deam"]["static"]["recordings_with_metadata"] == 1
    assert report["deam"]["dynamic"]["invalid_values"] == 2
    assert report["deam"]["dynamic"]["arousal"] == 2
    with duckdb.connect() as connection:
        built = tmp_path / "built" / "references"
        jamendo = connection.read_parquet(str(built / "jamendo.parquet"))
        assert jamendo.project("track_id, title, genres, duration_seconds").fetchall() == [
            ("track_01", "Prélude", ["jazz"], 30.5),
            ("track_02", None, ["pop"], None),
        ]
        deam = connection.read_parquet(str(built / "deam_static.parquet"))
        assert deam.project("song_id, title, valence_mean").fetchall() == [
            (1, "Prélude", 2.5),
            (2, None, 4.0),
        ]
