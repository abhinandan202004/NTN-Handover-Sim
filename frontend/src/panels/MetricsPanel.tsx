import type { Metrics } from '../api'

/** A dash means there was nothing to measure, which is not the same as zero. */
const show = (value: number | null, unit: string, digits = 0) =>
  value === null ? '–' : `${value.toFixed(digits)} ${unit}`

export default function MetricsPanel({ title, metrics: m }: { title: string; metrics: Metrics }) {
  const rows: [label: string, value: string, hint: string][] = [
    ['Handovers', String(m.handovers), 'Completed handovers'],
    ['Success rate', show(m.success_pct, '%', 1), `${m.failed} failed`],
    ['Latency', show(m.latency_ms, 'ms'), 'Mean time from trigger to completion'],
    ['Interruption', show(m.interruption_ms, 'ms'), 'Mean time without a link per handover'],
    ['Ping-pong', show(m.ping_pong_pct, '%', 1), 'Share of handovers that quickly return to the previous satellite'],
    ['Lost links', String(m.links_lost), 'Links dropped without a handover under way'],
    ['Downtime', show(m.downtime_s, 's', 1), 'Total time without a link'],
  ]
  return (
    <section className="metrics">
      <h2>{title}</h2>
      <dl>
        {rows.map(([label, value, hint]) => (
          <div key={label} title={hint}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
