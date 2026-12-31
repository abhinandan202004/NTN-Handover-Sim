from datetime import datetime, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sgp4.io import compute_checksum

Lat = Annotated[float, Field(ge=-90, le=90)]
Lon = Annotated[float, Field(ge=-180, le=180)]
Name = Annotated[str, Field(min_length=1, max_length=40)]


def parse_tle(text: str) -> list[tuple[str, str, str]]:
    """Split TLE text into (name, line 1, line 2). Name lines are optional."""
    entries, name, first = {}, None, None
    for number, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        kind = line[:2] if line[:2] in ("1 ", "2 ") and len(line) == 69 else None
        if kind and (not line[68].isdigit() or compute_checksum(line) != int(line[68])):
            raise ValueError(f"TLE line {number} is damaged: its checksum does not match")
        if first is None and kind == "1 ":
            first = line
        elif first is None and kind is None and name is None:
            name = line.removeprefix("0 ").strip()
        elif first and kind == "2 " and line[2:7] == first[2:7]:
            # A satellite listed twice keeps its last entry.
            entries[line[2:7]] = (name or f"NORAD {line[2:7].strip()}", first, line)
            name = first = None
        else:
            raise ValueError(f"TLE line {number} is not what was expected here: {line[:30]!r}")
    if name or first or not entries:
        raise ValueError("the TLE text is incomplete: each satellite needs a line 1 and a line 2")
    return list(entries.values())


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Constellation(Model):
    satellites: int = Field(48, ge=1, le=50)
    planes: int = Field(6, ge=1, le=50)
    phasing: int = Field(5, ge=0, le=49)
    altitude_km: float = Field(1200, ge=300, le=2000)
    inclination_deg: float = Field(53, ge=0, le=180)

    @model_validator(mode="after")
    def check_walker(self):
        if self.satellites % self.planes:
            raise ValueError("satellites must divide evenly into planes")
        if self.phasing >= self.planes:
            raise ValueError("phasing must be less than planes")
        return self


class Gateway(Model):
    name: Name
    lat: Lat
    lon: Lon


class User(Model):
    name: Name
    lat: Lat
    lon: Lon
    speed_kmh: float = Field(0, ge=0, le=1200)
    heading_deg: float = Field(0, ge=0, le=360)


class Radio(Model):
    """Defaults: 3GPP TR 38.821 LEO-1200 S-band downlink to a handheld device."""

    frequency_ghz: float = Field(2, ge=0.5, le=30)
    eirp_dbw_mhz: float = Field(40, ge=-20, le=80)
    g_over_t_db: float = Field(-31.6, ge=-50, le=40)
    extra_loss_db: float = Field(2.3, ge=0, le=60)  # atmosphere 0.1, scintillation 2.2
    shadowing_db: float = Field(1.8, ge=0, le=15)  # TR 38.811 line of sight: rural 1.8, urban 4
    shadowing_time_s: float = Field(20, ge=0.1, le=600)
    min_snr_db: float = Field(-6, ge=-20, le=30)
    bandwidth_mhz: float = Field(1, ge=0.1, le=400)  # per beam, shared by its users
    loss_at_min_snr_pct: float = Field(10, ge=0, le=100)
    # Without beams, a satellite aims full power at every user and nothing interferes.
    beams: bool = True
    beam_width_deg: float = Field(4.4127, ge=1, le=30)  # between the half-power edges
    frequency_reuse: Literal[1, 3] = 3
    neighbour_load_pct: float = Field(100, ge=0, le=100)  # how often other beams transmit
    beam_change_ms: float = Field(50, ge=0, le=1000)


class Handover(Model):
    strategy: Literal["a3", "elevation", "longest_visibility", "conditional", "load_aware"] = (
        "a3"
    )
    hysteresis_db: float = Field(3, ge=0, le=20)
    elevation_margin_deg: float = Field(5, ge=0, le=45)
    visibility_lead_s: float = Field(10, ge=0, le=300)
    prepare_margin_db: float = Field(3, ge=0, le=30)
    time_to_trigger_ms: float = Field(500, ge=0, le=10000)
    prepare_ms: float = Field(100, ge=0, le=5000)
    execute_ms: float = Field(50, ge=0, le=5000)
    recovery_ms: float = Field(1000, ge=0, le=30000)
    ping_pong_window_s: float = Field(30, ge=0, le=600)


class Traffic(Model):
    protocol: Literal["udp", "tcp"] = "udp"
    rate_mbps: float = Field(0.5, ge=0.01, le=100)  # offered to each user
    packet_bytes: int = Field(1500, ge=100, le=9000)
    buffer_packets: int = Field(50, ge=1, le=10000)  # per user, at the gateway
    core_delay_ms: float = Field(10, ge=0, le=500)  # server to gateway, one way


MAX_PACKETS = 2_000_000


class Config(Model):
    constellation: Constellation = Constellation()
    # Real satellites, used instead of the constellation when given.
    tle: str | None = Field(None, max_length=5_000_000)
    start_utc: datetime | None = None  # only for TLE; defaults to the newest orbit data
    gateways: list[Gateway] = Field(
        [
            Gateway(name="Gateway Madrid", lat=40.4, lon=-3.7),
            Gateway(name="Gateway Frankfurt", lat=50.1, lon=8.7),
        ],
        min_length=1,
        max_length=10,
    )
    users: list[User] = Field(
        [
            User(name="Paris", lat=48.9, lon=2.4),
            User(name="Rome", lat=41.9, lon=12.5),
            User(name="Lisbon", lat=38.7, lon=-9.1),
            User(name="Train", lat=52.5, lon=13.4, speed_kmh=250, heading_deg=270),
            User(name="Aircraft", lat=51.5, lon=-0.1, speed_kmh=900, heading_deg=120),
        ],
        min_length=1,
        max_length=10,
    )
    radio: Radio = Radio()
    handover: Handover = Handover()
    traffic: Traffic = Traffic()
    seed: int = Field(1, ge=0, le=2**31 - 1)
    # Moves the satellites on before the run begins. Users still begin at their start points.
    start_offset_s: int = Field(0, ge=0, le=86400)
    duration_s: int = Field(1200, ge=10, le=3600)
    sample_s: int = Field(2, ge=1, le=10)
    min_elevation_deg: float = Field(10, ge=0, le=80)

    @field_validator("tle")
    @classmethod
    def check_tle(cls, text):
        if text is not None:
            parse_tle(text)
        return text

    @field_validator("start_utc")
    @classmethod
    def to_plain_utc(cls, value):
        if value and value.tzinfo:
            value = value.astimezone(timezone.utc).replace(tzinfo=None)
        return value and value.replace(microsecond=0)

    @model_validator(mode="after")
    def check_packets(self):
        bits = self.traffic.rate_mbps * 1e6 * self.duration_s * len(self.users)
        packets = bits / (self.traffic.packet_bytes * 8)
        if packets > MAX_PACKETS:
            raise ValueError(
                f"this run needs about {packets / 1e6:.1f} million packets, the limit is "
                f"{MAX_PACKETS / 1e6:.0f} million; lower the traffic rate, duration or users"
            )
        return self
