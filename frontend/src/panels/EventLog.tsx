import type { NetworkEvent, Result } from '../api'
import { clockText } from './Timeline'

export function describe(e: NetworkEvent, names: string[]) {
  const sat = (s: number | null) => names[s!]
  switch (e.type) {
    case 'connected':
      return `Connected to ${sat(e.target)}`
    case 'reconnected':
      return `Reconnected to ${sat(e.target)}`
    case 'link_lost':
      return `Lost link to ${sat(e.source)}`
    case 'handover':
      return `${sat(e.source)} → ${sat(e.target)}, ${Math.round(e.latency_ms!)} ms`
    case 'handover_failed':
      return `${sat(e.source)} → ${sat(e.target)} failed: ${e.reason}`
  }
}

interface Props {
  result: Result
  events: NetworkEvent[]
  time: number
  onSeek: (time: number) => void
}

export default function EventLog({ result, events, time, onSeek }: Props) {
  return (
    <section className="log">
      <h2>Events ({events.length})</h2>
      <ol>
        {events.map((e, i) => (
          <li key={i} className={`${e.type} ${e.time > time ? 'upcoming' : ''}`}>
            <button onClick={() => onSeek(e.time)}>
              <time>{clockText(e.time)}</time>
              <span>
                <b>{result.config.users[e.user].name}</b> {describe(e, result.satellite_names)}
                {e.ping_pong && <em> ping-pong</em>}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  )
}
