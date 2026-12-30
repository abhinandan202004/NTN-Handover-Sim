import json
from datetime import datetime, timedelta

import numpy as np
import pytest
from pydantic import ValidationError
from sgp4.api import WGS72, Satrec, jday
from sgp4.exporter import export_tle
from sgp4.propagation import gstime

from ntn.config import Config, parse_tle
from ntn.engine import simulate
from ntn.orbits import sidereal_angle, tle_positions

ISS = """ISS (ZARYA)
1 25544U 98067A   19343.69339541  .00001764  00000-0  38792-4 0  9991
2 25544  51.6439 211.2001 0007417  17.6667  85.6398 15.50103472202482"""
START = datetime(2026, 1, 1)


def make(number, revs_per_day, inclination=0.0, node=0.0, anomaly=0.0, epoch=START):
    """A circular-orbit satellite as TLE lines."""
    sat = Satrec()
    day, fraction = jday(*epoch.timetuple()[:6])
    angles = np.radians([0.0, inclination, anomaly])
    sat.sgp4init(
        WGS72, "i", number, day + fraction - 2433281.5, 0, 0, 0, 1e-6,
        angles[0], angles[1], angles[2], revs_per_day * 2 * np.pi / 1440, np.radians(node),
    )  # fmt: skip
    return "\n".join([f"SAT {number}", *export_tle(sat)])


def fleet(planes, per_plane, epoch=START):
    """Roughly 1,200 km, like the default constellation but larger."""
    return "\n".join(
        make(1000 + p * per_plane + k, 13.16, 53, 360 * p / planes, 360 * k / per_plane + p, epoch)
        for p in range(planes)
        for k in range(per_plane)
    )


def test_matches_published_sgp4_position():
    # Reference position from the documentation of the sgp4 package, before Earth rotation.
    [(name, *lines)] = parse_tle(ISS)
    assert name == "ISS (ZARYA)"
    start = datetime(2019, 12, 9, 20, 42, 9)
    day, fraction = jday(*start.timetuple()[:6])
    x, y, z = tle_positions([Satrec.twoline2rv(*lines)], start, np.array([0.072]))[0, 0]
    a = gstime(day + fraction)
    back = [x * np.cos(a) - y * np.sin(a), x * np.sin(a) + y * np.cos(a), z]
    assert back == pytest.approx([-6102.44, -986.33, -2820.31], abs=1)


def test_sidereal_angle_matches_reference():
    days = np.array([2458827.862605, 2461041.5])
    assert sidereal_angle(days) == pytest.approx([gstime(d) for d in days], abs=1e-6)


def test_geostationary_satellite_stays_put():
    # Checks the direction of Earth rotation: the wrong sign would drift 30 degrees an hour.
    [(_, *lines)] = parse_tle(make(1, 1.00273791, anomaly=100))
    pos = tle_positions([Satrec.twoline2rv(*lines)], START, np.arange(0, 21601, 600.0))[:, 0]
    longitude = np.unwrap(np.arctan2(pos[:, 1], pos[:, 0]))
    assert np.degrees(np.ptp(longitude)) < 0.5


def test_two_line_entries_blank_lines_and_duplicates():
    name, first, second = ISS.split("\n")
    assert parse_tle(f"\n{first}\r\n{second}\n\n0 {name}\n{first}\n{second}") == [(name, first, second)]
    assert parse_tle(f"{first}\n{second}")[0][0] == "NORAD 25544"


@pytest.mark.parametrize(
    "text, message",
    [
        ("", "incomplete"),
        ("hello", "incomplete"),
        ("hello\nworld", "line 2 is not"),
        ("\n".join(ISS.split("\n")[:2]), "incomplete"),
        (ISS.replace("51.6439", "51.6438"), "line 3 is damaged"),
        ("<html>\n<body>\n</html>", "line 2 is not"),
    ],
)
def test_bad_text_is_explained(text, message):
    with pytest.raises(ValidationError, match=message):
        Config(tle=text)


def test_run_uses_real_satellites_and_can_be_repeated():
    r = simulate(Config(tle=fleet(6, 8), duration_s=120))
    json.dumps(r)
    assert len(r["satellite_names"]) == len(r["satellites"][0]) == 48
    assert r["satellite_names"][0] == "SAT 1000"
    assert r["config"]["start_utc"] == "2026-01-01T00:00:00"
    assert r["note"] == ""
    assert any(s is not None for step in r["serving"] for s in step)
    assert simulate(Config(**r["config"]))["serving"] == r["serving"]


def test_large_file_keeps_the_best_covering_satellites():
    big = fleet(18, 20)
    r = simulate(Config(tle=big, duration_s=600))
    assert len(r["satellite_names"]) <= 50 and "of 360 satellites" in r["note"]
    assert min(len(sats) for step in r["candidates"] for sats in step) >= 2
    first_50 = "\n".join(big.split("\n")[:150])
    naive = simulate(Config(tle=first_50, duration_s=600))
    assert np.mean([len(s) for step in naive["candidates"] for s in step]) < np.mean(
        [len(s) for step in r["candidates"] for s in step]
    )
    # The returned config holds only what was used, so it repeats exactly.
    again = simulate(Config(**r["config"]))
    assert again["satellites"] == r["satellites"] and again["note"] == ""


def test_old_orbit_data_is_skipped_or_rejected():
    old = make(7, 13.16, 53, epoch=START - timedelta(days=60))
    r = simulate(Config(tle=f"{fleet(2, 4)}\n{old}", duration_s=60))
    assert len(r["satellite_names"]) == 8 and r["note"].startswith("Skipped 1 ")
    with pytest.raises(ValueError, match="30 days"):
        simulate(Config(tle=old, start_utc="2026-01-01T00:00:00Z", duration_s=60))


def test_longest_visibility_with_real_satellites():
    r = simulate(
        Config(tle=fleet(6, 8), duration_s=300, handover={"strategy": "longest_visibility"})
    )
    assert any(s is not None for step in r["serving"] for s in step)


def test_start_time_is_converted_to_utc():
    assert Config(start_utc="2026-01-01T05:30:00+05:30").start_utc == datetime(2026, 1, 1)
