import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { fakeWorkerFor } from './fakeWorker'

// Assigned rather than stubbed, so a test's vi.unstubAllGlobals() keeps it.
// A plain function, so that `new` hands back whichever fake it returns.
Object.assign(globalThis, {
  Worker: function (url: string | URL) {
    return fakeWorkerFor(url)
  },
})

// No `globals: true`, so Testing Library can't register this itself.
afterEach(() => {
  cleanup()
})
