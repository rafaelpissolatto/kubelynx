import type { IssuesSummary as Summary, ProblemKind } from '../lib/flowProblems'
import { ErrorIcon } from './ErrorGlyph'
import { SecurityIcon } from './SecurityGlyph'

interface IssuesSummaryProps {
  summary: Summary
  // The count currently filtering the flows table, if any.
  active: ProblemKind | null
  onToggle: (kind: ProblemKind) => void
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// Problem flow counts beside the workload/flow count in the header, each a
// toggle that filters the flows table. A zero count is left out unless it's
// the active filter, so that filter can always be cleared from here too.
export function IssuesSummary({ summary, active, onToggle }: IssuesSummaryProps) {
  const { erroring, plaintext, worstSeverity } = summary
  if (erroring === null && plaintext === null) return null
  const showErroring = erroring !== null && (erroring > 0 || active === 'erroring')
  const showPlaintext = plaintext !== null && (plaintext > 0 || active === 'plaintext')

  if (!showErroring && !showPlaintext) {
    return <span className="issues-summary issues-summary--none">No issues</span>
  }

  return (
    <span className="issues-summary" role="group" aria-label="Problem flows">
      {showErroring && (
        <button
          type="button"
          className="issues-summary__count issues-summary__count--erroring"
          aria-pressed={active === 'erroring'}
          aria-label={plural(erroring, 'flow with errors', 'flows with errors')}
          title={active === 'erroring' ? 'Show all flows' : 'Show only flows with errors in the table'}
          onClick={() => onToggle('erroring')}
        >
          <ErrorIcon severity={worstSeverity ?? 'warning'} />
          {erroring} erroring
        </button>
      )}
      {showErroring && showPlaintext && (
        <span className="issues-summary__separator" aria-hidden="true">
          ·
        </span>
      )}
      {showPlaintext && (
        <button
          type="button"
          className="issues-summary__count issues-summary__count--plaintext"
          aria-pressed={active === 'plaintext'}
          aria-label={plural(plaintext, 'plaintext or mixed mTLS flow', 'plaintext or mixed mTLS flows')}
          title={active === 'plaintext' ? 'Show all flows' : 'Show only plaintext or mixed mTLS flows in the table'}
          onClick={() => onToggle('plaintext')}
        >
          <SecurityIcon variant="plaintext" />
          {plaintext} plaintext
        </button>
      )}
    </span>
  )
}
