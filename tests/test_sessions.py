import sqlite3

from fastapi.testclient import TestClient

from dqueue.main import create_app


def track(name, **features):
    return {"title": name, "artist": "Test", **features}


def start(client, entries):
    response = client.post("/api/sessions", json={"title": "Prueba", "tracks": entries})
    assert response.status_code == 201
    return response.json()


def action(client, state, kind, **fields):
    response = client.post(
        f"/api/sessions/{state['id']}/actions",
        json={"kind": kind, "revision": state["revision"], **fields},
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_pass_keeps_occurrences_and_reaches_uncertain_and_unrelated_tracks(tmp_path):
    client = TestClient(create_app(tmp_path / "state.sqlite3"))
    soft = track("Calma", recording_id="same", tags=["calming"], tempo=83)
    state = start(
        client, [soft, soft, track("Sin datos"), track("Rock", tags=["driving"], tempo=186)]
    )
    state = action(client, state, "play", id=1)
    assert state["current_id"] == 1 and state["upcoming"][0] == 2
    state = action(client, state, "skip", id=1)
    assert state["current_id"] == 2
    for _ in range(3):
        state = action(client, state, "finish", id=state["current_id"])
    assert state["current_id"] is None and not state["upcoming"]
    assert len(state["tracks"]) == 4
    assert {event["id"] for event in state["history"]} == {1, 2, 3, 4}
    assert state["history"][0] == {"id": 1, "action": "skipped"}
    state = action(client, state, "restart")
    assert not state["history"] and len(state["tracks"]) == 4


def test_manual_queue_is_fixed_and_outside_addition_is_explicit(tmp_path):
    client = TestClient(create_app(tmp_path / "state.sqlite3"))
    state = start(client, [track("A"), track("B"), track("C")])
    state = action(client, state, "play", id=1)
    state = action(client, state, "queue", id=3)
    state = action(client, state, "add", track=track("Outside", tags=["driving"]))
    state = action(client, state, "direction", direction="calma")
    assert state["manual_queue"] == [3, 4]
    assert state["current_id"] == 1 and state["upcoming"] == [2]
    state = action(client, state, "finish", id=1)
    assert state["current_id"] == 3 and state["manual_queue"] == [4]


def test_skips_replan_before_advancing_and_do_not_override_manual_picks(tmp_path):
    client = TestClient(create_app(tmp_path / "state.sqlite3"))
    tracks = [track(str(i), tags=["calming"], tempo=80) for i in range(7)]
    tracks.append(track("Contrast", tags=["driving"], tempo=180))
    state = action(client, start(client, tracks), "play", id=1)
    state = action(client, state, "finish", id=1)
    for n in range(1, 4):
        previous = state["current_id"]
        state = action(client, state, "skip", id=previous)
        assert state["rejected_id"] == previous
        assert state["consecutive_skips"] == n
        assert (state["current_id"] == 8) == (n == 3)
    state = action(client, state, "queue", id=7)
    state = action(client, state, "skip", id=8)
    assert state["current_id"] == 7
    state = action(client, state, "finish", id=7)
    assert state["rejected_id"] is None and state["consecutive_skips"] == 0


def test_completion_is_stable_but_explicit_redirect_reanchors(tmp_path):
    client = TestClient(create_app(tmp_path / "state.sqlite3"))
    calm = [track(f"Calm {i}", tags=["calming"], tempo=70 + i) for i in range(10)]
    energetic = [track(f"Energy {i}", tags=["action"], tempo=180 + i) for i in range(4)]
    state = start(client, calm + energetic)
    state = action(client, state, "play", id=1)
    head = state["upcoming"]
    state = action(client, state, "finish", id=1)
    assert state["current_id"] == head[0]
    assert state["upcoming"][: len(head) - 1] == head[1:]
    state = action(client, state, "play", id=11)
    assert state["anchor_id"] == 11
    assert state["upcoming"][0] in {12, 13, 14}
    assert state["history"][-1] == {"id": head[0], "action": "redirected"}


def test_stale_request_cannot_skip_two_tracks_and_state_survives_restart(tmp_path):
    db = tmp_path / "state.sqlite3"
    client = TestClient(create_app(db))
    state = action(client, start(client, [track("A"), track("B")]), "play", id=1)
    after = action(client, state, "skip", id=1)
    path = f"/api/sessions/{state['id']}"
    response = client.post(
        f"{path}/actions", json={"kind": "skip", "revision": state["revision"], "id": 1}
    )
    assert response.status_code == 409
    assert TestClient(create_app(db)).get(path).json() == after


def test_independent_annotations_do_not_clear_each_other(tmp_path):
    db = tmp_path / "state.sqlite3"
    client = TestClient(create_app(db))
    state = action(client, start(client, [track("A")]), "play")
    path = f"/api/sessions/{state['id']}/ratings"
    assert client.post(path, json={"occurrence_id": 1, "song": "like"}).status_code == 200
    assert client.post(path, json={"occurrence_id": 1, "placement": "dislike"}).status_code == 200
    with sqlite3.connect(db) as connection:
        assert connection.execute("SELECT song, placement FROM ratings").fetchone() == (
            "like",
            "dislike",
        )


def test_mixed_session_is_volatile_and_rejects_evaluation(tmp_path):
    db = tmp_path / "state.sqlite3"
    client = TestClient(create_app(db))
    spotify_track = track("A", spotify_uri="spotify:track:1234567890123456789012")
    session = action(client, start(client, [spotify_track]), "play")
    path = f"/api/sessions/{session['id']}"
    assert (
        client.post(f"{path}/ratings", json={"occurrence_id": 1, "song": "like"}).status_code == 422
    )
    assert TestClient(create_app(db)).get(path).status_code == 404
    assert client.delete(path).status_code == 204
    assert client.get(path).status_code == 404


def test_compact_action_matches_full_session_and_add_returns_updated_tracks(tmp_path):
    client = TestClient(create_app(tmp_path / "state.sqlite3"))
    state = start(client, [track("A"), track("B")])
    path = f"/api/sessions/{state['id']}"
    url = path + "/actions?compact=true"
    change = client.post(url, json={"kind": "play", "id": 2, "revision": 0}).json()
    assert "tracks" not in change
    assert {**change, "tracks": state["tracks"]} == client.get(path).json()
    added = client.post(url, json={"kind": "add", "revision": 1, "track": track("C")}).json()
    assert len(added["tracks"]) == 3 and added == client.get(path).json()
