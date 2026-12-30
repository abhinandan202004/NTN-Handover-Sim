import numpy as np

from .config import Handover

TICK_MS = 100


def run_handover(
    snr: np.ndarray, delay_ms: np.ndarray, rank: np.ndarray, h: Handover, min_snr_db: float
):
    """Run one user's handovers with the configured strategy.

    All arrays are (tick, satellite). snr is -inf where a satellite is out of view.
    delay_ms is one way, user to gateway. rank is what the strategy maximises: SNR in dB
    (a3, conditional), elevation in degrees, or remaining visible time in seconds.
    Returns the serving satellite per tick (-1 while disconnected), the events, and the
    total time without a connection in ms.
    """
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
        now = i * TICK_MS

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
            best = int(np.argmax(np.where(suitable[i], rank[i], -np.inf)))
            kind = "reconnected" if events else "connected"
            record(kind, now, to=best, interruption_ms=now - lost_at)
            connect(best, now)

        # shortcut: the link drops on the first bad tick, add a 3GPP T310-style timer if brief fades matter
        elif not suitable[i, current]:
            prepared = suitable[i] & (prepared_at <= now)
            if prepared.any():
                # Conditional handover lets the user move to a prepared satellite by itself.
                trigger_at = now
                execute(int(np.argmax(np.where(prepared, rank[i], -np.inf))), now)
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
            leaving = rank[i, current] <= h.visibility_lead_s
            better = suitable[i] & leaving & (rank[i] > rank[i, current])
        else:
            better = suitable[i] & (rank[i] > rank[i, current] + margin)
        better_since = np.where(better, np.minimum(better_since, now), np.inf)
        ready = now - better_since >= trigger_ticks_ms

        # Measurement report to the network, preparation, then the command back.
        prepare_done = now + h.prepare_ms + 2 * delay_ms[i, current]
        if conditional:
            near = suitable[i] & (rank[i] > rank[i, current] - h.prepare_margin_db)
            near[current] = False
            prepared_at = np.where(near, np.minimum(prepared_at, prepare_done), np.inf)
            ready &= prepared_at <= now
        if not ready.any():
            continue

        target = int(np.argmax(np.where(ready, rank[i], -np.inf)))
        trigger_at = better_since[target] + trigger_ticks_ms
        if conditional:
            execute(target, now)
            serving[i] = -1
        else:
            phase, command_at = "preparing", prepare_done

    if phase in ("disconnected", "executing"):
        downtime += max(0, (len(snr) - 1) * TICK_MS - lost_at)
    return serving, events, downtime
