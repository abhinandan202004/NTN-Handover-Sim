import numpy as np

from .channel import capacity_bits_per_ms, packet_loss, propagation_ms, shadowing_db, snr_db
from .config import Config
from .handover import TICK_MS, run_handover
from .orbits import elevation_deg, ground_position, satellite_positions, user_positions
from .traffic import run_traffic

LOOKAHEAD_S = np.arange(5, 3601, 5)  # longer than any pass at the allowed altitudes
MAX_PACKET_SAMPLES = 6000


def _indices(mask: np.ndarray) -> list[list[list[int]]]:
    """(time, node, sat) booleans -> satellite indices per time and node."""
    return [[np.flatnonzero(node).tolist() for node in step] for step in mask]


def _view(node: np.ndarray, sats: np.ndarray):
    """Distance and elevation from one node (time, 3), each (time, sat)."""
    distance = np.linalg.norm(sats - node[:, None], axis=-1)
    return distance, elevation_deg(node[:, None], sats)[:, 0]


def _feeder(config: Config, sats: np.ndarray):
    """Distance to the nearest gateway in view (inf if none), its index, and what each sees."""
    nearest = np.full(sats.shape[:2], np.inf)
    index = np.zeros(nearest.shape, int)
    sees = []
    for i, g in enumerate(config.gateways):
        track = np.broadcast_to(ground_position(g.lat, g.lon), (len(sats), 3))
        distance, elevation = _view(track, sats)
        visible = elevation >= config.min_elevation_deg
        closer = visible & (distance < nearest)
        nearest[closer], index[closer] = distance[closer], i
        sees.append(visible)
    return nearest, index, sees


def remaining_s(candidate: np.ndarray, future: np.ndarray) -> np.ndarray:
    """Seconds until each satellite stops being usable, 0 where it already is not.

    future continues candidate past the end of the run, at LOOKAHEAD_S.
    """
    ends = np.vstack([~future, np.ones(future.shape[1], bool)]).argmax(axis=0)
    left = np.append(LOOKAHEAD_S, LOOKAHEAD_S[-1])[ends].astype(float)
    remaining = np.zeros(candidate.shape)
    for i in range(len(candidate) - 1, -1, -1):
        left = np.where(candidate[i], left, 0)
        remaining[i] = left
        left = left + TICK_MS / 1000
    return remaining


def summarise_handovers(events: list[dict], downtime_ms: float) -> dict:
    done = [e for e in events if e["type"] == "handover"]
    failed = sum(e["type"] == "handover_failed" for e in events)

    def mean(values):
        return sum(values) / len(values) if values else None

    return {
        "handovers": len(done),
        "failed": failed,
        "success_pct": 100 * len(done) / (len(done) + failed) if done or failed else None,
        "latency_ms": mean([e["latency_ms"] for e in done]),
        "interruption_ms": mean([e["interruption_ms"] for e in done]),
        "ping_pong_pct": mean([100 * e["ping_pong"] for e in done]),
        "links_lost": sum(e["type"] == "link_lost" for e in events),
        "downtime_s": downtime_ms / 1000,
    }


def summarise_traffic(totals: list[dict], config: Config) -> dict:
    """Totals over the given users. Loss leaves out packets still in flight at the end."""
    t = {key: sum(user[key] for user in totals) for key in totals[0]}
    lost = t["lost_radio"] + t["lost_buffer"]
    finished = t["delivered"] + lost
    return {
        "offered_mbps": config.traffic.rate_mbps * len(totals),
        "throughput_mbps": t["useful_bits"] / config.duration_s / 1e6,
        "packet_latency_ms": t["latency_sum_ms"] / t["delivered"] if t["delivered"] else None,
        "packet_loss_pct": 100 * lost / finished if finished else None,
        "packets_sent": t["sent"],
        "packets_lost_radio": t["lost_radio"],
        "packets_lost_buffer": t["lost_buffer"],
        "packets_retransmitted": t["retransmitted"],
    }


def _traffic(config: Config, served_by, snr, delay_ms, feeder_gateway):
    """Packets for every user. Inputs are (user, tick) for the serving link."""
    ticks = np.arange(served_by.shape[1])
    sample_ms = 1000 * max(1, config.duration_s * len(config.users) / MAX_PACKET_SAMPLES)
    totals, packets = [], []
    for u, sats in enumerate(served_by):
        up = sats >= 0
        # shortcut: idle users keep their share of capacity, reallocate it if loads become uneven
        sharing = np.maximum((served_by == sats).sum(axis=0), 1)
        rate = np.where(up, capacity_bits_per_ms(snr[u], config.radio) / sharing, 0)
        rng = np.random.default_rng([config.seed, u, 1])
        user_totals, samples = run_traffic(
            rate,
            np.where(up, delay_ms[u], 0),
            np.where(up, packet_loss(snr[u], config.radio), 0),
            config.traffic,
            rng,
            sample_ms,
        )
        totals.append(user_totals)

        # A packet that waited or was dropped while disconnected is drawn on the next link.
        next_up = np.minimum.accumulate(np.where(up, ticks, len(ticks))[::-1])[::-1]
        for at, outcome in samples:
            tick = next_up[int(at // TICK_MS)]
            if tick < len(ticks):
                sat = int(sats[tick])
                packets.append(
                    (round(at / 1000, 2), u, int(feeder_gateway[tick, sat]), sat, outcome)
                )
    return totals, sorted(packets)


def simulate(config: Config) -> dict:
    times = np.arange(0, config.duration_s + 1, config.sample_s)
    tick_s = TICK_MS / 1000
    stride = config.sample_s * 1000 // TICK_MS
    # Handover runs on fine ticks; only every stride-th tick is returned.
    t = np.arange((len(times) - 1) * stride + 1) * tick_s
    sats = satellite_positions(config.constellation, t)
    feeder_km, feeder_gateway, gateway_sees = _feeder(config, sats)

    strategy = config.handover.strategy
    if strategy == "longest_visibility":
        future_t = t[-1] + LOOKAHEAD_S
        future_sats = satellite_positions(config.constellation, future_t)
        future_feeder_km, _, _ = _feeder(config, future_sats)

    users, candidates, serving, serving_snr, events, downtimes = [], [], [], [], [], []
    link_sats, link_snr, link_delay = [], [], []
    for u, user in enumerate(config.users):
        track = user_positions(user, t)
        distance, elevation = _view(track, sats)
        # Satellites only relay, so a usable one must also reach a gateway.
        candidate = (elevation >= config.min_elevation_deg) & np.isfinite(feeder_km)

        # Seeding per user keeps one user's fading unchanged when others are added.
        rng = np.random.default_rng([config.seed, u])
        snr = snr_db(distance, config.radio)
        snr += shadowing_db(*snr.shape, tick_s, config.radio, rng)
        snr[~candidate] = -np.inf

        rank = snr
        if strategy == "elevation":
            rank = elevation
        elif strategy == "longest_visibility":
            _, future_elevation = _view(user_positions(user, future_t), future_sats)
            future = (future_elevation >= config.min_elevation_deg) & np.isfinite(future_feeder_km)
            rank = remaining_s(candidate, future)

        delay_ms = propagation_ms(distance + feeder_km)
        served_by, user_events, downtime = run_handover(
            snr,
            delay_ms,
            rank,
            config.handover,
            config.radio.min_snr_db,
        )
        events.append([{"user": u, **event} for event in user_events])
        downtimes.append(downtime)

        # Values while disconnected (index -1) are ignored later.
        link_sats.append(served_by)
        link_snr.append(snr[np.arange(len(t)), served_by])
        link_delay.append(delay_ms[np.arange(len(t)), served_by])

        users.append(track[::stride])
        candidates.append(candidate[::stride])
        served_by = served_by[::stride].tolist()
        serving.append([None if s < 0 else s for s in served_by])
        serving_snr.append(
            [None if s < 0 else round(float(row[s]), 1) for s, row in zip(served_by, snr[::stride])]
        )

    traffic, packets = _traffic(
        config, np.array(link_sats), np.array(link_snr), np.array(link_delay), feeder_gateway
    )

    def metrics(events, downtime, totals):
        return summarise_handovers(events, downtime) | summarise_traffic(totals, config)

    all_events = sorted((e for own in events for e in own), key=lambda e: e["time"])
    return {
        "config": config.model_dump(),
        "times": times.tolist(),
        "satellites": sats[::stride].round(1).tolist(),
        "users": np.stack(users, axis=1).round(2).tolist(),
        "gateways": [ground_position(g.lat, g.lon).round(2).tolist() for g in config.gateways],
        "candidates": _indices(np.stack(candidates, axis=1)),
        "gateway_links": _indices(np.stack([s[::stride] for s in gateway_sees], axis=1)),
        "serving": [list(step) for step in zip(*serving)],
        "snr": [list(step) for step in zip(*serving_snr)],
        "events": all_events,
        "metrics": {
            "all": metrics(all_events, sum(downtimes), traffic),
            "users": [metrics(e, d, [t]) for e, d, t in zip(events, downtimes, traffic)],
        },
        # Sampled for animation only: (time, user, gateway, satellite, outcome).
        "packets": packets,
    }
