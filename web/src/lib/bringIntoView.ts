import { getViewportForBounds, type Viewport } from '@xyflow/react'
import type { Size } from './bandPacking'
import type { Rect } from './edgeRoute'

// Zoom a jump to a Workload settles at when the view is further out than
// this; a closer view is kept as-is and only panned.
export const JUMP_MIN_ZOOM = 1
export const JUMP_DURATION_MS = 300

// Low enough to fit the two ends of a flow across any graph we can lay out.
const FIT_MIN_ZOOM = 0.01
const FIT_PADDING = 0.1

function contains(view: Rect, box: Rect): boolean {
  return (
    box.x >= view.x &&
    box.y >= view.y &&
    box.x + box.width <= view.x + view.width &&
    box.y + box.height <= view.y + view.height
  )
}

// The viewport that brings every box into view, centred on them together, or
// null when they are all in view already.
export function viewportShowing(boxes: Rect[], { x, y, zoom }: Viewport, canvas: Size): Viewport | null {
  const view = { x: -x / zoom, y: -y / zoom, width: canvas.width / zoom, height: canvas.height / zoom }
  if (boxes.every((box) => contains(view, box))) return null
  const left = Math.min(...boxes.map((box) => box.x))
  const top = Math.min(...boxes.map((box) => box.y))
  const right = Math.max(...boxes.map((box) => box.x + box.width))
  const bottom = Math.max(...boxes.map((box) => box.y + box.height))
  const bounds = { x: left, y: top, width: right - left, height: bottom - top }
  return getViewportForBounds(
    bounds,
    canvas.width,
    canvas.height,
    FIT_MIN_ZOOM,
    Math.max(zoom, JUMP_MIN_ZOOM),
    FIT_PADDING,
  )
}
