import numpy as np
import pytest
from pydantic import ValidationError

from ntn.config import Config, Constellation, User
from ntn.engine import simulate
from ntn.orbits import (
    EARTH_MU,
    EARTH_RADIUS_KM,
    EARTH_ROTATION,
    elevation_deg,
    ground_position,
    satellite_positions,
    user_positions,
)


def test_altitude_is_constant():
    pos = satellite_positions(Constellation(), np.arange(0, 7000, 50))
    assert np.allclose(np.linalg.norm(pos, axis=-1), EARTH_RADIUS_KM + 1200)


def test_period_matches_kepler():
    c = Constellation()
    period = 2 * np.pi * np.sqrt((EARTH_RADIUS_KM + c.altitude_km) ** 3 / EARTH_MU)
    start, end = satellite_positions(c, np.array([0, period]))
    # After one orbit the satellite is back in place, but the Earth has turned.
    a = EARTH_ROTATION * period
    turn = np.array([[np.cos(a), np.sin(a), 0], [-np.sin(a), np.cos(a), 0], [0, 0, 1]])
    assert np.allclose(end, start @ turn.T, atol=1e-6)


def test_default_satellites_never_come_close():
    pos = satellite_positions(Constellation(), np.arange(0, 6600, 10))
    a, b = np.triu_indices(48, k=1)
    assert np.linalg.norm(pos[:, a] - pos[:, b], axis=-1).min() > 1000


def test_elevation():
    ground = ground_position(20, 30)[None, None]
    up = ground * 1.2
    assert elevation_deg(ground, up)[0, 0, 0] == pytest.approx(90)
    assert elevation_deg(ground, -up)[0, 0, 0] == pytest.approx(-90)


def test_user_moves_at_set_speed_and_heading():
    user = User(name="u", lat=0, lon=0, speed_kmh=900, heading_deg=90)
    end = user_positions(user, np.array([0, 3600]))[1]
    assert np.degrees(np.arctan2(end[1], end[0])) == pytest.approx(
        np.degrees(900 / EARTH_RADIUS_KM)
    )
    assert end[2] == pytest.approx(0, abs=1e-6)


def test_candidates_need_a_gateway():
    far = simulate(Config(gateways=[{"name": "g", "lat": -40, "lon": 175}], duration_s=60))
    assert all(not sats for step in far["candidates"] for sats in step)


def test_default_scenario_has_overlapping_coverage():
    counts = [len(s) for step in simulate(Config())["candidates"] for s in step]
    assert min(counts) >= 1
    assert np.mean(counts) >= 2


@pytest.mark.parametrize(
    "bad",
    [
        {"constellation": {"satellites": 47}},
        {"constellation": {"satellites": 60}},
        {"constellation": {"planes": 1, "phasing": 1}},
        {"users": []},
        {"duration_s": 0},
        {"typo": 1},
    ],
)
def test_invalid_config_is_rejected(bad):
    with pytest.raises(ValidationError):
        Config.model_validate(bad)
