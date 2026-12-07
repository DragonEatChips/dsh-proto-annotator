/**
 * Geometry helpers: rect normalization, region similarity, and coverage sampling.
 *
 * All functions are pure. Coordinates are CSS pixels in page space unless a name
 * says otherwise (`n*` fields are viewport-normalized).
 */

/**
 * Clamp a number into [0, 1].
 * @param {number} value - raw ratio.
 * @returns {number} clamped ratio.
 */
export function clamp01(value) {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/** Truncate a ratio to three decimals, the precision stored on disk */
export function trunc3(value) {
  return Math.trunc(clamp01(value) * 1000) / 1000
}

/** Round a pixel coordinate to one decimal */
export function px(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0
}

/** Normalize a rect and add viewport-relative ratios */
export function normalizeRect(rect = {}, viewport = {}) {
  const x = px(rect.x)
  const y = px(rect.y)
  const w = Math.max(0, px(rect.w))
  const h = Math.max(0, px(rect.h))
  const vw = Number(viewport.w)
  const vh = Number(viewport.h)
  return {
    x,
    y,
    w,
    h,
    nx: vw > 0 ? trunc3(x / vw) : 0,
    ny: vh > 0 ? trunc3(y / vh) : 0,
    nw: vw > 0 ? trunc3(w / vw) : 0,
    nh: vh > 0 ? trunc3(h / vh) : 0,
  }
}

/** Intersection-over-union of two rects, 0 when either has no area */
export function iou(a, b) {
  const ax2 = px(a.x) + Math.max(0, px(a.w))
  const ay2 = px(a.y) + Math.max(0, px(a.h))
  const bx2 = px(b.x) + Math.max(0, px(b.w))
  const by2 = px(b.y) + Math.max(0, px(b.h))
  const iw = Math.max(0, Math.min(ax2, bx2) - Math.max(px(a.x), px(b.x)))
  const ih = Math.max(0, Math.min(ay2, by2) - Math.max(px(a.y), px(b.y)))
  const inter = iw * ih
  const areaA = Math.max(0, px(a.w)) * Math.max(0, px(a.h))
  const areaB = Math.max(0, px(b.w)) * Math.max(0, px(b.h))
  const union = areaA + areaB - inter
  return union > 0 ? inter / union : 0
}

/** Whether two drawn regions are the same intended annotation */
export function regionsSimilar(a, b, threshold = 0.55) {
  if (iou(a, b) >= threshold) return true
  const ax = px(a.x) + px(a.w) / 2
  const ay = px(a.y) + px(a.h) / 2
  const bx = px(b.x) + px(b.w) / 2
  const by = px(b.y) + px(b.h) / 2
  const near = Math.hypot(ax - bx, ay - by) <= 24
  const sameSize = Math.abs(px(a.w) - px(b.w)) <= 24 && Math.abs(px(a.h) - px(b.h)) <= 24
  return near && sameSize
}

/** Eight sample points inside a region, avoiding the exact border */
export function coverSamplePoints(rect = {}) {
  const x = px(rect.x)
  const y = px(rect.y)
  const w = Math.max(0, px(rect.w))
  const h = Math.max(0, px(rect.h))
  if (w < 4 || h < 4) return [{ x: x + w / 2, y: y + h / 2 }]
  const inset = 2
  const x1 = x + inset
  const y1 = y + inset
  const x2 = x + w - inset
  const y2 = y + h - inset
  const cx = x + w / 2
  const cy = y + h / 2
  return [
    { x: cx, y: cy },
    { x: x1, y: y1 },
    { x: x2, y: y1 },
    { x: x1, y: y2 },
    { x: x2, y: y2 },
    { x: cx, y: y1 },
    { x: cx, y: y2 },
    { x: x1, y: cy },
  ]
}

/** Keep only the outermost nodes of a candidate list */
export function outermost(nodes) {
  const list = Array.isArray(nodes) ? nodes.filter(Boolean) : []
  return list.filter((node, index) => !list.some((other, otherIndex) => {
    if (index === otherIndex) return false
    return typeof other.contains === 'function' && other.contains(node)
  }))
}

/** Whether a point falls inside a rect */
export function containsPoint(point, rect) {
  return point.x >= px(rect.x) && point.x <= px(rect.x) + px(rect.w)
    && point.y >= px(rect.y) && point.y <= px(rect.y) + px(rect.h)
}
