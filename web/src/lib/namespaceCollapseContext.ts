import { createContext } from 'react'

export interface NamespaceCollapseControls {
  collapsed: Map<string, number>
  // Focusing needs another namespace to collapse.
  canFocus: boolean
  isFocused: (namespace: string) => boolean
  onToggle: (namespace: string) => void
  onFocus: (namespace: string) => void
}

export const NamespaceCollapseContext = createContext<NamespaceCollapseControls>({
  collapsed: new Map(),
  canFocus: true,
  isFocused: () => false,
  onToggle: () => {},
  onFocus: () => {},
})
