import json
import sys

import httpx

from scripts.enrich_playlist import acoustic_features, main


def test_offline_cleaning_keeps_occurrences_but_quarantines_bad_rows(tmp_path, monkeypatch):
    source, dest = tmp_path / "songs.csv", tmp_path / "cleaned.json"
    mbid = "20000000-1234-1234-1234-123456789abc"
    source.write_text(
        f"title,artist,mbid,styles\nA   B,Artist,{mbid},Dance | dance | Pop\n,Missing\nA B,Artist,{mbid},dance\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("DQUEUE_DATA_CONTACT", "test")
    monkeypatch.setenv("DQUEUE_CATALOG", str(tmp_path))
    monkeypatch.setattr(
        httpx.Client, "get", lambda *a, **kw: (_ for _ in ()).throw(AssertionError("network"))
    )
    monkeypatch.setattr(sys, "argv", ["enrich_playlist", str(source), str(dest), "--offline"])
    main()
    result = json.loads(dest.read_text(encoding="utf-8"))
    assert result["summary"]["rejected"] == 1
    assert result["coverage"][1]["identity"].startswith("rejected")
    assert [t["title"] for t in result["tracks"]] == ["A B", "A B"]
    assert result["tracks"][0]["styles"] == ["dance", "pop"]


def test_offline_supplied_isrc_can_link_labels_without_inventing_features(tmp_path, monkeypatch):
    source = tmp_path / "independent.csv"
    dest = tmp_path / "playlist.json"
    source.write_text("title,artist,isrc\nA,Artist,us-uan-21-00030\nB,Artist,invalid\n")
    monkeypatch.delenv("DQUEUE_DATA_CONTACT", raising=False)
    monkeypatch.setenv("DQUEUE_CATALOG", str(tmp_path))
    monkeypatch.setattr(sys, "argv", ["enrich_playlist", str(source), str(dest)])
    main()
    result = json.loads(dest.read_text(encoding="utf-8"))
    assert result["tracks"][0]["recording_id"] == "USUAN2100030"
    assert not result["coverage"][0]["has_features"]
    assert "recording_id" not in result["tracks"][1]


def test_medians_are_per_recording_and_flag_disagreements():
    mbid = "example"

    def response(request):
        assert request.url.params["recording_ids"] == ";".join(f"example:{i}" for i in range(4))
        if request.url.path.endswith("/high-level"):
            values = {
                str(i): {"highlevel": {"mood_relaxed": {"all": {"relaxed": v}}}}
                for i, v in enumerate([0.81, 0.05, 0.05, 0.07])
            }
        else:
            values = {
                str(i): {
                    "rhythm": {"bpm": bpm, "onset_rate": i},
                    "lowlevel": {"average_loudness": 0.8},
                }
                for i, bpm in enumerate([110, 114, 115, 999])
            }
        return httpx.Response(200, json={mbid: values, "unrelated": {"0": {"rhythm": {"bpm": 80}}}})

    with httpx.Client(transport=httpx.MockTransport(response)) as client:
        result = acoustic_features(client, mbid)
    assert result["tempo"] == 114 and result["onset_rate"] == 1.5
    assert result["ab_loudness"] == 0.8
    assert "tags" not in result
    assert result["analysis"]["disputed"] == ["relaxed"]
    assert result["analysis"]["moods"]["relaxed"] == 0.06


def test_partial_source_failure_keeps_available_signals():
    def response(request):
        if request.url.path.endswith("/high-level"):
            return httpx.Response(503)
        return httpx.Response(200, json={"mbid": {"0": {"rhythm": {"bpm": 120}}}})

    with httpx.Client(transport=httpx.MockTransport(response)) as client:
        result = acoustic_features(client, "mbid")
    assert result["tempo"] == 120
    assert result["analysis"]["partial_failure"]
