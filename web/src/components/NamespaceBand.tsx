import { useContext } from 'react'
import { EdgeLabelRenderer, type NodeProps } from '@xyflow/react'
import type { NamespaceBandData } from '../lib/layout'
import { NamespaceCollapseContext } from '../lib/namespaceCollapseContext'

export function NamespaceBand({ data, positionAbsoluteX, positionAbsoluteY, width }: NodeProps & { data: NamespaceBandData }) {
  const { collapsed, canFocus, isFocused, onToggle, onFocus } = useContext(NamespaceCollapseContext)
  const isCollapsed = collapsed.has(data.namespace)
  const focused = isFocused(data.namespace)
  return (
    <div className="namespace-band">
      {/* The band's drag handle (see dragHandle in lib/layout.ts): dragging
          the header moves the whole namespace, workloads included. */}
      <div className="namespace-band__header" title="Drag to move this namespace">
        <span className="namespace-band__label">{data.namespace}</span>
      </div>
      {/* Bands sit below the edges, whose click areas would cover these
          buttons (issue #147). They're drawn in a layer above the edges, over
          the header. Only the buttons take the pointer there, so an edge
          stays clickable across the rest of the header. */}
      <EdgeLabelRenderer>
        <div
          className="namespace-band__overlay"
          style={{ width, transform: `translate(${positionAbsoluteX}px, ${positionAbsoluteY}px)` }}
        >
          {/* Takes the name's room, so the buttons end up beside it. */}
          <span className="namespace-band__label namespace-band__label--spacer" data-label={data.namespace} />
          <span className="namespace-band__actions">
            <button
              type="button"
              className="namespace-band__action nodrag nopan"
              aria-expanded={!isCollapsed}
              aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} namespace ${data.namespace}`}
              title={isCollapsed ? 'Show this namespace’s workloads' : 'Show this namespace as one node'}
              onClick={() => onToggle(data.namespace)}
            >
              {isCollapsed ? 'Expand' : 'Collapse'}
            </button>
            {canFocus && (
              <button
                type="button"
                className="namespace-band__action nodrag nopan"
                aria-pressed={focused}
                aria-label={focused ? 'Expand all namespaces' : `Focus namespace ${data.namespace}`}
                title={focused ? 'Expand every namespace again' : 'Collapse every other namespace'}
                onClick={() => onFocus(data.namespace)}
              >
                {focused ? 'Show all' : 'Focus'}
              </button>
            )}
          </span>
        </div>
      </EdgeLabelRenderer>
    </div>
  )
}
