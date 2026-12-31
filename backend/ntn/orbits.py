"""Positions are Earth-fixed (ECEF) kilometres on a spherical Earth."""

from datetime import datetime

import numpy as np
from sgp4.api import Satrec, SatrecArray, jday

from .config import Constellation, User

EARTH_RADIUS_KM = 6371.0
EARTH_MU = 398600.4418  # km^3/s^2
EARTH_ROTATION = 7.2921159e-5  # rad/s


def satellite_positions(c: Constellation, t: np.ndarray) -> np.ndarray:
    """Walker-delta constellation, shape (time, satellite, 3)."""
    radius = EARTH_RADIUS_KM + c.altitude_km
    per_plane = c.satellites // c.planes
    sat = np.arange(c.satellites)
    plane, slot = sat // per_plane, sat % per_plane

    motion = np.sqrt(EARTH_MU / radius**3)
    phase = 2 * np.pi * (slot / per_plane + c.phasing * plane / c.satellites)
    u = phase + motion * t[:, None]
    # Subtracting Earth's rotation from the node turns inertial into Earth-fixed.
    node = 2 * np.pi * plane / c.planes - EARTH_ROTATION * t[:, None]
    inc = np.radians(c.inclination_deg)

    return radius * np.stack(
        [
            np.cos(node) * np.cos(u) - np.sin(node) * np.sin(u) * np.cos(inc),
            np.sin(node) * np.cos(u) + np.cos(node) * np.sin(u) * np.cos(inc),
            np.sin(u) * np.sin(inc),
        ],
        axis=-1,
    )


def sidereal_angle(julian_date: np.ndarray) -> np.ndarray:
    """Earth's rotation angle in radians (IAU 1982 Greenwich mean sidereal time)."""
    c = (julian_date - 2451545.0) / 36525
    seconds = 67310.54841 + (876600 * 3600 + 8640184.812866) * c + 0.093104 * c**2 - 6.2e-6 * c**3
    return np.radians(seconds / 240) % (2 * np.pi)


def tle_positions(satellites: list[Satrec], start: datetime, t: np.ndarray) -> np.ndarray:
    """SGP4 positions, shape (time, satellite, 3); NaN where the orbit data is unusable."""
    day, fraction = jday(*start.timetuple()[:6])
    fractions = fraction + t / 86400
    errors, inertial, _ = SatrecArray(satellites).sgp4(np.full(len(t), day), fractions)
    inertial[errors != 0] = np.nan
    x, y, z = np.moveaxis(inertial, -1, 0).swapaxes(1, 2)
    angle = sidereal_angle(day + fractions)[:, None]
    return np.stack(
        [x * np.cos(angle) + y * np.sin(angle), y * np.cos(angle) - x * np.sin(angle), z], axis=-1
    )


def ground_position(lat_deg: float, lon_deg: float) -> np.ndarray:
    lat, lon = np.radians([lat_deg, lon_deg])
    return EARTH_RADIUS_KM * np.array(
        [np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)]
    )


def user_positions(user: User, t: np.ndarray) -> np.ndarray:
    """Great-circle motion from the start point, shape (time, 3)."""
    start = ground_position(user.lat, user.lon)
    lat, lon, heading = np.radians([user.lat, user.lon, user.heading_deg])
    north = np.array([-np.sin(lat) * np.cos(lon), -np.sin(lat) * np.sin(lon), np.cos(lat)])
    east = np.array([-np.sin(lon), np.cos(lon), 0])
    direction = np.cos(heading) * north + np.sin(heading) * east
    angle = (user.speed_kmh / 3600 * t / EARTH_RADIUS_KM)[:, None]
    return np.cos(angle) * start + np.sin(angle) * EARTH_RADIUS_KM * direction


def satellite_axes(sats):
    """Unit vectors (forward, side) of each satellite, for positions (time, sat, 3)."""
    up = sats / np.linalg.norm(sats, axis=-1, keepdims=True)
    motion = np.gradient(sats, axis=0)
    forward = motion - (motion * up).sum(axis=-1, keepdims=True) * up
    forward /= np.linalg.norm(forward, axis=-1, keepdims=True)
    return forward, np.cross(up, forward)


def elevation_deg(ground: np.ndarray, sats: np.ndarray) -> np.ndarray:
    """ground (time, node, 3), sats (time, sat, 3) -> (time, node, sat)."""
    to_sat = sats[:, None] - ground[:, :, None]
    up = ground / np.linalg.norm(ground, axis=-1, keepdims=True)
    sine = np.einsum("tnsk,tnk->tns", to_sat, up) / np.linalg.norm(to_sat, axis=-1)
    return np.degrees(np.arcsin(np.clip(sine, -1, 1)))
