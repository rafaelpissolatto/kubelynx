import { flowLabel, isMaskedFlow, type Flow } from '../lib/topology'
import { formatRate } from '../lib/format'
import { mtlsDescription, mtlsStatusText, securityGlyphVariant } from '../lib/flowSecurity'
import { errorPercentText, errorRateText, outcomeRows } from '../lib/flowErrors'
import { SecurityIcon } from './SecurityGlyph'
import { isMergedFlow } from '../lib/namespaceCollapse'

interface FlowDetailPanelProps {
  flow: Flow | null
}

export function FlowDetailPanel({ flow }: FlowDetailPanelProps) {
  if (!flow) {
    return (
      <div className="flow-detail flow-detail--empty">
        Select a flow to see the PromQL query behind it.
      </div>
    )
  }

  // Istio flows only (issue #90): a Beyla flow has no security value, so no
  // row at all rather than "unknown".
  const mtls = mtlsStatusText(flow)
  const glyph = securityGlyphVariant(flow)
  const outcomes = outcomeRows(flow)

  return (
    <div className="flow-detail">
      <div className="flow-detail__title">
        {flowLabel(flow)}
      </div>
      <div className="flow-detail__meta">
        {isMergedFlow(flow)
          ? `${flow.underlying.length} ${flow.underlying.length === 1 ? 'flow' : 'flows'} merged`
          : [flow.protocol, flow.port].filter(Boolean).join(' · ') || 'unknown protocol/port'}{' '}
        · {formatRate(flow.rate, flow.metric)}
      </div>
      {mtls !== null && (
        <div className="flow-detail__security" title={mtlsDescription(flow) ?? undefined}>
          {glyph && <SecurityIcon variant={glyph} />}
          mTLS: {mtls}
        </div>
      )}
      {flow.outcomes && (
        <div className="flow-detail__errors">
          <div>
            Errors: {errorRateText(flow)}/s ({errorPercentText(flow)})
          </div>
          <ul className="flow-detail__outcomes" aria-label="Responses by outcome">
            {outcomes.map((row) => (
              <li key={row.outcome} className={row.error ? 'flow-detail__outcome flow-detail__outcome--error' : 'flow-detail__outcome'}>
                <span>{row.label}</span>
                <span>{formatRate(row.rate, 'requests')}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {isMergedFlow(flow) ? (
        <p className="flow-detail__note">Select one of its flows above to see the PromQL query behind it.</p>
      ) : isMaskedFlow(flow) ? (
        <p className="flow-detail__note">
          No PromQL query here: one end is in a namespace you don&apos;t have access to, and the query would name it.
        </p>
      ) : (
        <pre className="flow-detail__query">{flow.query}</pre>
      )}
    </div>
  )
}
