import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { FakeWorker } from './fakeWorker'

// Assigned rather than stubbed, so a test's vi.unstubAllGlobals() keeps it.
Object.assign(globalThis, { Worker: FakeWorker })

// No `globals: true`, so Testing Library can't register this itself.
afterEach(() => {
  cleanup()
})
