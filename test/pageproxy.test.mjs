import test from 'node:test'
import assert from 'node:assert/strict'
import { configScript, hasOverlay, injectOverlay } from '../lib/pageproxy.js'

const PAGE = { page: '/abs/原型-demo.html', token: 'L2Ficw', rel: '原型-demo.html' }
const HTML = '<!doctype html><html lang="zh-CN"><head><title>演示</title></head><body><button class="submit">提交审批</button></body></html>'

test('overlay is inserted once and page content is preserved', () => {
  const once = injectOverlay(HTML, PAGE)
  assert.notEqual(once, HTML)
  assert.match(once, /<title>演示<\/title>/)
  assert.match(once, /<button class="submit">提交审批<\/button>/)
  assert.equal(once.match(/data-pa-annotator/g).length, 3)
  assert.ok(once.indexOf('overlay.css') < once.indexOf('</head>'))
  assert.ok(once.indexOf('__PA_PAGE__') < once.indexOf('</body>'))
  assert.ok(once.indexOf('overlay.js') < once.indexOf('</body>'))
  assert.equal(once.match(/overlay\.js/g).length, 1)
  assert.equal(injectOverlay(once, PAGE), once)
  assert.equal(hasOverlay(once), true)
  assert.equal(hasOverlay(HTML), false)
})

test('pages without head/body still receive a usable overlay', () => {
  const bare = '<div>裸片段</div>'
  const output = injectOverlay(bare, PAGE)
  assert.ok(output.startsWith('<link rel="stylesheet"'))
  assert.ok(output.includes(bare))
  assert.ok(output.indexOf('__PA_PAGE__') > output.indexOf(bare))
})

test('config script escapes HTML-sensitive characters', () => {
  const script = configScript({ page: '/tmp/</script><b>&.html', token: 'x&y', rel: 'a.html' })
  assert.ok(script.includes('\\u003c/script\\u003e'))
  const json = script.slice(script.indexOf('{'), script.lastIndexOf('}') + 1).replace(/\\u003c/g, '<').replace(/\\u003e/g, '>').replace(/\\u0026/g, '&')
  assert.deepEqual(JSON.parse(json), { page: '/tmp/</script><b>&.html', token: 'x&y', rel: 'a.html' })
})

test('a closing body tag inside a script string is not used as the injection point', () => {
  const html = [
    '<html><head><title>board</title></head><body><div id="app"></div>',
    '<script>',
    '  var shell = "<body>" + inner + "</body></html>"',
    '  document.getElementById("app").innerHTML = shell',
    '</script>',
    '</body></html>',
  ].join('\n')
  const out = injectOverlay(html, { page: '/tmp/a.html', token: 'tok', rel: 'a.html' })
  assert.ok(out.includes('</body></html>'))
  // the overlay must sit after the script block, not inside the string literal
  assert.ok(out.indexOf('data-pa-annotator="script"') > out.lastIndexOf('innerHTML = shell'))
  const scriptBody = out.slice(out.indexOf('<script>'), out.indexOf('</script>') + 9)
  assert.ok(!scriptBody.includes('data-pa-annotator="script"'))
})
