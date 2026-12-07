import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const overlay = fs.readFileSync(new URL('../lib/overlay.js', import.meta.url), 'utf8')

test('picking an element exits pick mode so the page stays usable', () => {
  const clickBlock = overlay.slice(overlay.indexOf("window.addEventListener('click', e => {"), overlay.indexOf("window.addEventListener('keydown'"))
  const upBlock = overlay.slice(overlay.indexOf("window.addEventListener('pointerup', e => {"), overlay.indexOf('let suppressClick'))
  assert.ok(clickBlock.includes("setMode('')") && clickBlock.includes('再按 E 继续标注'), 'element picking must leave pick mode')
  assert.ok(upBlock.includes("setMode('')") && upBlock.includes('再按 R 继续框选'), 'region drawing must leave pick mode')
})

test('a finished region drag only swallows its own click, never later clicks', () => {
  const up = overlay.slice(overlay.indexOf("window.addEventListener('pointerup', e => {"), overlay.indexOf('let suppressClick'))
  assert.ok(up.includes('suppressClick = true'), 'the drag must mark the trailing click')
  assert.ok(!overlay.includes("window.addEventListener('pointerup', () => { if (region.hidden === false)"), 'no global click swapper')
})

test('the toolbar can collapse into a small pill', () => {
  assert.ok(overlay.includes("button('收起'") && overlay.includes("button('标注'"))
  assert.ok(overlay.includes('pa-toolbar-collapsed'))
})
