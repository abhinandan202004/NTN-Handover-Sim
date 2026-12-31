import type { Metrics } from '../api'

interface Spec {
  key: keyof Metrics
  label: string
  unit: string
  digits: number
  hint: string
}

const HANDOVER: Spec[] = [
  { key: 'handovers', label: 'Handovers', unit: '', digits: 0, hint: 'Completed handovers' },
  { key: 'success_pct', label: 'Success rate', unit: '%', digits: 1, hint: 'Share of handovers that completed' },
  { key: 'latency_ms', label: 'Handover latency', unit: 'ms', digits: 0, hint: 'Mean time from trigger to completion' },
  { key: 'interruption_ms', label: 'Interruption', unit: 'ms', digits: 0, hint: 'Mean time without a link per handover' },
  { key: 'ping_pong_pct', label: 'Ping-pong', unit: '%', digits: 1, hint: 'Share of handovers that quickly return to the previous satellite' },
  { key: 'links_lost', label: 'Lost links', unit: '', digits: 0, hint: 'Links dropped without a handover under way' },
  { key: 'downtime_s', label: 'Downtime', unit: 's', digits: 1, hint: 'Total time without a link' },
  { key: 'beam_changes', label: 'Beam changes', unit: '', digits: 0, hint: 'Switches between beams of the same satellite, not counted as handovers' },
]
const TRAFFIC: Spec[] = [
  { key: 'throughput_mbps', label: 'Throughput', unit: 'Mbps', digits: 2, hint: 'Useful data received' },
  { key: 'packet_latency_ms', label: 'Packet latency', unit: 'ms', digits: 1, hint: 'Mean time from server to user, for each packet that arrived' },
  { key: 'packet_loss_pct', label: 'Packet loss', unit: '%', digits: 2, hint: 'Share of transmitted packets that were lost' },
  { key: 'packets_sent', label: 'Packets sent', unit: '', digits: 0, hint: 'Including packets that were resent' },
  { key: 'packets_lost_radio', label: 'Lost on radio', unit: '', digits: 0, hint: 'Lost between satellite and user' },
  { key: 'packets_lost_buffer', label: 'Lost in buffer', unit: '', digits: 0, hint: 'Dropped because the gateway buffer was full' },
  { key: 'packets_retransmitted', label: 'Resent', unit: '', digits: 0, hint: 'TCP only' },
]
export const METRICS = [...HANDOVER, ...TRAFFIC]

type Row = [label: string, value: string, hint: string]

const rows = (specs: Spec[], m: Metrics) =>
  specs.map(({ key, label, unit, digits, hint }): Row => {
    const value = m[key]
    // A dash means there was nothing to measure, which is not the same as zero.
    if (value === null) return [label, '–', hint]
    if (key === 'throughput_mbps')
      return [label, `${value.toFixed(digits)} of ${m.offered_mbps.toFixed(digits)} ${unit}`, `${hint}, out of the data offered`]
    const text = unit ? `${value.toFixed(digits)} ${unit}` : value.toLocaleString()
    return [label, text, key === 'success_pct' ? `${m.failed} failed` : hint]
  })

export const metricRows = (m: Metrics) => rows(METRICS, m)

export default function MetricsPanel({ title, metrics }: { title: string; metrics: Metrics }) {
  return (
    <section className="metrics">
      <h2>{title}</h2>
      {[HANDOVER, TRAFFIC].map((specs, i) => (
        <dl key={i}>
          {rows(specs, metrics).map(([label, value, hint]) => (
            <div key={label} title={hint}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ))}
    </section>
  )
}
