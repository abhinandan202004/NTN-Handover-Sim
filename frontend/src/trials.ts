import { type Config, fetchMetrics, type Metrics, type Strategy } from './api'
import { STRATEGIES } from './panels/ConfigPanel'
import { csv } from './runs'

const AT_ONCE = 4 // as many as the backend computes at the same time
const DAY_S = 86400
/** Multiples of this fraction of a day stay well spread for any number of trials. */
const GOLDEN = 0.618034

export interface Trial {
  trial: number
  strategy: Strategy
  seed: number
  start_offset_s: number
  metrics: { all: Metrics; users: Metrics[] }
}

export interface Study {
  /** The settings it was started with, which may have changed in the form since. */
  config: Config
  scenario: string
  trials: number
  done: Trial[]
  running: boolean
  error: string | null
}

/** Every strategy on every trial. Rejects on the first failure; the caller then aborts the rest. */
export async function runTrials(config: Config, trials: number, signal: AbortSignal, onDone: (trial: Trial) => void) {
  const jobs = Array.from({ length: trials }, (_, i) => ({
    trial: i + 1,
    seed: (config.seed + i) % 2 ** 31,
    // A new seed alone would repeat the same satellite passes. The first trial is an ordinary run.
    start_offset_s: Math.round(((i * GOLDEN) % 1) * DAY_S),
  })).flatMap((conditions) =>
    (Object.keys(STRATEGIES) as Strategy[]).map((strategy) => ({ ...conditions, strategy })),
  )
  const work = async () => {
    while (!signal.aborted) {
      const job = jobs.shift()
      if (!job) return
      const { seed, start_offset_s, strategy } = job
      const handover = { ...config.handover, strategy }
      onDone({ ...job, metrics: await fetchMetrics({ ...config, seed, start_offset_s, handover }, signal) })
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, work))
}

/** Trials that every strategy finished, so all are compared under the same conditions. */
export function completeTrials(done: Trial[]): Record<Strategy, Trial>[] {
  const byTrial: Partial<Record<Strategy, Trial>>[] = []
  for (const t of done) (byTrial[t.trial] ??= {})[t.strategy] = t
  return byTrial.filter((group) => Object.keys(group).length === Object.keys(STRATEGIES).length) as Record<Strategy, Trial>[]
}

export function trialsCsv({ config, done }: Study) {
  const keys = Object.keys(done[0].metrics.all) as (keyof Metrics)[]
  const order = Object.keys(STRATEGIES)
  const sorted = [...done].sort((a, b) => a.trial - b.trial || order.indexOf(a.strategy) - order.indexOf(b.strategy))
  return csv([
    ['trial', 'strategy', 'protocol', 'seed', 'start_offset_s', 'user', ...keys],
    ...sorted.flatMap((t) =>
      [t.metrics.all, ...t.metrics.users].map((m, i) => [
        t.trial,
        t.strategy,
        config.traffic.protocol,
        t.seed,
        t.start_offset_s,
        i ? config.users[i - 1].name : 'All users',
        ...keys.map((k) => m[k]),
      ]),
    ),
  ])
}
