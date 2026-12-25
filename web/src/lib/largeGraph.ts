// Where the graph trades something for staying responsive (issue #126).

// Above this many boxes (Workloads and namespace bands), only what is in
// view is in the DOM. Off-screen Workloads then leave the Tab order (search
// still reaches them), so graphs small enough not to need it keep them all.
export const CULL_ABOVE_NODES = 100
