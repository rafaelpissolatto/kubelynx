import { useContext } from 'react'
import type { NodeProps } from '@xyflow/react'
import type { NamespaceBandData } from '../lib/layout'
import { NamespaceCollapseContext } from '../lib/namespaceCollapseContext'

export function NamespaceBand({ data }: NodeProps & { data: NamespaceBandData }) {
  const { collapsed, isFocused, onToggle, onFocus } = useContext(NamespaceCollapseContext)
  const isCollapsed = collapsed.has(data.namespace)
  const focused = isFocused(data.namespace)
  return (
    <div className="namespace-band">
      {/* The band's drag handle (see dragHandle in lib/layout.ts): dragging
          the header moves the whole namespace, workloads included. */}
      <div className="namespace-band__header" title="Drag to move this namespace">
        <span className="namespace-band__label">{data.namespace}</span>
        <span className="namespace-band__actions">
          <button
            type="button"
            className="namespace-band__action nodrag"
            aria-expanded={!isCollapsed}
            aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} namespace ${data.namespace}`}
            title={isCollapsed ? 'Show this namespace’s workloads' : 'Show this namespace as one node'}
            onClick={() => onToggle(data.namespace)}
          >
            {isCollapsed ? 'Expand' : 'Collapse'}
          </button>
          <button
            type="button"
            className="namespace-band__action nodrag"
            aria-pressed={focused}
            aria-label={focused ? 'Expand all namespaces' : `Focus namespace ${data.namespace}`}
            title={focused ? 'Expand every namespace again' : 'Collapse every other namespace'}
            onClick={() => onFocus(data.namespace)}
          >
            {focused ? 'Show all' : 'Focus'}
          </button>
        </span>
      </div>
    </div>
  )
}
