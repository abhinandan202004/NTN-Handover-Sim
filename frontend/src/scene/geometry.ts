import { Vector3 } from 'three'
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
