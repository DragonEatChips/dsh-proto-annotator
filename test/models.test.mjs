import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ModelError, countItems, mergeItems, normalizeItem, normalizeTarget, openCountOf,
  setItemStatus, staleCountOf, TRANSITIONS,
} from '../lib/models.js'
import { normalizeRect, regionsSimilar, trunc3 } from '../lib/geometry.js'
import { renderItem, renderMarkdown } from '../lib/markdown.js'
import { clock, elementItem, ids } from './helpers.mjs'

test('rect normalization truncates to three decimals', () => {
  const rect = normalizeRect({ x: 320, y: 180, w: 140, h: 32 }, { w: 1920, h: 1080 })
  assert.deepEqual(rect, { x: 320, y: 180, w: 140, h: 32, nx: 0.166, ny: 0.166, nw: 0.072, nh: 0.029 })
  assert.equal(trunc3(0.9999), 0.999)
  assert.equal(normalizeRect({ x: -5, y: 2000, w: 0, h: 0 }, { w: 1920, h: 1080 }).nx, 0)
})

test('region similarity accepts near positions and rejects far ones', () => {
  const base = { x: 100, y: 200, w: 400, h: 120 }
  assert.equal(regionsSimilar(base, { ...base, x: 110 }), true)
  assert.equal(regionsSimilar(base, { x: 600, y: 600, w: 50, h: 20 }), false)
  assert.equal(regionsSimilar(base, { ...base, w: 401 }), true)
})

test('empty comment on modify becomes delete and records history', () => {
  const item = normalizeItem(elementItem({ comment: '   ', capturedRevision: undefined }), { clock, random: ids('abcd1234'), revision: 'rev1' })
  assert.equal(item.kind, 'delete')
  assert.equal(item.comment, '')
  assert.equal(item.history.length, 1)
  assert.equal(item.history[0].kind, 'modify')
  assert.equal(item.id, 'pa_abcd1234')
  assert.equal(item.createdAt, '2026-12-02T12:00:00.000Z')
  assert.equal(item.capturedRevision, 'rev1')
})

test('empty add comment is a 400 error', () => {
  assert.throws(
    () => normalizeItem({ ...elementItem(), kind: 'add', comment: '' }, { clock }),
    (error) => error instanceof ModelError && error.status === 400 && /必须填写/.test(error.message),
  )
})

test('same selector merges and keeps the previous state in history', () => {
  const first = normalizeItem(elementItem(), { clock, random: ids('aaaa1111'), revision: 'rev1' })
  const second = normalizeItem(elementItem({ comment: '换成「提交」', capturedRevision: 'rev2' }), {
    clock, random: ids('bbbb2222'), revision: 'rev2',
  })
  const merged = mergeItems([first], second, { clock })
  assert.equal(merged.created, false)
  assert.equal(merged.items.length, 1)
  assert.equal(merged.item.id, first.id)
  assert.equal(merged.item.comment, '换成「提交」')
  assert.equal(merged.item.history.length, 1)
  assert.equal(merged.item.history[0].comment, first.comment)
  assert.equal(merged.item.createdAt, first.createdAt)
})

test('every region add stays a separate item, even at the same spot', () => {
  const add = (x) => ({
    kind: 'add', status: 'open', comment: '补提示条',
    target: {
      mode: 'region', region: { x, y: 200, w: 400, h: 120, covers: ['div.card'] },
      viewport: { w: 1920, h: 1080 },
    },
  })
  const one = normalizeItem(add(100), { clock, random: ids('aaaa1111') })
  const near = normalizeItem(add(108), { clock, random: ids('bbbb2222') })
  const far = normalizeItem(add(900), { clock, random: ids('cccc3333') })
  assert.equal(mergeItems([one], near).items.length, 2)
  assert.equal(mergeItems([one], far).items.length, 2)
})

test('region targets keep the container and view state they were drawn in', () => {
  const target = normalizeTarget({
    mode: 'region',
    container: '#panel-todo',
    view: '/index.html::待办审批::1',
    region: { x: 100, y: 200, w: 300, h: 80 },
    viewport: { w: 1920, h: 1080 },
  })
  assert.equal(target.container, '#panel-todo')
  assert.equal(target.view, '/index.html::待办审批::1')
  assert.equal(target.region.x, 100)

  const bare = normalizeTarget({ mode: 'region', region: { x: 0, y: 0, w: 10, h: 10 } })
  assert.equal(bare.container, undefined)
  assert.equal(bare.view, undefined)
})

test('echoed history never grows the file and anchor syncs are not revisions', () => {
  const first = normalizeItem({ ...elementItem(), comment: '改成主色' }, { clock, random: ids('aaaa1111') })
  const echo = { ...first, comment: '改成主色', history: Array.from({ length: 8 }, () => ({ comment: 'x', kind: 'modify', at: 't' })) }
  const merged = mergeItems([first], echo)
  assert.equal(merged.item.history.length, 0, '同内容 upsert 不该追加历史')
  assert.equal(merged.items.length, 1)

  const reworded = mergeItems([first], { ...first, comment: '改成深蓝' })
  assert.equal(reworded.item.history.length, 1)
  assert.equal(reworded.item.history[0].comment, '改成主色')

  const moved = mergeItems([reworded.item], {
    ...reworded.item,
    target: { ...reworded.item.target, anchor: 'orphan', anchorTriedAt: 'now' },
  })
  assert.equal(moved.item.history.length, 1, '锚点重同步不追加历史')

  const capped = normalizeItem({ ...elementItem(), history: Array.from({ length: 50 }, (_, i) => ({ comment: 'c' + i, kind: 'modify', at: 't' })) })
  assert.equal(capped.history.length, 20)
})

test('status machine is idempotent, validates and counts', () => {
  const item = normalizeItem(elementItem(), { clock, random: ids('aaaa1111') })
  const applied = setItemStatus([item], item.id, 'applied', { clock })
  assert.equal(applied.item.status, 'applied')
  assert.equal(applied.changed, true)
  const again = setItemStatus(applied.items, item.id, 'applied', { clock })
  assert.equal(again.changed, false)
  assert.deepEqual(setItemStatus(applied.items, item.id, 'dismissed').item.status, 'dismissed')
  assert.throws(() => setItemStatus([item], item.id, 'unknown'), ModelError)
  assert.throws(() => setItemStatus([item], 'pa_00000000', 'applied'), (error) => error.status === 404)
  assert.deepEqual(Object.keys(TRANSITIONS), ['open', 'applied', 'dismissed'])
  assert.equal(openCountOf([item]), 1)
  assert.deepEqual(countItems([{ ...item, status: 'applied' }]), {
    total: 1, open: 0, applied: 1, dismissed: 0, modify: 1, delete: 0, add: 0,
  })
  assert.equal(staleCountOf([item], 'rev-new'), 1)
  assert.equal(staleCountOf([item], 'rev-old'), 0)
})

const sample = {
  schemaVersion: 1,
  page: {
    path: '/abs/路径/原型-demo.html',
    relPath: '原型-demo.html',
    revision: 'a1b2c3d4e5f60718',
    title: '演示原型',
    viewport: { w: 1920, h: 1080 },
    openCount: 3,
  },
  items: [
    {
      id: 'pa_00000001', kind: 'modify', status: 'open', comment: '把按钮文案改成「提交」',
      target: {
        mode: 'element', selector: 'button.submit',
        fingerprint: { tag: 'button', component: '按钮', text: '提交审批' },
        rect: { x: 320, y: 180, w: 140, h: 32 }, viewport: { w: 1920, h: 1080 },
      },
    },
    {
      id: 'pa_00000002', kind: 'delete', status: 'open', comment: '',
      target: {
        mode: 'element', selector: 'table.report > tr:nth-child(3) > td:nth-child(2)',
        fingerprint: { tag: 'td', component: '表格单元格', text: '2026-11-30' },
        rect: { x: 320, y: 260, w: 140, h: 32 }, viewport: { w: 1920, h: 1080 },
      },
    },
    {
      id: 'pa_00000003', kind: 'add', status: 'open', comment: '这里补一个风险提示条',
      target: {
        mode: 'region', region: { x: 100, y: 200, w: 400, h: 120, covers: ['div.card', 'div.alert'] },
        viewport: { w: 1920, h: 1080 },
      },
    },
  ],
}

test('Markdown blocks match the specification verbatim', () => {
  assert.equal(renderItem(sample.items[0], sample, 0), [
    '## 1. [修改] 按钮「提交审批」',
    '- 选择器：`button.submit`',
    '- 位置：x 320, y 180, 140×32（视口 1920×1080）',
    '- 意见：把按钮文案改成「提交」',
  ].join('\n'))
  assert.equal(renderItem(sample.items[1], sample, 1), [
    '## 2. [删除] 表格单元格「2026-11-30」',
    '- 选择器：`table.report > tr:nth-child(3) > td:nth-child(2)`',
    '- 位置：x 320, y 260, 140×32（视口 1920×1080）',
    '- 意见：（未填写，视为删除）',
  ].join('\n'))
  assert.equal(renderItem(sample.items[2], sample, 2), [
    '## 3. [新增] 框选区域 100,200 400×120',
    '- 覆盖：`div.card`, `div.alert`',
    '- 意见：这里补一个风险提示条',
  ].join('\n'))
  const applied = renderItem({ ...sample.items[0], status: 'applied' }, sample, 0)
  assert.equal(applied.split('\n')[0], '## 1. [修改] 按钮「提交审批」 — 已处理')
})

test('whole Markdown document follows the header/footer format', () => {
  const text = renderMarkdown(sample)
  assert.equal(text.split('\n')[0], '# 原型修改意见 — 原型-demo.html（3 条 / 3 未处理）')
  assert.match(text, /^- 页面：\/abs\/路径\/原型-demo\.html$/m)
  assert.match(text, /^- 版本：a1b2c3d4e5f60718$/m)
  assert.match(text, /^- 视口：1920×1080$/m)
  assert.ok(text.endsWith('- 意见：这里补一个风险提示条\n'))
  assert.equal(text.split('\n\n## ').length, 4)
  const stale = renderMarkdown(sample, { staleCount: 2 })
  assert.match(stale, /^- 提示：原型已更新，2 条标注基于旧版本$/m)
})
