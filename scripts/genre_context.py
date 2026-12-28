"""Export a private, provenance-traced genre context from reviewed local research."""

import hashlib
import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = ROOT / "data" / "private"
EXPERIMENT = PRIVATE / "likes-experiment"
ISRC = re.compile(r"^[A-Z]{2}[A-Z0-9]{3}\d{7}$")
TRACK = re.compile(r"^(?:spotify:track:)?([A-Za-z0-9]{22})$")
ACCEPTED = {"género respaldado", "género de catálogo", "con evidencia editorial"}
RELEASE_CONFIRMED = {"género por ficha de tienda iTunes", "categoría de publicación corroborada"}
SCOPES = {"track", "recording", "catalog_recording"}
EXCLUDED_GENRES = {"instrumental", "vocal", "a cappella", "music", "musica", "other", "various"}


def normalized(value):
    return " ".join(re.findall(r"\w+", unicodedata.normalize("NFKC", value).casefold()))


def genres_of(music, aliases):
    labels = []
    for field in ("genre", "genres", "subgenre", "subgenres"):
        value = music.get(field, [])
        for item in value if isinstance(value, list) else [value]:
            if not isinstance(item, str):
                continue
            name = normalized(item)
            if (
                not name
                or name in EXCLUDED_GENRES
                or name.startswith(("influencia ", "influence ", "influencias ", "influences "))
            ):
                continue
            name = normalized(aliases.get(name, name))
            if not name or len(name) > 64:
                return []
            if name not in labels:
                labels.append(name)
    return sorted(labels) if len(labels) <= 8 else []


def sources_of(row):
    music = row.get("musical") or {}
    result = set()
    for source in [*(music.get("sources") or []), *(row.get("sources") or [])]:
        value = (
            source
            if isinstance(source, str)
            else source.get("url")
            if isinstance(source, dict)
            else None
        )
        if not isinstance(value, str):
            continue
        parsed = urlparse(value)
        host = (parsed.hostname or "").lower()
        if (
            parsed.scheme == "https"
            and host
            and not (host == "spotify.com" or host.endswith(".spotify.com"))
        ):
            result.add(value)
    return sorted(result)


def track_id(value):
    match = TRACK.fullmatch(value) if isinstance(value, str) else None
    return match.group(1) if match else None


def fingerprint(code):
    return hashlib.sha256(f"recordings-v1|{code}".encode()).hexdigest()


def build(library, annotations, itunes_rows, aliases):
    """Return safe context and a separate source ledger; all identities remain private."""
    rows = defaultdict(list)
    for row in annotations:
        rows[track_id(row.get("id"))].append(row)
    corroborated = defaultdict(list)
    for row in itunes_rows:
        if row.get("status") in RELEASE_CONFIRMED:
            corroborated[track_id(row.get("id"))].append(row)
    candidates = defaultdict(list)
    blocked = set()
    counts = Counter()
    for track in library:
        ident = track_id(track.get("uri"))
        code = str(track.get("code") or "").strip().upper().replace("-", "")
        if not ident or track_id(track.get("id")) != ident or not ISRC.fullmatch(code):
            counts["invalid_identity"] += 1
            continue
        matches = rows.get(ident, [])
        if len(matches) != 1:
            if len(matches) > 1:
                blocked.add(code)
            counts["ambiguous_annotation"] += 1
            continue
        row = matches[0]
        if row.get("status") not in ACCEPTED:
            status = str(row.get("status") or "").casefold()
            if (
                "ambigu" in status
                or "conflict" in status
                or "ediciones demasiado cercanas" in status
            ):
                blocked.add(code)
            counts["unaccepted_status"] += 1
            continue
        music = row.get("musical") or {}
        scope = music.get("scope") or (
            "catalog_recording" if row.get("status") == "género de catálogo" else ""
        )
        confidence = music.get("confidence") or row.get("confidence")
        if confidence not in {"high", "medium"}:
            counts["uncertain"] += 1
            continue
        source = sources_of(row)
        labels = genres_of(music, aliases)
        if not source or not labels:
            counts["missing_evidence_or_genre"] += 1
            continue
        if scope == "release":
            # These statuses are emitted only after title, credits, release and
            # duration checks in the corresponding local research pipeline.
            valid = [
                evidence
                for evidence in corroborated.get(ident, [])
                if (evidence.get("musical") or {}).get("scope") == "release"
                and set(genres_of(evidence.get("musical") or {}, aliases)) == set(labels)
                and set(sources_of(evidence)) & set(source)
                and evidence.get("confidence") in {"high", "medium"}
            ]
            if not valid:
                counts["uncorroborated_release"] += 1
                continue
            weight = 0.3
        elif scope in SCOPES:
            weight = 1.0 if confidence == "high" else 0.6
        else:
            counts["ambiguous_scope"] += 1
            continue
        candidates[code].append(
            {
                "genres": labels,
                "weight": weight,
                "scope": scope,
                "confidence": confidence,
                "sources": source,
                "research_run": row.get("research_run"),
            }
        )
    context, provenance = {}, {}
    for code, options in candidates.items():
        if code in blocked:
            counts["blocked_ambiguous_recording"] += 1
            continue
        direct = [option for option in options if option["scope"] in SCOPES]
        selected = direct or options
        # Conflicting genres at the same identity/scope are not silently merged.
        if len({tuple(option["genres"]) for option in selected}) != 1:
            counts["conflicting_recording"] += 1
            continue
        selected.sort(key=lambda x: (-x["weight"], x["scope"], x["sources"]))
        best = selected[0]
        key = fingerprint(code)
        context[key] = {"genres": best["genres"], "weight": best["weight"]}
        provenance[key] = {
            "scope": best["scope"],
            "confidence": best["confidence"],
            "sources": best["sources"],
            "research_run": best["research_run"],
        }
        counts[f"weight_{best['weight']}"] += 1
    return dict(sorted(context.items())), dict(sorted(provenance.items())), counts


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def main():
    library = read(EXPERIMENT / "library.json")["tracks"]
    annotations = read(EXPERIMENT / "round2-consolidated-20261226-224008.json")["annotations"]
    lines = (EXPERIMENT / "itunes-likes.jsonl").read_text(encoding="utf-8").splitlines()
    itunes = [json.loads(line) for line in lines if line.strip()]
    for name in (
        "editorial-round2-album-primary-reviewed.json",
        "editorial-round2-album-secondary-reviewed.json",
    ):
        reviewed = read(EXPERIMENT / name)
        for row in reviewed["annotations"]:
            status = reviewed["attempts"].get(row.get("id"))
            if status == "categoría de publicación corroborada":
                itunes.append({**row, "status": status})
    aliases = {
        normalized(k): v for k, v in read(ROOT / "scripts" / "research_likes_genres.json").items()
    }
    context, provenance, counts = build(library, annotations, itunes, aliases)
    for path, payload in (
        (PRIVATE / "genre-context.json", context),
        (PRIVATE / "genre-provenance.json", provenance),
    ):
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"recordings": len(context), "counts": counts}, ensure_ascii=False))


if __name__ == "__main__":
    main()
