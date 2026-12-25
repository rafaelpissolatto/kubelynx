import type { SourceFilter } from '../lib/topology'

interface SourceSelectorProps {
  sources: SourceFilter[]
  selected: SourceFilter
  onChange: (source: SourceFilter) => void
}

const LABELS: Record<string, string> = {
  beyla: 'Beyla',
  istio: 'Istio',
}

function label(source: SourceFilter): string {
  return LABELS[source] ?? source
}

// Mirrors ProtocolFilter's structure/styling (GUD-001): a chip group where
// clicking a chip calls back with the chosen value. Renders nothing when
// there's nothing to switch to: no source has data (also the state before
// /api/sources answers), or the only one that does is already active.
//
// The active source can be one without data, from a link or an old bookmark
// (issue #145). It's then shown as such, beside the way out. Only a source
// this UI knows: anything can be in a URL.
export function SourceSelector({ sources, selected, onChange }: SourceSelectorProps) {
  const active = sources.includes(selected)
  if (sources.length === 0 || (sources.length === 1 && active)) return null
  const options = !active && Object.hasOwn(LABELS, selected) ? [selected, ...sources] : sources

  return (
    <div className="source-selector" role="group" aria-label="Metrics source">
      {options.map((source) => (
        <button
          key={source}
          type="button"
          className="source-selector__chip"
          aria-pressed={source === selected}
          onClick={() => onChange(source)}
        >
          {label(source)}
          {!sources.includes(source) && ' (no data)'}
        </button>
      ))}
    </div>
  )
}
