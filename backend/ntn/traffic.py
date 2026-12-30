"""Downlink packets for one user: server -> gateway queue -> satellite -> user.

Times are milliseconds. Per-tick inputs are plain lists, which Python reads faster than arrays.
"""

from collections import deque
from math import ceil, inf

import numpy as np

from .config import Traffic
from .handover import TICK_MS

DELIVERED, LOST_RADIO, LOST_BUFFER = 0, 1, 2

# TCP constants in segments and ms (RFC 6928 initial window; Linux minimum timeout).
INITIAL_WINDOW = 10
MAX_WINDOW = 1000
MIN_RTO, MAX_RTO = 200, 60000


class Link:
    """FIFO queue at the gateway, drained at the user's share of satellite capacity.

    rate is bits per ms and is 0 while disconnected, so packets wait out a handover.
    """

    def __init__(self, rate, delay_ms, loss, traffic: Traffic, rng, sample_ms=inf, bin_ms=inf):
        self.rate, self.delay_ms, self.loss, self.rng = rate, delay_ms, loss, rng
        self.end = (len(rate) - 1) * TICK_MS
        self.packet_bits = traffic.packet_bytes * 8
        self.buffer = traffic.buffer_packets
        self.core_ms = traffic.core_delay_ms
        self.queue = deque()  # departure times
        self.free_at = self.last_arrival = 0.0
        self.sample_ms, self.next_sample = sample_ms, 0.0
        self.samples = []  # (time at the gateway, outcome)
        self.sent = self.delivered = self.lost_radio = self.lost_buffer = 0
        self.latency_sum = 0.0
        self.bin_ms = bin_ms
        self.bins = {
            key: [0] * max(1, ceil(self.end / bin_ms))
            for key in ("useful", "delivered", "latency_ms", "lost")
        }

    def count(self, key, at, amount=1):
        """Add to the time series, in the interval when it happened."""
        bins = self.bins[key]
        bins[min(int(at // self.bin_ms), len(bins) - 1)] += amount

    def _sample(self, at, outcome):
        if at >= self.next_sample:
            self.samples.append((at, outcome))
            self.next_sample = at + self.sample_ms

    def send(self, sent_at: float) -> float | None:
        """Send one packet; returns its arrival time, or None if it never arrives in the run."""
        self.sent += 1
        at = sent_at + self.core_ms
        queue = self.queue
        while queue and queue[0] <= at:
            queue.popleft()
        if at >= self.end:
            return None
        if len(queue) >= self.buffer:
            self.lost_buffer += 1
            self.count("lost", at)
            self._sample(at, LOST_BUFFER)
            return None

        now = max(at, self.free_at)
        bits = self.packet_bits
        tick = int(now // TICK_MS) if now < self.end else len(self.rate) - 1
        while tick < len(self.rate) - 1:
            room = self.rate[tick] * ((tick + 1) * TICK_MS - now)
            if room >= bits:
                break
            bits -= room
            tick += 1
            now = tick * TICK_MS
        else:
            self.free_at = inf
            queue.append(inf)
            return None
        self.free_at = now + bits / self.rate[tick]
        queue.append(self.free_at)

        if self.rng.random() < self.loss[tick]:
            self.lost_radio += 1
            self.count("lost", min(self.free_at, self.end))
            self._sample(at, LOST_RADIO)
            return None
        # The radio layer delivers in order even if the new satellite is closer.
        arrival = max(self.free_at + self.delay_ms[tick], self.last_arrival)
        if arrival > self.end:
            return None
        self.last_arrival = arrival
        self.delivered += 1
        self.latency_sum += arrival - sent_at
        self.count("delivered", arrival)
        self.count("latency_ms", arrival, arrival - sent_at)
        self._sample(at, DELIVERED)
        return arrival


def run_udp(link: Link, interval: float, offset: float) -> int:
    """Constant rate, no feedback. Returns useful packets received."""
    for k in range(int(np.ceil((link.end - offset) / interval))):
        link.send(offset + k * interval)
    link.bins["useful"] = link.bins["delivered"]
    return link.delivered


def run_tcp(link: Link, interval: float, offset: float) -> tuple[int, int]:
    """NewReno sending application data that is produced at a constant rate.

    Returns distinct segments received and segments retransmitted.
    """
    # shortcut: ACKs are never lost or queued, model an uplink if uplink load matters
    next_up = [None] * len(link.rate)
    up = None
    for i in range(len(link.rate) - 1, -1, -1):
        if link.rate[i] > 0:
            up = i
        next_up[i] = up

    acks = deque()  # (time, next segment expected, when the segment being acknowledged was sent)
    received, expected, last_ack = set(), 0, 0.0
    useful = retransmitted = 0

    first_unacked = next_segment = highest = recover = duplicates = 0
    window, threshold = float(INITIAL_WINDOW), inf
    recovering = window_limited = False
    rtt = rtt_var = None
    rto, deadline = 1000.0, inf

    def transmit(segment, now):
        nonlocal expected, last_ack, useful, retransmitted, highest, deadline
        if segment < highest:
            retransmitted += 1
        highest = max(highest, segment + 1)
        if deadline == inf:
            deadline = now + rto
        arrival = link.send(now)
        if arrival is None:
            return
        # Links deliver in order, so the receiver can be updated at send time.
        if segment >= expected and segment not in received:
            useful += 1
            link.count("useful", arrival)
            received.add(segment)
            while expected in received:
                received.remove(expected)
                expected += 1
        tick = next_up[int(arrival // TICK_MS)]
        if tick is not None:
            last_ack = max(
                last_ack, max(arrival, tick * TICK_MS) + link.delay_ms[tick] + link.core_ms
            )
            acks.append((last_ack, expected, now))

    now = offset
    while now <= link.end:
        while next_segment < first_unacked + int(window) and offset + next_segment * interval <= now:
            transmit(next_segment, now)
            next_segment += 1
        next_data = offset + next_segment * interval
        window_limited = next_data <= now

        ack_at = acks[0][0] if acks else inf
        now = min(ack_at, deadline, inf if window_limited else next_data)
        if now > link.end:
            break

        if now == ack_at:
            _, acked, sent_at = acks.popleft()
            if acked > first_unacked:
                sample = now - sent_at
                if rtt is None:
                    rtt, rtt_var = sample, sample / 2
                else:  # RFC 6298
                    rtt_var += (abs(rtt - sample) - rtt_var) / 4
                    rtt += (sample - rtt) / 8
                rto = min(MAX_RTO, max(MIN_RTO, rtt + 4 * rtt_var))

                fresh = acked - first_unacked
                first_unacked, duplicates = acked, 0
                next_segment = max(next_segment, acked)
                deadline = now + rto if highest > acked else inf
                if recovering and acked < recover:
                    transmit(first_unacked, now)  # the next hole
                    window = max(1.0, window - fresh + 1)
                elif recovering:
                    # Avoid a burst when little is left in flight (RFC 6582).
                    recovering = False
                    window = min(threshold, max(next_segment - acked, 1) + 1.0)
                elif window_limited:  # an idle application must not inflate the window
                    # One segment per ACK (RFC 5681): an ACK can cover hundreds after a timeout.
                    window += 1 if window < threshold else 1 / window
                    window = min(window, MAX_WINDOW)
            elif highest > first_unacked:
                duplicates += 1
                if recovering:
                    window += 1
                elif duplicates == 3 and first_unacked >= recover:
                    threshold = max((next_segment - first_unacked) / 2, 2.0)
                    window, recover, recovering = threshold + 3, highest, True
                    transmit(first_unacked, now)
        elif now == deadline:
            # During recovery the window is inflated and the threshold was already halved.
            if not recovering:
                threshold = max((next_segment - first_unacked) / 2, 2.0)
            window, duplicates, recovering, recover = 1.0, 0, False, highest
            next_segment = first_unacked  # go back and resend
            rto = min(MAX_RTO, rto * 2)
            deadline = inf
    return useful, retransmitted


def run_traffic(
    rate: np.ndarray,
    delay_ms: np.ndarray,
    loss: np.ndarray,
    traffic: Traffic,
    rng,
    sample_ms=inf,
    bin_ms=inf,
):
    """Simulate one user from per-tick capacity, delay and loss. Returns totals, samples, time series."""
    link = Link(rate.tolist(), delay_ms.tolist(), loss.tolist(), traffic, rng, sample_ms, bin_ms)
    interval = link.packet_bits / (traffic.rate_mbps * 1000)
    offset = rng.random() * interval
    retransmitted = 0
    if traffic.protocol == "tcp":
        useful, retransmitted = run_tcp(link, interval, offset)
    else:
        useful = run_udp(link, interval, offset)
    lost = link.lost_radio + link.lost_buffer
    return {
        "sent": link.sent,
        "delivered": link.delivered,
        "lost_radio": link.lost_radio,
        "lost_buffer": link.lost_buffer,
        "in_flight": link.sent - link.delivered - lost,
        "retransmitted": retransmitted,
        "useful_bits": useful * link.packet_bits,
        "latency_sum_ms": link.latency_sum,
    }, link.samples, {key: np.array(values) for key, values in link.bins.items()}
