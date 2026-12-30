export type Vec3 = [number, number, number]

export interface Gateway {
  name: string
  lat: number
  lon: number
}

export interface User extends Gateway {
  speed_kmh: number
  heading_deg: number
}

export interface Constellation {
  satellites: number
  planes: number
  phasing: number
  altitude_km: number
  inclination_deg: number
}

export interface Radio {
  frequency_ghz: number
  eirp_dbw_mhz: number
  g_over_t_db: number
  extra_loss_db: number
  shadowing_db: number
  shadowing_time_s: number
  min_snr_db: number
}

export type Strategy = 'a3' | 'elevation' | 'longest_visibility' | 'conditional'

export interface Handover {
  strategy: Strategy
  hysteresis_db: number
  elevation_margin_deg: number
  visibility_lead_s: number
  prepare_margin_db: number
  time_to_trigger_ms: number
  prepare_ms: number
  execute_ms: number
  recovery_ms: number
  ping_pong_window_s: number
}

export interface NetworkEvent {
  time: number
  user: number
  type: 'connected' | 'reconnected' | 'link_lost' | 'handover' | 'handover_failed'
  source: number | null
  target: number | null
  latency_ms: number | null
  interruption_ms: number | null
  ping_pong: boolean
  reason: string | null
}

/** Means and percentages are null when there was nothing to measure. */
export interface Metrics {
  handovers: number
  failed: number
  success_pct: number | null
  latency_ms: number | null
  interruption_ms: number | null
  ping_pong_pct: number | null
  links_lost: number
  downtime_s: number
}

export interface Config {
  constellation: Constellation
  radio: Radio
  handover: Handover
  seed: number
  gateways: Gateway[]
  users: User[]
  duration_s: number
  sample_s: number
  min_elevation_deg: number
}

/** Positions are Earth-fixed kilometres, indexed [time][node]. */
export interface Result {
  config: Config
  times: number[]
  satellites: Vec3[][]
  users: Vec3[][]
  gateways: Vec3[]
  /** Usable satellites, indexed [time][user]. */
  candidates: number[][][]
  /** Satellites in view, indexed [time][gateway]. */
  gateway_links: number[][][]
  /** Serving satellite, indexed [time][user]; null while disconnected. */
  serving: (number | null)[][]
  /** Serving link SNR in dB, indexed [time][user]. */
  snr: (number | null)[][]
  events: NetworkEvent[]
  metrics: { all: Metrics; users: Metrics[] }
}

/** An empty config makes the backend use its defaults. */
export async function simulate(config: Config | Record<string, never>): Promise<Result> {
  const response = await fetch('/api/simulate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config),
  }).catch(() => null)

  if (response?.ok) return response.json()
  if (response?.status === 422) {
    const { detail } = await response.json()
    throw new Error(
      detail
        .map((d: { loc: (string | number)[]; msg: string }) => `${d.loc.slice(1).join(' ')}: ${d.msg}`)
        .join('\n'),
    )
  }
  throw new Error('The simulation server did not respond correctly. Check that the backend is running on port 8000.')
}
