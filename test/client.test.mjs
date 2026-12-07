import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { renderMarkdown } from '../lib/markdown.js'

const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const instrumented = source.replace('  function AnnotatorPanel', '  window.__paMarkdown = renderMarkdown\n  function AnnotatorPanel')
const React = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  useState: value => [value, () => {}],
  useRef: value => ({ current: value }),
  useEffect: () => {},
}

function loadBundle() {
  const calls = []
  const slots = []
  const serviceTabs = { register: () => () => {}, effect: () => {} }
  const sidebarRightTabs = { register: definition => { calls.push(['tab', definition]); return () => {} } }
  const context = {
    window: {},
    TextEncoder,
    btoa,
    atob,
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: {} }) }),
    console,
    setTimeout,
    clearTimeout,
  }
  context.window.__ModuleLoader__ = { load: ({ factory }) => {
    context.window.bundle = factory(name => {
      if (name === 'react') return React
      throw new Error(`unexpected require ${name}`)
    })
  } }
  vm.runInNewContext(instrumented, context)
  const bundle = context.window.bundle
  bundle.apply({
    effect: fn => fn(),
    locale: { register: () => () => {}, bind: () => key => key },
    slots: {
      inject: (name, fn) => { slots.push(name); return fn() },
      register: (definition, Component) => { calls.push(['slot', definition, Component]); return () => {} },
    },
    inject: (names, callback) => callback({ sidebarRightTabs, effect: () => {} }),
  })
  return { calls, slots, context }
}

test('client bundle registers the four required seats', () => {
  const { calls, slots } = loadBundle()
  assert.deepEqual(slots, [
    'sidebar.panellist', 'main', 'sidebar.right.pane.tab', 'sidebar.right.pane.tab.title',
  ])
  const definitions = calls.filter(([kind]) => kind === 'slot').map(([, definition]) => definition)
  assert.equal(definitions[0].id, 'dsh-proto-annotator')
  assert.equal(definitions[0].name, 'sidebar.panellist')
  assert.equal(definitions[0].order, 900)
  assert.equal(definitions[1].key, 'dsh-proto-annotator')
  assert.equal(definitions[2].key, 'proto-annotations')
  assert.equal(definitions[3].key, 'proto-annotations')
  const tab = calls.find(([kind]) => kind === 'tab')[1]
  assert.equal(tab.id, 'proto-annotations')
  assert.equal(tab.kind, 'proto-annotations')
  assert.ok(Array.isArray(tab.guide))
})

test('client Markdown is byte-identical to the host renderer', () => {
  const { context } = loadBundle()
  const sidecar = {
    page: { path: '/abs/原型-demo.html', relPath: '原型-demo.html', revision: 'a1b2c3d4e5f60718', viewport: { w: 1920, h: 1080 } },
    items: [
      {
        kind: 'modify', status: 'open', comment: '把按钮文案改成「提交」',
        target: { mode: 'element', selector: 'button.submit', fingerprint: { component: '按钮', text: '提交审批' }, rect: { x: 320, y: 180, w: 140, h: 32 }, viewport: { w: 1920, h: 1080 } },
      },
      {
        kind: 'add', status: 'applied', comment: '补提示条',
        target: { mode: 'region', region: { x: 100, y: 200, w: 400, h: 120, covers: ['div.card', 'div.alert'] }, viewport: { w: 1920, h: 1080 } },
      },
    ],
  }
  assert.equal(context.window.__paMarkdown(sidecar), renderMarkdown(sidecar))
  assert.match(context.window.__paMarkdown(sidecar), /## 2\. \[新增\] 框选区域 100,200 400×120 — 已处理/)
})

