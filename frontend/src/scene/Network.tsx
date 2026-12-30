import { Line } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useLayoutEffect, useMemo, useRef } from 'react'
import {
  BufferAttribute,
  Color,
  DynamicDrawUsage,
  type Group,
  type InstancedMesh,
  type LineSegments,
  Matrix4,
  type Points,
  type Mesh,
  type MeshBasicMaterial,
  Quaternion,
  type Sprite,
  SRGBColorSpace,
  Vector3,
} from 'three'
import { PACKET_LOST_BUFFER, PACKET_LOST_RADIO, type Result } from '../api'
import {
  type Clock,
  coverageAngle,
  EARTH_RADIUS_KM,
  EARTH_ROTATION,
  interpolate,
  orbitPoints,
  SCALE,
  toScene,
} from './geometry'

const COLORS = {
  idle: '#6f8291',
  usable: '#4d7f9c',
  serving: '#5fd0c5',
  weak: '#f0604d',
  gateway: '#b9a3f0',
  user: '#ffffff',
  packet: '#ffe08a',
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
const ONE = new Vector3(1, 1, 1)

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
  const { config, satellites, users, gateways, candidates, gateway_links, serving, snr, events, packets, times } = result
  const count = config.constellation.satellites
  const satRef = useRef<InstancedMesh>(null!)
  const capRef = useRef<InstancedMesh>(null!)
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
    () => Array.from({ length: config.constellation.planes }, (_, p) => orbitPoints(config.constellation, p)),
    [config],
  )
  const gatewayPoints = useMemo(() => gateways.map((g) => toScene(g)), [gateways])
  const buffers = useMemo(() => {
    const links = (users[0].length + gateways.length) * count * 2
    const make = (size: number) => new BufferAttribute(new Float32Array(size * 3), 3).setUsage(DynamicDrawUsage)
    return {
      position: make(links),
      color: make(links),
      packetPosition: make(packets.length),
      packetColor: make(packets.length),
    }
  }, [users, gateways, count, packets])
  const scratch = useMemo(
    () => ({
      sats: Array.from({ length: count }, () => new Vector3()),
      user: new Vector3(),
      dir: new Vector3(),
      color: new Color(),
      matrix: new Matrix4(),
      turn: new Quaternion(),
    }),
    [count],
  )

  // Three.js culls on bounds computed once, but everything here moves.
  useLayoutEffect(() => {
    satRef.current.frustumCulled = false
    capRef.current.frustumCulled = false
    linkRef.current.frustumCulled = false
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
    const { sats, user, dir, color, matrix, turn } = scratch
    const shown = (u: number) => selected === null || selected === u
    const inView = new Set(candidates[step].filter((_, u) => shown(u)).flat())
    const active = new Set(serving[step].filter((_, u) => shown(u)))

    sats.forEach((position, s) => {
      interpolate(satellites, at, s, position)
      matrix.makeTranslation(position)
      satRef.current.setMatrixAt(s, matrix)
      satRef.current.setColorAt(s, active.has(s) ? strong : inView.has(s) ? usable : idle)
      turn.setFromUnitVectors(UP, dir.copy(position).normalize())
      // Only satellites in use get a footprint, or the globe disappears under them.
      capRef.current.setMatrixAt(s, matrix.compose(dir.set(0, 0, 0), turn, active.has(s) ? ONE : dir))
    })
    satRef.current.instanceMatrix.needsUpdate = true
    satRef.current.instanceColor!.needsUpdate = true
    capRef.current.instanceMatrix.needsUpdate = true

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
        } else link(user, sats[s], usable)
      }
    })
    gateway_links[step].forEach((list, g) => {
      for (const s of list) if (active.has(s)) link(gatewayPoints[g], sats[s], feeder)
    })
    linkRef.current.geometry.setDrawRange(0, vertex)
    buffers.position.needsUpdate = true
    buffers.color.needsUpdate = true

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
          <Line key={p} points={points} color="#54708a" lineWidth={1} transparent opacity={0.35} />
        ))}
      </group>

      <instancedMesh ref={satRef} args={[undefined, undefined, count]}>
        <octahedronGeometry args={[0.1]} />
        <meshBasicMaterial />
      </instancedMesh>

      <instancedMesh ref={capRef} args={[undefined, undefined, count]} visible={showCoverage}>
        <sphereGeometry
          args={[
            EARTH_RADIUS_KM * SCALE * 1.004,
            48,
            12,
            0,
            Math.PI * 2,
            0,
            coverageAngle(config.constellation.altitude_km, config.min_elevation_deg),
          ]}
        />
        <meshBasicMaterial color={COLORS.serving} transparent opacity={0.1} depthWrite={false} />
      </instancedMesh>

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

      {config.gateways.map((g, i) => (
        <group key={i} position={gatewayPoints[i]}>
          <mesh>
            <boxGeometry args={[0.1, 0.1, 0.1]} />
            <meshBasicMaterial color={COLORS.gateway} />
          </mesh>
          <Label text={g.name} />
        </group>
      ))}
      {config.users.map((u, i) => (
        <group key={i} ref={(node) => void (userRefs.current[i] = node)}>
          <mesh ref={(mesh) => void (dotRefs.current[i] = mesh)}>
            <sphereGeometry args={[0.055, 16, 12]} />
            <meshBasicMaterial />
          </mesh>
          <mesh ref={(mesh) => void (pulseRefs.current[i] = mesh)} visible={false}>
            <sphereGeometry args={[0.055, 24, 16]} />
            <meshBasicMaterial transparent depthWrite={false} />
          </mesh>
          <Label text={u.name} />
        </group>
      ))}
    </>
  )
}

const LABEL_FONT = '26px system-ui, sans-serif'
const LABEL_HEIGHT = 44

function drawLabel(text: string) {
  const canvas = document.createElement('canvas')
  const g = canvas.getContext('2d')!
  g.font = LABEL_FONT
  canvas.width = Math.ceil(g.measureText(text).width) + 32
  canvas.height = LABEL_HEIGHT
  g.font = LABEL_FONT // resizing a canvas resets its state
  g.textBaseline = 'middle'
  g.lineWidth = 6
  g.lineJoin = 'round'
  g.strokeStyle = '#070d14'
  g.strokeText(text, 24, LABEL_HEIGHT / 2)
  g.fillStyle = '#ffffff'
  g.fillText(text, 24, LABEL_HEIGHT / 2)
  return canvas
}

function Label({ text }: { text: string }) {
  const sprite = useRef<Sprite>(null!)
  const position = useRef(new Vector3()).current
  const canvas = useMemo(() => drawLabel(text), [text])
  const height = 0.023 // constant on screen, because size attenuation is off
  useFrame(({ camera }) => {
    sprite.current.getWorldPosition(position)
    // Hide names on the far side: the camera must be above the node's horizon.
    sprite.current.visible = position.dot(camera.position) > position.lengthSq()
  })
  return (
    <sprite
      ref={sprite}
      center={[0, 0.5]}
      scale={[(height * canvas.width) / canvas.height, height, 1]}
      renderOrder={1}
    >
      <spriteMaterial sizeAttenuation={false} depthTest={false}>
        <canvasTexture attach="map" args={[canvas]} colorSpace={SRGBColorSpace} />
      </spriteMaterial>
    </sprite>
  )
}
