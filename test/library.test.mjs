import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { handle, PREFIX } from '../lib/routes.js'
import { copyToLibrary, effectiveRoots, fileUrlToPath, importFiles, importUrl, libraryDir } from '../lib/library.js'

const baseDeps = (root, extra = {}) => ({
  roots: [root], cwd: root, fs, io: fs.promises,
  maxHtmlBytes: 1024 * 1024, maxPages: 50,
  overlay: { js: '', css: '' },
  ...extra,
})

async function project() {
  const root = await mkdtemp(path.join(tmpdir(), 'pa-lib-'))
  await writeFile(path.join(root, '原型.html'), '<h1>演示</h1>\n<button class="submit">提交审批</button>\n')
  return root
}

const call = async (method, url, { query = {}, body = null, deps, headers = {} } = {}) => {
  const response = await handle(method, PREFIX + url, query, body, { ...deps, headers })
  return { status: response.status, payload: JSON.parse(response.body) }
}

/** A stored-only zip, enough to exercise the archive path without zlib */
function makeZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const { name, content } of entries) {
    const data = Buffer.from(content)
    const nameBuf = Buffer.from(name)
    const local = Buffer.alloc(30 + nameBuf.length + data.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(0, 10)
    local.writeUInt32LE(0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    data.copy(local, 30 + nameBuf.length)
    locals.push(local)
    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(0, 12)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centrals.push(central)
    offset += local.length
  }
  const centralStart = offset
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(centralStart, 16)
  return Buffer.concat([...locals, ...centrals, end])
}

test('uploaded files land in the library and become pages', async () => {
  const root = await project()
  const result = importFiles(root, [{ path: '导入/页面.html', content: '<h1>上传的</h1>' }])
  assert.equal(result.files, 1)
  assert.ok(result.dir.includes('原型库'))
  assert.ok(effectiveRoots(root, [root]).some(dir => dir === libraryDir(root)))
  const pages = await call('GET', '/api/pages', { deps: baseDeps(root) })
  assert.equal(pages.payload.data.pages.length, 2)
  assert.ok(pages.payload.data.pages.some(page => page.path.endsWith('页面.html')))
  assert.ok(pages.payload.data.pages.some(page => page.relPath.startsWith('原型库/')))
})

test('POST /api/import stores uploaded bodies and rejects cross-site origin', async () => {
  const root = await project()
  const body = { kind: 'files', files: [{ path: 'a.html', base64: Buffer.from('<h1>A</h1>').toString('base64') }] }
  const denied = await call('POST', '/api/import', { body, deps: baseDeps(root), headers: { origin: 'http://evil.example' } })
  assert.equal(denied.status, 403)
  const accepted = await call('POST', '/api/import', { body, deps: baseDeps(root), headers: { 'sec-fetch-site': 'same-origin' } })
  assert.equal(accepted.status, 200, JSON.stringify(accepted.payload))
  assert.equal(accepted.payload.data.kind, 'files')
  assert.equal(accepted.payload.data.files, 1)
  const pages = await call('GET', '/api/pages', { deps: baseDeps(root) })
  assert.ok(pages.payload.data.pages.some(page => page.path.endsWith('a.html')))
})

test('POST /api/import unpacks a zip archive', async () => {
  const root = await project()
  const zip = makeZip([{ name: 'site/首页.html', content: '<h1>首页</h1>' }, { name: 'site/app.js', content: 'console.log(1)' }])
  const accepted = await call('POST', '/api/import', { body: { kind: 'zip', name: '原型包.zip', content: zip.toString('base64') }, deps: baseDeps(root) })
  assert.equal(accepted.status, 200, JSON.stringify(accepted.payload))
  assert.equal(accepted.payload.data.files, 2)
  const pages = await call('GET', '/api/pages', { deps: baseDeps(root) })
  assert.ok(pages.payload.data.pages.some(page => page.path.endsWith('首页.html')))
})

test('POST /api/mount adds an outside directory and /api/unmount removes it', async () => {
  const root = await project()
  const outside = await mkdtemp(path.join(tmpdir(), 'pa-outside-'))
  await writeFile(path.join(outside, '外部原型.html'), '<h1>外部</h1>')
  const mounted = await call('POST', '/api/mount', { body: { path: outside }, deps: baseDeps(root) })
  assert.equal(mounted.status, 200, JSON.stringify(mounted.payload))
  assert.ok(mounted.payload.data.mounts.includes(await fs.promises.realpath(outside)))
  let pages = await call('GET', '/api/pages', { deps: baseDeps(root) })
  assert.ok(pages.payload.data.pages.some(page => page.path.endsWith('外部原型.html')))
  const removed = await call('POST', '/api/unmount', { body: { path: outside }, deps: baseDeps(root) })
  assert.equal(removed.status, 200)
  pages = await call('GET', '/api/pages', { deps: baseDeps(root) })
  assert.ok(!pages.payload.data.pages.some(page => page.path.endsWith('外部原型.html')))
})

test('GET /api/overview aggregates annotation counters per page and directory', async () => {
  const root = await project()
  const page = path.join(root, '原型.html')
  await call('POST', '/api/spec', {
    body: { page, op: 'upsert', item: { kind: 'modify', comment: '改按钮文案', target: { mode: 'element', selector: 'button.submit', fingerprint: { tag: 'button', text: '提交审批' }, rect: { x: 1, y: 2, w: 3, h: 4 }, viewport: { w: 1920, h: 1080 } } } },
    deps: baseDeps(root),
    headers: { 'sec-fetch-site': 'same-origin' },
  })
  const overview = await call('GET', '/api/overview', { deps: baseDeps(root) })
  assert.equal(overview.status, 200, JSON.stringify(overview.payload))
  const real = await fs.promises.realpath(page)
  const entry = overview.payload.data.pages.find(item => item.path === real)
  assert.equal(entry.count, 1)
  assert.equal(entry.open, 1)
  assert.equal(entry.kinds.modify, 1)
  assert.ok(overview.payload.data.groups.some(group => group.total === 1))
})

test('GET /api/instructions locates the source line for each item', async () => {
  const root = await project()
  const page = path.join(root, '原型.html')
  await call('POST', '/api/spec', {
    body: { page, op: 'upsert', item: { kind: 'modify', comment: '按钮改实心蓝', target: { mode: 'element', selector: 'button.submit', fingerprint: { tag: 'button', text: '提交审批' }, rect: { x: 1, y: 2, w: 3, h: 4 }, viewport: { w: 1920, h: 1080 } } } },
    deps: baseDeps(root),
    headers: { 'sec-fetch-site': 'same-origin' },
  })
  const result = await call('GET', '/api/instructions', { query: { page }, deps: baseDeps(root) })
  assert.equal(result.status, 200, JSON.stringify(result.payload))
  const data = result.payload.data
  assert.equal(data.total, 1)
  assert.equal(data.located, 1)
  assert.equal(data.items[0].source.line, 2)
  assert.match(data.markdown, /第 2 行/)
  assert.match(data.markdown, /按钮改实心蓝/)
})

test('an imported page that points at a missing asset is reported', async () => {
  const workspace = await project()
  const html = Buffer.from('<html><head><link rel="stylesheet" href="style.css"></head><body>hi</body></html>')
  const result = importFiles(workspace, [{ path: 'demo/page.html', base64: html.toString('base64') }])
  assert.deepEqual(result.warnings, ['demo/style.css'])
})

test('a mounted folder can be copied into the plugin library', async () => {
  const workspace = await project()
  const source = await mkdtemp(path.join(tmpdir(), 'pa-src-'))
  fs.writeFileSync(path.join(source, 'index.html'), '<html><body><h1>copy me</h1></body></html>')
  fs.writeFileSync(path.join(source, 'app.css'), 'h1{color:#333}')
  const result = copyToLibrary(workspace, source)
  assert.equal(result.files, 2)
  assert.deepEqual(result.warnings, [])
  assert.ok(result.dir.startsWith(path.join(workspace, '原型库', '导入-')))
  assert.ok(fs.existsSync(path.join(result.dir, 'index.html')))
})


test('a pasted file:// link with percent-encoded Chinese imports the page', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pa-url-'))
  const source = path.join(root, '外部 原型', '产品 页面.html')
  await mkdir(path.dirname(source), { recursive: true })
  await writeFile(source, '<h1>中文页面</h1>')
  const link = `file://${source.split('/').map(part => encodeURIComponent(part)).join('/')}#modules`
  assert.equal(fileUrlToPath(link), source)
  const result = await importUrl(root, link)
  const copied = await readFile(result.file, 'utf8')
  assert.match(copied, /中文页面/)
  assert.ok(result.file.startsWith(path.join(root, '原型库')))
})

test('a percent-encoded path without the file scheme is decoded when it exists', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pa-path-'))
  const source = path.join(root, '原型 页面.html')
  await writeFile(source, '<h1>ok</h1>')
  const result = await copyToLibrary(root, source.split('/').map(part => encodeURIComponent(part)).join('/'))
  assert.equal(result.files, 1)
})
