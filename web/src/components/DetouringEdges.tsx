import { useMemo, type KeyboardEvent, type MouseEvent } from 'react'
import { useStore, useStoreApi, ViewportPortal, type Edge, type EdgeProps, type ReactFlowState } from '@xyflow/react'
import { detouringEdgeIds, drawnBounds, endpointBounds } from '../lib/edgeBounds'
import type { EdgeRoute, Rect } from '../lib/edgeRoute'
import { fromWorkloadRects } from '../lib/workloadRects'
import { FloatingEdge } from './FloatingEdge'

interface DetouringEdgesProps {
  edges: Edge[]
  onEdgeClick: (event: MouseEvent, edge: Edge) => void
}

function viewRect({ transform: [x, y, zoom], width, height }: ReactFlowState): Rect {
  return { x: -x / zoom, y: -y / zoom, width: width / zoom, height: height / zoom }
}

// With onlyRenderVisibleElements, React Flow drops an edge once the box
// around its two endpoints is out of view, even while a detour of its ELK
// route still crosses the view. This draws exactly those edges, so culling
// never takes a visible line off the graph (issue #126).
export function DetouringEdges({ edges, onEdgeClick }: DetouringEdgesProps) {
  // Flow ids as one string, so the store sees the same value until the set
  // changes.
  const ids = useStore(
    useMemo(() => {
      const bounds = fromWorkloadRects((rects) =>
        edges.flatMap((edge) => {
          const source = rects.get(edge.source)
          const target = rects.get(edge.target)
          if (!source || !target) return []
          const route = edge.data?.route as EdgeRoute | undefined
          return [{ id: edge.id, box: endpointBounds(source, target), drawn: drawnBounds(source, target, route) }]
        }),
      )
      return (s: ReactFlowState) => detouringEdgeIds(bounds(s), viewRect(s)).join('\n')
    }, [edges]),
  )
  const shown = useMemo(() => {
    const wanted = new Set(ids.split('\n'))
    return edges.filter((edge) => wanted.has(edge.id))
  }, [edges, ids])

  const rfId = useStore((s) => s.rfId)
  const store = useStoreApi()
  // What React Flow does with these keys on its own edges.
  function handleKeyDown(event: KeyboardEvent<SVGGElement>, edge: Edge) {
    const { addSelectedEdges, unselectNodesAndEdges } = store.getState()
    if (event.key === 'Enter' || event.key === ' ') addSelectedEdges([edge.id])
    else if (event.key === 'Escape') {
      event.currentTarget.blur()
      unselectNodesAndEdges({ edges: [edge] })
    }
  }

  if (shown.length === 0) return null
  return (
    <ViewportPortal>
      {/* Same classes, roles and keys as React Flow's own edges, so they
          look and behave the same. */}
      <div className="react-flow__edges detouring-edges">
        {shown.map((edge) => (
          <svg key={edge.id}>
            <g
              className={['react-flow__edge nopan selectable', edge.className, edge.selected && 'selected']
                .filter(Boolean)
                .join(' ')}
              tabIndex={0}
              role="group"
              aria-roledescription="edge"
              aria-describedby={`react-flow__edge-desc-${rfId}`}
              aria-label={`Edge from ${edge.source} to ${edge.target}`}
              data-id={edge.id}
              onClick={(event) => onEdgeClick(event, edge)}
              onKeyDown={(event) => handleKeyDown(event, edge)}
            >
              <FloatingEdge {...(edge as unknown as EdgeProps)} />
            </g>
          </svg>
        ))}
      </div>
    </ViewportPortal>
  )
}
