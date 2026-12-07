/**
 * Brief, copy-on-write flow, and loose page resolution.
 *
 * These cover the pieces the chat flow depends on: a self-contained brief, the
 * copy whose original must stay byte-identical, and accepting the page names a
 * person actually types.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { handle, PREFIX } from '../lib/routes.js'
import { resolvePageLoose } from '../lib/paths.js'
import { findOrigin } from '../lib/bundle.js'

const baseDeps = (root, extra = {}) => ({
  roots: [root], cwd: root, fs, io: fs.promises,
  maxHtmlBytes: 1024 * 1024, maxPages: 50,
  overlay: { js: '', css: '' },
  ...extra,
})

const call = async (method, url, { query = {}, body = null, deps, headers = {} } = {}) => {
  const response = await handle(method, PREFIX + url, query, body, { ...deps, headers })
  return { status: response.status, payload: JSON.parse(response.body) }
}

const sameOrigin = { 'sec-fetch-site': 'same-origin' }

async function project() {
  const root = await mkdtemp(path.join(tmpdir(), 'pa-brief-'))
  await writeFile(path.join(root, '原型.html'), '<h1>演示</h1>\n<button class="submit">提交审批</button>\n<p>第二段</p>\n')
  return root
}

const upsert = (root, page, item) => call('POST', '/api/spec', {
  body: { page, op: 'upsert', item },
  deps: baseDeps(root),
  headers: sameOrigin,
})

const element = (overrides = {}) => ({
  kind: 'modify',
  comment: '按钮改实心主色',
  target: {
    mode: 'element',
    selector: 'button.submit',
    fingerprint: { tag: 'button', text: '提交审批' },
    rect: { x: 320, y: 180, w: 140, h: 32 },
    viewport: { w: 1920, h: 1080 },
  },
  ...overrides,
})

test('brief is self-contained: origin file, line, snippet, requested change', async () => {
  const root = await project()
  const page = path.join(root, '原型.html')
  await upsert(root, page, element())
  const result = await call('GET', '/api/brief', { query: { page, format: 'md' }, deps: baseDeps(root) })
  assert.equal(result.status, 200)
  const data = result.payload.data
  const markdown = data.markdown
  assert.match(markdown, /# 原型修改单 — /)
  assert.match(markdown, /- 改这个文件：/)
  assert.match(markdown, /- 位置：第 2 行/)
  assert.match(markdown, /<button class="submit">提交审批<\/button>/)
  assert.match(markdown, /- 改为：按钮改实心主色/)
  assert.equal(data.total, 1)
  assert.ok(Buffer.byteLength(markdown) < 4096)
})

test('brief hides handled entries unless status=all', async () => {
  const root = await project()
  const page = path.join(root, '原型.html')
  await upsert(root, page, element())
  const stored = await call('GET', '/api/spec', { query: { page }, deps: baseDeps(root) })
  const id = stored.payload.data.items[0].id
  await call('POST', '/api/spec', {
    body: { page, op: 'status', id, status: 'applied' },
    deps: baseDeps(root),
    headers: sameOrigin,
  })
  const openOnly = await call('GET', '/api/brief', { query: { page }, deps: baseDeps(root) })
  assert.equal(openOnly.payload.data.total, 0)
  assert.match(openOnly.payload.data.markdown, /没有待处理的标注/)
  const all = await call('GET', '/api/brief', { query: { page, status: 'all' }, deps: baseDeps(root) })
  assert.equal(all.payload.data.total, 1)
  assert.match(all.payload.data.markdown, /- 状态：已处理/)
})

test('save writes the brief under the workspace and never overwrites', async () => {
  const root = await project()
  const page = path.join(root, '原型.html')
  await upsert(root, page, element())
  const first = await call('POST', '/api/brief/save', { body: { page }, deps: baseDeps(root), headers: sameOrigin })
  assert.equal(first.status, 200)
  const file = first.payload.data.file
  assert.ok(file.includes(path.join('任务', '原型修改单')))
  const text = await readFile(file, 'utf8')
  assert.match(text, /- 改为：按钮改实心主色/)
  const second = await call('POST', '/api/brief/save', { body: { page }, deps: baseDeps(root), headers: sameOrigin })
  assert.notEqual(second.payload.data.file, file)
  assert.equal((await readdir(path.dirname(file))).length, 2)
})

test('save refuses when there is nothing left to change', async () => {
  const root = await project()
  const page = path.join(root, '原型.html')
  const result = await call('POST', '/api/brief/save', { body: { page }, deps: baseDeps(root), headers: sameOrigin })
  assert.equal(result.status, 400)
  assert.match(result.payload.error.message, /没有待处理的标注/)
})

test('page names resolve as relative path and bare file name', async () => {
  const root = await project()
  const meta = resolvePageLoose([root], '原型.html', { fs })
  assert.equal(path.basename(meta.path), '原型.html')
  const nested = path.join(root, '原型库', '审批')
  fs.mkdirSync(nested, { recursive: true })
  fs.writeFileSync(path.join(nested, '首页.html'), '<button class="save">保存</button>')
  const relative = resolvePageLoose([root], '原型库/审批/首页.html', { fs })
  assert.equal(path.basename(relative.path), '首页.html')
  assert.throws(() => resolvePageLoose([root], './不存在.html', { fs }), /页面不存在|找到多个/)
})

test('open copies the page, keeps the original untouched, and maps back', async () => {
  const root = await project()
  const page = path.join(root, '原型.html')
  const before = createHash('sha256').update(fs.readFileSync(page)).digest('hex')
  const result = await call('POST', '/api/open', { body: { page }, deps: baseDeps(root, { host: '127.0.0.1:59870' }), headers: sameOrigin })
  assert.equal(result.status, 200, JSON.stringify(result.payload))
  const data = result.payload.data
  const realPage = fs.realpathSync(page)
  assert.notEqual(data.copyPath, realPage)
  assert.match(data.url, /^http:\/\/127\.0\.0\.1:59870\/proto-annotate\/site\//)
  assert.ok(fs.existsSync(data.copyPath))
  const after = createHash('sha256').update(fs.readFileSync(page)).digest('hex')
  assert.equal(after, before, 'original prototype must not change')
  const origin = findOrigin(root, data.copyPath, fs)
  assert.equal(origin.originPath, realPage)
})

test('open reuses an existing copy instead of copying twice', async () => {
  const root = await project()
  const page = path.join(root, '原型.html')
  const first = await call('POST', '/api/open', { body: { page }, deps: baseDeps(root, { host: '127.0.0.1:1' }), headers: sameOrigin })
  const copy = first.payload.data.copyPath
  const second = await call('POST', '/api/open', { body: { page: copy }, deps: baseDeps(root, { host: '127.0.0.1:1' }), headers: sameOrigin })
  assert.equal(second.payload.data.copyPath, fs.realpathSync(copy))
})

test('brief points at the original file when reading an annotation copy', async () => {
  const root = await project()
  const page = path.join(root, '原型.html')
  const opened = await call('POST', '/api/open', { body: { page }, deps: baseDeps(root, { host: '127.0.0.1:1' }), headers: sameOrigin })
  const copy = opened.payload.data.copyPath
  await upsert(root, copy, element())
  const result = await call('GET', '/api/brief', { query: { page: copy, format: 'md' }, deps: baseDeps(root) })
  assert.equal(result.status, 200)
  const markdown = result.payload.data.markdown
  const realPage = fs.realpathSync(page)
  assert.ok(markdown.includes(`- 改这个文件：${realPage}`), markdown)
  assert.match(markdown, /- 标注副本（只看不改）：/)
})

test('link returns the browser address of a page without copying it', async () => {
  const root = await project()
  const page = path.join(root, '原型.html')
  const result = await call('GET', '/api/link', {
    query: { page: '原型.html' },
    deps: baseDeps(root, { host: '127.0.0.1:59870' }),
  })
  assert.equal(result.status, 200, JSON.stringify(result.payload))
  assert.match(result.payload.data.url, /^http:\/\/127\.0\.0\.1:59870\/proto-annotate\/site\//)
  assert.equal(path.basename(result.payload.data.path), '原型.html')
})

test('link reports a friendly error for an unknown page', async () => {
  const root = await project()
  const result = await call('GET', '/api/link', { query: { page: '没有这个.html' }, deps: baseDeps(root) })
  assert.ok([400, 404].includes(result.status), String(result.status))
  assert.match(result.payload.error.message, /页面不存在/)
})
