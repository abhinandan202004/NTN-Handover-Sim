import { Vector3 } from 'three'
import type { Constellation, Vec3 } from '../api'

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

/** Closed orbit of one plane at t = 0, before Earth rotation. */
export function orbitPoints(c: Constellation, plane: number) {
  const radius = EARTH_RADIUS_KM + c.altitude_km
  const node = (2 * Math.PI * plane) / c.planes
  const inc = (c.inclination_deg * Math.PI) / 180
  return Array.from({ length: 129 }, (_, i) => {
    const u = (2 * Math.PI * i) / 128
    return toScene([
      radius * (Math.cos(node) * Math.cos(u) - Math.sin(node) * Math.sin(u) * Math.cos(inc)),
      radius * (Math.sin(node) * Math.cos(u) + Math.cos(node) * Math.sin(u) * Math.cos(inc)),
      radius * Math.sin(u) * Math.sin(inc),
    ])
  })
}
