import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeRoot } from './helpers.mjs'
import {
  PathError, decodeToken, encodeToken, listPages, resolveAsset, resolvePagePath,
  sidecarPathOf, revisionOf,
} from '../lib/paths.js'

async function fixture() {
  const root = await makeRoot()
  fs.mkdirSync(path.join(root, 'pages'), { recursive: true })
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  fs.writeFileSync(path.join(root, 'demo.html'), '<html><head></head><body>hi</body></html>')
  fs.writeFileSync(path.join(root, 'pages', 'nested.html'), '<title>嵌套</title><body>n</body>')
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'skip.html'), '<body>skip</body>')
  fs.writeFileSync(path.join(root, 'style.css'), '.a{color:red}')
  fs.writeFileSync(path.join(root, 'note.exe'), 'MZ')
  return root
}

test('token round-trips a directory and rejects malformed tokens', async () => {
  const root = await fixture()
  const token = encodeToken(root)
  assert.match(token, /^[A-Za-z0-9_-]+$/)
  assert.equal(decodeToken(token), root)
  assert.throws(() => decodeToken(token + '='), PathError)
  assert.throws(() => decodeToken('***'), PathError)
  assert.throws(() => decodeToken(encodeToken('relative/dir')), PathError)
})

test('page resolution rejects outside paths, non-html and missing files', async () => {
  const root = await fixture()
  assert.throws(() => resolvePagePath([root], path.join(root, '..', 'x.html'), { fs }), PathError)
  assert.throws(() => resolvePagePath([root], '/etc/hosts', { fs }), PathError)
  assert.throws(() => resolvePagePath([root], path.join(root, 'style.css'), { fs }), PathError)
  assert.throws(() => resolvePagePath([root], path.join(root, 'missing.html'), { fs }), /不存在/, (error) => error.status === 404)
  const meta = resolvePagePath([root], path.join(root, 'demo.html'), { fs })
  assert.equal(meta.relPath, 'demo.html')
  assert.equal(meta.dir, fs.realpathSync(root))
  assert.equal(meta.revision, revisionOf(fs.readFileSync(path.join(root, 'demo.html'), 'utf8')))
  assert.equal(meta.revision.length, 16)
})

test('asset resolution rejects traversal, absolute rels and symlink escapes', async (t) => {
  const root = await fixture()
  const token = encodeToken(root)
  assert.throws(() => resolveAsset([root], token, '../../etc/hosts', { fs }), PathError)
  assert.throws(() => resolveAsset([root], token, '/etc/hosts', { fs }), PathError)
  assert.throws(() => resolveAsset([root], token, '../outside.css', { fs }), PathError)
  assert.throws(() => resolveAsset([root], token, 'note.exe', { fs }), PathError)
  const outside = await makeRoot()
  fs.writeFileSync(path.join(outside, 'secret.css'), 'body{}')
  try {
    fs.symlinkSync(outside, path.join(root, 'link'), 'dir')
  } catch {
    t.skip('symlinks unavailable')
    return
  }
  assert.throws(() => resolveAsset([root], token, 'link/secret.css', { fs }), PathError)
  const asset = resolveAsset([root], token, 'style.css', { fs })
  assert.equal(asset.ext, '.css')
  assert.equal(asset.bytes, 13)
})

test('page listing skips heavy dirs, large files, limits count and depth', async () => {
  const root = await fixture()
  fs.mkdirSync(path.join(root, 'deep', 'a', 'b', 'c', 'd', 'e'), { recursive: true })
  fs.writeFileSync(path.join(root, 'deep', 'a', 'b', 'c', 'd', 'e', 'too-deep.html'), '<body>deep</body>')
  fs.writeFileSync(path.join(root, 'deep', 'ok.html'), '<body>ok</body>')
  fs.writeFileSync(path.join(root, 'big.html'), 'x'.repeat(2048))
  const all = listPages({ roots: [root], maxHtmlBytes: 1024, maxPages: 50, maxDepth: 4 })
  const rels = all.pages.map(page => page.relPath)
  assert.deepEqual(rels.sort(), ['deep/ok.html', 'demo.html', 'pages/nested.html'])
  assert.equal(all.roots.length, 1)
  assert.ok(all.pages.every(page => /^[0-9a-f]{16}$/.test(page.revision)))
  const limited = listPages({ roots: [root], maxHtmlBytes: 1024, maxPages: 1, maxDepth: 4 })
  assert.equal(limited.pages.length, 1)
  assert.equal(sidecarPathOf(path.join(root, 'demo.html')), path.join(root, 'demo.annotations.json'))
})

test('default policy allows pages outside the roots, and still guards when disabled', async () => {
  const root = await fixture()
  const outside = await makeRoot()
  const page = path.join(outside, 'free.html')
  fs.writeFileSync(page, '<body>free</body>')
  const meta = resolvePagePath([root], page, { fs })
  assert.equal(meta.path, fs.realpathSync(page))
  assert.throws(() => resolvePagePath([root], page, { fs, allowAnyPath: false }), /不在允许的原型根目录内/)
})

test('toolbar notifier floats above the bar so the bar width stays fixed', async () => {
  const { readFile } = await import('node:fs/promises')
  const css = await readFile(new URL('../lib/overlay.css', import.meta.url), 'utf8')
  assert.match(css, /\.pa-notice \{[^}]*position: absolute/)
  assert.match(css, /\.pa-notice \{[^}]*bottom: calc\(100% \+ 8px\)/)
  assert.match(css, /\.pa-pin-toggle \{[^}]*min-width: 92px/)
  const js = await readFile(new URL('../lib/overlay.js', import.meta.url), 'utf8')
  assert.match(js, /pinButton\.className = 'pa-pin-toggle'/)
})
