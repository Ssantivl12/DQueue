"""Offline diagnostics with matched openers. These are not listener preferences."""

import argparse
import json
from hashlib import sha256
from heapq import nsmallest
from itertools import pairwise
from pathlib import Path
from random import Random
from statistics import mean
from time import perf_counter

from dqueue.learning import ALGORITHM
from dqueue.sequence import (
    Action,
    Playlist,
    Track,
    apply,
    comparable_counts,
    distance,
    estimate_energy,
    make_session,
)


def nearest_order(tracks: list[Track], start: int, *, lookahead: bool = False) -> list[int]:
    """Greedy baseline, optionally comparing one extra step for the three closest."""
    order = [start]
    pending = set(range(1, len(tracks) + 1)) - {start}

    def edge(a: int, b: int) -> float:
        return distance(tracks[a - 1], tracks[b - 1])

    while pending:
        top = nsmallest(3 if lookahead else 1, ((edge(order[-1], i), i) for i in pending))
        if lookahead and len(pending) > 1:
            top = [(cost + min(edge(i, j) for j in pending if j != i), i) for cost, i in top]
        _, chosen = min(top)
        order.append(chosen)
        pending.remove(chosen)
    return order


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "catalog", type=Path, nargs="?", default=Path("docs/research/sources/contrastes.json")
    )
    options = parser.parse_args()
    content = options.catalog.read_bytes()
    catalog = Playlist.model_validate_json(content)
    if any(t.spotify_uri for t in catalog.tracks):
        parser.error("Use an independent playlist for offline evaluation.")
    if len(catalog.tracks) < 2:
        parser.error("Use at least two tracks.")

    def cost(order: list[int]) -> float:
        return mean(
            distance(catalog.tracks[a - 1], catalog.tracks[b - 1]) for a, b in pairwise(order)
        )

    candidates = list(range(1, len(catalog.tracks) + 1))
    results = []
    original, nearest, lookahead = [], [], []
    directional = {"calma": [], "energia": []}
    covered, pairs = comparable_counts(catalog.tracks)
    next_changes = window_changes = 0
    for start in candidates:
        session = make_session("comparison", catalog.title, catalog.tracks)
        apply(session, Action(kind="play", id=start, revision=session.revision))
        windows = []
        for direction in ("calma", "energia"):
            copy = session.model_copy(deep=True)
            apply(copy, Action(kind="direction", direction=direction, revision=copy.revision))
            windows.append(copy.upcoming)
            if copy.direction_supported:
                sign = 1 if direction == "energia" else -1
                directional[direction].append(
                    sign * (estimate_energy(catalog.tracks[copy.upcoming[0] - 1]) or 0) > 0
                )
        next_changes += windows[0][0] != windows[1][0]
        window_changes += windows[0] != windows[1]
        while session.current_id is not None:
            apply(session, Action(kind="finish", id=session.current_id, revision=session.revision))
        sequence = [event.id for event in session.history]
        assert sorted(sequence) == candidates
        original.append(cost(candidates[start - 1 :] + candidates[: start - 1]))
        nearest.append(cost(nearest_order(catalog.tracks, start)))
        lookahead.append(cost(nearest_order(catalog.tracks, start, lookahead=True)))
        others = [item for item in candidates if item != start]
        shuffles = [cost([start, *Random(seed).sample(others, len(others))]) for seed in range(30)]
        results.append((cost(sequence), mean(shuffles)))

    scale = make_session(
        "scale", "2,500 occurrences", [catalog.tracks[i % len(catalog.tracks)] for i in range(2500)]
    )
    before = perf_counter()
    apply(scale, Action(kind="play", id=1, revision=scale.revision))
    first_ms = (perf_counter() - before) * 1000
    print(
        json.dumps(
            {
                "algorithm": ALGORITHM,
                "personal_history": False,
                "input_sha256": sha256(content).hexdigest(),
                "entries": len(candidates),
                "with_comparable_peer": covered,
                "comparable_pairs": pairs,
                "openers": len(results),
                "random_orders_per_opener": 30,
                "calm_vs_energy_next_changes": next_changes,
                "calm_vs_energy_window_changes": window_changes,
                "next_matches_estimated_direction": {
                    mode: {"matches": sum(values), "eligible_openers": len(values)}
                    for mode, values in directional.items()
                },
                "average_original_distance": round(mean(original), 4),
                "average_nearest_distance": round(mean(nearest), 4),
                "average_two_step_distance": round(mean(lookahead), 4),
                "average_sequence_distance": round(mean(a for a, _ in results), 4),
                "average_shuffle_distance": round(mean(b for _, b in results), 4),
                "first_window_ms_for_2500_repeated_demo_entries": round(first_ms, 1),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
