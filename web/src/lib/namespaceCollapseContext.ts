import { createContext } from 'react'

export interface NamespaceCollapseControls {
  collapsed: Map<string, number>
  isFocused: (namespace: string) => boolean
  onToggle: (namespace: string) => void
  onFocus: (namespace: string) => void
}

export const NamespaceCollapseContext = createContext<NamespaceCollapseControls>({
  collapsed: new Map(),
  isFocused: () => false,
  onToggle: () => {},
  onFocus: () => {},
})
