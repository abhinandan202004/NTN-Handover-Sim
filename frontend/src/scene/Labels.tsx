import { useFrame, useThree } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import { LinearFilter, type PerspectiveCamera, type Sprite, SRGBColorSpace, Vector3 } from 'three'

const TEXT_HEIGHT = 13 // CSS pixels
const LABEL_HEIGHT = 20
const GAP = 9 // from the node to its text

/** Sprite anchors to try in turn: right of the node, left, above, below, then the corners. */
const PLACES = [
  [0, 0.5],
  [1, 0.5],
  [0.5, -0.4],
  [0.5, 1.4],
  [0, -0.4],
  [0, 1.4],
  [1, -0.4],
  [1, 1.4],
]

function drawLabel(text: string, dpr: number) {
  const canvas = document.createElement('canvas')
  // This option keeps the canvas off the GPU, where Chrome dropped letters while the scene loaded.
  const g = canvas.getContext('2d', { willReadFrequently: true })!
  const font = `${TEXT_HEIGHT}px system-ui, sans-serif`
  g.font = font
  const width = Math.ceil(g.measureText(text).width) + 2 * GAP
  canvas.width = width * dpr
  canvas.height = LABEL_HEIGHT * dpr
  // Resizing a canvas resets its state.
  g.scale(dpr, dpr)
  g.font = font
  g.textBaseline = 'middle'
  g.lineWidth = 3
  g.lineJoin = 'round'
  g.strokeStyle = '#070d14'
  g.strokeText(text, GAP, LABEL_HEIGHT / 2)
  g.fillStyle = '#ffffff'
  g.fillText(text, GAP, LABEL_HEIGHT / 2)
  return { canvas, width }
}

interface Props {
  names: string[]
  /** Current scene position of a node. */
  pointOf: (index: number) => Vector3
}

export default function Labels({ names, pointOf }: Props) {
  const dpr = useThree((state) => state.viewport.dpr)
  const labels = useMemo(() => names.map((name) => drawLabel(name, dpr)), [names, dpr])
  const sprites = useRef<(Sprite | null)[]>([])
  const screen = useRef(new Vector3()).current

  useFrame(({ camera, size }) => {
    // Without size attenuation, a sprite is as large as if it were one unit away.
    const unitsPerPixel = (2 * Math.tan(((camera as PerspectiveCamera).fov * Math.PI) / 360)) / size.height
    const taken: number[][] = []
    labels.forEach(({ width }, i) => {
      const sprite = sprites.current[i]!
      const point = pointOf(i)
      // Hide names on the far side: the camera must be above the node's horizon.
      sprite.visible = point.dot(camera.position) > point.lengthSq()
      if (!sprite.visible) return
      sprite.position.copy(point)
      sprite.scale.set(width * unitsPerPixel, LABEL_HEIGHT * unitsPerPixel, 1)

      screen.copy(point).project(camera)
      const x = ((screen.x + 1) / 2) * size.width
      const y = ((1 - screen.y) / 2) * size.height
      const boxes = PLACES.map(([cx, cy]) => {
        const left = x - cx * width
        const top = y - (1 - cy) * LABEL_HEIGHT
        return [left, top, left + width, top + LABEL_HEIGHT]
      })
      const free = boxes.findIndex((a) => taken.every((b) => a[0] >= b[2] || a[2] <= b[0] || a[1] >= b[3] || a[3] <= b[1]))
      const place = Math.max(0, free)
      sprite.center.set(PLACES[place][0], PLACES[place][1])
      taken.push(boxes[place])
    })
  })

  return labels.map(({ canvas }, i) => (
    <sprite key={i} ref={(sprite) => void (sprites.current[i] = sprite)} renderOrder={1}>
      <spriteMaterial sizeAttenuation={false} depthTest={false}>
        <canvasTexture attach="map" args={[canvas]} colorSpace={SRGBColorSpace} generateMipmaps={false} minFilter={LinearFilter} />
      </spriteMaterial>
    </sprite>
  ))
}
