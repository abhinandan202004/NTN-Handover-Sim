import type { Config, Constellation, Gateway, Handover, Radio, Strategy, Traffic, User } from '../api'

interface Props {
  config: Config
  busy: boolean
  error: string | null
  onChange: (config: Config) => void
  /** all: run once with every strategy. */
  onRun: (all: boolean) => void
}

type FieldSpec<T> = [key: keyof T, label: string, min: number, max: number]

const CONSTELLATION: FieldSpec<Constellation>[] = [
  ['satellites', 'Satellites', 1, 50],
  ['planes', 'Orbital planes', 1, 50],
  ['phasing', 'Phasing', 0, 49],
  ['altitude_km', 'Altitude (km)', 300, 2000],
  ['inclination_deg', 'Inclination (°)', 0, 180],
]
const HYSTERESIS: FieldSpec<Handover> = ['hysteresis_db', 'Hysteresis (dB)', 0, 20]
/** Each strategy, with the settings only it uses. */
export const STRATEGIES: Record<Strategy, { label: string; hint: string; specs: FieldSpec<Handover>[] }> = {
  a3: {
    label: 'Signal strength (A3)',
    hint: 'Switch when another satellite is stronger by the hysteresis.',
    specs: [HYSTERESIS],
  },
  elevation: {
    label: 'Highest elevation',
    hint: 'Switch to a satellite higher in the sky, which is also the nearest one.',
    specs: [['elevation_margin_deg', 'Elevation margin (°)', 0, 45]],
  },
  longest_visibility: {
    label: 'Longest visibility',
    hint: 'Stay until the satellite is about to leave, then pick the one that stays in view longest.',
    specs: [['visibility_lead_s', 'Switch before exit (s)', 0, 300]],
  },
  conditional: {
    label: 'Conditional handover',
    hint: 'Prepare nearby satellites early, so the user can switch without waiting for a command.',
    specs: [HYSTERESIS, ['prepare_margin_db', 'Prepare within (dB)', 0, 30]],
  },
}
const HANDOVER: FieldSpec<Handover>[] = [
  ['time_to_trigger_ms', 'Time to trigger (ms)', 0, 10000],
  ['prepare_ms', 'Preparation (ms)', 0, 5000],
  ['execute_ms', 'Execution (ms)', 0, 5000],
  ['recovery_ms', 'Recovery (ms)', 0, 30000],
  ['ping_pong_window_s', 'Ping-pong window (s)', 0, 600],
]
const RADIO: FieldSpec<Radio>[] = [
  ['frequency_ghz', 'Frequency (GHz)', 0.5, 30],
  ['eirp_dbw_mhz', 'EIRP (dBW/MHz)', -20, 80],
  ['g_over_t_db', 'User G/T (dB/K)', -50, 40],
  ['extra_loss_db', 'Extra loss (dB)', 0, 60],
  ['shadowing_db', 'Shadowing (dB)', 0, 15],
  ['shadowing_time_s', 'Shadowing time (s)', 0.1, 600],
  ['min_snr_db', 'Minimum SNR (dB)', -20, 30],
  ['loss_at_min_snr_pct', 'Loss at min. SNR (%)', 0, 100],
  ['bandwidth_mhz', 'Bandwidth (MHz)', 0.1, 400],
]
const TRAFFIC: FieldSpec<Traffic>[] = [
  ['rate_mbps', 'Rate per user (Mbps)', 0.01, 100],
  ['packet_bytes', 'Packet size (bytes)', 100, 9000],
  ['buffer_packets', 'Buffer (packets)', 1, 10000],
  ['core_delay_ms', 'Core delay (ms)', 0, 500],
]
const RUN: FieldSpec<Config>[] = [
  ['seed', 'Random seed', 0, 2 ** 31 - 1],
  ['duration_s', 'Duration (s)', 10, 3600],
  ['min_elevation_deg', 'Min. elevation (°)', 0, 80],
]
const POSITION: FieldSpec<Gateway>[] = [
  ['lat', 'Latitude', -90, 90],
  ['lon', 'Longitude', -180, 180],
]
const MOVEMENT: FieldSpec<User>[] = [
  ...POSITION,
  ['speed_kmh', 'Speed (km/h)', 0, 1200],
  ['heading_deg', 'Heading (°)', 0, 360],
]
const MAX_NODES = 10

function Fields<T extends object>(props: { value: T; specs: FieldSpec<T>[]; onChange: (value: T) => void }) {
  return (
    <div className="fields">
      {props.specs.map(([key, label, min, max]) => (
        <label key={String(key)}>
          {label}
          <input
            type="number"
            required
            min={min}
            max={max}
            step="any"
            // NaN stands for an empty box; `required` blocks submitting it.
            value={Number.isNaN(props.value[key]) ? '' : (props.value[key] as number)}
            onChange={(e) => props.onChange({ ...props.value, [key]: e.target.valueAsNumber })}
          />
        </label>
      ))}
    </div>
  )
}

function NodeList<T extends Gateway>(props: {
  title: string
  kind: string
  nodes: T[]
  specs: FieldSpec<T>[]
  onChange: (nodes: T[]) => void
}) {
  const { title, kind, nodes, specs, onChange } = props
  const replace = (i: number, node: T) => onChange(nodes.map((old, j) => (j === i ? node : old)))
  return (
    <fieldset>
      <legend>{title}</legend>
      {nodes.map((node, i) => (
        <details key={i}>
          <summary>{node.name || `Unnamed ${kind}`}</summary>
          <label>
            Name
            <input
              required
              maxLength={40}
              value={node.name}
              onChange={(e) => replace(i, { ...node, name: e.target.value })}
            />
          </label>
          <Fields value={node} specs={specs} onChange={(value) => replace(i, value)} />
          <button type="button" disabled={nodes.length === 1} onClick={() => onChange(nodes.filter((_, j) => j !== i))}>
            Remove {kind}
          </button>
        </details>
      ))}
      <button
        type="button"
        disabled={nodes.length >= MAX_NODES}
        onClick={() => {
          const last = nodes[nodes.length - 1]
          // A little to the side, so the new one is not hidden behind the last.
          const lon = last.lon > 175 ? last.lon - 5 : last.lon + 5
          onChange([...nodes, { ...last, lon, name: `New ${kind} ${nodes.length + 1}` }])
        }}
      >
        Add {kind}
      </button>
    </fieldset>
  )
}

/** Longer text makes the text box slow, so only its size is shown. */
const MAX_EDITABLE = 20_000

function TleInput(props: { config: Config; text: string; onChange: (config: Config) => void }) {
  const { config, text, onChange } = props
  // Another file can be from another date, so go back to its own newest data.
  const setText = (tle: string) => onChange({ ...config, tle, start_utc: null })
  return (
    <div className="tle">
      <p className="hint">Paste orbit data or choose a file. If it has over 50 satellites, the best ones for your users are used.</p>
      <label>
        TLE file
        <input
          type="file"
          accept=".txt,.tle,text/plain"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            if (file) setText(await file.text())
          }}
        />
      </label>
      {text.length > MAX_EDITABLE ? (
        <p>
          {text.match(/^1 /gm)?.length.toLocaleString() ?? 0} satellites loaded.{' '}
          <button type="button" onClick={() => setText('')}>
            Clear
          </button>
        </p>
      ) : (
        <label>
          TLE text
          <textarea required rows={5} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
      )}
      <label>
        Start time (UTC), or empty for the newest data
        <input
          type="datetime-local"
          step={1}
          value={config.start_utc ?? ''}
          onChange={(e) => onChange({ ...config, start_utc: e.target.value || null })}
        />
      </label>
    </div>
  )
}

export default function ConfigPanel({ config, busy, error, onChange, onRun }: Props) {
  const strategy = STRATEGIES[config.handover.strategy]
  const setHandover = (handover: Handover) => onChange({ ...config, handover })
  return (
    <form
      className="panel config"
      onSubmit={(e) => {
        e.preventDefault()
        const { submitter } = e.nativeEvent as SubmitEvent
        onRun((submitter as HTMLButtonElement | null)?.value === 'all')
      }}
      // A closed <details> hides its invalid field, so the browser could not point to it.
      onInvalidCapture={(e) => (e.target as HTMLElement).closest('details')?.setAttribute('open', '')}
    >
      <h1>NTN Handover Simulator</h1>
      <fieldset>
        <legend>Satellites</legend>
        <label>
          Source
          <select
            value={config.tle === null ? 'pattern' : 'tle'}
            onChange={(e) => onChange({ ...config, tle: e.target.value === 'tle' ? '' : null, start_utc: null })}
          >
            <option value="pattern">Regular constellation</option>
            <option value="tle">Real satellites (TLE)</option>
          </select>
        </label>
        {config.tle === null ? (
          <>
            <p className="hint">Evenly spaced circular orbits.</p>
            <Fields
              value={config.constellation}
              specs={CONSTELLATION}
              onChange={(constellation) => onChange({ ...config, constellation })}
            />
          </>
        ) : (
          <TleInput config={config} text={config.tle} onChange={onChange} />
        )}
      </fieldset>
      <fieldset>
        <legend>Run</legend>
        <Fields value={config} specs={RUN} onChange={onChange} />
      </fieldset>
      <fieldset>
        <legend>Handover</legend>
        <label>
          Strategy
          <select
            value={config.handover.strategy}
            onChange={(e) => setHandover({ ...config.handover, strategy: e.target.value as Strategy })}
          >
            {Object.entries(STRATEGIES).map(([key, { label }]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <p className="hint">{strategy.hint}</p>
        <Fields value={config.handover} specs={[...strategy.specs, ...HANDOVER]} onChange={setHandover} />
      </fieldset>
      <fieldset>
        <legend>Traffic</legend>
        <label>
          Protocol
          <select
            value={config.traffic.protocol}
            onChange={(e) =>
              onChange({ ...config, traffic: { ...config.traffic, protocol: e.target.value as Traffic['protocol'] } })
            }
          >
            <option value="udp">UDP</option>
            <option value="tcp">TCP</option>
          </select>
        </label>
        <p className="hint">
          {config.traffic.protocol === 'udp'
            ? 'Send at a constant rate and never resend.'
            : 'Resend lost packets and slow down when the network is congested.'}
        </p>
        <Fields value={config.traffic} specs={TRAFFIC} onChange={(traffic) => onChange({ ...config, traffic })} />
      </fieldset>
      <fieldset>
        <legend>Radio link</legend>
        <Fields value={config.radio} specs={RADIO} onChange={(radio) => onChange({ ...config, radio })} />
      </fieldset>
      <NodeList
        title="Users"
        kind="user"
        nodes={config.users}
        specs={MOVEMENT}
        onChange={(users) => onChange({ ...config, users })}
      />
      <NodeList
        title="Gateways"
        kind="gateway"
        nodes={config.gateways}
        specs={POSITION}
        onChange={(gateways) => onChange({ ...config, gateways })}
      />
      <div className="run">
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>
          {busy ? 'Running…' : 'Run simulation'}
        </button>
        <button value="all" disabled={busy}>
          Compare all strategies
        </button>
      </div>
    </form>
  )
}
