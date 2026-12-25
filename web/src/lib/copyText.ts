// Copies text, returning whether it worked. navigator.clipboard only exists
// in a secure context, and KubeLynx is often served over plain http inside a
// cluster, so the older execCommand is the fallback there.
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Refused (permissions, focus): try the fallback.
  }
  const focused = document.activeElement
  const selection = document.getSelection()
  const selected = selection?.rangeCount ? selection.getRangeAt(0) : null
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  field.style.cssText = 'position:fixed;top:0;opacity:0'
  document.body.append(field)
  field.focus({ preventScroll: true })
  field.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    field.remove()
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
    if (selected) {
      selection?.removeAllRanges()
      selection?.addRange(selected)
    }
  }
}
