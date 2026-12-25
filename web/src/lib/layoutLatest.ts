// Enough for a refresh or two landing during a layout; past that the caller
// gets the last result rather than waiting forever.
export const MAX_LAYOUTS = 3

// A layout takes a while (it runs in a worker), so its input can be out of
// date by the time it is done. This lays out again with the newer input
// instead, and returns the result with the input it was made from.
export async function layoutLatest<Input, Result>(
  latest: () => Input,
  layout: (input: Input) => Promise<Result>,
  same: (a: Input, b: Input) => boolean = Object.is,
): Promise<{ input: Input; result: Result }> {
  for (let tries = 1; ; tries++) {
    const input = latest()
    const result = await layout(input)
    if (tries === MAX_LAYOUTS || same(input, latest())) return { input, result }
  }
}
