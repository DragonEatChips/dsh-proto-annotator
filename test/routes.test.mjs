import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeRoot } from './helpers.mjs'
import { encodeToken } from '../lib/paths.js'
import { handle } from '../lib/routes.js'

async function project() {
  const root = await makeRoot()
  fs.mkdirSync(path.join(root, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(root, '原型-demo.html'), '<!doctype html><html lang="zh-CN"><head><title>演示</title></head><body><button class="submit">提交审批</button></body></html>')
  fs.writeFileSync(path.join(root, 'pages', 'child.html'), '<html><head></head><body>child</body></html>')
  fs.writeFileSync(path.join(root, 'app.css'), 'body { color: #000 }')
  fs.writeFileSync(path.join(root, 'big.html'), `<html><body>${'x'.repeat(4096)}</body></html>`)
  return root
}

function baseDeps(root, extra = {}) {
  return {
    roots: [root], fs, io: fs.promises,
    maxHtmlBytes: 1024, maxPages: 50,
    overlay: { js: '/* overlay */', css: '/* overlay css */' },
    ...extra,
  }
}

async function call(request, query, body, deps) {
  const url = new URL(request.url)
  return handle(request.method, url.pathname, query, body, { ...deps, headers: request.headers })
}

test('an oversized single annotation is rejected with 413', async () => {
  const root = await project()
  const page = path.join(root, '原型-demo.html')
  const huge = 'x'.repeat(300 * 1024)
  const result = await handle('POST', '/proto-annotate/api/spec', {}, {
    page,
    op: 'upsert',
    item: { kind: 'modify', comment: huge, target: { mode: 'region', region: { x: 0, y: 0, w: 10, h: 10 } } },
  }, baseDeps(root))
  assert.equal(result.status, 413)
  assert.match(JSON.parse(result.body).error.message, /单条标注过大/)
})

test('mounting accepts one html file and mounts its directory', async () => {
  const root = await project()
  const page = path.join(root, '原型-demo.html')
  const result = await handle('POST', '/proto-annotate/api/mount', {}, { path: page }, baseDeps(root, { cwd: root }))
  assert.equal(result.status, 200, result.body)
  const data = JSON.parse(result.body).data
  assert.equal(data.dir, fs.realpathSync(root))
  assert.ok(data.mounts.includes(fs.realpathSync(root)))

  const other = path.join(root, 'app.css')
  const rejected = await handle('POST', '/proto-annotate/api/mount', {}, { path: other }, baseDeps(root, { cwd: root }))
  assert.equal(rejected.status, 400)
  assert.match(JSON.parse(rejected.body).error.message, /只能挂载目录或 \.html 文件/)
})

test('GET /api/pages returns roots and pages', async () => {
  const root = await project()
  const request = new Request('http://127.0.0.1/proto-annotate/api/pages')
  const response = await call(request, {}, null, baseDeps(root))
  assert.equal(response.status, 200)
  const payload = JSON.parse(response.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.data.roots.length, 1)
  assert.deepEqual(payload.data.pages.map(page => page.relPath).sort(), ['pages/child.html', '原型-demo.html'])
})

test('GET /api/pages returns absolute site urls derived from the request host', async () => {
  const root = await project()
  const request = new Request('http://127.0.0.1:59870/proto-annotate/api/pages', {
    headers: { host: '127.0.0.1:59870', 'x-forwarded-proto': 'http' },
  })
  const response = await call(request, {}, null, baseDeps(root))
  assert.equal(response.status, 200)
  const payload = JSON.parse(response.body)
  const demo = payload.data.pages.find(page => page.relPath === '原型-demo.html')
  assert.ok(demo.url.startsWith('http://127.0.0.1:59870/proto-annotate/site/'), demo.url)
  assert.ok(demo.url.endsWith('/%E5%8E%9F%E5%9E%8B-demo.html?pa=1'), demo.url)
})

test('GET /api/spec returns an empty document for a page without sidecar', async () => {
  const root = await project()
  const page = path.join(root, '原型-demo.html')
  const request = new Request(`http://127.0.0.1/proto-annotate/api/spec?page=${encodeURIComponent(page)}`)
  const response = await call(request, { page }, null, baseDeps(root))
  assert.equal(response.status, 200)
  const data = JSON.parse(response.body).data
  assert.deepEqual(data.items, [])
  assert.equal(data.existed, false)
  assert.equal(data.page.relPath, '原型-demo.html')
  assert.match(data.page.revision, /^[0-9a-f]{16}$/)
})

test('POST /api/spec enforces same-origin, size limit and JSON body', async () => {
  const root = await project()
  const page = path.join(root, '原型-demo.html')
  const deps = baseDeps(root)
  const body = { page, op: 'upsert', item: { kind: 'add', comment: '加提示', target: { mode: 'region', region: { x: 10, y: 20, w: 100, h: 50 }, viewport: { w: 1920, h: 1080 } } } }
  const same = new Request('http://127.0.0.1/proto-annotate/api/spec', {
    method: 'POST', headers: { origin: 'http://127.0.0.1', 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const ok = await call(same, {}, body, { ...deps, host: '127.0.0.1' })
  assert.equal(ok.status, 200)
  assert.equal(JSON.parse(ok.body).data.items.length, 1)

  // The desktop shell (`dsh-app://app/`) proxies relative calls into this
  // server with its own Origin and a loopback Host, so it must stay allowed.
  const shell = new Request('http://127.0.0.1/proto-annotate/api/spec', {
    method: 'POST', headers: { origin: 'dsh-app://app', 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const shellOk = await call(shell, {}, body, { ...deps, host: '127.0.0.1:59870' })
  assert.equal(shellOk.status, 200)

  const cross = new Request('http://127.0.0.1/proto-annotate/api/spec', {
    method: 'POST', headers: { origin: 'http://evil.test' }, body: JSON.stringify(body),
  })
  const denied = await call(cross, {}, body, deps)
  assert.equal(denied.status, 403)
  assert.match(JSON.parse(denied.body).error.message, /^跨站请求被拒绝（origin=http:\/\/evil\.test/)

  const metadata = new Request('http://127.0.0.1/proto-annotate/api/spec', {
    method: 'POST', headers: { 'sec-fetch-site': 'cross-site' }, body: JSON.stringify(body),
  })
  assert.equal((await call(metadata, {}, body, deps)).status, 403)

  // Inside the shell the browser still reports `cross-site` for a dsh-app page
  // calling http://127.0.0.1, so that header alone must not veto a first-party
  // request that carries an allowed Origin.
  const shellCross = new Request('http://127.0.0.1/proto-annotate/api/spec', {
    method: 'POST',
    headers: { origin: 'dsh-app://app', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  assert.equal((await call(shellCross, {}, body, { ...deps, host: '127.0.0.1:59870' })).status, 200)

  // A sandboxed webview reports `Origin: null`; the loopback Host proves it is local.
  const nullOrigin = new Request('http://127.0.0.1/proto-annotate/api/spec', {
    method: 'POST',
    headers: { origin: 'null', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  assert.equal((await call(nullOrigin, {}, body, { ...deps, host: '127.0.0.1:59870' })).status, 200)

  // localhost and 127.0.0.1 are the same machine even when ports differ.
  const localhost = new Request('http://127.0.0.1/proto-annotate/api/spec', {
    method: 'POST',
    headers: { origin: 'http://localhost:59870', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  assert.equal((await call(localhost, {}, body, { ...deps, host: '127.0.0.1:59870' })).status, 200)

  const large = new Request('http://127.0.0.1/proto-annotate/api/spec', {
    method: 'POST', headers: { origin: 'http://127.0.0.1' }, body: '{}',
  })
  assert.equal((await call(large, {}, body, baseDeps(root, { bodyBytes: 2 * 1024 * 1024, host: '127.0.0.1' }))).status, 413)

  const broken = new Request('http://127.0.0.1/proto-annotate/api/spec', {
    method: 'POST', headers: { origin: 'http://127.0.0.1' }, body: '{',
  })
  assert.equal((await call(broken, {}, '{', { ...deps, host: '127.0.0.1' })).status, 400)
})

test('404/400 for missing pages and malformed tokens', async () => {
  const root = await project()
  const deps = baseDeps(root)
  const missing = new Request(`http://127.0.0.1/proto-annotate/api/spec?page=${encodeURIComponent(path.join(root, 'nope.html'))}`)
  assert.equal((await call(missing, { page: path.join(root, 'nope.html') }, null, deps)).status, 404)
  const badToken = new Request('http://127.0.0.1/proto-annotate/site/***/app.css')
  assert.equal((await call(badToken, {}, null, deps)).status, 400)
  const unknown = new Request('http://127.0.0.1/proto-annotate/nope')
  assert.equal((await call(unknown, {}, null, deps)).status, 404)
})

test('site route injects the overlay exactly once and keeps page content', async () => {
  const root = await project()
  const token = encodeToken(root)
  const deps = baseDeps(root)
  const url = `http://127.0.0.1/proto-annotate/site/${token}/原型-demo.html`
  const request = new Request(url)
  const response = await call(request, {}, null, deps)
  assert.equal(response.status, 200)
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8')
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.match(response.body, /<title>演示<\/title>/)
  assert.match(response.body, /__PA_PAGE__=/)
  assert.match(response.body, /data-pa-annotator="style"/)
  assert.equal(response.body.match(/overlay\.js/g).length, 1)
  assert.equal(response.body.match(/data-pa-annotator/g).length, 3)
  assert.match(response.body, /"rel":"原型-demo\.html"/)
})

test('site route serves assets with mime type and refuses escapes and oversize HTML', async () => {
  const root = await project()
  const token = encodeToken(root)
  const deps = baseDeps(root)
  const css = await call(new Request(`http://127.0.0.1/proto-annotate/site/${token}/app.css`), {}, null, deps)
  assert.equal(css.status, 200)
  assert.equal(css.headers['content-type'], 'text/css; charset=utf-8')
  assert.equal(String(css.body), 'body { color: #000 }')
  // A single percent-encoded separator survives URL parsing, so the route sees
  // the traversal and the resolver must refuse it.
  const escape = await handle('GET', `/proto-annotate/site/${token}/..%2F..%2Fetc%2Fhosts`, {}, null, deps)
  assert.equal(escape.status, 403)
  const big = await call(new Request(`http://127.0.0.1/proto-annotate/site/${token}/big.html`), {}, null, deps)
  assert.equal(big.status, 413)
})

test('overlay assets come from deps and missing sources are a 500', async () => {
  const root = await project()
  const deps = baseDeps(root)
  const js = await call(new Request('http://127.0.0.1/proto-annotate/overlay.js'), {}, null, deps)
  assert.equal(js.status, 200)
  assert.equal(js.body, '/* overlay */')
  const css = await call(new Request('http://127.0.0.1/proto-annotate/overlay.css'), {}, null, deps)
  assert.equal(css.body, '/* overlay css */')
  const missing = await call(new Request('http://127.0.0.1/proto-annotate/overlay.js'), {}, null, baseDeps(root, { overlay: {} }))
  assert.equal(missing.status, 500)
})
