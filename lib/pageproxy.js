/**
 * HTML page proxy: inject the annotator overlay into a prototype without touching
 * anything else in the document.
 *
 * Pure string operations, so the test can assert byte-level preservation of the
 * original markup around the two insertions.
 */

/** Attribute that marks our inserted nodes, and the guard against double injection. */
const MARKER = 'data-pa-annotator'

/** Default overlay asset URLs, absolute so nested pages resolve them. */
const DEFAULT_CSS = '/proto-annotate/overlay.css'
const DEFAULT_JS = '/proto-annotate/overlay.js'

/** Whether the document already carries the overlay */
export function hasOverlay(html) {
  return typeof html === 'string' && html.includes(MARKER)
}

/** Build the config script that tells the overlay which page it is on */
export function configScript(page) {
  const json = JSON.stringify({ page: page.page, token: page.token, rel: page.rel })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
  return `<script ${MARKER}="config">window.__PA_PAGE__=${json}</script>`
}

/** Inject the stylesheet and overlay script into an HTML document */
export function injectOverlay(html, page) {
  const source = typeof html === 'string' ? html : ''
  if (hasOverlay(source)) return source
  const cssUrl = page.cssUrl ?? DEFAULT_CSS
  const jsUrl = page.jsUrl ?? DEFAULT_JS
  const link = `<link rel="stylesheet" href="${cssUrl}" ${MARKER}="style">`
  const scripts = `${configScript(page)}\n<script src="${jsUrl}" ${MARKER}="script" defer></script>`

  const headIndex = closingIndex(source, 'head')
  let output = headIndex === -1 ? `${link}\n${source}` : `${source.slice(0, headIndex)}${link}\n${source.slice(headIndex)}`
  const bodyIndex = closingIndex(output, 'body')
  output = bodyIndex === -1 ? `${output}\n${scripts}` : `${output.slice(0, bodyIndex)}${scripts}\n${output.slice(bodyIndex)}`
  return output
}

/**
 * Find the last closing tag that is real markup.
 *
 * Prototypes often build iframe documents as strings inside a <script>, so a plain
 * "last </body>" search can land inside a JavaScript string literal and split it
 * (that used to make whole review boards render blank). This scanner skips
 * comments, <script> and <style> bodies and therefore only returns real tags.
 */
const TAG_SCAN = /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>|<\/head\s*>|<\/body\s*>/gi

export function closingIndex(source, tag) {
  const target = `</${tag}`
  TAG_SCAN.lastIndex = 0
  let last = -1
  for (let match = TAG_SCAN.exec(source); match !== null; match = TAG_SCAN.exec(source)) {
    if (match[0].toLowerCase().startsWith(target)) last = match.index
  }
  return last
}
