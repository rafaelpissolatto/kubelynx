import type { ErrorSeverity } from '../lib/flowErrors'

// Fill tells the severities apart without color: warning is an outline,
// critical is solid with the "!" knocked out.
const TRIANGLE = 'M 0 -5.5 L 6 5 L -6 5 Z'

export function ErrorGlyphShape({ severity }: { severity: ErrorSeverity }) {
  const critical = severity === 'critical'
  return (
    <g className={`error-glyph error-glyph--${severity}`}>
      <path
        d={TRIANGLE}
        fill={critical ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinejoin="round"
      />
      <path
        d="M 0 -2 V 1.5 M 0 3.3 V 3.4"
        className={critical ? 'error-glyph__mark--knockout' : undefined}
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
      />
    </g>
  )
}

// Decorative: the text beside it, or the element's title, says the same.
export function ErrorIcon({ severity }: { severity: ErrorSeverity }) {
  return (
    <svg className="error-icon" width={12} height={12} viewBox="-7 -7 14 14" aria-hidden="true" focusable="false">
      <ErrorGlyphShape severity={severity} />
    </svg>
  )
}
