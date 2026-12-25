import { useState } from 'react'
import { autoAnimates } from './largeGraph'

// What 'auto' traffic animation does for the graph on screen. `drawnFlows`
// is null while there is none, which forgets the last decision.
export function useAutoAnimation(drawnFlows: number | null): boolean {
  const [before, setBefore] = useState<boolean | null>(null)
  const animates = drawnFlows === null ? null : autoAnimates(drawnFlows, before)
  // Set while rendering: React renders again at once, before anything shows.
  if (animates !== before) setBefore(animates)
  return animates ?? false
}
