import { DEFAULT_FOCUS_DEPTH, HOP_DEPTHS, type FocusDepth, type HopDepth } from './reachability'

const FOCUS_DEPTH_STORAGE_KEY = 'kubelynx.focusDepth'

function hopDepth(value: unknown, fallback: HopDepth): HopDepth {
  return HOP_DEPTHS.find((depth) => depth === value) ?? fallback
}

// Persisted next to focus mode (lib/graphEmphasis.ts), with the same
// fall-back-to-default on any storage or parse failure.
export function loadFocusDepth(): FocusDepth {
  try {
    const stored = JSON.parse(localStorage.getItem(FOCUS_DEPTH_STORAGE_KEY) ?? 'null')
    return {
      upstream: hopDepth(stored?.upstream, DEFAULT_FOCUS_DEPTH.upstream),
      downstream: hopDepth(stored?.downstream, DEFAULT_FOCUS_DEPTH.downstream),
    }
  } catch {
    return DEFAULT_FOCUS_DEPTH
  }
}

export function saveFocusDepth(depth: FocusDepth): void {
  try {
    localStorage.setItem(FOCUS_DEPTH_STORAGE_KEY, JSON.stringify(depth))
  } catch {
    // Persistence is a nice-to-have.
  }
}
