import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeRoot, clock, elementItem } from './helpers.mjs'
import { resolvePagePath } from '../lib/paths.js'
import { applyOp, readSidecar, readSpec } from '../lib/store.js'
import { ModelError } from '../lib/models.js'

async function project() {
  const root = await makeRoot()
  const pagePath = path.join(root, '原型-demo.html')
  fs.writeFileSync(pagePath, '<html><body><button class="submit">提交审批</button></body></html>')
  const meta = resolvePagePath([root], pagePath, { fs })
  return { root, pagePath, meta }
}

const io = fs.promises

test('upsert writes parseable JSON with schema and page metadata', async () => {
  const { pagePath, meta } = await project()
  const result = await applyOp({
    pagePath, meta, op: 'upsert', body: { item: elementItem() },
  }, { io, clock, random: () => 'abcd1234' })
  assert.equal(result.changed, true)
  assert.equal(result.sidecar.items.length, 1)
  assert.equal(result.item.id, 'pa_abcd1234')
  assert.equal(result.sidecar.page.openCount, 1)
  const file = pagePath.replace(/\.html$/, '.annotations.json')
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(parsed.schemaVersion, 1)
  assert.equal(parsed.page.revision, meta.revision)
  assert.equal(parsed.items[0].comment, '把按钮文案改成「提交」')
  const leftovers = fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.tmp'))
  assert.deepEqual(leftovers, [])
})

test('partial anchor upsert keeps comment, selector and rect', async () => {
  const { pagePath, meta } = await project()
  const first = await applyOp({ pagePath, meta, op: 'upsert', body: { item: elementItem() } }, { io, clock, random: () => 'abcd1234' })
  const id = first.item.id
  const patched = await applyOp({
    pagePath, meta, op: 'upsert',
    body: { item: { id, target: { anchor: 'fuzzy', anchorTriedAt: '2026-12-02T12:01:00.000Z' } } },
  }, { io, clock })
  const item = patched.sidecar.items[0]
  assert.equal(item.id, id)
  assert.equal(item.comment, '把按钮文案改成「提交」')
  assert.equal(item.target.selector, 'button.submit')
  assert.equal(item.target.rect.x, 320)
  assert.equal(item.target.anchor, 'fuzzy')
  assert.equal(item.target.anchorTriedAt, '2026-12-02T12:01:00.000Z')
})

test('a new item with the same selector merges instead of duplicating', async () => {
  const { pagePath, meta } = await project()
  await applyOp({ pagePath, meta, op: 'upsert', body: { item: elementItem() } }, { io, clock, random: () => 'abcd1234' })
  const second = await applyOp({
    pagePath, meta, op: 'upsert', body: { item: elementItem({ comment: '第二版意见' }) },
  }, { io, clock, random: () => 'ffff9999' })
  assert.equal(second.sidecar.items.length, 1)
  assert.equal(second.item.id, 'pa_abcd1234')
  assert.equal(second.item.comment, '第二版意见')
  assert.equal(second.item.history.length, 1)
})

test('empty modify becomes delete, empty add is rejected before writing', async () => {
  const { pagePath, meta } = await project()
  const stored = await applyOp({
    pagePath, meta, op: 'upsert', body: { item: elementItem({ comment: '先写点东西' }) },
  }, { io, clock, random: () => 'abcd1234' })
  const cleared = await applyOp({
    pagePath, meta, op: 'upsert', body: { item: elementItem({ id: stored.item.id, comment: '  ' }) },
  }, { io, clock })
  assert.equal(cleared.item.kind, 'delete')
  assert.equal(cleared.item.comment, '')
  const before = fs.readFileSync(pagePath.replace(/\.html$/, '.annotations.json'), 'utf8')
  await assert.rejects(
    () => applyOp({
      pagePath, meta, op: 'upsert',
      body: { item: { ...elementItem(), kind: 'add', target: { mode: 'region', region: { x: 1, y: 2, w: 3, h: 4 }, viewport: { w: 1920, h: 1080 } }, comment: '' } },
    }, { io, clock }),
    (error) => error instanceof ModelError && error.status === 400,
  )
  assert.equal(fs.readFileSync(pagePath.replace(/\.html$/, '.annotations.json'), 'utf8'), before)
})

test('status and delete mutate the sidecar, missing ids are 404', async () => {
  const { pagePath, meta } = await project()
  const stored = await applyOp({ pagePath, meta, op: 'upsert', body: { item: elementItem() } }, { io, clock, random: () => 'abcd1234' })
  const id = stored.item.id
  const applied = await applyOp({ pagePath, meta, op: 'status', body: { id, status: 'applied' } }, { io, clock })
  assert.equal(applied.item.status, 'applied')
  assert.equal(applied.sidecar.page.openCount, 0)
  await assert.rejects(() => applyOp({ pagePath, meta, op: 'delete', body: { id: 'pa_00000000' } }, { io, clock }), (error) => error.status === 404)
  const removed = await applyOp({ pagePath, meta, op: 'delete', body: { id } }, { io, clock })
  assert.equal(removed.sidecar.items.length, 0)
  assert.equal(removed.removed.id, id)
})

test('readSpec returns an empty hydrated document for a new page', async () => {
  const { pagePath, meta } = await project()
  const { sidecar, existed } = await readSpec(meta, { io })
  assert.equal(existed, false)
  assert.equal(sidecar.items.length, 0)
  assert.equal(sidecar.page.path, fs.realpathSync(pagePath))
  assert.equal(sidecar.page.revision, meta.revision)
  assert.equal(sidecar.page.viewport.w, 1920)
  assert.equal(await readSidecar(pagePath, { io }), null)
})
