import type { Config, Traffic, User } from './api'

interface Scenario {
  label: string
  hint: string
  /** Applied over the backend's defaults. */
  settings: Partial<Omit<Config, 'traffic'>> & { traffic?: Partial<Traffic> }
}

const user = (name: string, lat: number, lon: number, speed_kmh = 0, heading_deg = 0): User => ({
  name,
  lat,
  lon,
  speed_kmh,
  heading_deg,
})

export const SCENARIOS: Scenario[] = [
  {
    label: 'Europe',
    hint: 'Five users far apart: three parked, a train and an aircraft.',
    settings: {},
  },
  {
    label: 'Transatlantic flights',
    hint: 'Aircraft over the ocean, linked through gateways on both coasts.',
    settings: {
      duration_s: 1800,
      gateways: [
        { name: 'Gateway Newfoundland', lat: 48.9, lon: -54.6 },
        { name: 'Gateway Ireland', lat: 52.7, lon: -8.9 },
      ],
      users: [
        user('Westbound 1', 53, -18, 850, 280),
        user('Westbound 2', 54, -32, 850, 270),
        user('Eastbound 1', 50, -44, 950, 75),
        user('Eastbound 2', 51.5, -28, 950, 85),
      ],
    },
  },
  {
    label: 'High-speed trains',
    hint: 'Trains at about 300 km/h. Packet loss is almost the same as when parked, because the satellites move much faster.',
    settings: {
      traffic: { rate_mbps: 1 },
      users: [
        user('Paris to Lyon', 48.5, 2.7, 300, 150),
        user('Madrid to Barcelona', 40.6, -3, 300, 70),
        user('Rome to Milan', 42.3, 12.3, 300, 325),
        user('Berlin to Munich', 52.2, 13.2, 280, 200),
        user('Frankfurt to Cologne', 50.1, 8.5, 300, 320),
      ],
    },
  },
  {
    label: 'Remote ships',
    hint: 'Ships further and further from the only gateway. A satellite must see both, so distant ships lose their link at times.',
    settings: {
      gateways: [{ name: 'Gateway Lisbon', lat: 38.7, lon: -9.1 }],
      users: [
        user('Coastal ship', 38, -14, 35, 260),
        user('Offshore ship', 37, -28, 35, 270),
        user('Mid-ocean ship', 36, -42, 35, 270),
        user('Far ship', 35, -56, 35, 280),
      ],
    },
  },
  {
    label: 'Crowded city',
    hint: 'Ten users in one city compete for the same beams. Compare all strategies to see load-aware handover help.',
    settings: {
      users: Array.from({ length: 10 }, (_, i) =>
        user(
          `Paris ${i + 1}`,
          Number((48.86 + 0.08 * Math.sin((i * Math.PI) / 5)).toFixed(3)),
          Number((2.35 + 0.12 * Math.cos((i * Math.PI) / 5)).toFixed(3)),
        ),
      ),
    },
  },
]

export const applyScenario = (defaults: Config, { settings }: Scenario): Config => ({
  ...defaults,
  ...settings,
  traffic: { ...defaults.traffic, ...settings.traffic },
})

/** The scenario these settings match exactly, or -1 once something was changed. */
export function findScenario(defaults: Config, config: Config) {
  if (config.tle !== null) return -1 // never part of a scenario, and slow to compare
  const current = JSON.stringify(config)
  return SCENARIOS.findIndex((s) => JSON.stringify(applyScenario(defaults, s)) === current)
}
