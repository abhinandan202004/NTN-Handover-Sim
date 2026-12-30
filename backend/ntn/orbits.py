"""Positions are Earth-fixed (ECEF) kilometres on a spherical Earth."""

import numpy as np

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


def elevation_deg(ground: np.ndarray, sats: np.ndarray) -> np.ndarray:
    """ground (time, node, 3), sats (time, sat, 3) -> (time, node, sat)."""
    to_sat = sats[:, None] - ground[:, :, None]
    up = ground / np.linalg.norm(ground, axis=-1, keepdims=True)
    sine = np.einsum("tnsk,tnk->tns", to_sat, up) / np.linalg.norm(to_sat, axis=-1)
    return np.degrees(np.arcsin(np.clip(sine, -1, 1)))
