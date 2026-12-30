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
  bandwidth_mhz: number
  loss_at_min_snr_pct: number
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

export interface Traffic {
  protocol: 'udp' | 'tcp'
  rate_mbps: number
  packet_bytes: number
  buffer_packets: number
  core_delay_ms: number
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
  offered_mbps: number
  throughput_mbps: number
  packet_latency_ms: number | null
  packet_loss_pct: number | null
  packets_sent: number
  packets_lost_radio: number
  packets_lost_buffer: number
  packets_retransmitted: number
}

/** One value per interval; null where no packet arrived or was lost. */
export interface TrafficSeries {
  throughput_mbps: number[]
  packet_latency_ms: (number | null)[]
  packet_loss_pct: (number | null)[]
}

export const PACKET_LOST_RADIO = 1
export const PACKET_LOST_BUFFER = 2
/** Outcome 0 means delivered. */
export type Packet = [time: number, user: number, gateway: number, satellite: number, outcome: number]

export interface Config {
  constellation: Constellation
  /** Real satellites as TLE text, used instead of the constellation. */
  tle: string | null
  /** UTC without a zone suffix; null means the time of the newest orbit data. */
  start_utc: string | null
  radio: Radio
  handover: Handover
  traffic: Traffic
  seed: number
  gateways: Gateway[]
  users: User[]
  duration_s: number
  sample_s: number
  min_elevation_deg: number
}

/** Positions are Earth-fixed kilometres, indexed [time][node]. */
export interface Result {
  /** For TLE runs this holds only the satellites that were used. */
  config: Config
  satellite_names: string[]
  /** What was left out of the TLE file, if anything. */
  note: string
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
  /** Value i covers bin_s seconds from i * bin_s. */
  series: { bin_s: number; all: TrafficSeries; users: TrafficSeries[] }
  /** An even sample in time order, for animation only. */
  packets: Packet[]
}

/** The backend fills in defaults for anything left out. */
export async function simulate(config: Partial<Config>): Promise<Result> {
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
        .map((d: { loc: (string | number)[]; msg: string }) => [...d.loc.slice(1), d.msg.replace('Value error, ', '')].join(': '))
        .join('\n'),
    )
  }
  throw new Error('The simulation server did not respond correctly. Check that the backend is running on port 8000.')
}
