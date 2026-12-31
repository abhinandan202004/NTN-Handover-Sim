import type { Strategy } from '../api'
import { download } from '../runs'
import { difference, type Estimate, estimate, excludesZero } from '../stats'
import { completeTrials, type Study, trialsCsv } from '../trials'
import { STRATEGIES } from './ConfigPanel'
import { METRICS } from './MetricsPanel'

const REFERENCE: Strategy = 'a3'

function show({ mean, range }: Estimate, digits: number, signed = false) {
  const options = { minimumFractionDigits: digits, maximumFractionDigits: digits }
  const middle = mean.toLocaleString(undefined, { ...options, signDisplay: signed ? 'exceptZero' : 'auto' })
  return range === null ? middle : `${middle} ± ${range.toLocaleString(undefined, options)}`
}

export default function StudyResults({ study, onCancel }: { study: Study; onCancel: () => void }) {
  const { config, scenario, trials, done, running, error } = study
  const strategies = Object.keys(STRATEGIES) as Strategy[]
  const total = trials * strategies.length
  const complete = completeTrials(done)

  return (
    <section className="study" aria-label="Averages over many runs">
      <h2>Averages over many runs</h2>
      <p className="hint">
        {scenario}, {config.traffic.protocol.toUpperCase()}, {config.duration_s} s per run. Each run has its own random
        seed and a start time within one day, both the same for all strategies.
      </p>
      {error && <p role="alert">{error}</p>}
      {running && (
        <div className="toolbar">
          <progress aria-label="Finished runs" value={done.length} max={total} />
          {done.length} of {total} runs finished
          <button onClick={onCancel}>Cancel</button>
        </div>
      )}
      {!running && complete.length < 2 && <p>Stopped before there were enough runs to compare.</p>}
      {!running && complete.length >= 2 && (
        <>
          <div className="toolbar">
            {complete.length === trials
              ? `${trials} runs per strategy`
              : `Stopped early: ${complete.length} of ${trials} runs per strategy`}
            <button onClick={() => download('all-runs.csv', 'text/csv', trialsCsv(study))}>All runs CSV</button>
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Mean ± 95% range</th>
                  {strategies.map((s) => (
                    <th key={s} scope="col">
                      {STRATEGIES[s].label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {METRICS.map(({ key, label, unit, digits, hint }) => {
                  const values = (s: Strategy) => complete.map((t) => t[s].metrics.all[key])
                  const own = strategies.map((s) => estimate(values(s)))
                  // One precision per row. Averages of small counts need a decimal.
                  const places = own.some((e) => e && e.mean >= 1000) ? 0 : Math.max(1, digits)
                  return (
                    <tr key={key} title={hint}>
                      <th scope="row">{unit ? `${label} (${unit})` : label}</th>
                      {strategies.map((s, i) => {
                        const average = own[i]
                        if (!average) return <td key={s}>–</td>
                        const change = s === REFERENCE ? null : difference(values(s), values(REFERENCE))
                        // A difference that rounds to zero is too small to matter.
                        const clear = change && excludesZero(change) && Number(change.mean.toFixed(places)) !== 0
                        return (
                          <td key={s}>
                            {show(average, places)}
                            {average.n < complete.length && <small> ({average.n} runs)</small>}
                            {change && (
                              <small className={clear ? 'change clear' : 'change'}>
                                {show(change, places, true)}
                                {clear && ' *'}
                              </small>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="hint">
            The second line is the difference from {STRATEGIES[REFERENCE].label}, compared run by run. A * means its 95%
            range excludes zero. Even with no real difference, about 1 in 20 would get a * by chance.
          </p>
        </>
      )}
    </section>
  )
}
