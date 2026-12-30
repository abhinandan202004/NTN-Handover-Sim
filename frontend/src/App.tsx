import { OrbitControls } from '@react-three/drei'
import { Canvas } from '@react-three/fiber'
import { useEffect, useRef, useState } from 'react'
import { type Config, type Result, simulate } from './api'
import ConfigPanel from './panels/ConfigPanel'
import EventLog from './panels/EventLog'
import MetricsPanel from './panels/MetricsPanel'
import Timeline from './panels/Timeline'
import Earth from './scene/Earth'
import type { Clock } from './scene/geometry'
import Network from './scene/Network'

export default function App() {
  const [config, setConfig] = useState<Config | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  const [showCoverage, setShowCoverage] = useState(true)
  const [showPackets, setShowPackets] = useState(true)
  const [time, setTime] = useState(0)
  const clock = useRef<Clock>({ time: 0, playing: true, speed: 30 }).current

  const run = async (input: Config | Record<string, never>) => {
    setBusy(true)
    setError(null)
    try {
      const next = await simulate(input)
      Object.assign(clock, { time: 0, playing: true })
      setTime(0)
      setSelected(null)
      setResult(next)
      setConfig(next.config)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void run({}), [])

  if (!result || !config)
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
  const events = selected === null ? result.events : result.events.filter((e) => e.user === selected)
  // Jump to the first sample after an event, so the view already shows its outcome.
  const seek = (to: number) => {
    const next = result.times.find((t) => t >= to) ?? result.times[result.times.length - 1]
    clock.time = next
    setTime(next)
  }
  return (
    <main className="app">
      <ConfigPanel config={config} busy={busy} error={error} onChange={setConfig} onRun={() => run(config)} />
      <section className="view" aria-label="3D view">
        {/* Start above Europe, where the default scenario is. */}
        <Canvas camera={{ position: [11, 12.5, -1], fov: 45 }}>
          <color attach="background" args={['#070d14']} />
          <ambientLight intensity={2.2} />
          <directionalLight position={[10, 12, 6]} intensity={1.6} />
          <Earth />
          <Network
            // A new run can change every buffer size, so start the scene afresh.
            key={JSON.stringify(result.config)}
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
      <aside className="panel status">
        <h2>Serving satellite</h2>
        <ul>
          {result.config.users.map((user, u) => {
            const serving = result.serving[step][u]
            const others = result.candidates[step][u].filter((s) => s !== serving)
            return (
              <li key={u}>
                <button aria-pressed={selected === u} onClick={() => setSelected(selected === u ? null : u)}>
                  <span>{user.name}</span>
                  <span>{serving === null ? 'Disconnected' : `S${serving + 1}, ${result.snr[step][u]!.toFixed(1)} dB`}</span>
                  <small>{others.length ? `Also in view: ${others.map((s) => `S${s + 1}`).join(', ')}` : 'No other satellite in view'}</small>
                </button>
              </li>
            )
          })}
        </ul>
        <p className="hint">Select a user to show only their links, results and events.</p>
        <label className="check">
          <input type="checkbox" checked={showCoverage} onChange={(e) => setShowCoverage(e.target.checked)} />
          Show coverage areas
        </label>
        <label className="check">
          <input type="checkbox" checked={showPackets} onChange={(e) => setShowPackets(e.target.checked)} />
          Show packets
        </label>
        <ul className="legend">
          <li className="serving">Serving link, weak to strong signal</li>
          <li className="usable">Other satellite in view</li>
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
