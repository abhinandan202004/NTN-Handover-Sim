from typing import NamedTuple

import numpy as np

from .config import Handover

TICK_MS = 100


class Paths(NamedTuple):
    """One user's links through every satellite, all (tick, satellite)."""

    snr: np.ndarray  # dB, -inf where out of view; includes interference
    delay_ms: np.ndarray  # one way, user to gateway
    # What the strategy maximises: SNR in dB (a3, conditional), elevation in degrees, remaining
    # visible time in seconds, or the rate in dB of a beam without other users (load_aware).
    rank: np.ndarray
    # Only for load_aware: seconds until out of view, and which beam points at the user.
    remaining_s: np.ndarray | None = None
    beam: np.ndarray | None = None


def run_handover(
    snr: np.ndarray, delay_ms: np.ndarray, rank: np.ndarray, h: Handover, min_snr_db: float
):
    """Run one user's handovers. See run_handovers."""
    return run_handovers([Paths(snr, delay_ms, rank)], h, min_snr_db)[0]


def run_handovers(links: list[Paths], h: Handover, min_snr_db: float) -> list[tuple]:
    """Run every user's handovers together with the configured strategy.

    Returns per user the serving satellite per tick (-1 while disconnected), the events, and
    the total time without a connection in ms.
    """
    shared_db = (10 * np.log10(np.arange(1, len(links) + 1))).tolist()

    def ranking(u):
        rank, beam = links[u].rank, links[u].beam
        if h.strategy != "load_aware":
            return rank.__getitem__

        def shared(i):
            others = {}  # users in the beam that would serve this user, per satellite
            for v, s in enumerate(attached):
                if s >= 0 and v != u and links[v].beam[i, s] == beam[i, s]:
                    others[s] = others.get(s, 0) + 1
            row = rank[i].copy()
            for s, n in others.items():
                row[s] -= shared_db[n]
            return row

        return shared

    attached = []
    users = [_steps(link, ranking(u), h, min_snr_db) for u, link in enumerate(links)]
    attached += [next(user) for user in users]
    results = [None] * len(users)
    for _ in range(len(links[0].snr)):
        # Users decide in turn, so each sees the choices made before it and they do not all rush.
        for u, user in enumerate(users):
            try:
                attached[u] = next(user)
            except StopIteration as finished:
                results[u] = finished.value
    return results


def _steps(link: Paths, rank_at, h: Handover, min_snr_db: float):
    """One user as a generator: each step runs a tick.

    Yields the satellite the user counts towards, which is the target once a handover starts,
    or -1. rank_at gives the ranking of all satellites at a tick.
    """
    snr, delay_ms = link.snr, link.delay_ms
    suitable = snr >= min_snr_db
    serving = np.full(len(snr), -1)
    conditional = h.strategy == "conditional"
    margin = h.elevation_margin_deg if h.strategy == "elevation" else h.hysteresis_db
    trigger_ticks_ms = np.ceil(h.time_to_trigger_ms / TICK_MS) * TICK_MS

    events = []
    phase = "disconnected"
    current = target = -1
    retry_at = trigger_at = command_at = done_at = 0.0
    lost_at = downtime = 0.0
    left, left_at = -1, -np.inf  # last satellite handed over from
    better_since = np.full(snr.shape[1], np.inf)
    prepared_at = np.full(snr.shape[1], np.inf)

    def record(kind, at_ms, source=None, to=None, **extra):
        event = {
            "time": at_ms / 1000,
            "type": kind,
            "source": source,
            "target": to,
            "latency_ms": None,
            "interruption_ms": None,
            "ping_pong": False,
            "reason": None,
        }
        events.append(event | extra)

    def connect(satellite, at_ms):
        nonlocal current, phase, downtime
        current, phase = satellite, "connected"
        downtime += at_ms - lost_at
        better_since[:] = prepared_at[:] = np.inf

    def execute(satellite, from_ms):
        """Leave the source; random access on the target takes four messages."""
        nonlocal target, phase, lost_at, done_at
        target, phase, lost_at = satellite, "executing", from_ms
        done_at = from_ms + h.execute_ms + 4 * delay_ms[i, satellite]

    for i in range(len(snr)):
        yield {"connected": current, "disconnected": -1}.get(phase, target)
        now = i * TICK_MS
        rank = rank_at(i)

        if phase == "executing":
            if now < done_at:
                continue
            if not suitable[i, target]:
                record("handover_failed", done_at, current, target, reason="target unsuitable")
                phase, retry_at = "disconnected", now + h.recovery_ms
                left = -1
                continue
            record(
                "handover",
                done_at,
                current,
                target,
                latency_ms=done_at - trigger_at,
                interruption_ms=done_at - lost_at,
                ping_pong=bool(target == left and done_at - left_at <= h.ping_pong_window_s * 1000),
            )
            left, left_at = current, done_at
            connect(target, done_at)

        elif phase == "disconnected":
            if now < retry_at or not suitable[i].any():
                continue
            best = int(np.argmax(np.where(suitable[i], rank, -np.inf)))
            kind = "reconnected" if events else "connected"
            record(kind, now, to=best, interruption_ms=now - lost_at)
            connect(best, now)

        # shortcut: the link drops on the first bad tick, add a 3GPP T310-style timer if brief fades matter
        elif not suitable[i, current]:
            prepared = suitable[i] & (prepared_at <= now)
            if prepared.any():
                # Conditional handover lets the user move to a prepared satellite by itself.
                trigger_at = now
                execute(int(np.argmax(np.where(prepared, rank, -np.inf))), now)
                continue
            if phase == "preparing":
                record("handover_failed", now, current, target, reason="source link lost")
            else:
                record("link_lost", now, current)
            phase, lost_at, retry_at = "disconnected", now, now + h.recovery_ms
            left = -1
            continue

        elif phase == "preparing" and now >= command_at:
            execute(target, command_at)
            continue

        serving[i] = current
        if phase != "connected":
            continue

        if h.strategy == "longest_visibility":
            leaving = rank[current] <= h.visibility_lead_s
            better = suitable[i] & leaving & (rank > rank[current])
        elif h.strategy == "load_aware":
            # Rate alone would hold on to a satellite until it sets.
            staying = link.remaining_s[i] > h.visibility_lead_s
            better = suitable[i] & staying & (~staying[current] | (rank > rank[current] + margin))
        else:
            better = suitable[i] & (rank > rank[current] + margin)
        better_since = np.where(better, np.minimum(better_since, now), np.inf)
        ready = now - better_since >= trigger_ticks_ms

        # Measurement report to the network, preparation, then the command back.
        prepare_done = now + h.prepare_ms + 2 * delay_ms[i, current]
        if conditional:
            near = suitable[i] & (rank > rank[current] - h.prepare_margin_db)
            near[current] = False
            prepared_at = np.where(near, np.minimum(prepared_at, prepare_done), np.inf)
            ready &= prepared_at <= now
        if not ready.any():
            continue

        target = int(np.argmax(np.where(ready, rank, -np.inf)))
        trigger_at = better_since[target] + trigger_ticks_ms
        if conditional:
            execute(target, now)
            serving[i] = -1
        else:
            phase, command_at = "preparing", prepare_done

    if phase in ("disconnected", "executing"):
        downtime += max(0, (len(snr) - 1) * TICK_MS - lost_at)
    return serving, events, downtime
