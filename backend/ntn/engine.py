from datetime import timedelta

import numpy as np
from sgp4.api import Satrec
from sgp4.conveniences import sat_epoch_datetime

from .channel import (
    GRID,
    beam_radius,
    beam_sinr_db,
    capacity_bits_per_ms,
    nearest_beam,
    packet_loss,
    propagation_ms,
    shadowing_db,
    snr_db,
)
from .config import Config, parse_tle
from .handover import TICK_MS, Paths, run_handovers
from .orbits import (
    elevation_deg,
    ground_position,
    satellite_axes,
    satellite_positions,
    tle_positions,
    user_positions,
)
from .traffic import run_traffic

LOOKAHEAD_S = np.arange(5, 3601, 5)  # longer than any pass at the allowed altitudes
MAX_PACKET_SAMPLES = 6000
MAX_SERIES_POINTS = 120
MAX_SATELLITES = 50
BEAM_ROW = 1000  # packs both grid coordinates of a beam into one number
MAX_TLE_AGE = timedelta(days=30)  # SGP4 drifts too far beyond this


class OrbitDataError(ValueError):
    """The TLE text is valid but cannot be used for this run."""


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


def _best_covering(config: Config, satellites: list[Satrec]) -> list[int]:
    """Indices of the satellites that together give the users the most even coverage."""
    t = np.arange(0, config.duration_s + 1, 30)
    sats = tle_positions(satellites, config.start_utc, t)
    feeder_km, _, _ = _feeder(config, sats)
    usable = np.stack(
        [
            (_view(user_positions(u, t), sats)[1] >= config.min_elevation_deg)
            & np.isfinite(feeder_km)
            for u in config.users
        ]
    )  # (user, time, sat)
    in_view = np.flatnonzero(usable.any(axis=(0, 1)))
    if not len(in_view):
        return list(range(MAX_SATELLITES))
    usable = usable[:, :, in_view]
    covered = np.zeros(usable.shape[:2])
    chosen = []
    for _ in range(min(MAX_SATELLITES, len(in_view))):
        # A first satellite in view is worth much more than a third.
        gain = np.einsum("uts,ut->s", usable, 1 / (1 + covered) ** 2)
        gain[chosen] = -1
        best = int(gain.argmax())
        chosen.append(best)
        covered += usable[:, :, best]
    return sorted(in_view[chosen].tolist())


def _real_satellites(config: Config):
    """Load the TLE text. Returns the config actually used, the satellites, names and a note."""
    entries = parse_tle(config.tle)
    satellites = [Satrec.twoline2rv(first, second) for _, first, second in entries]
    epochs = [sat_epoch_datetime(s).replace(tzinfo=None) for s in satellites]
    start = config.start_utc or max(epochs).replace(microsecond=0)
    start += timedelta(seconds=config.start_offset_s)
    # The offset is now part of the start time, so the returned config repeats this run.
    config = config.model_copy(update={"start_utc": start, "start_offset_s": 0})

    ends = tle_positions(satellites, start, np.array([0.0, config.duration_s]))
    good = [
        i
        for i, epoch in enumerate(epochs)
        if abs(start - epoch) <= MAX_TLE_AGE and np.isfinite(ends[:, i]).all()
    ]
    if not good:
        raise OrbitDataError(
            f"no satellite has usable orbit data within {MAX_TLE_AGE.days} days of {start} UTC"
        )
    note = []
    if len(good) < len(entries):
        note.append(
            f"Skipped {len(entries) - len(good):,} with orbit data that is decayed or more than "
            f"{MAX_TLE_AGE.days} days from the start time."
        )
    if len(good) > MAX_SATELLITES:
        total = len(good)
        good = [good[i] for i in _best_covering(config, [satellites[i] for i in good])]
        note.append(f"Using the {len(good)} of {total:,} satellites that best cover your users.")

    used = [entries[i] for i in good]
    config = config.model_copy(update={"tle": "\n".join("\n".join(entry) for entry in used)})
    return config, [satellites[i] for i in good], [name for name, _, _ in used], " ".join(note)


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


def beam_changes(served_by: np.ndarray, beam: np.ndarray, change_ms: float):
    """Per tick: whether the serving satellite switched beams, and the share of time left to send."""
    changed = np.zeros(len(beam), bool)
    changed[1:] = (served_by[1:] >= 0) & (served_by[1:] == served_by[:-1]) & (beam[1:] != beam[:-1])
    # Spread each interruption over the ticks it covers.
    whole, part = divmod(change_ms / TICK_MS, 1)
    shape = np.append(np.ones(int(whole)), part)
    return changed, np.maximum(0, 1 - np.convolve(changed, shape)[: len(beam)])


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


def traffic_series(bins: list[dict], widths_s: np.ndarray, packet_bits: int) -> dict:
    """Charts over the given users; None where nothing arrived or was lost."""
    useful, delivered, latency, lost = (
        sum(user[key] for user in bins) for key in ("useful", "delivered", "latency_ms", "lost")
    )
    finished = delivered + lost
    return {
        "throughput_mbps": (useful * packet_bits / widths_s / 1e6).round(4).tolist(),
        "packet_latency_ms": [
            round(float(total / n), 2) if n else None for total, n in zip(latency, delivered)
        ],
        "packet_loss_pct": [
            round(float(100 * n / all_), 3) if all_ else None for n, all_ in zip(lost, finished)
        ],
    }


def _traffic(config: Config, served_by, beam, sending, snr, delay_ms, feeder_gateway):
    """Packets for every user. Inputs are (user, tick) for the serving link."""
    ticks = np.arange(served_by.shape[1])
    sample_ms = 1000 * max(1, config.duration_s * len(config.users) / MAX_PACKET_SAMPLES)
    bin_s = max(1, int(np.ceil(config.duration_s / MAX_SERIES_POINTS)))
    totals, packets, bins = [], [], []
    for u, sats in enumerate(served_by):
        up = sats >= 0
        # shortcut: idle users keep their share of capacity, reallocate it if loads become uneven
        sharing = np.maximum(((served_by == sats) & (beam == beam[u])).sum(axis=0), 1)
        rate = np.where(up, sending[u] * capacity_bits_per_ms(snr[u], config.radio) / sharing, 0)
        rng = np.random.default_rng([config.seed, u, 1])
        user_totals, samples, user_bins = run_traffic(
            rate,
            np.where(up, delay_ms[u], 0),
            np.where(up, packet_loss(snr[u], config.radio), 0),
            config.traffic,
            rng,
            sample_ms,
            bin_s * 1000,
        )
        totals.append(user_totals)
        bins.append(user_bins)

        # A packet that waited or was dropped while disconnected is drawn on the next link.
        next_up = np.minimum.accumulate(np.where(up, ticks, len(ticks))[::-1])[::-1]
        for at, outcome in samples:
            tick = next_up[int(at // TICK_MS)]
            if tick < len(ticks):
                sat = int(sats[tick])
                packets.append(
                    (round(at / 1000, 2), u, int(feeder_gateway[tick, sat]), sat, outcome)
                )

    end_s = ticks[-1] * TICK_MS / 1000
    widths_s = np.minimum(bin_s, end_s - bin_s * np.arange(len(bins[0]["useful"])))
    packet_bits = config.traffic.packet_bytes * 8
    series = {
        "bin_s": bin_s,
        "all": traffic_series(bins, widths_s, packet_bits),
        "users": [traffic_series([one], widths_s, packet_bits) for one in bins],
    }
    return totals, sorted(packets), series


def simulate(config: Config) -> dict:
    times = np.arange(0, config.duration_s + 1, config.sample_s)
    tick_s = TICK_MS / 1000
    stride = config.sample_s * 1000 // TICK_MS
    # Handover runs on fine ticks; only every stride-th tick is returned.
    t = np.arange((len(times) - 1) * stride + 1) * tick_s
    note = ""
    if config.tle:
        config, satellites, names, note = _real_satellites(config)

        def positions(at):
            return tle_positions(satellites, config.start_utc, at)
    else:
        names = [f"S{i + 1}" for i in range(config.constellation.satellites)]

        def positions(at):
            return satellite_positions(config.constellation, config.start_offset_s + at)

    sats = positions(t)
    feeder_km, feeder_gateway, gateway_sees = _feeder(config, sats)

    radio = config.radio
    if radio.beams:
        forward, side = satellite_axes(sats)

    strategy = config.handover.strategy
    if strategy in ("longest_visibility", "load_aware"):
        future_t = t[-1] + LOOKAHEAD_S
        future_sats = positions(future_t)
        future_feeder_km, _, _ = _feeder(config, future_sats)

    def prepare(u, user):
        """Track, usable satellites, links and serving beam centres of one user."""
        track = user_positions(user, t)
        distance, elevation = _view(track, sats)
        # Satellites only relay, so a usable one must also reach a gateway.
        candidate = (elevation >= config.min_elevation_deg) & np.isfinite(feeder_km)

        # Seeding per user keeps one user's fading unchanged when others are added.
        rng = np.random.default_rng([config.seed, u])
        snr = snr_db(distance, radio)
        snr += shadowing_db(*snr.shape, tick_s, radio, rng)
        snr[~candidate] = -np.inf

        beam = np.zeros(snr.shape, np.int32)
        if radio.beams:
            i, s = np.nonzero(candidate)
            to_user = (track[i] - sats[i, s]) / distance[i, s, None]
            uv = np.stack(
                [(to_user * forward[i, s]).sum(axis=1), (to_user * side[i, s]).sum(axis=1)], axis=1
            )
            grid = nearest_beam(uv, radio)
            snr[i, s] = beam_sinr_db(snr[i, s], uv, grid, radio)
            beam[i, s] = grid[:, 0] * BEAM_ROW + grid[:, 1]

        rank, remaining = snr, None
        if strategy == "elevation":
            rank = elevation
        elif strategy in ("longest_visibility", "load_aware"):
            _, future_elevation = _view(user_positions(user, future_t), future_sats)
            future = (future_elevation >= config.min_elevation_deg) & np.isfinite(future_feeder_km)
            rank = remaining = remaining_s(candidate, future)
        if strategy == "load_aware":
            with np.errstate(divide="ignore"):  # no signal, no rate
                rank = 10 * np.log10(capacity_bits_per_ms(snr, radio))

        delay_ms = propagation_ms(distance + feeder_km)
        return track, candidate, Paths(snr, delay_ms, rank, remaining, beam)

    def run_all():
        """Every user's preparation and handover results."""
        everyone = list(enumerate(config.users))
        # Only load-aware users affect each other. Others run one by one to save memory.
        groups = [everyone] if strategy == "load_aware" else [[one] for one in everyone]
        for group in groups:
            prepared = [prepare(u, user) for u, user in group]
            links = [link for _, _, link in prepared]
            results = run_handovers(links, config.handover, radio.min_snr_db)
            yield from zip(prepared, results)

    users, candidates, serving, serving_snr, events, downtimes = [], [], [], [], [], []
    link_sats, link_beam, link_sending, link_snr, link_delay = [], [], [], [], []
    beams, changes = [], []
    for u, (prepared, handovers) in enumerate(run_all()):
        track, candidate, link = prepared
        snr = link.snr
        served_by, user_events, downtime = handovers
        events.append([{"user": u, **event} for event in user_events])
        downtimes.append(downtime)

        # Values while disconnected (index -1) are ignored later.
        link_sats.append(served_by)
        link_snr.append(snr[np.arange(len(t)), served_by])
        link_delay.append(link.delay_ms[np.arange(len(t)), served_by])
        beam = link.beam[np.arange(len(t)), served_by]
        changed, sending = beam_changes(served_by, beam, radio.beam_change_ms)
        link_beam.append(beam)
        link_sending.append(sending)
        changes.append(int(changed.sum()))

        users.append(track[::stride])
        candidates.append(candidate[::stride])
        served_by = served_by[::stride].tolist()
        # Undo the packing of both grid coordinates into one number.
        row = np.round(beam[::stride] / BEAM_ROW)
        centre = np.stack([row, beam[::stride] - row * BEAM_ROW], axis=1) @ GRID
        centre = (centre * beam_radius(radio)).round(5).tolist()
        beams.append([None if s < 0 or not radio.beams else c for s, c in zip(served_by, centre)])
        serving.append([None if s < 0 else s for s in served_by])
        serving_snr.append(
            [None if s < 0 else round(float(row[s]), 1) for s, row in zip(served_by, snr[::stride])]
        )

    traffic, packets, series = _traffic(
        config,
        np.array(link_sats),
        np.array(link_beam),
        np.array(link_sending),
        np.array(link_snr),
        np.array(link_delay),
        feeder_gateway,
    )

    def metrics(events, downtime, changes, totals):
        return (
            summarise_handovers(events, downtime)
            | {"beam_changes": changes if radio.beams else None}
            | summarise_traffic(totals, config)
        )

    all_events = sorted((e for own in events for e in own), key=lambda e: e["time"])
    return {
        "config": config.model_dump(mode="json"),  # with the satellites and start actually used
        "satellite_names": names,
        "note": note,
        "times": times.tolist(),
        "satellites": sats[::stride].round(1).tolist(),
        "users": np.stack(users, axis=1).round(2).tolist(),
        "gateways": [ground_position(g.lat, g.lon).round(2).tolist() for g in config.gateways],
        "candidates": _indices(np.stack(candidates, axis=1)),
        "gateway_links": _indices(np.stack([s[::stride] for s in gateway_sees], axis=1)),
        "serving": [list(step) for step in zip(*serving)],
        "snr": [list(step) for step in zip(*serving_snr)],
        # Centre of the serving beam, seen from the satellite (UV plane: forward, side).
        "beams": [list(step) for step in zip(*beams)],
        "events": all_events,
        "metrics": {
            "all": metrics(all_events, sum(downtimes), sum(changes), traffic),
            "users": [
                metrics(e, d, c, [t]) for e, d, c, t in zip(events, downtimes, changes, traffic)
            ],
        },
        # Value i covers bin_s seconds from i * bin_s.
        "series": series,
        # Sampled for animation only: (time, user, gateway, satellite, outcome).
        "packets": packets,
    }


def simulate_metrics(config: Config) -> dict:
    """Runs in a worker process, so only the small part of the result is copied back."""
    return simulate(config)["metrics"]
