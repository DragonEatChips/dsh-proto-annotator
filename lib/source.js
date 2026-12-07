/**
 * Map an annotation back to the prototype's HTML source.
 *
 * The overlay only knows the live DOM, so the closest thing to a "code
 * location" is the element's visible text or aria-label found in the file.
 * That is enough for an agent to open the right line and make the edit, and it
 * degrades to `null` instead of pointing at the wrong place.
 */

/** Locate one annotation target in the page source */
export function locateInSource(html, item) {
  const target = item?.target ?? {}
  const lines = String(html ?? '').split('\n')
  const tagName = String(target.fingerprint?.tag ?? '').toLowerCase()
  const tagRe = /^[a-z][a-z0-9-]*$/.test(tagName) ? new RegExp(`<${tagName}\\b`, 'i') : null
  const needles = needlesOf(target)
  // Prefer a line that both carries the text and opens the same tag. Without
  // this, a short label like "12" matches CSS (`border-radius:12px`) and the
  // agent edits the stylesheet instead of the element.
  for (const needle of needles) {
    const candidates = lines
      .map((line, index) => ({ line, index }))
      .filter(entry => entry.line.includes(needle))
    if (candidates.length === 0) continue
    const dom = tagRe ? candidates.find(entry => tagRe.test(entry.line)) : undefined
    const pick = dom ?? candidates[0]
    return {
      line: pick.index + 1,
      snippet: pick.line.trim().slice(0, 240),
      matched: needle,
      method: dom ? 'text' : 'text-any',
    }
  }
  const tag = target.fingerprint?.tag
  if (typeof tag === 'string' && /^[a-z][a-z0-9-]*$/.test(tag)) {
    const re = new RegExp(`<${tag}\\b[^>]*>`, 'i')
    const index = lines.findIndex(line => re.test(line))
    if (index >= 0) return { line: index + 1, snippet: lines[index].trim().slice(0, 240), matched: `<${tag}>`, method: 'tag' }
  }
  return null
}

/** Text candidates worth searching for, longest first to avoid partial hits */
function needlesOf(target) {
  const out = []
  const text = String(target.fingerprint?.text ?? '').trim()
  const label = String(target.fingerprint?.ariaLabel ?? '').trim()
  if (text) out.push(text)
  if (label) out.push(label)
  for (const selector of target.region?.covers ?? []) {
    const attr = /\[data-testid="([^"]+)"\]/.exec(String(selector))
    if (attr) out.push(attr[1])
  }
  const testid = /data-testid="([^"]+)"/.exec(String(target.selector ?? ''))
  if (testid) out.push(testid[1])
  return [...new Set(out.filter(value => value.length >= 2))].sort((a, b) => b.length - a.length)
}
