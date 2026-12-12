import { useRef } from 'react'
import {
  tabIndexForKey,
  VIEW_TABS,
  viewPanelId,
  viewTabId,
  type ViewTab,
} from '../lib/tabs'

interface ViewTabsProps {
  active: ViewTab
  onChange: (tab: ViewTab) => void
}

// The Overview / Graph tablist. Selection activates the tab immediately
// (automatic activation), and focus follows the selection, so arrow keys
// both move and switch. Each tab controls its panel by id; App renders the
// matching role="tabpanel" sections.
export function ViewTabs({ active, onChange }: ViewTabsProps) {
  const buttons = useRef<Record<ViewTab, HTMLButtonElement | null>>({ overview: null, graph: null })

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const nextIndex = tabIndexForKey(event.key, index, VIEW_TABS.length)
    if (nextIndex === null) return
    event.preventDefault()
    const next = VIEW_TABS[nextIndex].id
    onChange(next)
    buttons.current[next]?.focus()
  }

  return (
    <div className="app__tabs" role="tablist" aria-label="Views">
      {VIEW_TABS.map((tab, index) => {
        const selected = tab.id === active
        return (
          <button
            key={tab.id}
            ref={(element) => {
              buttons.current[tab.id] = element
            }}
            type="button"
            role="tab"
            id={viewTabId(tab.id)}
            className="app__tab"
            aria-selected={selected}
            aria-controls={viewPanelId(tab.id)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {tab.label}
          </button>
        )
      })}
    </div>
  )
}
