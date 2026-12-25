import { useCallback, useEffect, useRef, useState } from 'react'
import { copyText } from '../lib/copyText'
import { restoreFocus, useDismiss, type DismissReason } from '../lib/useDismiss'

const COPIED_MS = 2500

interface CopyLinkProps {
  // The link to the view on screen, read when the button is pressed.
  getLink: () => string
}

// Copies a link to the current view (issue #124). When the browser won't let
// the page copy, the link is shown selected, ready to copy by hand.
export function CopyLink({ getLink }: CopyLinkProps) {
  // When the last copy succeeded; a time, so copying again restarts the timer.
  const [copiedAt, setCopiedAt] = useState<number | null>(null)
  const [manualLink, setManualLink] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const fieldRef = useRef<HTMLInputElement>(null)

  const dismiss = useCallback((reason: DismissReason) => {
    setManualLink(null)
    restoreFocus(buttonRef.current, reason)
  }, [])
  useDismiss(rootRef, manualLink !== null, dismiss)

  useEffect(() => {
    if (copiedAt === null) return
    const id = setTimeout(() => setCopiedAt(null), COPIED_MS)
    return () => clearTimeout(id)
  }, [copiedAt])

  useEffect(() => {
    if (manualLink === null) return
    fieldRef.current?.focus()
    fieldRef.current?.select()
  }, [manualLink])

  async function handleClick() {
    const link = getLink()
    const copied = await copyText(link)
    setCopiedAt(copied ? Date.now() : null)
    setManualLink(copied ? null : link)
  }

  return (
    <div className="copy-link" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="header-control copy-link__button"
        onClick={handleClick}
        title="Copy a link to this view"
      >
        {copiedAt === null ? 'Copy link' : 'Copied'}
      </button>
      {/* Always mounted, so a screen reader announces the change. */}
      <span className="copy-link__status" role="status">
        {copiedAt !== null && 'Link copied'}
      </span>
      {manualLink !== null && (
        <div className="header-menu__panel header-menu__panel--end copy-link__panel">
          <label className="copy-link__manual">
            Your browser blocked copying. Copy the link from here:
            <input
              ref={fieldRef}
              className="copy-link__field"
              readOnly
              value={manualLink}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
        </div>
      )}
    </div>
  )
}
