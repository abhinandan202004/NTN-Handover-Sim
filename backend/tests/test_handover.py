import numpy as np
import pytest

from ntn.channel import path_loss_db, propagation_ms, shadowing_db, snr_db
from ntn.config import Config, Handover, Radio
from ntn.engine import simulate
from ntn.handover import run_handover

H = Handover(
    hysteresis_db=3, time_to_trigger_ms=500, prepare_ms=100, execute_ms=100, recovery_ms=1000
)
DELAY = 10.0


def run(*snr_by_satellite, h=H):
    """Each argument is one satellite's SNR per 100 ms tick."""
    snr = np.array(snr_by_satellite, dtype=float).T
    serving, events, _ = run_handover(snr, np.full(snr.shape, DELAY), snr, h, min_snr_db=0)
    return serving.tolist(), events, [e["type"] for e in events]


def test_link_budget_matches_3gpp_case_sc9():
    # TR 38.821 link budget results, SC9 downlink: LEO-600, 30 degrees, 159.1 dB, CNR 6.6 dB.
    distance = 1075.2
    radio = Radio(eirp_dbw_mhz=34, g_over_t_db=-31.6, extra_loss_db=0.1 + 3 + 2.2)
    assert path_loss_db(distance, 2) == pytest.approx(159.1, abs=0.05)
    assert snr_db(distance, radio) == pytest.approx(6.6, abs=0.1)


def test_snr_falls_and_delay_grows_with_distance():
    assert snr_db(1200, Radio()) - snr_db(2400, Radio()) == pytest.approx(6.02, abs=0.01)
    assert propagation_ms(299.792458) == pytest.approx(1)


def test_shadowing_statistics():
    radio = Radio(shadowing_db=4, shadowing_time_s=20)
    x = shadowing_db(20000, 50, 1, radio, np.random.default_rng(0))
    assert x.std() == pytest.approx(4, rel=0.03)
    assert np.mean(x[20:] * x[:-20]) / x.var() == pytest.approx(np.exp(-1), abs=0.03)


def test_handover_timing():
    serving, events, types = run([10] * 40, [5] * 10 + [14] * 30)
    assert types == ["connected", "handover"]
    # Better from 1.0 s, triggered at 1.5 s, command after 100 + 2 x 10 ms,
    # complete after a further 100 + 4 x 10 ms.
    assert events[1]["time"] == pytest.approx(1.76)
    assert events[1]["latency_ms"] == pytest.approx(260)
    assert (events[1]["source"], events[1]["target"]) == (0, 1)
    assert serving[16] == 0 and serving[17] == -1 and serving[18] == 1


def test_no_handover_inside_hysteresis():
    assert run([10] * 40, [12.9] * 40)[2] == ["connected"]
    serving, _, types = run([10] * 40, [5] * 5 + [13] * 35)
    assert types == ["connected"] and set(serving) == {0}


def test_no_handover_when_improvement_is_shorter_than_time_to_trigger():
    assert run([10] * 40, ([5] * 5 + [15] * 5) * 4)[2] == ["connected"]


def test_fails_when_source_is_lost_before_the_command():
    _, events, types = run([10] * 16 + [-5] * 24, [5] * 10 + [14] * 30)
    assert types == ["connected", "handover_failed", "reconnected"]
    assert events[1]["reason"] == "source link lost"
    assert events[2]["time"] - events[1]["time"] == pytest.approx(1)


def test_fails_when_target_is_lost_during_execution():
    _, events, types = run([10] * 40, [5] * 10 + [14] * 7 + [-5] * 23)
    assert types == ["connected", "handover_failed", "reconnected"]
    assert events[1]["reason"] == "target unsuitable"
    assert events[2]["target"] == 0


def test_link_lost_without_a_better_satellite():
    serving, _, types = run([10] * 10 + [-5] * 10 + [10] * 20)
    assert types == ["connected", "link_lost", "reconnected"]
    assert serving[9] == 0 and serving[10] == -1 and serving[20] == 0


def test_same_seed_repeats_and_other_seed_differs():
    config = Config(duration_s=300)
    assert simulate(config) == simulate(config)
    assert simulate(config)["snr"] != simulate(Config(duration_s=300, seed=2))["snr"]


def test_default_run_is_consistent():
    r = simulate(Config())
    assert "handover" in {e["type"] for e in r["events"]}
    for step in range(len(r["times"])):
        for u, s in enumerate(r["serving"][step]):
            assert (s is None) == (r["snr"][step][u] is None)
            assert s is None or s in r["candidates"][step][u]
