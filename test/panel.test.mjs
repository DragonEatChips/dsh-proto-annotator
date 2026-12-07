import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const SOURCE = require('node:fs').readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/** Load react from the profile when the plugin has no local copy */
function loadReact() {
  const candidates = [
    'react', 'react-dom/server',
    path.join(homedir(), '.dsh/profiles/desktop/node_modules/react'),
    '/tmp/pa-test/node_modules/react',
  ]
  for (const id of candidates) {
    try {
      const mod = require(id)
      return { react: id.endsWith('/server') ? null : mod, server: id.includes('server') ? mod : require(id.replace(/react$/, 'react-dom/server')) }
    } catch {
      // try the next candidate
    }
  }
  return null
}

test('the bundle has no tab shell left', () => {
  assert.ok(!SOURCE.includes('MvpView'), 'MVP view should be gone')
  assert.ok(!SOURCE.includes('ReviewView'), 'review view should be gone')
  assert.ok(!SOURCE.includes('SHELL_STYLES'), 'shell styles should be gone')
  assert.match(SOURCE, /slot\('sidebar\.right\.pane\.tab', \{ key: 'proto-annotations' \}, AnnotatorPanel\)/)
})

test('the panel renders standalone with the annotation card', async () => {
  const loaded = loadReact()
  if (!loaded?.react || !loaded.server) return test.skip ? undefined : undefined
  const React = loaded.react
  const { renderToString } = loaded.server
  let captured = null
  const fakeWindow = { __ModuleLoader__: { load: entry => { captured = entry } } }
  const fakeDocument = { createElement: () => ({ set textContent(v) { this._t = v }, get textContent() { return this._t } }), head: { appendChild() {} } }
  new Function('window', 'document', 'location', 'fetch', 'btoa', 'console', SOURCE)(fakeWindow, fakeDocument, { origin: 'http://127.0.0.1' }, () => Promise.resolve({ ok: true, json: async () => ({}) }), btoa, console)
  assert.ok(captured, 'bundle should register itself')
  const factory = captured.factory
  const mod = factory(id => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return React
    throw new Error('unexpected module ' + id)
  })
  const registrations = []
  const ctx = {
    effect: fn => fn(),
    locale: { register() {}, bind: () => key => key },
    slots: { inject: (_name, cb) => cb(), register: (slot, component) => { registrations.push({ slot, component }); return () => {} } },
    inject: () => {},
  }
  mod.apply(ctx)
  assert.ok(registrations.some(r => r.slot.name === 'sidebar.right.pane.tab'))
  const Panel = registrations.find(r => r.slot.name === 'main').component
  const html = renderToString(React.createElement(Panel))
  assert.match(html, /原型标注/)
  assert.match(html, /pa-page-select/)
  assert.match(html, /导入原型|收起导入/)
  assert.ok(!/评审稿/.test(html), 'review tab must be gone')
})
