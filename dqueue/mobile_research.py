"""Shared recording catalog and isolated legacy corrections. Only the local SSH operator can publish."""

import json
import re
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

POOL = "recordings-v1"
FIELDS = ("tempo", "ab_loudness", "onset_rate", "tags")
Mood = Annotated[str, Field(pattern=r"^[a-záéíóúüñ][a-záéíóúüñ0-9_]{1,31}$")]
Fingerprint = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class Strict(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)


class Gap(Strict):
    key: Fingerprint
    coded: bool
    missing: int = Field(ge=1, le=15)


class Exchange(Strict):
    emotion: bool = False
    pool: Literal["recordings-v1"] | None = None
    after: int = Field(ge=0, le=2**53 - 1)
    gaps: list[Gap] = Field(max_length=1000)


class Values(Strict):
    valence: float | None = Field(default=None, ge=0, le=1)
    arousal: float | None = Field(default=None, ge=0, le=1)
    scores: dict[Mood, Annotated[float, Field(ge=0, le=1)]] | None = Field(
        default=None, min_length=1, max_length=12
    )
    tempo: float | None = Field(default=None, gt=0, le=400)
    ab_loudness: float | None = Field(default=None, ge=0, le=1)
    onset_rate: float | None = Field(default=None, ge=0, le=100)
    tags: list[Mood] | None = Field(default=None, min_length=1, max_length=12)


class Review(Strict):
    ref: str = Field(pattern=r"^[a-f0-9]{12}$")
    previous: int = Field(ge=0)
    method: Literal["measured", "documented", "personal", "curated", "hypothesis", "retract"]
    source: str = Field(min_length=1, max_length=500)
    note: str = Field(default="", max_length=500)
    values: Values

    @model_validator(mode="after")
    def check_evidence(self):
        data = self.values.model_dump(exclude_unset=True)
        if not self.source.strip() or not data:
            raise ValueError("Falta la fuente o el resultado")
        if self.method == "retract":
            if any(value is not None for value in data.values()):
                raise ValueError("Para retirar usa null")
        elif None in data.values():
            raise ValueError("Solo se admite null al retirar")
        if self.method == "personal" and set(data) != {"tags"}:
            raise ValueError("Una impresión personal solo puede proponer etiquetas")
        if self.method in ("curated", "hypothesis") and not set(data) <= {
            "tags",
            "scores",
            "valence",
            "arousal",
        }:
            raise ValueError("La interpretación no reemplaza medidas acústicas")
        if self.values.tags and len(set(self.values.tags)) != len(self.values.tags):
            raise ValueError("Etiquetas repetidas")
        return self


def _schema(db):
    db.execute("""CREATE TABLE IF NOT EXISTS research (
        key TEXT PRIMARY KEY, coded INTEGER NOT NULL, missing INTEGER NOT NULL,
        first_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        revision INTEGER NOT NULL DEFAULT 0, patch TEXT NOT NULL DEFAULT '{}')""")
    db.execute("""CREATE TABLE IF NOT EXISTS reviews (
        revision INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL,
        evidence TEXT NOT NULL, published INTEGER NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP)""")
    db.execute("CREATE INDEX IF NOT EXISTS updated ON research(revision)")
    db.execute("CREATE INDEX IF NOT EXISTS reviewed ON reviews(key,revision)")


def pool_path(directory: Path):
    path = directory / "recordings-v1.sqlite3"
    if path.is_symlink() or (path.exists() and path.stat().st_nlink != 1):
        raise ValueError("Base compartida inválida")
    return path


def attach(router: APIRouter, authenticate):
    @router.post("/api/mobile/research")
    def exchange(body: Exchange, target: Annotated[Path, Depends(authenticate)]) -> dict:
        # Only explicitly versioned recording keys are portable. Never copy a user's
        # historical fingerprints, reviews, events or profile into the common pool.
        if body.pool == POOL:
            target = pool_path(target.parent)
        if not body.gaps and not target.exists():
            return {"accepted": 0, "changes": [], "more": False}
        masks = {}
        for gap in body.gaps:
            masks[gap.key, gap.coded] = masks.get((gap.key, gap.coded), 0) | gap.missing
        with closing(sqlite3.connect(target)) as db, db:
            _schema(db)
            db.executemany(
                """INSERT INTO research(key,coded,missing) VALUES (?,?,?)
                ON CONFLICT(key) DO UPDATE SET last_seen=CURRENT_TIMESTAMP,
                missing=research.missing | excluded.missing
                WHERE research.coded=excluded.coded AND (research.missing | excluded.missing)!=research.missing""",
                [(key, coded, mask) for (key, coded), mask in masks.items()],
            )
            rows = db.execute(
                "SELECT revision,key,patch FROM research WHERE revision>? ORDER BY revision LIMIT 501",
                (body.after,),
            ).fetchall()
        return {
            "accepted": len(body.gaps),
            "changes": [
                {
                    "revision": rev,
                    "key": key,
                    "values": {
                        k: v for k, v in json.loads(patch).items() if body.emotion or k in FIELDS
                    },
                }
                for rev, key, patch in rows[:500]
            ],
            "more": len(rows) > 500,
        }


def _key(db, ref: str) -> str:
    if not re.fullmatch("[a-f0-9]{12}", ref):
        raise ValueError("Referencia inválida")
    rows = db.execute("SELECT key FROM research WHERE key GLOB ?", (ref + "*",)).fetchall()
    if len(rows) != 1:
        raise ValueError("Referencia inexistente o ambigua")
    return rows[0][0]


def review(db, entry: Review):
    db.execute("BEGIN IMMEDIATE")
    key = _key(db, entry.ref)
    last = db.execute(
        "SELECT coalesce(max(revision),0) FROM reviews WHERE key=?", (key,)
    ).fetchone()[0]
    evidence = entry.model_dump_json(exclude_unset=True)
    if last:
        prior, published_before = db.execute(
            "SELECT evidence,published FROM reviews WHERE revision=?", (last,)
        ).fetchone()
        # A lost response or resubmission with the refreshed cursor is still one review.
        previous_entry = Review.model_validate_json(prior)
        if (
            previous_entry.model_copy(update={"previous": entry.previous}) == entry
            and previous_entry.values.model_fields_set == entry.values.model_fields_set
        ):
            return {"ref": entry.ref, "revision": last, "published": bool(published_before)}
    if last != entry.previous:
        raise ValueError("La revisión cambió. Consulta el historial antes de editar.")
    published = entry.method != "hypothesis"
    if published:
        patch = json.loads(
            db.execute("SELECT patch FROM research WHERE key=?", (key,)).fetchone()[0]
        )
        original = patch.copy()
        for field, value in entry.values.model_dump(exclude_unset=True).items():
            if value is None:
                patch.pop(field, None)
            else:
                patch[field] = value
        if patch == original:
            return {"ref": entry.ref, "revision": last, "published": False, "unchanged": True}
    revision = db.execute(
        "INSERT INTO reviews(key,evidence,published) VALUES (?,?,?)",
        (key, evidence, published),
    ).lastrowid
    if published:
        db.execute(
            "UPDATE research SET patch=?,revision=? WHERE key=?", (json.dumps(patch), revision, key)
        )
    return {"ref": entry.ref, "revision": revision, "published": published}


def pending(db):
    rows = db.execute("""SELECT r.key,r.coded,r.missing,r.patch,
        CAST(julianday('now')-julianday(r.first_seen) AS INTEGER),
        coalesce((SELECT max(revision) FROM reviews WHERE key=r.key),0)
        FROM research r ORDER BY r.first_seen,r.key""")
    for key, coded, mask, raw, days, previous in rows:
        patch = json.loads(raw)
        missing = [
            name for bit, name in enumerate(FIELDS) if mask & (1 << bit) and name not in patch
        ]
        if missing:
            yield {
                "key": key,
                "coded": bool(coded),
                "missing": missing,
                "days": days,
                "previous": previous,
            }


def operate(directory: Path, profile: str, command: str, body: dict):
    if profile == "shared":
        path = pool_path(directory)
        if command == "save" and body.get("method") == "personal":
            raise ValueError("Las valoraciones personales no se publican en el catálogo común")
    else:
        if not re.fullmatch("[a-f0-9]{12}", profile):
            raise ValueError("Perfil inválido")
        paths = list(directory.glob(f"spotify-{profile}*.sqlite3"))
        if len(paths) != 1 or not re.fullmatch("spotify-[a-f0-9]{64}", paths[0].stem):
            raise ValueError("Perfil inexistente o ambiguo")
        path = paths[0]
        if path.is_symlink() or path.stat().st_nlink != 1:
            raise ValueError("Base inválida")
    with closing(sqlite3.connect(path)) as db, db:
        _schema(db)
        if command == "pending":
            return {
                "namespace": POOL if profile == "shared" else path.stem[8:],
                "items": list(pending(db)),
            }
        if command == "history":
            key = _key(db, body["ref"])
            return [
                {"revision": rev, "created": ts, "entry": json.loads(raw)}
                for rev, ts, raw in db.execute(
                    "SELECT revision,created,evidence FROM reviews WHERE key=? ORDER BY revision",
                    (key,),
                )
            ]
        if command == "save":
            return review(db, Review.model_validate(body))
    raise ValueError("Operación inválida")


if __name__ == "__main__":
    try:
        result = operate(
            Path("/srv/apps/dqueue/data"), sys.argv[1], sys.argv[2], json.load(sys.stdin)
        )
        if sys.argv[1:3] == ["shared", "save"] and result.get("published"):
            try:
                with httpx.Client(trust_env=False, timeout=3) as client:
                    client.post(
                        "http://127.0.0.1:4190/internal/catalog-published"
                    ).raise_for_status()
            except httpx.HTTPError:
                result["notification"] = "deferred"
        print(json.dumps(result))
    except ValidationError as exc:
        sys.exit(str(exc.errors(include_input=False, include_url=False)))
    except (ValueError, KeyError, IndexError) as exc:
        sys.exit(str(exc))
