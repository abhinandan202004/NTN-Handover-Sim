import numpy as np
import pytest

from ntn.channel import GRID, beam_gain, beam_radius, beam_sinr_db, nearest_beam
from ntn.config import Config, Radio
from ntn.engine import beam_changes, simulate

RADIO = Radio()


def directions(n=500, reach=0.8):
    return np.random.default_rng(0).uniform(-reach, reach, (n, 2))


def test_gain_is_half_at_the_beam_edge():
    assert beam_gain(0) == pytest.approx(1)
    assert beam_gain(1) == pytest.approx(0.5, abs=1e-4)
    assert beam_gain(3.8317 / 1.61634) == pytest.approx(0, abs=1e-6)  # first zero of J1


def test_beam_size_matches_3gpp():
    # TR 38.821: spacing 0.0668 in the UV plane, 90 km across below a satellite at 1200 km.
    assert np.hypot(*GRID[0]) * beam_radius(RADIO) == pytest.approx(0.0668, abs=2e-4)
    assert 2 * 1200 * np.tan(np.radians(RADIO.beam_width_deg / 2)) == pytest.approx(90, abs=3)


def test_nearest_beam_matches_brute_force():
    uv = directions()
    steps = np.array([(q, r) for q in range(-30, 31) for r in range(-30, 31)])
    centres = steps @ GRID * beam_radius(RADIO)
    best = steps[np.linalg.norm(uv[:, None] - centres, axis=2).argmin(axis=1)]
    assert (nearest_beam(uv, RADIO) == best).all()
    # So nobody is served from outside the half-power edge.
    offset = uv / beam_radius(RADIO) - best @ GRID
    assert np.hypot(*offset.T).max() <= 1 + 1e-9


def test_interference():
    uv = directions()
    beam = nearest_beam(uv, RADIO)

    def sinr(**settings):
        return beam_sinr_db(np.full(len(uv), 15.0), uv, beam, Radio(**settings))

    quiet, reuse3, reuse1 = (
        sinr(neighbour_load_pct=0),
        sinr(),
        sinr(frequency_reuse=1),
    )
    assert quiet.max() <= 15 and quiet.min() >= 15 - 3.02  # only the beam's own shape
    assert (reuse3 < quiet).all() and (reuse1 < reuse3).all()
    # At a corner of three beams the two neighbours are as strong as the own beam.
    corner = GRID.sum(axis=0) / 3 * beam_radius(RADIO)
    at_corner = beam_sinr_db([60], [corner], nearest_beam([corner], RADIO), Radio(frequency_reuse=1))
    assert -4 < at_corner[0] < -3


def test_beam_change_interruption():
    served_by = np.array([0, 0, 0, 0, 1, 1, -1, 0])
    beam = np.array([5, 5, 6, 6, 7, 7, 0, 5])
    changed, sending = beam_changes(served_by, beam, 50)
    # Moving to another satellite or reconnecting is not a beam change.
    assert np.flatnonzero(changed).tolist() == [2]
    assert sending.tolist() == [1, 1, 0.5, 1, 1, 1, 1, 1]
    assert beam_changes(served_by, beam, 250)[1].tolist() == [1, 1, 0, 0, 0.5, 1, 1, 1]


def test_parked_user_changes_beam_as_the_satellite_passes():
    r = simulate(
        Config(users=[{"name": "Parked", "lat": 48.9, "lon": 2.4}], handover={"strategy": "elevation"})
    )
    # Ground speed is about 6 km/s and beams are 80 to a few hundred km apart on the ground.
    seconds_per_beam = 1200 / r["metrics"]["all"]["beam_changes"]
    assert 10 < seconds_per_beam < 60
    for serving, centre in zip(r["serving"], r["beams"]):
        assert (serving[0] is None) == (centre[0] is None)


def test_without_beams():
    r = simulate(Config(duration_s=60, radio={"beams": False}))
    assert r["metrics"]["all"]["beam_changes"] is None
    assert all(centre is None for step in r["beams"] for centre in step)


def test_beams_cost_signal():
    with_beams, without = (
        simulate(Config(duration_s=60, radio={"beams": on}))["snr"] for on in (True, False)
    )
    assert with_beams[0][0] < without[0][0]
