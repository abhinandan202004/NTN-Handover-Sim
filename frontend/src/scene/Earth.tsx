import { useMemo } from 'react'
import { CanvasTexture, SRGBColorSpace } from 'three'
import { EARTH_RADIUS_KM, SCALE } from './geometry'
// Natural Earth 1:110m land, public domain.
import land from './land.json'

function drawEarth() {
  const canvas = document.createElement('canvas')
  canvas.width = 4096
  canvas.height = 2048
  const g = canvas.getContext('2d')!
  const x = (lon: number) => ((lon + 180) / 360) * canvas.width
  const y = (lat: number) => ((90 - lat) / 180) * canvas.height

  g.fillStyle = '#10263b'
  g.fillRect(0, 0, canvas.width, canvas.height)

  g.beginPath()
  for (const { geometry } of land.features)
    for (const ring of geometry.coordinates as number[][][]) {
      ring.forEach(([lon, lat], i) => (i ? g.lineTo(x(lon), y(lat)) : g.moveTo(x(lon), y(lat))))
      g.closePath()
    }
  g.fillStyle = '#35566b'
  g.fill('evenodd')
  g.strokeStyle = '#6d93a6'
  g.lineWidth = 2
  g.stroke()

  g.beginPath()
  for (let lon = -180; lon <= 180; lon += 30) {
    g.moveTo(x(lon), 0)
    g.lineTo(x(lon), canvas.height)
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    g.moveTo(0, y(lat))
    g.lineTo(canvas.width, y(lat))
  }
  g.strokeStyle = 'rgb(255 255 255 / 0.08)'
  g.stroke()

  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 8
  return texture
}

export default function Earth() {
  const texture = useMemo(drawEarth, [])
  return (
    <mesh>
      <sphereGeometry args={[EARTH_RADIUS_KM * SCALE, 96, 64]} />
      <meshStandardMaterial map={texture} roughness={1} />
    </mesh>
  )
}
