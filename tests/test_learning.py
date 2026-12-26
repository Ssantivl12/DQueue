import sqlite3

import pytest
from fastapi.testclient import TestClient

from dqueue.main import create_app


@pytest.fixture
def client(tmp_path):
    return TestClient(create_app(tmp_path / "state.sqlite3"))


def track(name, **data):
    return {"title": name, "artist": "Musician", "recording_id": name, **data}


def start(client, tracks):
    response = client.post("/api/sessions", json={"title": "Test", "tracks": tracks})
    assert response.status_code == 201
    return "/api/sessions/" + response.json()["id"]


def act(client, path, kind, **kwargs):
    rev = client.get(path).json()["revision"]
    response = client.post(path + "/actions", json={"kind": kind, "revision": rev, **kwargs})
    assert response.status_code == 200, response.text
    return response.json()


def test_independent_ambience_follows_verified_recording_across_sources(client, monkeypatch):
    mbid = "20000000-1234-1234-1234-123456789abc"
    isrc = "USUAN2100030"
    monkeypatch.setattr(
        "dqueue.catalog.read_features",
        lambda **_: {ref: {"recording_id": mbid, "tempo": 112} for ref in (mbid, isrc)},
    )
    local = track(isrc, audio_url="/media/demo.mp3")
    independent = start(client, [local])
    act(client, independent, "play", id=1)
    act(client, independent, "ambience", id=1, ambiences=["carretera"])
    remote = track(mbid, spotify_uri="spotify:track:" + "x" * 22)
    mixed = start(client, [remote, local, remote | {"recording_id": None}])
    entries = client.get(mixed).json()["tracks"]
    assert [item["recording_id"] for item in entries] == [mbid, mbid, None]
    assert entries[0]["spotify_uri"] and entries[1]["audio_url"]
    for occurrence, expected in [(1, ["carretera"]), (2, ["carretera"]), (3, [])]:
        assert client.get(f"{mixed}/neighbors/{occurrence}").json()["ambiences"] == expected
    assert client.get(mixed + "/evidence").status_code == 422


def test_context_survives_passes_and_edits_do_not_duplicate(client):
    path = start(client, [track(t) for t in "ABC"])
    for n, (first, mode, vote) in enumerate([(1, "calma", "dislike"), (3, "energia", "like")], 1):
        if n > 1:
            act(client, path, "restart")
        act(client, path, "play", id=first)
        act(client, path, "queue", id=2)
        act(client, path, "direction", direction=mode)
        act(client, path, "finish", id=first, period="noche")
        act(client, path, "direction", direction="seguir")
        payload = {"pass_number": n, "occurrence_id": 2}
        for data in ({"song": "like"}, {"placement": "like"}, {"placement": vote}):
            assert client.post(path + "/ratings", json=payload | data).status_code == 200
    stale = client.post(
        path + "/ratings", json={"occurrence_id": 2, "pass_number": 1, "placement": "like"}
    )
    assert stale.status_code == 409
    observations = client.get(path + "/evidence").json()["listens"]
    rated = [r for r in observations if r["occurrence"] == 2]
    assert [
        (r["pass_number"], r["previous_recording"], r["direction"], r["placement"]) for r in rated
    ] == [(1, "A", "calma", "dislike"), (2, "C", "energia", "like")]
    assert all(
        r["period"] == "noche" and r["origin"] == "queued" and r["song"] == "like" for r in rated
    )


def test_placement_is_directed_and_specific_to_direction(client):
    tracks = [track(t) for t in "ABC"]
    path = start(client, tracks)
    assert act(client, path, "play", id=1)["upcoming"] == [2, 3]
    act(client, path, "finish", id=1)
    assert (
        client.post(
            path + "/ratings", json={"occurrence_id": 2, "placement": "dislike"}
        ).status_code
        == 200
    )
    other = start(client, tracks)
    assert act(client, other, "play", id=1)["upcoming"] == [3, 2]
    assert act(client, other, "direction", direction="calma")["upcoming"] == [2, 3]
    assert act(client, start(client, tracks), "play", id=2)["upcoming"] == [1, 3]
    assert client.delete(path).status_code == 204
    assert act(client, start(client, tracks), "play", id=1)["upcoming"] == [2, 3]


def test_graph_labels_do_not_mutate_source_or_confuse_versions(client):
    tracks = [
        track("A", tags=["relaxed"]),
        track("B", tags=["action"]),
        track("C", tags=["relaxed"]),
        track("A", tags=["relaxed"]),
        track("live"),
        track("unknown"),
    ]
    path = start(client, tracks)
    assert client.get(path + "/neighbors/6").json()["neighbors"] == []
    assert client.get(path + "/neighbors/7").status_code == 404
    assert act(client, path, "play", id=1)["upcoming"][0] == 3
    act(client, path, "queue", id=5)
    after = act(client, path, "label", id=1, energy="energia")
    assert after["tracks"][0]["tags"] == ["relaxed"] and after["manual_queue"] == [5]
    assert client.get(path + "/neighbors/4").json()["energy_label"] == "energia"
    assert client.get(path + "/neighbors/5").json()["energy_label"] is None
    other = start(client, tracks[:3])
    assert client.get(other + "/neighbors/1").json()["energy_label"] == "energia"
    assert act(client, other, "play", id=1)["upcoming"][0] == 3
    act(client, path, "label", id=1, energy="auto")
    assert client.get(other + "/neighbors/1").json()["energy_label"] is None


def test_label_reorders_neighbors_and_automatic_queue_and_can_be_undone(client):
    path = start(client, [track("A"), track("B", tags=["relaxed"]), track("C", tags=["action"])])
    assert act(client, path, "play", id=1)["upcoming"] == [2, 3]
    for energy, order in [("energia", [3, 2]), ("calma", [2, 3])]:
        state = act(client, path, "label", id=1, energy=energy)
        assert state["upcoming"] == order and state["current_id"] == 1
        neighbors = client.get(path + "/neighbors/1").json()["neighbors"]
        assert [item["id"] for item in neighbors] == order
    act(client, path, "label", id=1, energy="auto")
    assert client.get(path + "/neighbors/1").json()["neighbors"] == []


def test_personal_ambience_can_bridge_styles_without_changing_energy(client):
    tracks = [
        track("A", styles=["dance pop"]),
        track("B", styles=["dance pop"]),
        track("C", styles=["reggaeton"]),
    ]
    local = start(client, tracks)
    for i, labels in enumerate([["Fiesta", " carReTera ", "fiesta"], ["entrenar"], ["fiesta"]], 1):
        act(client, local, "play", id=i)
        act(client, local, "label", id=i, energy="energia")
        act(client, local, "ambience", id=i, ambiences=labels)
    other = start(client, tracks)
    assert act(client, other, "play", id=1)["upcoming"] == [3, 2]
    row = client.get(other + "/neighbors/1").json()
    assert row["ambiences"] == ["fiesta", "carretera"] and row["energy_label"] == "energia"
    assert act(client, other, "ambience", id=1, ambiences=[])["upcoming"] == [2, 3]
    assert client.get(other + "/neighbors/1").json()["energy_label"] == "energia"
    remote = start(client, [track("A", spotify_uri="spotify:track:" + "a" * 22)])
    state = act(client, remote, "play", id=1)
    assert (
        client.post(
            remote + "/actions",
            json={"kind": "ambience", "id": 1, "revision": state["revision"], "ambiences": ["x"]},
        ).status_code
        == 422
    )


def test_period_is_soft_and_requires_three_distinct_manual_completions(client):
    library = [track(t, tags=["action"]) for t in "ABCD"]
    history = start(client, library)
    act(client, history, "play", id=1, period="noche")
    for i in [2, 3, 4]:
        act(client, history, "queue", id=i)
    for i in [1, 2]:
        act(client, history, "finish", id=i, period="noche")

    def next_choice(**context):
        path = start(
            client, [track("X"), track("Y", tags=["relaxed"]), track("Z", tags=["action"])]
        )
        choice = act(client, path, "play", id=1, **context)["upcoming"][0]
        assert act(client, path, "direction", direction="calma", **context)["upcoming"][0] == 2
        return choice

    assert next_choice(period="noche") == 2
    act(client, history, "finish", id=3, period="noche")
    act(client, history, "skip", id=4, period="noche")
    assert next_choice(period="noche") == 3
    assert next_choice(period="mañana") == next_choice() == 2
    last = client.get(history + "/evidence").json()["listens"][-1]
    assert last["outcome"] == "skipped" and last["placement"] is None and last["song"] is None
    corrections = start(client, library)
    for i in (1, 2):
        act(client, corrections, "play", id=i)
        act(client, corrections, "label", id=i, energy="calma")
    assert next_choice(period="noche") == 2


def test_legacy_ratings_migrate_once_and_never_invent_history(tmp_path):
    path = tmp_path / "state.sqlite3"
    with sqlite3.connect(path) as db:
        db.execute(
            "CREATE TABLE ratings(session TEXT,occurrence INTEGER,song TEXT,placement TEXT,PRIMARY KEY(session,occurrence))"
        )
        db.execute("INSERT INTO ratings VALUES ('old',1,'like','dislike')")
    create_app(path)
    create_app(path)
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT * FROM ratings").fetchall() == [("old", 0, 1, "like", "dislike")]
        assert db.execute("SELECT * FROM listens").fetchall() == []


def test_spotify_does_not_collect_or_learn_even_on_mixed_import(client, tmp_path):
    path = start(client, [track("A"), track("B", spotify_uri="spotify:track:" + "a" * 22)])
    state = act(client, path, "play", id=1, period="noche")
    assert client.get(path + "/evidence").status_code == 422
    assert (
        client.post(
            path + "/actions",
            json={"revision": state["revision"], "id": 1, "kind": "label", "energy": "energia"},
        ).status_code
        == 422
    )
    with sqlite3.connect(tmp_path / "state.sqlite3") as db:
        for table in ("labels", "sessions", "ratings", "listens"):
            assert db.execute(f"SELECT * FROM {table}").fetchall() == []


def test_external_playback_uses_independent_label_but_preserves_local_session(client):
    code = "USUAN2100030"
    song = track(code)
    local = start(client, [song, track("other")])
    act(client, local, "play", id=1)
    act(client, local, "label", id=1, energy="calma")
    snapshot = client.get(local + "/evidence").json()
    remote = song | {"spotify_uri": "spotify:track:" + "a" * 22}
    mixed = act(client, local, "add", track=remote)
    fork = "/api/sessions/" + mixed["id"]
    assert fork != local and client.get(fork + "/evidence").status_code == 422
    assert client.delete(fork).status_code == 204
    assert client.get(local + "/evidence").json() == snapshot
    assert len(client.get(local).json()["tracks"]) == 2
    playback = start(client, [remote, remote | {"recording_id": None}])
    assert client.get(playback + "/neighbors/1").json()["energy_label"] == "calma"
    assert client.get(playback + "/neighbors/2").json()["energy_label"] is None


def test_review_snapshot_interruption_and_deletion(client, tmp_path):
    path = start(client, [track(t) for t in "ABCD"])
    url = path + "/review"
    vote = {"pass_number": 1, "satisfaction": 4, "effort": 2}
    assert client.post(url, json=vote).status_code == 422
    act(client, path, "play", id=1)
    assert client.post(url, json=vote).json()["corrections_per_ten"] is None
    act(client, path, "skip", id=1, position_seconds=2.4)
    act(client, path, "finish", id=2, position_seconds=31)
    for bad in [{"corrections": 3}, {"satisfaction": 0}, {"effort": 6}, {"effort": True}]:
        assert client.post(url, json=vote | bad).status_code == 422
    result = client.post(url, json=vote | {"corrections": 1}).json()
    assert result["automatic"] == 2 and result["corrections_per_ten"] == 5
    act(client, path, "skip", id=3)
    assert client.get(url).json()["current"]["automatic"] == 3
    act(client, path, "restart", position_seconds=4)
    assert client.post(url, json=vote).status_code == 409
    db = tmp_path / "state.sqlite3"
    restored = TestClient(create_app(db))
    evidence = restored.get(path + "/evidence").json()
    assert evidence["reviews"] == [result]
    assert evidence["current_pass"]["selections"] == 0
    assert [(r["outcome"], r["position_seconds"]) for r in evidence["listens"]] == [
        ("skipped", 2.4),
        ("finished", 31),
        ("skipped", None),
        ("interrupted", 4),
    ]
    assert restored.delete(path).status_code == 204
    with sqlite3.connect(db) as connection:
        for table in ["reviews", "listens"]:
            assert connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0


def test_recent_completions_are_soft_reversible_and_local(client):
    entries = [track(t, tags=["relaxed"]) for t in "ABC"]
    history = start(client, entries)
    for _ in range(2):
        act(client, history, "play", id=2)
        act(client, history, "finish", id=2)
        act(client, history, "restart")
    path = start(client, entries)
    assert act(client, path, "play", id=1)["upcoming"] == [3, 2]
    assert act(client, path, "queue", id=2)["manual_queue"] == [2]
    mixed = start(client, entries + [track("D", spotify_uri="spotify:track:" + "a" * 22)])
    assert act(client, mixed, "play", id=1)["upcoming"][0] == 2
    assert client.get(mixed + "/review").status_code == 422
    assert (
        client.post(
            mixed + "/review", json={"pass_number": 1, "satisfaction": 5, "effort": 1}
        ).status_code
        == 422
    )
    assert client.delete(history).status_code == 204
    assert act(client, start(client, entries), "play", id=1)["upcoming"] == [2, 3]


def test_missing_data_rotates_without_inventing_intensity(client):
    path = start(client, [track(str(i), recording_id=None) for i in range(12)])
    first = act(client, path, "play", id=9)
    assert first["upcoming"][0] == 10
    assert act(client, path, "direction", direction="energia")["direction_supported"] is False
    act(client, path, "skip", id=9)
    assert act(client, path, "skip", id=10)["current_id"] not in (9, 10, 11)
    act(client, path, "restart")
    assert act(client, path, "play", id=9)["upcoming"][0] != 10


def test_comparability_is_by_shared_signal_not_any_metadata(client):
    tracks = [
        track("A", loudness=0),
        track("B", loudness=-15, tags=["action"]),
        track("C", tags=["relaxed"]),
        track("D", ab_loudness=0),
        track("E", styles=["  "], recording_id=None),
    ]
    coverage = client.post("/api/coverage", json={"title": "T", "tracks": tracks}).json()
    assert coverage["with_comparable_peer"] == 3
    assert coverage["with_features"] == coverage["with_recording_id"] == 4
    assert coverage["with_energy_estimate"] == 2
    assert coverage["comparable_pairs"] == 2 and coverage["possible_pairs"] == 10
    path = start(client, tracks)
    assert client.get(path + "/review").json()["coverage"] == coverage
    act(client, path, "play", id=1)
    assert act(client, path, "direction", direction="energia")["direction_supported"]


def test_ambience_transfer_requires_three_pairs_and_never_overrides_exact_vote(client):
    def assign(path, i, name):
        act(client, path, "play", id=i)
        act(client, path, "ambience", id=i, ambiences=[name])

    def vote(path, value):
        assert (
            client.post(
                path + "/ratings", json={"occurrence_id": 2, "placement": value}
            ).status_code
            == 200
        )

    songs = [track(t) for t in "ABC"]
    setup = start(client, songs)
    for i, name in enumerate(["inicio", "baile", "casa"], 1):
        assign(setup, i, name)
    for n in range(3):
        path = start(client, [track(f"from{n}"), track(f"to{n}")])
        assign(path, 1, "inicio")
        assign(path, 2, "baile")
        vote(path, "dislike")
        session = start(client, songs)
        state = act(client, session, "play", id=1)
        assert state["upcoming"] == ([2, 3] if n < 2 else [3, 2])
    before = client.get(session + "/evidence").json()
    assert client.get(session + "/comparison").json()["windows"] == {
        "base": [2, 3],
        "labels": [2, 3],
        "personal": [3, 2],
    }
    assert client.get(session).json() == state
    assert client.get(session + "/evidence").json() == before
    assert act(client, session, "direction", direction="calma")["upcoming"] == [2, 3]
    vote(setup, "like")
    assert act(client, start(client, songs), "play", id=1)["upcoming"] == [2, 3]
    external = start(client, [track("A", spotify_uri="spotify:track:" + "s" * 22), *songs[1:]])
    assert client.get(external + "/comparison").status_code == 422
