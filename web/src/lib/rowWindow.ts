// Which rows of a long table to mount (issue #126).

// Tables up to this long are rendered whole: they cost little, and the
// browser's find-in-page then covers every row.
export const WINDOW_ABOVE_ROWS = 100
// Rows kept mounted beyond each end of the view, so a scroll has something
// to show before React catches up.
const OVERSCAN = 10

export interface RowWindow {
  // Rows [start, end) are mounted; spacers stand in for the rest.
  start: number
  end: number
}

// `top` is how far the view starts below the first row (negative while the
// first row is below the top of the view).
export function rowWindow(count: number, rowHeight: number, top: number, viewHeight: number): RowWindow {
  if (count <= WINDOW_ABOVE_ROWS) return { start: 0, end: count }
  // Snapped to whole steps of the overscan, so most scroll events change
  // nothing and re-render nothing.
  const first = Math.floor(top / rowHeight / OVERSCAN) * OVERSCAN
  const rows = Math.ceil(viewHeight / rowHeight / OVERSCAN) * OVERSCAN
  // A filter can leave the view scrolled past the end for a moment.
  const start = Math.min(Math.max(0, first - OVERSCAN), Math.max(0, count - rows))
  return { start, end: Math.min(count, Math.max(0, first) + rows + 2 * OVERSCAN) }
}
