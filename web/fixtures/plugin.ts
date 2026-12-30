// Fixture mode's Vite plugin (issue #125): glue between the dev server and
// the fixture server (server.ts). Registered only by `vite --mode fixtures`
// (npm run dev:fixtures), and only for the dev server, so a production
// build never loads it.
import type { Plugin } from 'vite'
import { DEFAULT_SCENARIO, SCENARIOS, createFixtureServer } from './server.ts'

// The banner reads ?fixture= in the page, since the served HTML is the
// same for every scenario. It's plain DOM so the app's code doesn't change.
const BANNER_SCRIPT = `
(() => {
  const scenarios = ${JSON.stringify(SCENARIOS)};
  const name = new URLSearchParams(location.search).get('fixture') || ${JSON.stringify(DEFAULT_SCENARIO)};
  const known = scenarios.includes(name);
  const banner = document.createElement('div');
  banner.id = 'kubelynx-fixture-banner';
  banner.textContent = known
    ? 'Fixture: ' + name
    : 'Unknown fixture "' + name + '" (valid: ' + scenarios.join(', ') + ')';
  banner.title = 'Fixture mode: /api is answered from web/fixtures, not a cluster. Pick another with ?fixture=';
  Object.assign(banner.style, {
    // Bottom centre: clear of the zoom controls and the flows panel.
    position: 'fixed', left: '50%', bottom: '8px', transform: 'translateX(-50%)', zIndex: '2147483647',
    padding: '2px 8px', borderRadius: '4px', font: '12px/18px system-ui, sans-serif',
    background: known ? '#7c3aed' : '#b91c1c', color: '#fff', pointerEvents: 'none', opacity: '0.9',
  });
  document.body.append(banner);
})();
`

export function fixturesPlugin(): Plugin {
  const fixtures = createFixtureServer()
  return {
    name: 'kubelynx-fixtures',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const response = fixtures.handle({ url: req.url ?? '/', method: req.method, referer: req.headers.referer })
        if (response === null) return next()
        res.statusCode = response.status
        res.setHeader('Content-Type', response.contentType)
        res.setHeader('Cache-Control', 'no-store')
        for (const [name, value] of Object.entries(response.headers ?? {})) res.setHeader(name, value)
        res.end(response.body)
      })
    },
    transformIndexHtml() {
      return [{ tag: 'script', children: BANNER_SCRIPT, injectTo: 'body' }]
    },
  }
}
