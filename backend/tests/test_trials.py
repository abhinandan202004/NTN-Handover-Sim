import os
import signal
from datetime import timedelta

import numpy as np
import pytest
from fastapi import HTTPException
from test_tle import START, fleet, make

from ntn import api
from ntn.config import Config
from ntn.engine import simulate


@pytest.fixture(scope="module", autouse=True)
def stop_workers():
    yield
    if api.pool:
        api.pool.shutdown()


def test_metrics_endpoint_equals_the_full_simulation():
    config = Config(duration_s=60, seed=5, start_offset_s=4000)
    assert api.metrics(config) == simulate(config)["metrics"]


def test_metrics_endpoint_with_real_satellites():
    config = Config(tle=fleet(6, 8), duration_s=60, start_offset_s=600)
    assert api.metrics(config) == simulate(config)["metrics"]


def test_unusable_orbit_data_is_reported_from_the_worker():
    old = make(7, 13.16, 53, epoch=START - timedelta(days=60))
    with pytest.raises(HTTPException) as caught:
        api.metrics(Config(tle=old, start_utc=START, duration_s=60))
    assert caught.value.status_code == 422 and "30 days" in caught.value.detail[0]["msg"]


def test_recovers_after_a_worker_dies():
    config = Config(duration_s=10)
    api.metrics(config)
    os.kill(next(iter(api.pool._processes)), signal.SIGTERM)
    try:
        api.metrics(config)
    except HTTPException as error:  # unless the loss was noticed before this request
        assert error.status_code == 503
    assert api.metrics(config)["all"]["packets_sent"] > 0


@pytest.mark.parametrize("satellites", [{}, {"tle": fleet(6, 8)}])
def test_offset_matches_the_later_part_of_a_longer_run(satellites):
    long = simulate(Config(**satellites, duration_s=900))
    later = simulate(Config(**satellites, duration_s=300, start_offset_s=600))
    assert np.allclose(later["satellites"], long["satellites"][300:], atol=0.11)  # 0.1 km rounding
    # Users begin at their own start points, whatever the offset.
    assert later["users"][0] == long["users"][0]
    assert simulate(Config(**later["config"]))["metrics"] == later["metrics"]


def test_offset_chooses_satellites_for_the_later_time():
    r = simulate(Config(tle=fleet(18, 20), duration_s=300, start_offset_s=43200))
    assert min(len(sats) for step in r["candidates"] for sats in step) >= 2
