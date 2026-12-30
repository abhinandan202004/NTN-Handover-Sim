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
    """Shannon capacity of one satellite, capped at the top 5G NR 64QAM rate."""
    bits_per_hz = np.minimum(np.log2(1 + 10 ** (snr / 10)), MAX_BITS_PER_HZ)
    return radio.bandwidth_mhz * 1000 * bits_per_hz


def packet_loss(snr, radio: Radio):
    """Loss left after radio retransmissions: a tenth for every 10 dB above the minimum SNR."""
    return radio.loss_at_min_snr_pct / 100 * 10 ** (-(snr - radio.min_snr_db) / 10)
