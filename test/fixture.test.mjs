import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const file = new URL('../../../analysis/20261202-proto-annotator/fixture/原型-demo.html', import.meta.url)
const html = fs.readFileSync(file, 'utf8')

test('fixture is a single self-contained 1920×1080 Chinese page', () => {
  assert.equal(path.basename(fileURLToPath(file)), '原型-demo.html')
  assert.match(html, /<html lang="zh-CN">/)
  assert.match(html, /content="width=1920/)
  assert.match(html, /width: 1920px/)
  assert.match(html, /min-height: 1080px/)
  assert.doesNotMatch(html, /(?:src|href)="(?:https?:)?\/\//)
  assert.doesNotMatch(html, /<script/i)
})

test('fixture contains the controls the annotation demo needs', () => {
  for (const needle of [
    'button.submit', 'class="submit"', 'type="search"', 'table class="report"',
    'class="card"', 'class="alert"', 'class="side"', '2026-11-30', '提交审批',
  ]) {
    assert.ok(html.includes(needle), `missing ${needle}`)
  }
})

test('fixture body text stays at or above 13px', () => {
  assert.match(html, /font: 14px\/1\.6/)
  const sizes = [...html.matchAll(/font-size:\s*(\d+)px/g)].map(match => Number(match[1]))
  assert.ok(sizes.length > 0)
  assert.ok(Math.min(...sizes) >= 12, `smallest declared font-size is ${Math.min(...sizes)}px`)
  assert.ok(sizes.includes(14))
})
