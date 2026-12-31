import type { Metrics, Result, TrafficSeries } from './api'
import { STRATEGIES } from './panels/ConfigPanel'
import { describe } from './panels/EventLog'

/** A finished simulation, kept in the browser until the page is closed. */
export interface Run {
  id: number
  /** Index into STYLES. It stays with the run, so hiding others never recolours it. */
  slot: number
  name: string
  shown: boolean
  result: Result
}

/** The dash repeats what the colour says, because some of these hues look alike when lines cross. */
export const STYLES = [
  { color: '#338ced', dash: '' },
  { color: '#e76624', dash: '7 4' },
  { color: '#00a888', dash: '2 3' },
  { color: '#d28e05', dash: '10 3 2 3' },
  { color: '#e24d8b', dash: '' },
  { color: '#0aac23', dash: '7 4' },
  { color: '#9887ef', dash: '2 3' },
  { color: '#eb6263', dash: '10 3 2 3' },
]
export const MAX_RUNS = STYLES.length
const MAX_SHOWN = 5 // one per strategy

/** Add a run, dropping the oldest when full and hiding the oldest when the charts get crowded. */
export function addRun(runs: Run[], id: number, result: Result): Run[] {
  const kept = runs.slice(-(MAX_RUNS - 1))
  const slot = STYLES.findIndex((_, i) => kept.every((r) => r.slot !== i))
  const { handover, traffic } = result.config
  const name = `${id}. ${STRATEGIES[handover.strategy].label}, ${traffic.protocol.toUpperCase()}`
  let excess = kept.filter((r) => r.shown).length + 1 - MAX_SHOWN
  return [
    ...kept.map((r) => (r.shown && excess-- > 0 ? { ...r, shown: false } : r)),
    { id, slot, name, shown: true, result },
  ]
}

const userIndex = (run: Run, user: string) => run.result.config.users.findIndex((u) => u.name === user)

/** user is a name because runs can have different users; null means all of them. */
export function metricsOf(run: Run, user: string | null): Metrics | undefined {
  const { metrics } = run.result
  return user === null ? metrics.all : metrics.users[userIndex(run, user)]
}

export function seriesOf(run: Run, user: string | null): TrafficSeries | undefined {
  const { series } = run.result
  return user === null ? series.all : series.users[userIndex(run, user)]
}

function flatten(value: unknown, path: string, out: Map<string, string>) {
  if (value !== null && typeof value === 'object')
    for (const [key, inner] of Object.entries(value))
      // People count users from 1.
      flatten(inner, `${path} ${Array.isArray(value) ? Number(key) + 1 : key.replaceAll('_', ' ')}`.trim(), out)
  else out.set(path, String(value))
  return out
}

/** Settings that are not the same in every run, with one value per run. */
export function differences(runs: Run[]): [setting: string, values: string[]][] {
  const flat = runs.map(({ result: { config, satellite_names: names } }) => {
    const { tle, start_utc, constellation, ...rest } = config
    // TLE text is far too long for a table, and the unused kind of settings would mislead.
    const orbits = tle ? { satellites: `${names.length} real, from ${names[0]}`, start_utc } : { constellation }
    return flatten({ ...orbits, ...rest }, '', new Map())
  })
  const settings = new Set(flat.flatMap((f) => [...f.keys()]))
  return [...settings]
    .map((s): [string, string[]] => [s, flat.map((f) => f.get(s) ?? '–')])
    .filter(([, values]) => new Set(values).size > 1)
}

export const csv = (rows: unknown[][]) =>
  rows.map((row) => row.map((v) => (/[",\r\n]/.test(String(v ?? '')) ? `"${String(v).replaceAll('"', '""')}"` : (v ?? ''))).join(',')).join('\r\n')

const usersOf = (run: Run) => [null, ...run.result.config.users.map((_, i) => i)]
const userLabel = (run: Run, u: number | null) => (u === null ? 'All users' : run.result.config.users[u].name)

export function metricsCsv(runs: Run[]) {
  const keys = Object.keys(runs[0].result.metrics.all) as (keyof Metrics)[]
  return csv([
    ['run', 'strategy', 'protocol', 'seed', 'user', ...keys],
    ...runs.flatMap((run) => {
      const { config, metrics } = run.result
      return usersOf(run).map((u) => {
        const m = u === null ? metrics.all : metrics.users[u]
        return [run.name, config.handover.strategy, config.traffic.protocol, config.seed, userLabel(run, u), ...keys.map((k) => m[k])]
      })
    }),
  ])
}

export function seriesCsv(runs: Run[]) {
  return csv([
    ['run', 'user', 'start_s', 'throughput_mbps', 'packet_latency_ms', 'packet_loss_pct'],
    ...runs.flatMap((run) => {
      const { series } = run.result
      return usersOf(run).flatMap((u) => {
        const s = u === null ? series.all : series.users[u]
        return s.throughput_mbps.map((mbps, i) => [
          run.name,
          userLabel(run, u),
          i * series.bin_s,
          mbps,
          s.packet_latency_ms[i],
          s.packet_loss_pct[i],
        ])
      })
    }),
  ])
}

export const eventLog = (runs: Run[]) =>
  runs
    .map((run) =>
      [
        `# ${run.name}, seed ${run.result.config.seed}`,
        ...run.result.events.map(
          (e) =>
            `${e.time.toFixed(3).padStart(9)} s  ${run.result.config.users[e.user].name}: ${describe(e, run.result.satellite_names)}${e.ping_pong ? ' (ping-pong)' : ''}`,
        ),
      ].join('\n'),
    )
    .join('\n\n')

export const fullJson = (runs: Run[]) => JSON.stringify(runs.map(({ name, result }) => ({ name, ...result })))

export function download(filename: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
