import type { NetworkEvent } from '../api'
import type { Clock } from '../scene/geometry'

const SPEEDS = [1, 10, 30, 60, 120]
export const clockText = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

interface Props {
  clock: Clock
  time: number
  end: number
  events: NetworkEvent[]
  /** Re-render after the shared clock is changed here. */
  onChange: () => void
}

export default function Timeline({ clock, time, end, events, onChange }: Props) {
  const set = (change: Partial<Clock>) => {
    Object.assign(clock, change)
    onChange()
  }
  return (
    <div className="panel timeline">
      <button
        type="button"
        onClick={() => set(clock.playing ? { playing: false } : { playing: true, time: time >= end ? 0 : clock.time })}
      >
        {clock.playing ? 'Pause' : 'Play'}
      </button>
      <div className="track">
        <div className="marks" aria-hidden>
          {events.map((e, i) => (
            <i key={i} className={e.type} style={{ left: `${(100 * e.time) / end}%` }} />
          ))}
        </div>
        <input
          type="range"
          aria-label="Simulation time"
          aria-valuetext={clockText(time)}
          min={0}
          max={end}
          step={1}
          value={time}
          onChange={(e) => set({ time: e.target.valueAsNumber })}
        />
      </div>
      <output>
        {clockText(time)} / {clockText(end)}
      </output>
      <label>
        Speed
        <select value={clock.speed} onChange={(e) => set({ speed: Number(e.target.value) })}>
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
