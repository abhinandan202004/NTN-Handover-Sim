import { OrbitControls } from '@react-three/drei'
import { Canvas } from '@react-three/fiber'
import { useEffect, useRef, useState } from 'react'
import { type Config, type Result, simulate, type Strategy } from './api'
import Analysis from './panels/Analysis'
import ConfigPanel, { STRATEGIES } from './panels/ConfigPanel'
import EventLog from './panels/EventLog'
import MetricsPanel from './panels/MetricsPanel'
import Timeline from './panels/Timeline'
import Earth from './scene/Earth'
import { addRun, type Run } from './runs'
import type { Clock } from './scene/geometry'
import Network from './scene/Network'
import { findScenario, SCENARIOS } from './scenarios'
import { runTrials, type Study } from './trials'

const MAX_LISTED = 3

export default function App() {
  const [config, setConfig] = useState<Config | null>(null)
  /** The backend's own settings, from the first run. */
  const [defaults, setDefaults] = useState<Config | null>(null)
  const [runs, setRuns] = useState<Run[]>([])
  const [currentId, setCurrentId] = useState(0)
  const [tab, setTab] = useState<'3d' | 'analysis'>('3d')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [study, setStudy] = useState<Study | null>(null)
  const stopStudy = useRef<AbortController>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [showCoverage, setShowCoverage] = useState(true)
  const [showPackets, setShowPackets] = useState(true)
  const [time, setTime] = useState(0)
  const clock = useRef<Clock>({ time: 0, playing: true, speed: 30 }).current

  const nextId = useRef(1)
  const result = runs.find((r) => r.id === currentId)?.result

  const open = (id: number, next: Config) => {
    Object.assign(clock, { time: 0, playing: true })
    setTime(0)
    setSelected(null)
    setCurrentId(id)
    setConfig(next)
  }

  const run = async (input: Partial<Config>) => {
    setBusy(true)
    setError(null)
    try {
      const next = await simulate(input)
      setDefaults((old) => old ?? next.config)
      const id = nextId.current++
      setRuns((old) => addRun(old, id, next))
      // Keep the full TLE text, so other settings can pick other satellites from it.
      open(id, { ...next.config, tle: input.tle ?? null })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const runAll = async (input: Config) => {
    setBusy(true)
    setError(null)
    try {
      const done: { id: number; next: Result }[] = []
      for (const strategy of Object.keys(STRATEGIES) as Strategy[]) {
        const next = await simulate({ ...input, handover: { ...input.handover, strategy } })
        done.push({ id: nextId.current++, next })
      }
      setRuns((old) =>
        done.reduce(
          (all, { id, next }) => addRun(all, id, next),
          old.map((r) => ({ ...r, shown: false })),
        ),
      )
      const own = done.find(({ next }) => next.config.handover.strategy === input.handover.strategy)!
      open(own.id, { ...own.next.config, tle: input.tle })
      setTab('analysis')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const runMany = async (input: Config, defaults: Config, trials: number) => {
    const stop = new AbortController()
    stopStudy.current = stop
    // Every strategy runs, so the chosen one does not make the settings custom.
    const handover = { ...input.handover, strategy: defaults.handover.strategy }
    const scenario = SCENARIOS[findScenario(defaults, { ...input, handover })]?.label ?? 'Custom settings'
    setError(null)
    setStudy({ config: input, scenario, trials, done: [], running: true, error: null })
    setTab('analysis')
    try {
      await runTrials(input, trials, stop.signal, (trial) =>
        setStudy((old) => old && { ...old, done: [...old.done, trial] }),
      )
    } catch (e) {
      if (!stop.signal.aborted) setStudy((old) => old && { ...old, error: (e as Error).message })
      stop.abort()
    } finally {
      setStudy((old) => old && { ...old, running: false })
    }
  }
  useEffect(() => void run({}), [])

  if (!result || !config || !defaults)
    return (
      <main className="start">
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button onClick={() => run({})}>Try again</button>
          </>
        ) : (
          <p>Running the default simulation…</p>
        )}
      </main>
    )

  const step = Math.min(Math.floor(time / result.config.sample_s), result.times.length - 1)
  const names = result.satellite_names
  const list = (sats: number[]) => {
    const more = sats.length - MAX_LISTED
    return sats.slice(0, MAX_LISTED).map((s) => names[s]).join(', ') + (more > 0 ? ` and ${more} more` : '')
  }
  const events = selected === null ? result.events : result.events.filter((e) => e.user === selected)
  // Jump to the first sample after an event, so the view already shows its outcome.
  const seek = (to: number) => {
    const next = result.times.find((t) => t >= to) ?? result.times[result.times.length - 1]
    clock.time = next
    setTime(next)
  }
  return (
    <main className="app">
      <ConfigPanel
        config={config}
        defaults={defaults}
        busy={busy || !!study?.running}
        error={error}
        onChange={setConfig}
        onRun={(mode, trials) => {
          if (mode === 'many') runMany(config, defaults, trials)
          else if (mode === 'all') runAll(config)
          else run(config)
        }}
      />
      <nav className="tabs">
        <button aria-pressed={tab === '3d'} onClick={() => setTab('3d')}>
          3D view
        </button>
        <button aria-pressed={tab === 'analysis'} onClick={() => setTab('analysis')}>
          Analysis
        </button>
      </nav>
      {tab === 'analysis' && (
        <Analysis
          study={study}
          onCancelStudy={() => stopStudy.current?.abort()}
          runs={runs}
          currentId={currentId}
          onChange={(id, change) => setRuns(runs.map((r) => (r.id === id ? { ...r, ...change } : r)))}
          onRemove={(id) => setRuns(runs.filter((r) => r.id !== id))}
          onOpen={(id) => {
            open(id, runs.find((r) => r.id === id)!.result.config)
            setTab('3d')
          }}
        />
      )}
      {/* Kept mounted so the camera and playback position survive a look at the analysis. */}
      <section className="view" aria-label="3D view" hidden={tab !== '3d'}>
        {/* Start above Europe, where the default scenario is. */}
        <Canvas camera={{ position: [11, 12.5, -1], fov: 45 }} frameloop={tab === '3d' ? 'always' : 'never'}>
          <color attach="background" args={['#070d14']} />
          <ambientLight intensity={2.2} />
          <directionalLight position={[10, 12, 6]} intensity={1.6} />
          <Earth />
          <Network
            // A new run can change every buffer size, so start the scene afresh.
            key={currentId}
            result={result}
            clock={clock}
            selected={selected}
            showCoverage={showCoverage}
            showPackets={showPackets}
            onTick={setTime}
          />
          <OrbitControls enablePan={false} minDistance={8} maxDistance={40} />
        </Canvas>
        <Timeline
          clock={clock}
          time={time}
          end={result.times[result.times.length - 1]}
          events={events}
          onChange={() => setTime(clock.time)}
        />
      </section>
      <aside className="panel status" hidden={tab !== '3d'}>
        {result.config.tle && (
          <p className="hint note">
            Real satellites from {result.config.start_utc!.replace('T', ' ')} UTC. {result.note}
          </p>
        )}
        <h2>Serving satellite</h2>
        <ul>
          {result.config.users.map((user, u) => {
            const serving = result.serving[step][u]
            const others = result.candidates[step][u].filter((s) => s !== serving)
            return (
              <li key={u}>
                <button aria-pressed={selected === u} onClick={() => setSelected(selected === u ? null : u)}>
                  <span>{user.name}</span>
                  <span>{serving === null ? 'Disconnected' : `${names[serving]}, ${result.snr[step][u]!.toFixed(1)} dB`}</span>
                  <small>{others.length ? `Also in view: ${list(others)}` : 'No other satellite in view'}</small>
                </button>
              </li>
            )
          })}
        </ul>
        <p className="hint">Select a user to show only their links, results and events.</p>
        <label className="check">
          <input type="checkbox" checked={showCoverage} onChange={(e) => setShowCoverage(e.target.checked)} />
          Show coverage areas{result.config.radio.beams && ' and beams'}
        </label>
        <label className="check">
          <input type="checkbox" checked={showPackets} onChange={(e) => setShowPackets(e.target.checked)} />
          Show packets
        </label>
        <ul className="legend">
          <li className="serving">Serving link, weak to strong signal</li>
          <li className="usable">Other satellite in view</li>
          {result.config.radio.beams && <li className="beam">Serving beam on the ground</li>}
          <li className="gateway">Gateway and feeder link</li>
          <li className="packet">Packet, sampled and slowed down; red if lost</li>
          <li className="handover">Handover</li>
          <li className="link_lost">Failed handover or lost link</li>
        </ul>
        <MetricsPanel
          title={selected === null ? 'Results, all users' : `Results, ${result.config.users[selected].name}`}
          metrics={selected === null ? result.metrics.all : result.metrics.users[selected]}
        />
        <EventLog result={result} events={events} time={time} onSeek={seek} />
      </aside>
    </main>
  )
}
