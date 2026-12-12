// The app's top-level views. Tab state stays in component state (never the
// URL): deep-linking the active tab is issue #124, deliberately not done.
export type ViewTab = 'overview' | 'graph'

export interface ViewTabDefinition {
  id: ViewTab
  label: string
}

export const VIEW_TABS: readonly ViewTabDefinition[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'graph', label: 'Graph' },
]

export function viewTabId(tab: ViewTab): string {
  return `view-tab-${tab}`
}

export function viewPanelId(tab: ViewTab): string {
  return `view-panel-${tab}`
}

// tabIndexForKey implements a horizontal ARIA tablist's keyboard model:
// Left/Right move (and wrap) between tabs, Home/End jump to the ends.
// null means "not a tablist key", leaving the event to the page.
export function tabIndexForKey(key: string, index: number, count: number): number | null {
  if (count <= 0) return null
  switch (key) {
    case 'ArrowRight':
      return (index + 1) % count
    case 'ArrowLeft':
      return (index - 1 + count) % count
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}
