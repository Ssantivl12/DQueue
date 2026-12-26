"""Resolve shared pending fingerprints against independent MusicBrainz releases over SSH."""

import argparse
import json
import re
import subprocess
import sys
from collections import Counter

import duckdb

from dqueue.catalog import catalog_root
from dqueue.mobile_research import Decision, Review
from scripts.research_sources import identify, load_index, save_index


def resolve(reply, root, days, limit, offset=0, ref=None):
    items = [item for item in reply["items"] if item["days"] >= days]
    items.sort(key=lambda item: ("tags" not in item["missing"], -item["days"], item["previous"]))
    if ref:
        items = [item for item in items if item["key"][:12] == ref]
    selected = items[offset : offset + limit]
    keys = [item["key"] for item in selected if item["coded"]]
    matches = {}
    if keys and (root / "isrc.parquet").is_file():
        with duckdb.connect(config={"threads": "3", "memory_limit": "900MB"}) as db:
            db.read_parquet(str(root / "isrc.parquet")).create_view("codes")
            db.execute(
                """CREATE TEMP TABLE found AS SELECT * FROM (
                SELECT sha256(? || '|' || isrc) AS fingerprint,isrc,mbid FROM codes
                ) WHERE fingerprint IN (SELECT unnest(?))""",
                (reply["namespace"], keys),
            )
            if (root / "identity.parquet").is_file():
                db.read_parquet(str(root / "identity.parquet")).create_view("names")
                rows = db.execute("""SELECT fingerprint,isrc,mbid,title,artist FROM found
                    LEFT JOIN names USING(mbid)""").fetchall()
            else:
                rows = db.execute("SELECT *,NULL,NULL FROM found").fetchall()
            for key, code, mbid, title, artist in rows:
                matches.setdefault(key, []).append(
                    {"isrc": code, "mbid": str(mbid), "title": title, "artist": artist}
                )
    supplemental = load_index(root, reply["namespace"])
    result = []
    for item in selected:
        key = item["key"]
        row = {k: item[k] for k in ("missing", "days", "previous")}
        choices = matches.get(key, [])
        if item["coded"] and not choices and key in supplemental:
            row["research"] = supplemental[key]
            if candidate := supplemental[key]["musicbrainz"]:
                choices = [candidate]
        result.append(
            dict(row, ref=key[:12], musicbrainz=choices[0] if len(choices) == 1 else None)
        )
    return {"eligible": len(items), "items": result}


def remote(profile, command, body):
    if not re.fullmatch("shared|[0-9a-f]{12}", profile) or command not in {
        "pending",
        "history",
        "save",
        "proposals",
        "decide",
    }:
        raise ValueError("Perfil u operación inválidos")
    response = subprocess.run(
        [
            "ssh",
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=10",
            "homelab",
            "cd /srv/apps/dqueue/current && /srv/apps/dqueue/venv/bin/python -B -m dqueue.mobile_research "
            + profile
            + " "
            + command,
        ],
        input=json.dumps(body).encode("ascii"),
        stdout=subprocess.PIPE,
        check=True,
        timeout=60,
    )
    return json.loads(response.stdout)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--profile", default="shared", help="Solo para investigar el archivo privado 0.5"
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("identify", help="Cruza solo los pendientes compartidos")
    commands.add_parser("proposals", help="Lista propuestas y decisiones sin publicarlas")
    commands.add_parser("decide", help="Registra una decisión de identidad por entrada estándar")
    listing = commands.add_parser("pending")
    listing.add_argument("--days", type=int, default=0)
    listing.add_argument("--offset", type=int, default=0)
    listing.add_argument("--ref")
    listing.add_argument("--limit", type=int, default=20)
    commands.add_parser("history").add_argument("ref")
    commands.add_parser("save", help="Lee una revisión JSON de la entrada estándar")
    args = parser.parse_args()
    if args.command in {"identify", "proposals", "decide"} and args.profile != "shared":
        parser.error("La identificación ampliada solo admite el catálogo común")
    if args.command == "identify":
        root = catalog_root()
        index = identify(remote("shared", "pending", {}), root)
        save_index(root, index)
        print(json.dumps(Counter(row["status"] for row in index.values())))
        return
    body = {}
    if args.command == "decide":
        body = Decision.model_validate_json(sys.stdin.buffer.read()).model_dump()
    if args.command == "save":
        body = Review.model_validate_json(sys.stdin.buffer.read()).model_dump(exclude_unset=True)
    if args.command == "history":
        body = {"ref": args.ref}
    reply = remote(args.profile, args.command, body)
    if args.command == "pending":
        reply = resolve(
            reply,
            catalog_root(),
            max(0, args.days),
            max(1, min(args.limit, 500)),
            max(0, args.offset),
            args.ref,
        )
    print(json.dumps(reply, indent=2))


if __name__ == "__main__":
    main()
