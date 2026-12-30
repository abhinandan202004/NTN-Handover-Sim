import type { Metrics } from '../api'

/** A dash means there was nothing to measure, which is not the same as zero. */
const show = (value: number | null, unit: string, digits = 0) =>
  value === null ? '–' : `${value.toFixed(digits)} ${unit}`

type Row = [label: string, value: string, hint: string]

const handoverRows = (m: Metrics): Row[] => [
  ['Handovers', String(m.handovers), 'Completed handovers'],
  ['Success rate', show(m.success_pct, '%', 1), `${m.failed} failed`],
  ['Handover latency', show(m.latency_ms, 'ms'), 'Mean time from trigger to completion'],
  ['Interruption', show(m.interruption_ms, 'ms'), 'Mean time without a link per handover'],
  ['Ping-pong', show(m.ping_pong_pct, '%', 1), 'Share of handovers that quickly return to the previous satellite'],
  ['Lost links', String(m.links_lost), 'Links dropped without a handover under way'],
  ['Downtime', show(m.downtime_s, 's', 1), 'Total time without a link'],
]

const trafficRows = (m: Metrics): Row[] => [
  [
    'Throughput',
    `${m.throughput_mbps.toFixed(2)} of ${m.offered_mbps.toFixed(2)} Mbps`,
    'Useful data received, out of the data offered',
  ],
  ['Packet latency', show(m.packet_latency_ms, 'ms', 1), 'Mean time from server to user, for each packet that arrived'],
  ['Packet loss', show(m.packet_loss_pct, '%', 2), 'Share of transmitted packets that were lost'],
  ['Packets sent', m.packets_sent.toLocaleString(), 'Including packets that were resent'],
  ['Lost on radio', m.packets_lost_radio.toLocaleString(), 'Lost between satellite and user'],
  ['Lost in buffer', m.packets_lost_buffer.toLocaleString(), 'Dropped because the gateway buffer was full'],
  ['Resent', m.packets_retransmitted.toLocaleString(), 'TCP only'],
]

export const metricRows = (m: Metrics) => [...handoverRows(m), ...trafficRows(m)]

export default function MetricsPanel({ title, metrics }: { title: string; metrics: Metrics }) {
  return (
    <section className="metrics">
      <h2>{title}</h2>
      {[handoverRows(metrics), trafficRows(metrics)].map((rows, i) => (
        <dl key={i}>
          {rows.map(([label, value, hint]) => (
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
