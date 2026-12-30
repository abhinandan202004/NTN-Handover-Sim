import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { TrafficSeries } from '../api'
import { type Run, seriesOf, STYLES } from '../runs'
import { clockText } from './Timeline'

interface Props {
  title: string
  unit: string
  metric: keyof TrafficSeries
  runs: Run[]
  user: string | null
}

export default function SeriesChart({ title, unit, metric, runs, user }: Props) {
  // Runs can have different lengths and intervals, so look each one up on the finest grid.
  const step = Math.min(...runs.map((r) => r.result.series.bin_s))
  const end = Math.max(...runs.map((r) => r.result.times[r.result.times.length - 1]))
  const data = Array.from({ length: Math.ceil(end / step) }, (_, i) => {
    const row: Record<string, number | null | undefined> = { time: i * step }
    for (const run of runs) row[run.id] = seriesOf(run, user)?.[metric][Math.floor((i * step) / run.result.series.bin_s)]
    return row
  })
  const tickStep = [10, 30, 60, 120, 300, 600].find((s) => end / s <= 6) ?? 600
  const ticks = Array.from({ length: Math.floor(end / tickStep) + 1 }, (_, i) => i * tickStep)
  // Solid lines go underneath, or they would hide a dashed line with the same values.
  const drawn = runs.toSorted((a, b) => Number(!!STYLES[a.slot].dash) - Number(!!STYLES[b.slot].dash))
  const format = (value: number) => `${value.toFixed(value >= 100 ? 0 : 2)} ${unit}`

  return (
    <figure>
      <figcaption>
        {title} <span>({unit})</span>
      </figcaption>
      <ResponsiveContainer width="100%" height={210}>
        <LineChart data={data} syncId="runs" margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--line)" />
          <XAxis
            dataKey="time"
            type="number"
            domain={[0, end]}
            ticks={ticks}
            tickFormatter={clockText}
            stroke="var(--line)"
            tick={{ fill: 'var(--muted)', fontSize: 12 }}
          />
          <YAxis width={48} domain={[0, 'auto']} axisLine={false} tickLine={false} tick={{ fill: 'var(--muted)', fontSize: 12 }} />
          <Tooltip
            cursor={{ stroke: 'var(--muted)' }}
            isAnimationActive={false}
            content={({ active, label }) => {
              const row = active && data.find((d) => d.time === label)
              if (!row) return null
              return (
                <div className="tooltip">
                  <time>{clockText(Number(label))}</time>
                  {runs.map((run) => {
                    const value = row[run.id]
                    return (
                      <div key={run.id}>
                        <Swatch slot={run.slot} />
                        <b>{value == null ? 'No data' : format(value)}</b> {run.name}
                      </div>
                    )
                  })}
                </div>
              )
            }}
          />
          {drawn.map((run) => (
            <Line
              key={run.id}
              dataKey={String(run.id)}
              name={run.name}
              stroke={STYLES[run.slot].color}
              strokeDasharray={STYLES[run.slot].dash}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, stroke: 'var(--panel)', strokeWidth: 2 }}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </figure>
  )
}

/** A short piece of the run's line. */
export const Swatch = ({ slot }: { slot: number }) => (
  <svg className="swatch" width="26" height="8" aria-hidden>
    <line x1="0" x2="26" y1="4" y2="4" stroke={STYLES[slot].color} strokeDasharray={STYLES[slot].dash} strokeWidth="3" />
  </svg>
)
