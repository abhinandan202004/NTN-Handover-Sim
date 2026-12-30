import numpy as np
import pytest
from pydantic import ValidationError

from ntn.channel import capacity_bits_per_ms, packet_loss
from ntn.config import Config, Radio, Traffic
from ntn.engine import simulate
from ntn.traffic import run_traffic


def run(protocol, capacity_mbps, seconds=60, loss=0.0, down=(), rate_mbps=1.0, **settings):
    """One user on a link of fixed capacity, disconnected during the `down` tick ranges."""
    ticks = seconds * 10 + 1
    rate = np.full(ticks, capacity_mbps * 1000.0)
    for start, stop in down:
        rate[start:stop] = 0
    traffic = Traffic(protocol=protocol, rate_mbps=rate_mbps, core_delay_ms=10, **settings)
    totals, _, _ = run_traffic(
        rate, np.full(ticks, 10.0), np.full(ticks, loss), traffic, np.random.default_rng(0)
    )
    totals["mbps"] = totals["useful_bits"] / seconds / 1e6
    totals["latency"] = totals["latency_sum_ms"] / max(1, totals["delivered"])
    lost = totals["lost_radio"] + totals["lost_buffer"]
    assert totals["sent"] == totals["delivered"] + lost + totals["in_flight"]
    assert totals["in_flight"] >= 0
    return totals


def test_capacity_and_loss():
    radio = Radio(bandwidth_mhz=2, min_snr_db=-6, loss_at_min_snr_pct=10)
    assert capacity_bits_per_ms(np.array([0.0]), radio)[0] == pytest.approx(2000)
    assert capacity_bits_per_ms(np.array([60.0]), radio)[0] == pytest.approx(2000 * 5.5547)
    assert packet_loss(np.array([-6.0, 4.0]), radio) == pytest.approx([0.1, 0.01])


def test_idle_link_latency_is_core_serialisation_and_propagation():
    # 12,000 bits at 10 Mbps is 1.2 ms.
    for protocol in ("udp", "tcp"):
        assert run(protocol, 10)["latency"] == pytest.approx(10 + 1.2 + 10, abs=0.01)


def test_udp_never_exceeds_capacity():
    r = run("udp", 0.6)
    assert r["mbps"] == pytest.approx(0.6, rel=0.02) and r["mbps"] <= 0.6
    assert r["lost_buffer"] > 0


def test_tcp_backs_off_instead_of_flooding():
    udp, tcp = run("udp", 0.5), run("tcp", 0.5)
    assert 0.85 * 0.5 < tcp["mbps"] <= 0.5
    assert tcp["lost_buffer"] < udp["lost_buffer"] / 10


def test_tcp_stays_calm_when_congestion_and_random_loss_combine():
    # Regression: a timeout used to end in a burst of over 1,000 packets.
    udp, tcp = run("udp", 0.9, seconds=600, loss=0.002), run("tcp", 0.9, seconds=600, loss=0.002)
    assert tcp["lost_buffer"] < udp["lost_buffer"] / 2
    assert tcp["mbps"] > 0.8 * 0.9


def test_tcp_recovers_random_loss_and_udp_does_not():
    udp, tcp = run("udp", 10, loss=0.02), run("tcp", 10, loss=0.02)
    assert udp["mbps"] == pytest.approx(0.98, abs=0.01)
    assert tcp["mbps"] == pytest.approx(1, abs=0.01)
    assert tcp["retransmitted"] >= tcp["lost_radio"] * 0.9


def test_buffer_decides_what_an_interruption_costs():
    # One second at 1 Mbps is about 83 packets.
    gap = [(100, 110)]
    assert run("udp", 10, down=gap, buffer_packets=100)["lost_buffer"] == 0
    assert run("udp", 10, down=gap, buffer_packets=20)["lost_buffer"] == pytest.approx(63, abs=2)


def test_tcp_survives_a_long_outage():
    # Data made during the 10 s outage is sent afterwards.
    assert run("tcp", 10, down=[(100, 200)])["mbps"] == pytest.approx(1, abs=0.01)


def test_never_connected():
    for protocol in ("udp", "tcp"):
        r = run(protocol, 10, down=[(0, 601)])
        assert r["delivered"] == 0 and r["mbps"] == 0


def test_too_many_packets_is_rejected():
    with pytest.raises(ValidationError, match="packets"):
        Config(traffic={"rate_mbps": 50})


@pytest.mark.parametrize("protocol", ["udp", "tcp"])
def test_whole_run(protocol):
    config = Config(duration_s=300, traffic={"protocol": protocol})
    r = simulate(config)
    assert r == simulate(config)
    total = r["metrics"]["all"]
    assert 0 < total["throughput_mbps"] <= total["offered_mbps"] * 1.001
    assert total["throughput_mbps"] == pytest.approx(
        sum(u["throughput_mbps"] for u in r["metrics"]["users"])
    )
    assert 20 < total["packet_latency_ms"] < 1000
    assert 0 < len(r["packets"]) <= 6100
    for time, user, gateway, satellite, outcome in r["packets"]:
        step = int(time // config.sample_s)
        assert 0 <= time <= 300 and outcome in (0, 1, 2)
        assert 0 <= user < 5 and 0 <= gateway < 2 and 0 <= satellite < 48
        nearby = r["gateway_links"][step][gateway] + r["gateway_links"][min(step + 1, 150)][gateway]
        assert satellite in nearby


@pytest.mark.parametrize("protocol", ["udp", "tcp"])
@pytest.mark.parametrize("duration", [10, 299, 300])
def test_series_add_up_to_the_totals(protocol, duration):
    config = Config(duration_s=duration, traffic={"protocol": protocol, "rate_mbps": 1.5})
    r = simulate(config)
    series, width = r["series"], r["series"]["bin_s"]
    end = r["times"][-1]
    widths = [min(width, end - i * width) for i in range(len(series["all"]["throughput_mbps"]))]
    assert sum(widths) == end and min(widths) > 0
    for one, total in zip([series["all"], *series["users"]], [r["metrics"]["all"], *r["metrics"]["users"]]):
        megabits = sum(v * w for v, w in zip(one["throughput_mbps"], widths))
        assert megabits == pytest.approx(total["throughput_mbps"] * duration, rel=1e-3)
        assert len(one["packet_latency_ms"]) == len(one["packet_loss_pct"]) == len(widths)
    for i in range(len(widths)):
        assert series["all"]["throughput_mbps"][i] == pytest.approx(
            sum(u["throughput_mbps"][i] for u in series["users"]), abs=0.01
        )


def test_series_show_an_outage_as_missing_latency():
    ticks = 601
    rate = np.full(ticks, 5000.0)
    rate[200:400] = 0
    _, _, bins = run_traffic(
        rate, np.full(ticks, 10.0), np.zeros(ticks), Traffic(), np.random.default_rng(0), bin_ms=5000
    )
    assert bins["delivered"][5:8].sum() == 0 and bins["lost"][5:8].sum() > 0
    assert bins["delivered"][4] > 0 or bins["delivered"][3] > 0
