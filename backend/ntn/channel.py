import numpy as np

from .config import Radio

LIGHT_SPEED_KM_S = 299792.458
BOLTZMANN_DB = -228.6  # dBW/K/Hz
MAX_BITS_PER_HZ = 5.5547


def path_loss_db(distance_km, frequency_ghz):
    """Free-space path loss, 3GPP TR 38.811 equation 6.6-2."""
    return 32.45 + 20 * np.log10(frequency_ghz) + 20 * np.log10(np.asarray(distance_km) * 1000)


def snr_db(distance_km, radio: Radio):
    """Downlink link budget of 3GPP TR 38.821 section 6.1.3.1, before shadowing.

    Signal and noise are both per MHz, so bandwidth cancels out.
    """
    noise_bandwidth_db = 60  # 1 MHz
    return (
        radio.eirp_dbw_mhz
        + radio.g_over_t_db
        - path_loss_db(distance_km, radio.frequency_ghz)
        - radio.extra_loss_db
        - BOLTZMANN_DB
        - noise_bandwidth_db
    )


# Antenna gain of a circular aperture, 3GPP TR 38.811 section 6.4.1: 4 (J1(x) / x)^2.
# Distances from the beam centre are in the UV plane, in units of the half-power radius.
HALF_POWER_X = 1.61634  # where the gain is one half
_RADII = np.linspace(0, 40, 8001)
_ANGLES = (np.arange(200) + 0.5) * np.pi / 200
_X = HALF_POWER_X * np.maximum(_RADII, 1e-6)
_J1 = np.cos(_ANGLES - _X[:, None] * np.sin(_ANGLES)).mean(axis=1)  # Bessel's integral
_GAINS = 4 * (_J1 / _X) ** 2

# Beams form a hexagonal grid. Axes of the grid in the same units; neighbours are sqrt(3) apart.
GRID = np.sqrt(3) * np.array([[1, 0], [0.5, np.sqrt(3) / 2]])


def beam_gain(radius):
    """Linear gain relative to the beam centre."""
    return np.interp(radius, _RADII, _GAINS)


def _neighbours(reuse: int):
    """Centres of the beams on the same frequency, up to three spacings away."""
    steps = np.array([(q, r) for q in range(-3, 4) for r in range(-3, 4) if (q, r) != (0, 0)])
    if reuse == 3:
        steps = steps[(steps[:, 0] - steps[:, 1]) % 3 == 0]
    centres = steps @ GRID
    return centres[np.hypot(*centres.T) < 3 * np.sqrt(3) + 0.01]


def beam_radius(radio: Radio) -> float:
    """Half-power radius in the UV plane. The spacing is sqrt(3) times this (TR 38.821)."""
    return np.sin(np.radians(radio.beam_width_deg / 2))


def nearest_beam(uv, radio: Radio):
    """Grid position (n, 2) of the strongest beam for directions uv (n, 2)."""
    q, r = (np.asarray(uv) / beam_radius(radio) @ np.linalg.inv(GRID)).T
    s = -q - r
    rq, rr, rs = np.round(q), np.round(r), np.round(s)
    dq, dr, ds = abs(rq - q), abs(rr - r), abs(rs - s)
    # The three rounded coordinates must add up to zero, so recompute the worst one.
    fix_q = (dq > dr) & (dq > ds)
    fix_r = ~fix_q & (dr > ds)
    return np.stack(
        [np.where(fix_q, -rr - rs, rq), np.where(fix_r, -rq - rs, rr)], axis=1
    ).astype(int)


def beam_sinr_db(snr, uv, beam, radio: Radio):
    """SINR from the beam-centre SNR. Neighbour beams come from the same satellite and fade alike."""
    offset = np.asarray(uv) / beam_radius(radio) - beam @ GRID
    interference = sum(
        beam_gain(np.hypot(*(offset - centre).T)) for centre in _neighbours(radio.frequency_reuse)
    )
    peak = 10 ** (np.asarray(snr) / 10)
    signal = peak * beam_gain(np.hypot(*offset.T))
    return 10 * np.log10(signal / (1 + radio.neighbour_load_pct / 100 * peak * interference))


def propagation_ms(distance_km):
    return np.asarray(distance_km) / LIGHT_SPEED_KM_S * 1000


def shadowing_db(steps: int, links: int, step_s: float, radio: Radio, rng: np.random.Generator):
    """Independent time-correlated Gaussian fading per link, shape (steps, links)."""
    keep = np.exp(-step_s / radio.shadowing_time_s)
    noise = rng.standard_normal((steps, links))
    noise[1:] *= np.sqrt(1 - keep**2)
    for i in range(1, steps):
        noise[i] += keep * noise[i - 1]
    return radio.shadowing_db * noise


def capacity_bits_per_ms(snr, radio: Radio):
    """Shannon capacity of one beam, capped at the top 5G NR 64QAM rate."""
    bits_per_hz = np.minimum(np.log2(1 + 10 ** (snr / 10)), MAX_BITS_PER_HZ)
    return radio.bandwidth_mhz * 1000 * bits_per_hz


def packet_loss(snr, radio: Radio):
    """Loss left after radio retransmissions: a tenth for every 10 dB above the minimum SNR."""
    return radio.loss_at_min_snr_pct / 100 * 10 ** (-(snr - radio.min_snr_db) / 10)
