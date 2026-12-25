import { placeRoute, type EdgeRoute, type Rect } from './edgeRoute'

// How far the floating elbow may step outside its endpoints' boxes: React
// Flow's getSmoothStepPath leaves a node by 20 units before it turns.
const ELBOW_OFFSET = 20

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

// The box around both endpoints, which is all React Flow looks at when it
// decides whether an edge is in view.
export function endpointBounds(source: Rect, target: Rect): Rect {
  const x = Math.min(source.x, target.x)
  const y = Math.min(source.y, target.y)
  return {
    x,
    y,
    width: Math.max(source.x + source.width, target.x + target.width) - x,
    height: Math.max(source.y + source.height, target.y + target.height) - y,
  }
}

// A box that holds everything the edge may draw. ELK's routes detour around
// other workloads, so they can leave their endpoints' box by a long way.
export function drawnBounds(source: Rect, target: Rect, route: EdgeRoute | undefined): Rect {
  const box = endpointBounds(source, target)
  let left = box.x - ELBOW_OFFSET
  let top = box.y - ELBOW_OFFSET
  let right = box.x + box.width + ELBOW_OFFSET
  let bottom = box.y + box.height + ELBOW_OFFSET
  for (const point of (route && placeRoute(route, source, target)) ?? []) {
    left = Math.min(left, point.x)
    top = Math.min(top, point.y)
    right = Math.max(right, point.x)
    bottom = Math.max(bottom, point.y)
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

export interface EdgeBounds {
  id: string
  box: Rect
  drawn: Rect
}

// The edges React Flow culls although their drawing may still cross the
// view. One whose endpoints' box is in view is React Flow's to draw.
export function detouringEdgeIds(edges: EdgeBounds[], view: Rect): string[] {
  return edges.filter(({ box, drawn }) => overlaps(drawn, view) && !overlaps(box, view)).map(({ id }) => id)
}
