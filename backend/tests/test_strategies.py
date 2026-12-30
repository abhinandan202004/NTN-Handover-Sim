import json

import numpy as np
import pytest

from ntn.config import Config, Handover
from ntn.engine import LOOKAHEAD_S, remaining_s, simulate, summarise_handovers
from ntn.handover import run_handover

STRATEGIES = ["a3", "elevation", "longest_visibility", "conditional"]


def run(strategy, snr, rank=None, delay=10.0, **settings):
    """snr and rank hold one list per satellite, one value per 100 ms tick."""
    h = Handover(
        strategy=strategy,
        **{"time_to_trigger_ms": 500, "prepare_ms": 100, "execute_ms": 100, **settings},
    )
    snr = np.array(snr, dtype=float).T
    rank = snr if rank is None else np.array(rank, dtype=float).T
    serving, events, downtime = run_handover(snr, np.full(snr.shape, delay), rank, h, 0)
    return serving.tolist(), events, [e["type"] for e in events], downtime


def test_elevation_ignores_signal_strength():
    flat = [[10] * 40, [5] * 40]
    _, events, types, _ = run("elevation", flat, [[30] * 40, [20] * 10 + [36] * 30])
    assert types == ["connected", "handover"]
    assert events[1]["target"] == 1
    # Inside the 5 degree margin nothing happens.
    assert run("elevation", flat, [[30] * 40, [34] * 40])[2] == ["connected"]


def test_longest_visibility_waits_until_the_satellite_is_leaving():
    time_left = np.arange(400)[::-1] / 10  # 39.9 s down to 0
    snr = [[10] * 400, [8] * 400, [9] * 400]
    # Satellites 1 and 2 only become usable later, so the user starts on 0.
    snr[1][:50] = snr[2][:50] = [-5] * 50
    _, events, types, _ = run(
        "longest_visibility", snr, [time_left, [300] * 400, [200] * 400], visibility_lead_s=10
    )
    assert types == ["connected", "handover"]
    assert events[1]["target"] == 1
    # 10 s left at 29.9 s, then 500 ms trigger and 260 ms latency.
    assert events[1]["time"] == pytest.approx(30.66)


def test_conditional_skips_preparation_at_the_trigger():
    snr = [[10] * 40, [8] * 10 + [14] * 30]
    _, a3, _, _ = run("a3", snr)
    _, cho, _, _ = run("conditional", snr)
    assert a3[1]["latency_ms"] == pytest.approx(260)
    assert cho[1]["latency_ms"] == pytest.approx(140)
    assert a3[1]["interruption_ms"] == cho[1]["interruption_ms"] == pytest.approx(140)


def test_conditional_waits_for_preparation():
    # Never near the source before 1.0 s, so preparation (300 + 20 ms) outlasts the trigger.
    _, events, _, _ = run(
        "conditional", [[10] * 40, [5] * 10 + [14] * 30], time_to_trigger_ms=0, prepare_ms=300
    )
    assert events[1]["time"] == pytest.approx(1.4 + 0.14)
    assert events[1]["latency_ms"] == pytest.approx(400 + 140)


def test_conditional_rescues_a_lost_link():
    snr = [[10] * 10 + [-5] * 30, [9] * 40]
    _, _, types, a3_down = run("a3", snr)
    assert types == ["connected", "link_lost", "reconnected"]
    _, events, types, cho_down = run("conditional", snr)
    assert types == ["connected", "handover"]
    assert events[1]["interruption_ms"] == pytest.approx(140)
    assert (a3_down, cho_down) == (pytest.approx(1000), pytest.approx(140))


def test_ping_pong_is_a_quick_return():
    back_and_forth = [[10] * 80, [5] * 10 + [14] * 20 + [5] * 50]
    _, events, _, _ = run("a3", back_and_forth, ping_pong_window_s=5)
    assert [e["ping_pong"] for e in events] == [False, False, True]
    _, events, _, _ = run("a3", back_and_forth, ping_pong_window_s=1)
    assert [e["ping_pong"] for e in events] == [False, False, False]
    m = summarise_handovers(events, 0)
    assert (m["handovers"], m["success_pct"], m["ping_pong_pct"]) == (2, 100, 0)


def test_downtime_includes_time_before_and_after_connections():
    assert run("a3", [[-5] * 10 + [10] * 11 + [-5] * 10])[3] == pytest.approx(1000 + 900)
    assert run("a3", [[-5] * 11])[3] == pytest.approx(1000)


def test_metrics_without_handovers_are_empty_not_zero():
    m = summarise_handovers([], 0)
    assert m["success_pct"] is m["latency_ms"] is m["ping_pong_pct"] is None


def test_remaining_time_continues_past_the_end():
    candidate = np.array([[1, 1, 0], [0, 1, 1]], bool)
    future = np.zeros((len(LOOKAHEAD_S), 3), bool)
    future[:2, 1] = True  # still visible at +5 and +10 s, gone at +15 s
    assert remaining_s(candidate, future) == pytest.approx(
        np.array([[0.1, 15.1, 0], [0, 15, 5]])
    )


def test_strategies_share_orbits_and_differ_in_result():
    runs = {
        s: simulate(Config(duration_s=600, handover={"strategy": s})) for s in STRATEGIES
    }
    for r in runs.values():
        json.dumps(r)  # NumPy scalars would break the API
        assert r["satellites"] == runs["a3"]["satellites"]
        assert r["candidates"] == runs["a3"]["candidates"]
        assert r["metrics"]["all"]["handovers"] == sum(
            m["handovers"] for m in r["metrics"]["users"]
        )
    assert len({str(r["serving"]) for r in runs.values()}) == 4
