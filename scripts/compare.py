"""Compare a playback pass with anchored shuffle using the same distance diagnostic."""

import argparse
import json
from itertools import pairwise
from pathlib import Path
from random import Random
from statistics import mean
from time import perf_counter

from dqueue.main import Playlist
from dqueue.sequence import Action, apply, distance, make_session


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path, nargs="?", default=Path("data/demo.json"))
    options = parser.parse_args()
    catalog = Playlist.model_validate_json(options.catalog.read_text())
    if len(catalog.tracks) < 2:
        parser.error("Use at least two tracks.")

    def cost(order: list[int]) -> float:
        return mean(
            distance(catalog.tracks[a - 1], catalog.tracks[b - 1]) for a, b in pairwise(order)
        )

    candidates = list(range(1, len(catalog.tracks) + 1))
    results = []
    for start in candidates:
        session = make_session("comparison", catalog.title, catalog.tracks)
        apply(session, Action(kind="play", id=start, revision=session.revision))
        while session.current_id is not None:
            apply(session, Action(kind="finish", id=session.current_id, revision=session.revision))
        sequence = [event.id for event in session.history]
        assert sorted(sequence) == candidates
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
                "entries": len(candidates),
                "openers": len(results),
                "random_orders_per_opener": 30,
                "average_sequence_distance": round(mean(a for a, _ in results), 4),
                "average_shuffle_distance": round(mean(b for _, b in results), 4),
                "first_window_ms_for_2500_repeated_demo_entries": round(first_ms, 1),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
