import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
// `vite --mode fixtures` (npm run dev:fixtures) answers /api from
// web/fixtures instead of a backend (issue #125).
// The plugin is imported only in that mode, so `dev` and `build` don't
// load it at all.
export default defineConfig(async ({ mode }) => {
  const fixtures = mode === 'fixtures'
  const fixturesPlugin = fixtures ? (await import('./fixtures/plugin.ts')).fixturesPlugin : undefined
  return {
    plugins: fixturesPlugin ? [react(), fixturesPlugin()] : [react()],
    server: {
      proxy: fixtures
        ? undefined
        : {
            // Forwards to `go run ./cmd/kubelynx` during local development.
            '/api': 'http://localhost:8080',
            '/auth': 'http://localhost:8080',
          },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      // Vitest stubs CSS to '' by default (even `?raw`); App.css.test.ts reads
      // the real stylesheet to guard the shared chip selector groups (#87).
      css: { include: [/\/src\/App\.css\b/] },
      // jsdom + user-event component tests are slow on a loaded CI runner.
      testTimeout: 20000,
    },
  }
})
