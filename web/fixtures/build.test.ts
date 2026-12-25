// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'

// Strings that only fixture mode has: the banner, scenario data and names.
const CANARIES = ['kubelynx-fixture-banner', 'istio-problems', 'team-01/svc-001', 'legacy/batch', 'shop/checkout']

describe('production build', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'kubelynx-build-'))
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  it('contains no fixture data or fixture-mode code', async () => {
    await build({
      root: join(import.meta.dirname, '..'),
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    })

    const files = readdirSync(outDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const content = readFileSync(join(file.parentPath, file.name), 'utf8')
      for (const canary of CANARIES) {
        expect([file.name, canary, content.includes(canary)]).toEqual([file.name, canary, false])
      }
    }
  }, 60_000)
})
