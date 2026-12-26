import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { flowId, type Flow } from '../lib/topology'
import { formatRate } from '../lib/format'
import { matchesFlowFilter } from '../lib/flowFilter'
import { mtlsDescription, mtlsStatusText, securityGlyphVariant, sourceReportsSecurity } from '../lib/flowSecurity'
import {
  DEFAULT_ERROR_THRESHOLDS,
  errorDescription,
  errorPercentText,
  errorRateText,
  errorSeverity,
  sortFlows,
  type ErrorThresholds,
  type FlowSortKey,
  type SortDirection,
} from '../lib/flowErrors'
import { useRowWindow } from '../lib/useRowWindow'
import { SecurityIcon } from './SecurityGlyph'
import { ErrorIcon } from './ErrorGlyph'

interface FlowsTableProps {
  flows: Flow[]
  // Flows the Display ▾ low-traffic cutoff keeps off the graph (issue #76).
  // They stay listed — the table is the complete record — but muted, with a
  // count above the table, and selecting one draws it on the graph anyway.
  hiddenIds?: Set<string>
  selectedId: string | null
  onSelect: (id: string) => void
  // The active telemetry source (App's `source`). The mTLS column (issue
  // #90) is shown only for Istio, the one source that reports it; Beyla gets
  // no column at all rather than a column of "unknown".
  source?: string
  errorThresholds?: ErrorThresholds
}

const SORT_LABELS: Record<FlowSortKey, string> = { rate: 'Rate', errorRate: 'Errors/s', errorPercent: 'Error %' }

export function FlowsTable({
  flows,
  hiddenIds,
  selectedId,
  onSelect,
  source = '',
  errorThresholds = DEFAULT_ERROR_THRESHOLDS,
}: FlowsTableProps) {
  const showMtls = sourceReportsSecurity(source)
  const showErrors = showMtls
  const [filterText, setFilterText] = useState('')
  const [sort, setSort] = useState<{ key: FlowSortKey; direction: SortDirection }>({ key: 'rate', direction: 'desc' })

  // Filtering happens before sorting so it never disturbs the rate
  // descending order among whatever flows still match.
  const filtered = useMemo(
    () => flows.filter((flow) => matchesFlowFilter(flow, filterText)),
    [flows, filterText],
  )
  // Sorted on every render rather than once when the graph loads, so a
  // background refresh's updated rates keep the ordering current without
  // extra state to keep in sync. Sorts on the raw rate regardless of metric
  // — a graph can mix byte-rate and request-rate flows (e.g. an
  // Istio source's TCP vs. HTTP/gRPC edges), so this is a within-column
  // ordering convenience, not a claim that the two units are comparable.
  const sortKey = showErrors ? sort.key : 'rate'
  const sorted = useMemo(() => sortFlows(filtered, sortKey, sort.direction), [filtered, sortKey, sort.direction])

  // Only the rows near the view are mounted when there are many (issue #126);
  // aria-rowcount and aria-rowindex still describe the whole table.
  const tbodyRef = useRef<HTMLTableSectionElement>(null)
  const selectedIndex = useMemo(
    () => (selectedId === null ? -1 : sorted.findIndex((flow) => flowId(flow) === selectedId)),
    [sorted, selectedId],
  )
  const { start, end, rowHeight, showRow } = useRowWindow(tbodyRef, sorted.length, selectedId, selectedIndex)

  // Keyboard: the table is one Tab stop, and arrow keys, Home and End move
  // between its rows. The stop is the row last focused, else the selected
  // one, else the first; only a mounted row can hold it.
  const mounted = sorted.slice(start, end)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const tabStopId = useMemo(() => {
    const ids = sorted.slice(start, end).map(flowId)
    return [focusedId, selectedId].find((id) => id !== null && ids.includes(id)) ?? ids[0]
  }, [sorted, start, end, focusedId, selectedId])
  const focusPending = useRef(false)
  useLayoutEffect(() => {
    if (!focusPending.current) return
    const button = tbodyRef.current?.querySelector<HTMLElement>('.flows-table__select[tabindex="0"]')
    if (!button || tabStopId !== focusedId) return
    focusPending.current = false
    button.focus()
  }, [tabStopId, focusedId])

  function handleRowKeyDown(event: KeyboardEvent, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const last = sorted.length - 1
    const target = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: last }[event.key]
    if (target === undefined) return
    event.preventDefault()
    const next = Math.min(last, Math.max(0, target))
    if (next === index) return
    focusPending.current = true
    setFocusedId(flowId(sorted[next]))
    // A mounted row is scrolled to by focusing it.
    if (next < start || next >= end) showRow(next)
  }

  const spacer = (rows: number) =>
    rows > 0 && (
      <tr aria-hidden="true">
        <td colSpan={showErrors ? 6 : 3} style={{ height: rows * rowHeight, padding: 0 }} />
      </tr>
    )

  function toggleSort(key: FlowSortKey) {
    setSort((prev) =>
      prev.key === key ? { key, direction: prev.direction === 'desc' ? 'asc' : 'desc' } : { key, direction: 'desc' },
    )
  }

  function sortableHead(key: FlowSortKey) {
    const active = sortKey === key
    return (
      <th
        className="flows-table__head-cell"
        aria-sort={active ? (sort.direction === 'desc' ? 'descending' : 'ascending') : undefined}
      >
        <button type="button" className="flows-table__sort" onClick={() => toggleSort(key)}>
          {SORT_LABELS[key]}
          {active && (
            <span className="flows-table__sort-mark" aria-hidden="true">
              {sort.direction === 'desc' ? ' ▾' : ' ▴'}
            </span>
          )}
        </button>
      </th>
    )
  }

  if (flows.length === 0) {
    return <p className="flows-table__empty">No flows to show.</p>
  }

  return (
    <div className="flows-table__container">
      <input
        type="text"
        className="flows-table__filter"
        placeholder="Filter by source or destination…"
        aria-label="Filter flows"
        value={filterText}
        onChange={(e) => setFilterText(e.target.value)}
      />
      {hiddenIds && hiddenIds.size > 0 && (
        <p className="flows-table__note">
          {hiddenIds.size} of {flows.length} flows hidden on the graph. Select one to show it.
        </p>
      )}
      {sorted.length === 0 ? (
        <p className="flows-table__empty">No flows match "{filterText}".</p>
      ) : (
        <div className="flows-table__scroll">
          <table
            className={showErrors ? 'flows-table flows-table--wide' : 'flows-table'}
            aria-rowcount={sorted.length + 1}
          >
            <colgroup>
              <col />
              <col className="flows-table__col--port" />
              <col className="flows-table__col--bytes" />
              {showMtls && <col className="flows-table__col--mtls" />}
              {showErrors && <col className="flows-table__col--errors" />}
              {showErrors && <col className="flows-table__col--errors" />}
            </colgroup>
            <thead>
              <tr aria-rowindex={1}>
                <th className="flows-table__head-cell">Flow</th>
                <th className="flows-table__head-cell">Port</th>
                {showErrors ? sortableHead('rate') : <th className="flows-table__head-cell">Rate</th>}
                {showMtls && <th className="flows-table__head-cell">mTLS</th>}
                {showErrors && sortableHead('errorRate')}
                {showErrors && sortableHead('errorPercent')}
              </tr>
            </thead>
            <tbody ref={tbodyRef}>
              {spacer(start)}
              {mounted.map((flow, i) => {
                const id = flowId(flow)
                const selected = id === selectedId
                const hidden = hiddenIds?.has(id) ?? false
                const glyph = showMtls ? securityGlyphVariant(flow) : null
                const severity = showErrors ? errorSeverity(flow, errorThresholds) : null
                return (
                  <tr
                    key={id}
                    aria-rowindex={start + i + 2}
                    className={hidden ? 'flows-table__row flows-table__row--hidden' : 'flows-table__row'}
                    title={hidden ? 'Hidden on the graph (Display: hide low-traffic flows)' : undefined}
                    aria-selected={selected}
                    onClick={() => onSelect(id)}
                  >
                    <td
                      className="flows-table__cell flows-table__flow-cell"
                      title={`${flow.source} → ${flow.target}`}
                    >
                      {/* No onClick: its click, from a key or a pointer, reaches the row's. */}
                      <button
                        type="button"
                        className="flows-table__select"
                        aria-pressed={selected}
                        tabIndex={id === tabStopId ? 0 : -1}
                        onFocus={() => setFocusedId(id)}
                        onKeyDown={(event) => handleRowKeyDown(event, start + i)}
                      >
                        {flow.source} → {flow.target}
                      </button>
                    </td>
                    <td className="flows-table__cell">{flow.port || '—'}</td>
                    <td className="flows-table__cell">{formatRate(flow.rate, flow.metric)}</td>
                    {showMtls && (
                      <td
                        className={`flows-table__cell flows-table__mtls-cell${glyph ? ` flows-table__mtls-cell--${glyph}` : ''}`}
                        title={mtlsDescription(flow) ?? undefined}
                      >
                        {glyph && <SecurityIcon variant={glyph} />}
                        {mtlsStatusText(flow) ?? '—'}
                      </td>
                    )}
                    {showErrors && <td className="flows-table__cell">{errorRateText(flow)}</td>}
                    {showErrors && (
                      <td
                        className={`flows-table__cell${severity ? ` flows-table__error-cell--${severity}` : ''}`}
                        title={errorDescription(flow, errorThresholds) ?? undefined}
                      >
                        {severity && <ErrorIcon severity={severity} />}
                        {errorPercentText(flow)}
                      </td>
                    )}
                  </tr>
                )
              })}
              {spacer(sorted.length - end)}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
