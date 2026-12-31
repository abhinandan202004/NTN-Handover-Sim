# NTN Handover Simulator

Simulates how users on the ground stay connected to moving low Earth orbit (LEO) satellites, and compares strategies for handing them over from one satellite to the next. Python computes a complete run, then the browser plays it back in 3D.

NTN stands for non-terrestrial network: a mobile network that uses satellites.

![3D view of satellites, users, links and packets over Europe](docs/3d-view.png)

## Features

- **Satellites:** a regular (Walker) constellation, or real satellites from a TLE orbit file
- **Users and gateways:** place them anywhere; users can stand still or move
- **Radio link:** moving satellite beams, interference, path loss, shadowing, signal-to-noise ratio (SNR), propagation delay and shared capacity
- **Five handover strategies**, with failed handovers, lost links and ping-pong tracked
- **UDP and TCP traffic**, simulated packet by packet
- **3D playback** with a timeline, event log and packet animation
- **Analysis:** compare up to 8 runs in charts and a table, and download CSV, JSON or a log
- **Averages over many runs**, with 95% confidence ranges, to tell real differences from chance

![Charts and a table comparing five handover strategies](docs/analysis.png)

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

## Scenarios

Pick a scenario at the top of the settings, then run it as it is or change it first. Choosing one replaces all your settings.

| Scenario | What it shows |
|---|---|
| Europe | The default: users far apart, parked and moving |
| Transatlantic flights | Aircraft over the ocean stay connected through gateways on both coasts |
| High-speed trains | At about 300 km/h, packet loss is the same as when parked (0.52%), because the satellites move much faster |
| Remote ships | With one gateway in Lisbon, the nearest ship stays connected. The others have no link 3%, 25% and 63% of the time |
| Crowded city | Ten users share a few beams. Load-aware handover cuts packet loss from 24% (A3) to 2%, but needs 159 handovers instead of 34 |

The figures are averages of 10 runs, with A3 unless stated.

## Handover strategies

| Strategy | When it switches |
|---|---|
| Signal strength (A3) | Another satellite is stronger by the hysteresis for the whole time to trigger |
| Highest elevation | Another satellite is higher in the sky by the elevation margin |
| Longest visibility | The current satellite is about to leave; picks the one that stays in view longest |
| Conditional handover | Same signal rule as A3, but nearby satellites are prepared in advance, so the user can switch without waiting for a command |
| Load-aware | Another satellite offers a higher data rate by the hysteresis, counting the users already on it, or the current one is about to leave |

**Compare all strategies** runs your settings once with each. They share the same orbits, movement and shadowing, so only the strategy differs.

One run can be a lucky one. **Average over many runs** repeats the comparison 3 to 30 times, each time with another random seed and another start time within one day. It shows the mean of each result with its 95% confidence range, and the difference from A3, marked * when chance alone is an unlikely explanation. With 10 runs in the default scenario:

| | A3 | Elevation | Longest visibility | Conditional | Load-aware |
|---|---|---|---|---|---|
| Handovers | 16.1 ± 2.2 | 15.2 ± 1.2 | 6.1 ± 0.5 * | 17.2 ± 2.2 * | 12.8 ± 0.9 * |
| Handover latency (ms) | 226.6 ± 1.3 | 226.0 ± 1.2 | 252.2 ± 3.5 * | 98.8 ± 1.0 * | 232.0 ± 1.5 * |
| Lost links | 1.1 ± 0.9 | 0 * | 0 * | 0 * | 0 * |
| Downtime (s) | 2.7 ± 0.8 | 1.5 ± 0.1 * | 0.7 ± 0.1 * | 1.7 ± 0.2 * | 1.2 ± 0.1 * |
| Packet latency (ms) | 26.1 ± 0.3 | 25.6 ± 0.2 * | 27.7 ± 0.5 * | 26.0 ± 0.2 * | 27.4 ± 0.3 * |
| Packet loss (%) | 0.51 ± 0.01 | 0.51 ± 0.01 * | 0.62 ± 0.02 * | 0.51 ± 0.01 | 0.58 ± 0.01 * |

Differences are compared run by run, so a small but steady one can be marked even where the ranges overlap. The ranges cover chance only, not whether the model matches a real network.

![Table of averages and confidence ranges for five strategies](docs/averages.png)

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
| Beam changes | Switches between beams of one satellite. Not counted as handovers |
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
- A link drops as soon as its signal quality falls below the minimum. Real networks wait briefly first.

**Beams and interference.** On by default. When off, satellites aim full power at every user without interference.
- Each satellite carries a hexagonal grid of beams that moves with it, so even a parked user changes beam about every 20 seconds.
- The antenna pattern (circular aperture) is from 3GPP TR 38.811. The beam width of 4.41 degrees, about 90 km across directly below the satellite, and the beam spacing are from TR 38.821.
- The grid covers everything the satellite can see. That is several hundred beams, far more than a real satellite would light at once.
- Interference comes from nearby beams of the same satellite on the same frequency. By default they always transmit, which is the worst case. Interference from other satellites is not modelled, so results with many satellites in view are optimistic.
- With frequency reuse 3, neighbouring beams use different frequencies. The bandwidth setting is per beam and does not change with reuse.

**Capacity and loss.** Capacity follows the Shannon limit, capped at 5.55 bit/s/Hz, and is split equally between the users in a beam, even idle ones. Signal quality is the signal compared with noise and interference. Packet loss is 10% at its minimum and falls tenfold for every 10 dB above it.

**Traffic.** Packets wait in a limited buffer at the gateway, including during a handover. TCP has slow start, congestion avoidance, fast retransmit and timeouts (NewReno). Acknowledgements are never lost.

**Not from a standard.** The minimum signal quality, handover timings and margins, beam change time, neighbour load, ping-pong window, bandwidth and packet loss formula are this project's own choices. All except the shape of the loss formula can be changed in the settings.

## Limits

- 50 satellites, 10 users, 10 gateways, 1 hour and 2 million packets per run
- A default run takes 2 to 3 seconds. 50 satellites and 10 users for an hour took 11 to 17 seconds on the development laptop, depending on the strategy.
- Averaging uses up to 4 processor cores. 10 runs of all five strategies took about 1 minute with the default scenario, and longer when the laptop saved power.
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
  api.py         POST /api/simulate, and /api/metrics for averages
frontend/src/
  scenarios.ts   Preset scenarios
  scene/         3D view
  panels/        Settings, timeline, results, charts and event log
  runs.ts        Saved runs, comparison and downloads
  trials.ts      Averages over many runs
  stats.ts       Confidence ranges
```

With the backend running, interactive API documentation is at <http://localhost:8000/docs>.

## Tests

```powershell
cd backend
.venv\Scripts\python -m pytest
```

On macOS or Linux, use `.venv/bin/python -m pytest`. In `frontend`, `npm test` checks the confidence calculation, and `npm run build` type-checks and builds.

## Credits

- Coastlines: [Natural Earth](https://www.naturalearthdata.com/), public domain
- Radio parameters: 3GPP [TR 38.821](https://www.3gpp.org/ftp/Specs/archive/38_series/38.821/) and [TR 38.811](https://www.3gpp.org/ftp/Specs/archive/38_series/38.811/)
- Built with FastAPI, NumPy, sgp4, React, Three.js, React Three Fiber and Recharts

## Licence

Released under the [MIT License](LICENSE).
