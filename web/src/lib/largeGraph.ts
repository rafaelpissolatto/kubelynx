// Where the graph trades something for staying responsive (issue #126).

// Above this many boxes (Workloads and namespace bands), only what is in
// view is in the DOM. Off-screen Workloads then leave the Tab order (search
// still reaches them), so graphs small enough not to need it keep them all.
export const CULL_ABOVE_NODES = 100

// Above this many drawn flows, the 'auto' traffic animation is off: the
// browser moves every dot on the main thread, on every frame.
export const ANIMATE_UP_TO_FLOWS = 300

// Once off, it takes this few flows to come back on, so a graph hovering
// around the limit doesn't add and remove every dot on each refresh.
export const ANIMATE_AGAIN_AT_FLOWS = 270

// `before` is the last decision for the same graph, null for its first.
export function autoAnimates(drawnFlows: number, before: boolean | null): boolean {
  return drawnFlows <= (before === false ? ANIMATE_AGAIN_AT_FLOWS : ANIMATE_UP_TO_FLOWS)
}
