from scripts.genre_context import build, fingerprint


def item(number, code):
    ident = str(number).zfill(22)
    return {"id": ident, "uri": "spotify:track:" + ident, "code": code}


def annotation(track, genre="Rock", scope="track", confidence="high"):
    return {
        "id": track["id"],
        "status": "género respaldado",
        "confidence": confidence,
        "musical": {"genre": genre, "scope": scope},
        "sources": ["https://example.org/release"],
    }


def test_track_weight_and_private_provenance():
    track = item(1, "USABC1200001")
    context, provenance, _ = build([track], [annotation(track)], [], {})
    key = fingerprint(track["code"])
    assert context == {key: {"genres": ["rock"], "weight": 1.0}}
    assert provenance[key]["sources"] == ["https://example.org/release"]
    assert track["id"] not in str(context) + str(provenance)


def test_release_requires_corroborated_same_source_and_genre():
    track = item(2, "USABC1200002")
    row = annotation(track, "Pop", "release", "medium")
    assert not build([track], [row], [], {})[0]
    evidence = {**row, "status": "género por ficha de tienda iTunes"}
    context, _, _ = build([track], [row], [evidence], {})
    assert context[fingerprint(track["code"])]["weight"] == 0.3
    wrong = {**evidence, "sources": ["https://elsewhere.example/other"]}
    assert not build([track], [row], [wrong], {})[0]


def test_conflicting_same_isrc_is_excluded_and_direct_beats_release():
    a, b = item(1, "USABC1200001"), item(2, "USABC1200001")
    assert not build([a, b], [annotation(a), annotation(b, "Jazz")], [], {})[0]
    release = annotation(b, "Jazz", "release", "medium")
    evidence = {**release, "status": "género por ficha de tienda iTunes"}
    out, _, _ = build([a, b], [annotation(a), release], [evidence], {})
    assert out[fingerprint(a["code"])]["genres"] == ["rock"]
    ambiguous = {**annotation(b), "status": "identidad ambigua o sin corroboración"}
    assert not build([a, b], [annotation(a), ambiguous], [], {})[0]


def test_missing_source_low_confidence_and_candidate_are_excluded():
    track = item(1, "USABC1200001")
    base = annotation(track)
    for row in (
        {**base, "sources": []},
        {**base, "confidence": "low"},
        annotation(track, scope="candidate_recording"),
        {**base, "status": "clasificación en conflicto"},
        {**base, "sources": ["https://open.spotify.com/example"]},
    ):
        assert not build([track], [row], [], {})[0]


def test_voice_or_excessive_labels_not_exported():
    track = item(1, "USABC1200001")
    assert not build([track], [annotation(track, "instrumental")], [], {})[0]
    row = annotation(track)
    row["musical"] = {"genres": [f"style {i}" for i in range(9)], "scope": "track"}
    assert not build([track], [row], [], {})[0]
