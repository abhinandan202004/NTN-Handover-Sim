import { useState } from 'react'
import { differences, download, eventLog, fullJson, MAX_RUNS, metricsCsv, metricsOf, type Run, seriesCsv } from '../runs'
import type { Study } from '../trials'
import { metricRows } from './MetricsPanel'
import SeriesChart, { Swatch } from './SeriesChart'
import StudyResults from './StudyResults'

interface Props {
  study: Study | null
  onCancelStudy: () => void
  runs: Run[]
  currentId: number
  onChange: (id: number, change: Partial<Run>) => void
  onRemove: (id: number) => void
  /** Show a run in the 3D view and load its settings. */
  onOpen: (id: number) => void
}

export default function Analysis({ study, onCancelStudy, runs, currentId, onChange, onRemove, onOpen }: Props) {
  const [user, setUser] = useState<string | null>(null)
  const shown = runs.filter((r) => r.shown)
  const users = [...new Set(shown.flatMap((r) => r.result.config.users.map((u) => u.name)))]
  // The chosen user may only exist in a run that is now hidden.
  const filter = user !== null && users.includes(user) ? user : null
  const changed = differences(shown)
  const columns = shown.map((r) => metricsOf(r, filter))
  const columnRows = columns.map((m) => (m ? metricRows(m) : null))
  const labels = columnRows.find((rows) => rows)?.map(([label, , hint]) => [label, hint])

  return (
    <section className="analysis" aria-label="Analysis">
      {study && <StudyResults study={study} onCancel={onCancelStudy} />}
      <h2>Runs</h2>
      <p className="hint">
        Every simulation you run is added here. The last {MAX_RUNS} are kept until you close the page.
      </p>
      <ul className="runs">
        {runs.map((run) => (
          <li key={run.id}>
            <input
              type="checkbox"
              aria-label={`Compare ${run.name}`}
              checked={run.shown}
              onChange={(e) => onChange(run.id, { shown: e.target.checked })}
            />
            <Swatch slot={run.slot} />
            <input
              aria-label="Run name"
              maxLength={60}
              value={run.name}
              onChange={(e) => onChange(run.id, { name: e.target.value })}
            />
            <button onClick={() => onOpen(run.id)}>Open in 3D</button>
            <button disabled={run.id === currentId} title={run.id === currentId ? 'Open in the 3D view' : undefined} onClick={() => onRemove(run.id)}>
              Remove
            </button>
          </li>
        ))}
      </ul>

      {shown.length === 0 ? (
        <p>Select at least one run to see its results.</p>
      ) : (
        <>
          <div className="toolbar">
            <label>
              Results for
              <select value={filter ?? ''} onChange={(e) => setUser(e.target.value || null)}>
                <option value="">All users</option>
                {users.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            <span>Download selected runs:</span>
            <button onClick={() => download('metrics.csv', 'text/csv', metricsCsv(shown))}>Metrics CSV</button>
            <button onClick={() => download('time-series.csv', 'text/csv', seriesCsv(shown))}>Time series CSV</button>
            <button onClick={() => download('events.log', 'text/plain', eventLog(shown))}>Event log</button>
            <button onClick={() => download('results.json', 'application/json', fullJson(shown))}>Full JSON</button>
          </div>

          <div className="charts">
            <SeriesChart title="Throughput" unit="Mbps" metric="throughput_mbps" runs={shown} user={filter} />
            <SeriesChart title="Packet latency" unit="ms" metric="packet_latency_ms" runs={shown} user={filter} />
            <SeriesChart title="Packet loss" unit="%" metric="packet_loss_pct" runs={shown} user={filter} />
          </div>

          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Result</th>
                  {shown.map((r) => (
                    <th key={r.id} scope="col">
                      <Swatch slot={r.slot} /> {r.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {labels?.map(([label, hint], i) => (
                  <tr key={label} title={hint}>
                    <th scope="row">{label}</th>
                    {columnRows.map((rows, c) => (
                      <td key={shown[c].id}>{rows ? rows[i][1] : '–'}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
              {changed.length > 0 && (
                <tbody>
                  <tr>
                    <th scope="rowgroup" colSpan={shown.length + 1}>
                      Settings that differ
                    </th>
                  </tr>
                  {changed.map(([setting, values]) => (
                    <tr key={setting}>
                      <th scope="row">{setting}</th>
                      {values.map((value, c) => (
                        <td key={shown[c].id}>{value}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
        </>
      )}
    </section>
  )
}
