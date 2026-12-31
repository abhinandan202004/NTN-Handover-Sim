import { type BufferAttribute, Vector3 } from 'three'
import type { Result, Vec3 } from '../api'

export const EARTH_RADIUS_KM = 6371
export const EARTH_ROTATION = 7.2921159e-5 // rad/s
export const SCALE = 1 / 1000 // scene units per km

/** Playback position, shared by reference so frames do not re-render React. */
export interface Clock {
  time: number
  playing: boolean
  speed: number
}

/** Earth-fixed km (z = north) to scene units (y = north). */
export const toScene = ([x, y, z]: Vec3, out = new Vector3()) => out.set(x * SCALE, z * SCALE, -y * SCALE)

const next = new Vector3()

/** Position of one node at a fractional sample index. */
export function interpolate(track: Vec3[][], sample: number, node: number, out: Vector3) {
  const i = Math.floor(sample)
  toScene(track[i][node], out)
  if (i + 1 < track.length) out.lerp(toScene(track[i + 1][node], next), sample - i)
  return out
}

/** Earth-centre angle from a satellite's ground point to its coverage edge. */
export function coverageAngle(altitudeKm: number, minElevationDeg: number) {
  const e = (minElevationDeg * Math.PI) / 180
  return Math.acos((EARTH_RADIUS_KM * Math.cos(e)) / (EARTH_RADIUS_KM + altitudeKm)) - e
}

const NORTH = new Vector3(0, 1, 0)

/** One satellite's orbit as a circle, not turning with the Earth, as it lies at t = 0. */
export function orbitRing({ satellites, times }: Result, satellite: number) {
  // Two points a minute apart give the plane; closer ones suffer from rounding.
  const later = Math.min(times.findIndex((t) => t >= 60) >>> 0, times.length - 1)
  const start = toScene(satellites[0][satellite])
  const end = toScene(satellites[later][satellite]).applyAxisAngle(NORTH, EARTH_ROTATION * times[later])
  const ahead = start.clone().cross(end).normalize().cross(start)
  return Array.from({ length: 129 }, (_, i) => {
    const angle = (2 * Math.PI * i) / 128
    return start.clone().multiplyScalar(Math.cos(angle)).addScaledVector(ahead, Math.sin(angle))
  })
}

export const BEAM_POINTS = 32
const up = new Vector3()
const forward = new Vector3()
const side = new Vector3()
const ray = new Vector3()

/**
 * Write a beam's outline on the ground as points of `out`, starting at `first`.
 * Matches satellite_axes in the backend: forward is the direction of motion, side is up x forward.
 */
export function beamOutline(
  satellite: Vector3,
  motion: Vector3,
  [u, v]: [number, number],
  radius: number,
  out: BufferAttribute,
  first: number,
) {
  const height = satellite.length()
  const ground = EARTH_RADIUS_KM * SCALE
  up.copy(satellite).divideScalar(height)
  forward.copy(motion).addScaledVector(up, -motion.dot(up)).normalize()
  side.crossVectors(up, forward)
  // Directions further out than this miss the Earth.
  const horizon = (ground / height) * 0.9999
  for (let i = 0; i < BEAM_POINTS; i++) {
    const angle = (2 * Math.PI * i) / BEAM_POINTS
    let x = u + radius * Math.cos(angle)
    let y = v + radius * Math.sin(angle)
    const reach = Math.hypot(x, y)
    if (reach > horizon) {
      x *= horizon / reach
      y *= horizon / reach
    }
    const down = Math.sqrt(1 - x * x - y * y)
    ray.copy(forward).multiplyScalar(x).addScaledVector(side, y).addScaledVector(up, -down)
    const distance = height * down - Math.sqrt(ground ** 2 - height ** 2 * (1 - down * down))
    // Lift it off the map only after finding the true spot, or low beams would shift sideways.
    ray.multiplyScalar(distance).add(satellite).multiplyScalar(1.006)
    out.setXYZ(first + i, ray.x, ray.y, ray.z)
  }
}
