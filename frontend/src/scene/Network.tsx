import { Line } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef } from 'react'
import {
  BufferAttribute,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  type Group,
  type InstancedMesh,
  type LineSegments,
  Matrix4,
  type Points,
  type Mesh,
  type MeshBasicMaterial,
  Uint16BufferAttribute,
  Vector3,
} from 'three'
import { PACKET_LOST_BUFFER, PACKET_LOST_RADIO, type Result } from '../api'
import {
  BEAM_POINTS,
  beamOutline,
  type Clock,
  coverageAngle,
  EARTH_RADIUS_KM,
  EARTH_ROTATION,
  interpolate,
  orbitRing,
  SCALE,
  toScene,
} from './geometry'
import Labels from './Labels'

const COLORS = {
  idle: '#6f8291',
  usable: '#4d7f9c',
  serving: '#5fd0c5',
  weak: '#f0604d',
  gateway: '#b9a3f0',
  user: '#ffffff',
  packet: '#ffe08a',
  beam: '#8ff5e9',
}
const idle = new Color(COLORS.idle)
const usable = new Color(COLORS.usable)
const feeder = new Color(COLORS.gateway)
const strong = new Color(COLORS.serving)
const weak = new Color(COLORS.weak)
const white = new Color(COLORS.user)
const packetColor = new Color(COLORS.packet)
/** SNR above the minimum at which a link is drawn as fully strong. */
const STRONG_MARGIN_DB = 20
const PULSE_SECONDS = 1.2 // real time, at any playback speed
/** Real time a packet takes on screen. Its true trip, about 30 ms, would be invisible. */
const PACKET_SECONDS = 1.2
const UP = new Vector3(0, 1, 0)

interface Props {
  result: Result
  clock: Clock
  /** Show links for this user only; null shows every user. */
  selected: number | null
  showCoverage: boolean
  showPackets: boolean
  onTick: (time: number) => void
}

export default function Network({ result, clock, selected, showCoverage, showPackets, onTick }: Props) {
  const { config, satellites, users, gateways, candidates, gateway_links, serving, snr, beams, events, packets, times } = result
  const count = result.satellite_names.length
  const satRef = useRef<InstancedMesh>(null!)
  const capRefs = useRef<(Mesh | null)[]>([])
  const beamRef = useRef<Mesh>(null!)
  const linkRef = useRef<LineSegments>(null!)
  const orbitRef = useRef<Group>(null!)
  const packetRef = useRef<Points>(null!)
  const userRefs = useRef<(Group | null)[]>([])
  const dotRefs = useRef<(Mesh | null)[]>([])
  const pulseRefs = useRef<(Mesh | null)[]>([])
  const lastTick = useRef(0)

  // First connections are not worth a marker.
  const pulses = useMemo(
    () => users[0].map((_, u) => events.filter((e) => e.user === u && e.type !== 'connected')),
    [users, events],
  )

  const orbits = useMemo(
    () => {
      // A regular constellation shares orbits within a plane; real satellites each have their own.
      const perOrbit = config.tle ? 1 : count / config.constellation.planes
      return Array.from({ length: count / perOrbit }, (_, i) => orbitRing(result, i * perOrbit))
    },
    [result, config, count],
  )
  // Users first, so gateways are the ones that move out of the way.
  const names = useMemo(() => [...config.users, ...config.gateways].map((n) => n.name), [config])
  const gatewayPoints = useMemo(() => gateways.map((g) => toScene(g)), [gateways])
  const buffers = useMemo(() => {
    const links = (users[0].length + gateways.length) * count * 2
    const make = (size: number) => new BufferAttribute(new Float32Array(size * 3), 3).setUsage(DynamicDrawUsage)
    return {
      position: make(links),
      color: make(links),
      beamPosition: make(users[0].length * BEAM_POINTS),
      // Each beam is a fan of triangles around its first point.
      beamIndex: new Uint16BufferAttribute(users[0].flatMap((_, u) =>
        Array.from({ length: BEAM_POINTS - 2 }, (_, i) => [0, i + 1, i + 2].map((p) => u * BEAM_POINTS + p)).flat(),
      ), 1),
      packetPosition: make(packets.length),
      packetColor: make(packets.length),
    }
  }, [users, gateways, count, packets])
  const coverage = useMemo(
    () =>
      satellites[0].map((position) =>
        coverageAngle(Math.hypot(...position) - EARTH_RADIUS_KM, config.min_elevation_deg),
      ),
    [satellites, config],
  )
  const scratch = useMemo(
    () => ({
      sats: Array.from({ length: count }, () => new Vector3()),
      user: new Vector3(),
      dir: new Vector3(),
      origin: new Vector3(),
      color: new Color(),
      matrix: new Matrix4(),
    }),
    [count],
  )

  // Three.js culls on bounds computed once, but everything here moves.
  useLayoutEffect(() => {
    satRef.current.frustumCulled = false
    linkRef.current.frustumCulled = false
    beamRef.current.frustumCulled = false
    packetRef.current.frustumCulled = false
  }, [])

  useFrame((_, delta) => {
    const end = times[times.length - 1]
    if (clock.playing) {
      // Cap the step so returning to a background tab does not skip ahead.
      clock.time = Math.min(end, clock.time + Math.min(delta, 0.1) * clock.speed)
      if (clock.time === end) clock.playing = false
    }
    const now = performance.now()
    if (now - lastTick.current > 100) {
      lastTick.current = now
      onTick(clock.time)
    }

    const sample = clock.time / config.sample_s
    const step = Math.min(Math.floor(sample), times.length - 1)
    const at = Math.min(sample, times.length - 1)
    const { sats, user, dir, origin, color, matrix } = scratch
    const shown = (u: number) => selected === null || selected === u
    const inView = new Set(candidates[step].filter((_, u) => shown(u)).flat())
    const active = new Set(serving[step].filter((_, u) => shown(u)))

    sats.forEach((position, s) => {
      interpolate(satellites, at, s, position)
      matrix.makeTranslation(position)
      satRef.current.setMatrixAt(s, matrix)
      satRef.current.setColorAt(s, active.has(s) ? strong : inView.has(s) ? usable : idle)
      // Only satellites in use get a footprint, or the globe disappears under them.
      const cap = capRefs.current[s]!
      cap.visible = showCoverage && active.has(s)
      cap.quaternion.setFromUnitVectors(UP, dir.copy(position).normalize())
    })
    satRef.current.instanceMatrix.needsUpdate = true
    satRef.current.instanceColor!.needsUpdate = true

    let vertex = 0
    const link = (from: Vector3, to: Vector3, color: Color) => {
      for (const p of [from, to]) {
        buffers.position.setXYZ(vertex, p.x, p.y, p.z)
        buffers.color.setXYZ(vertex++, color.r, color.g, color.b)
      }
    }
    candidates[step].forEach((list, u) => {
      interpolate(users, at, u, user)
      userRefs.current[u]?.position.copy(user)
      const dot = dotRefs.current[u]!.material as MeshBasicMaterial
      dot.color.copy(serving[step][u] === null ? weak : white)

      const last = pulses[u].findLast((e) => e.time <= clock.time)
      const age = last ? (clock.time - last.time) / (PULSE_SECONDS * clock.speed) : 1
      const pulse = pulseRefs.current[u]!
      pulse.visible = shown(u) && age < 1
      if (last && pulse.visible) {
        const material = pulse.material as MeshBasicMaterial
        pulse.scale.setScalar(1 + 5 * age)
        material.opacity = 0.7 * (1 - age)
        material.color.copy(last.type === 'handover' || last.type === 'reconnected' ? strong : weak)
      }

      if (!shown(u)) return
      for (const s of list) {
        if (s === serving[step][u]) {
          const strength = (snr[step][u]! - config.radio.min_snr_db) / STRONG_MARGIN_DB
          link(user, sats[s], color.lerpColors(weak, strong, Math.min(1, Math.max(0, strength))))
          // Real constellations have dozens in view, so show those links for one user at a time.
        } else if (selected !== null || !config.tle) link(user, sats[s], usable)
      }
    })
    gateway_links[step].forEach((list, g) => {
      for (const s of list) if (active.has(s)) link(gatewayPoints[g], sats[s], feeder)
    })
    linkRef.current.geometry.setDrawRange(0, vertex)
    buffers.position.needsUpdate = true
    buffers.color.needsUpdate = true

    beamRef.current.visible = showCoverage && config.radio.beams
    if (beamRef.current.visible) {
      const radius = Math.sin((config.radio.beam_width_deg / 2) * (Math.PI / 180))
      const from = Math.min(step, times.length - 2)
      beams[step].forEach((centre, u) => {
        const s = serving[step][u]
        const first = u * BEAM_POINTS
        if (centre && s !== null && shown(u)) {
          interpolate(satellites, from, s, origin)
          interpolate(satellites, from + 1, s, dir).sub(origin)
          beamOutline(sats[s], dir, centre, radius, buffers.beamPosition, first)
        } else for (let i = 0; i < BEAM_POINTS; i++) buffers.beamPosition.setXYZ(first + i, 0, 0, 0)
      })
      buffers.beamPosition.needsUpdate = true
    }

    if (showPackets) {
      const trip = PACKET_SECONDS * clock.speed
      // Packets are in time order, so find the first one still on its way.
      let low = 0
      let high = packets.length
      while (low < high) {
        const middle = (low + high) >> 1
        if (packets[middle][0] <= clock.time - trip) low = middle + 1
        else high = middle
      }
      let drawn = 0
      for (let i = low; i < packets.length && packets[i][0] <= clock.time; i++) {
        const [sent, u, gateway, satellite, outcome] = packets[i]
        if (!shown(u)) continue
        const progress = (clock.time - sent) / trip
        const downlink = progress > 0.5
        if (outcome === PACKET_LOST_BUFFER && downlink) continue
        if (outcome === PACKET_LOST_RADIO && progress > 0.8) continue
        if (outcome === PACKET_LOST_BUFFER) dir.copy(gatewayPoints[gateway])
        else if (downlink) dir.lerpVectors(sats[satellite], userRefs.current[u]!.position, 2 * progress - 1)
        else dir.lerpVectors(gatewayPoints[gateway], sats[satellite], 2 * progress)
        const lost = outcome === PACKET_LOST_BUFFER || (outcome === PACKET_LOST_RADIO && downlink)
        const { r, g, b } = lost ? weak : packetColor
        buffers.packetPosition.setXYZ(drawn, dir.x, dir.y, dir.z)
        buffers.packetColor.setXYZ(drawn++, r, g, b)
      }
      packetRef.current.geometry.setDrawRange(0, drawn)
      buffers.packetPosition.needsUpdate = true
      buffers.packetColor.needsUpdate = true
    }

    orbitRef.current.rotation.y = -EARTH_ROTATION * clock.time
  })

  return (
    <>
      <group ref={orbitRef}>
        {orbits.map((points, p) => (
          <Line key={p} points={points} color="#54708a" lineWidth={1} transparent opacity={config.tle ? 0.12 : 0.35} />
        ))}
      </group>

      <instancedMesh ref={satRef} args={[undefined, undefined, count]}>
        <octahedronGeometry args={[0.1]} />
        <meshBasicMaterial />
      </instancedMesh>

      {coverage.map((angle, s) => (
        <mesh key={s} ref={(mesh) => void (capRefs.current[s] = mesh)} visible={false}>
          <sphereGeometry args={[EARTH_RADIUS_KM * SCALE * 1.004, 48, 12, 0, Math.PI * 2, 0, angle]} />
          <meshBasicMaterial color={COLORS.serving} transparent opacity={0.1} depthWrite={false} />
        </mesh>
      ))}

      <mesh ref={beamRef}>
        <bufferGeometry index={buffers.beamIndex}>
          <primitive object={buffers.beamPosition} attach="attributes-position" />
        </bufferGeometry>
        <meshBasicMaterial color={COLORS.beam} transparent opacity={0.5} depthWrite={false} side={DoubleSide} />
      </mesh>

      <lineSegments ref={linkRef}>
        <bufferGeometry>
          <primitive object={buffers.position} attach="attributes-position" />
          <primitive object={buffers.color} attach="attributes-color" />
        </bufferGeometry>
        <lineBasicMaterial vertexColors transparent opacity={0.9} />
      </lineSegments>

      <points ref={packetRef} visible={showPackets}>
        <bufferGeometry>
          <primitive object={buffers.packetPosition} attach="attributes-position" />
          <primitive object={buffers.packetColor} attach="attributes-color" />
        </bufferGeometry>
        <pointsMaterial vertexColors size={4} sizeAttenuation={false} />
      </points>

      {config.gateways.map((_, i) => (
        <group key={i} position={gatewayPoints[i]}>
          <mesh>
            <boxGeometry args={[0.1, 0.1, 0.1]} />
            <meshBasicMaterial color={COLORS.gateway} />
          </mesh>
        </group>
      ))}
      {config.users.map((_, i) => (
        <group key={i} ref={(node) => void (userRefs.current[i] = node)}>
          <mesh ref={(mesh) => void (dotRefs.current[i] = mesh)}>
            <sphereGeometry args={[0.055, 16, 12]} />
            <meshBasicMaterial />
          </mesh>
          <mesh ref={(mesh) => void (pulseRefs.current[i] = mesh)} visible={false}>
            <sphereGeometry args={[0.055, 24, 16]} />
            <meshBasicMaterial transparent depthWrite={false} />
          </mesh>
        </group>
      ))}
      <Labels
        names={names}
        pointOf={(i) => (i < users[0].length ? userRefs.current[i]!.position : gatewayPoints[i - users[0].length])}
      />
    </>
  )
}
