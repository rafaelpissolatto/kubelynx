import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { rowWindow, WINDOW_ABOVE_ROWS, type RowWindow } from './rowWindow'

// Used until a row has been measured, and where nothing has a size (jsdom).
const DEFAULT_ROW_HEIGHT = 28
const DEFAULT_VIEW_HEIGHT = 800

// Averaged over the mounted rows: at 27.8px a row, taking one row's rounded
// 28 would misplace the thousandth row by more than a quarter of a view.
function measureRowHeight(tbody: HTMLElement): number {
  const rows = tbody.querySelectorAll('tr:not([aria-hidden])')
  if (rows.length === 0) return DEFAULT_ROW_HEIGHT
  const top = rows[0].getBoundingClientRect().top
  return (rows[rows.length - 1].getBoundingClientRect().bottom - top) / rows.length || DEFAULT_ROW_HEIGHT
}

function scrollParent(element: HTMLElement): HTMLElement {
  for (let el = element.parentElement; el; el = el.parentElement) {
    // The table's own sideways scroller also computes to overflow-y: auto,
    // but it is as tall as the table, give or take a rounded pixel.
    if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight - el.clientHeight > 1) return el
  }
  return document.documentElement
}

// Mounts only the rows of `tbodyRef` near the view of whichever ancestor
// scrolls. Every row must have the same height. `selectedIndex` (-1 for
// none) is scrolled into view when `selectedKey` changes to a row out of it.
// `showRow` does the same for any row, mounting it.
export function useRowWindow(
  tbodyRef: RefObject<HTMLElement | null>,
  count: number,
  selectedKey: string | null,
  selectedIndex: number,
): RowWindow & { rowHeight: number; showRow: (index: number) => void } {
  const [rowHeight, setRowHeight] = useState(DEFAULT_ROW_HEIGHT)
  const [range, setRange] = useState(() => rowWindow(count, DEFAULT_ROW_HEIGHT, 0, DEFAULT_VIEW_HEIGHT))
  const windowed = count > WINDOW_ABOVE_ROWS

  const update = useCallback(() => {
    const tbody = tbodyRef.current
    if (!tbody) return
    const measured = measureRowHeight(tbody)
    const scroller = scrollParent(tbody)
    const top = scroller.getBoundingClientRect().top - tbody.getBoundingClientRect().top
    const next = rowWindow(count, measured, top, scroller.clientHeight || DEFAULT_VIEW_HEIGHT)
    setRowHeight(measured)
    setRange((prev) => (prev.start === next.start && prev.end === next.end ? prev : next))
  }, [tbodyRef, count])

  useLayoutEffect(() => {
    update()
    if (!windowed) return
    // Browsers send scroll events just before they paint. React would render
    // after that, so a fast scroll would show a frame without rows.
    const onScroll = () => flushSync(update)
    // Capture: scroll events don't bubble, and which ancestor scrolls differs
    // between the side-by-side and stacked layouts.
    window.addEventListener('scroll', onScroll, { capture: true, passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('resize', update)
    }
  }, [update, windowed])

  const showRow = useCallback((index: number) => {
    const tbody = tbodyRef.current
    if (!tbody || index < 0) return
    const scroller = scrollParent(tbody)
    const rowTop = tbody.getBoundingClientRect().top - scroller.getBoundingClientRect().top + index * rowHeight
    if (rowTop >= 0 && rowTop + rowHeight <= scroller.clientHeight) return
    scroller.scrollTop += rowTop - (scroller.clientHeight - rowHeight) / 2
    // Now, not on the scroll event a frame or more later, so the row's
    // surroundings are never seen empty.
    update()
  }, [tbodyRef, rowHeight, update])

  const shownKey = useRef(selectedKey)
  useLayoutEffect(() => {
    if (shownKey.current === selectedKey) return
    shownKey.current = selectedKey
    showRow(selectedIndex)
  }, [selectedKey, selectedIndex, showRow])

  // A new count renders once before update() has run for it.
  return windowed
    ? { start: Math.min(range.start, count), end: Math.min(range.end, count), rowHeight, showRow }
    : { start: 0, end: count, rowHeight, showRow }
}
