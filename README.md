# NTN Handover Simulator

Simulates how users on the ground stay connected to moving low Earth orbit (LEO) satellites, and compares strategies for handing them over from one satellite to the next. Python computes a complete run, then the browser plays it back in 3D.

NTN stands for non-terrestrial network: a mobile network that uses satellites.

![3D view of satellites, users, links and packets over Europe](docs/3d-view.png)

## Features

- **Satellites:** a regular (Walker) constellation, or real satellites from a TLE orbit file
- **Users and gateways:** place them anywhere; users can stand still or move
- **Radio link:** path loss, shadowing, signal-to-noise ratio (SNR), propagation delay and shared capacity
- **Four handover strategies**, with failed handovers, lost links and ping-pong tracked
- **UDP and TCP traffic**, simulated packet by packet
- **3D playback** with a timeline, event log and packet animation
- **Analysis:** compare up to 8 runs in charts and a table, and download CSV, JSON or a log

![Charts and a table comparing four handover strategies](docs/analysis.png)

## Getting started

You need Python and Node.js. The project was developed with Python 3.14 and Node.js 22.

**1. Start the backend** from the project folder.

Windows (PowerShell):

```powershell
cd backend
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m uvicorn ntn.api:app --port 8000
```

macOS or Linux:

```bash
cd backend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m uvicorn ntn.api:app --port 8000
```

**2. Start the frontend** in a second terminal:

```bash
cd frontend
npm install
npm run dev
```

**3. Open <http://localhost:5173>.** A default simulation runs automatically.

If port 8000 is already in use, another copy of the backend is still running. Stop it with `Ctrl+C` in its terminal.

## Handover strategies

| Strategy | When it switches |
|---|---|
| Signal strength (A3) | Another satellite is stronger by the hysteresis for the whole time to trigger |
| Highest elevation | Another satellite is higher in the sky by the elevation margin |
| Longest visibility | The current satellite is about to leave; picks the one that stays in view longest |
| Conditional handover | Same signal rule as A3, but nearby satellites are prepared in advance, so the user can switch without waiting for a command |

**Compare all strategies** runs your settings with all four. They share the same orbits, movement and shadowing, so only the strategy differs. Example with the default scenario at 1 Mbps per user over UDP:

| | A3 | Elevation | Longest visibility | Conditional |
|---|---|---|---|---|
| Handovers | 24 | 15 | 6 | 26 |
| Handover latency | 229 ms | 226 ms | 256 ms | 102 ms |
| Ping-pong | 4.2% | 0% | 0% | 3.8% |
| Packet latency | 160 ms | 158 ms | 74 ms | 160 ms |
| Packet loss | 3.33% | 3.21% | 1.22% | 3.31% |

This is one 20-minute scenario with one random seed. Try several seeds and settings before drawing conclusions.

## Using real satellites

1. Save a TLE file, for example [OneWeb](https://celestrak.org/NORAD/elements/gp.php?GROUP=oneweb&FORMAT=tle) or [Starlink](https://celestrak.org/NORAD/elements/gp.php?GROUP=starlink&FORMAT=tle) from CelesTrak.
2. Set **Satellites > Source** to **Real satellites (TLE)** and choose the file.
3. Run the simulation.

A run uses at most 50 satellites. From a larger file, the simulator picks those that best cover your users. Only the orbits are real: radio settings stay as configured, so results do not describe how an actual operator performs.

![Real OneWeb satellites over Europe](docs/real-satellites.png)

## What the results mean

| Result | Definition |
|---|---|
| Success rate | Completed handovers out of all that completed or failed |
| Handover latency | From the trigger to the completed switch |
| Interruption | Time without a link during a completed handover |
| Ping-pong | Share of handovers that return to the previous satellite within the ping-pong window |
| Lost links | Links that dropped with no handover under way |
| Downtime | Total time without a link, for any reason |
| Throughput | Useful data received; resent duplicates do not count |
| Packet latency | From the server sending a packet to the user receiving it. For TCP, waiting before sending is not included |
| Packet loss | Lost packets out of all that arrived or were lost. Packets still travelling at the end are left out |

## Model and assumptions

**Orbits.** Regular constellations use circular orbits around a rotating, spherical Earth. Real satellites use SGP4, and orbit data more than 30 days from the start time is skipped.

**Path.** Traffic flows from a server to a gateway, a satellite and then the user. Satellites only relay, so a satellite is usable only when it can see both the user and a gateway. There are no links between satellites.

**Radio.**
- Defaults follow the LEO-1200 S-band case for handheld devices in 3GPP TR 38.821: 40 dBW/MHz EIRP density, -31.6 dB/K G/T, and 2.3 dB of atmospheric and scintillation loss. A test reproduces a link budget result from that report.
- Shadowing defaults to 1.8 dB, the suburban and rural line-of-sight value at 10 degrees elevation in 3GPP TR 38.811. Use 4 dB for urban areas.
- Satellites aim full power at every user, and there is no interference. Signal near the edge of coverage is therefore optimistic.
- A link drops as soon as its SNR falls below the minimum. Real networks wait briefly first.

**Capacity and loss.** Capacity follows the Shannon limit, capped at 5.55 bit/s/Hz, and is split equally between the users on a satellite, even idle ones. Packet loss is 10% at the minimum SNR and falls tenfold for every 10 dB above it.

**Traffic.** Packets wait in a limited buffer at the gateway, including during a handover. TCP has slow start, congestion avoidance, fast retransmit and timeouts (NewReno). Acknowledgements are never lost.

**Not from a standard.** The minimum SNR, handover timings and margins, ping-pong window, bandwidth and packet loss formula are this project's own choices. All except the shape of the loss formula can be changed in the settings.

## Limits

- 50 satellites, 10 users, 10 gateways, 1 hour and 2 million packets per run
- A default run takes 2 to 3 seconds. 50 satellites and 10 users for an hour took about 14 seconds on the development laptop.
- Runs are kept in the browser tab only, so download what you want to keep

## Project structure

```
backend/ntn/
  config.py      Settings, limits and TLE parsing
  orbits.py      Satellite and user positions
  channel.py     Radio link
  handover.py    Handover strategies
  traffic.py     UDP and TCP packets
  engine.py      Runs a simulation and computes the results
  api.py         POST /api/simulate
frontend/src/
  scene/         3D view
  panels/        Settings, timeline, results, charts and event log
  runs.ts        Saved runs, comparison and downloads
```

With the backend running, interactive API documentation is at <http://localhost:8000/docs>.

## Tests

```powershell
cd backend
.venv\Scripts\python -m pytest
```

On macOS or Linux, use `.venv/bin/python -m pytest`. To type-check and build the frontend, run `npm run build` in `frontend`.

## Credits

- Coastlines: [Natural Earth](https://www.naturalearthdata.com/), public domain
- Radio parameters: 3GPP [TR 38.821](https://www.3gpp.org/ftp/Specs/archive/38_series/38.821/) and [TR 38.811](https://www.3gpp.org/ftp/Specs/archive/38_series/38.811/)
- Built with FastAPI, NumPy, sgp4, React, Three.js, React Three Fiber and Recharts
