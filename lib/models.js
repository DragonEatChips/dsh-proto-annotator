/**
 * Annotation model: normalization, validation, merge rules and the status machine.
 *
 * Pure functions apart from an injected clock/id source, so tests pin every value.
 */
import { randomBytes } from 'node:crypto'
import { normalizeRect, px } from './geometry.js'

/** Sidecar schema version written by this plugin. */
export const SCHEMA_VERSION = 1

/** Kinds a user annotation can have. */
export const KINDS = ['modify', 'delete', 'add']

/** Statuses an annotation can have. */
export const STATUSES = ['open', 'applied', 'dismissed']

/** Allowed status transitions */
export const TRANSITIONS = {
  open: ['applied', 'dismissed'],
  applied: ['open', 'dismissed'],
  dismissed: ['open', 'applied'],
}

/** How many earlier revisions one annotation keeps */
export const MAX_HISTORY = 20

/** An expected annotation failure carrying its HTTP status. */
export class ModelError extends Error {
  /** @param {string} message - user-facing reason */
  constructor(message, status = 400) {
    super(message)
    this.name = 'ModelError'
    this.status = status
  }
}

/** Current time as an ISO string */
export function nowIso(clock = () => new Date()) {
  return clock().toISOString()
}

/** New annotation id: `pa_` plus eight lowercase hex characters */
export function newId(random = () => randomBytes(4).toString('hex')) {
  const value = String(random()).replace(/[^0-9a-f]/gi, '').toLowerCase().slice(0, 8).padEnd(8, '0')
  return `pa_${value}`
}

/** Build an empty sidecar for a page */
export function emptySidecar(meta) {
  return {
    schemaVersion: SCHEMA_VERSION,
    page: {
      path: meta.path,
      relPath: meta.relPath,
      revision: meta.revision,
      title: meta.title,
      viewport: meta.viewport ?? { w: 1920, h: 1080 },
      openCount: 0,
    },
    items: [],
  }
}

/** Normalize one annotation target */
export function normalizeTarget(target, fallbackViewport = { w: 1920, h: 1080 }) {
  if (typeof target !== 'object' || target === null) throw new ModelError('target 必填')
  const mode = target.mode
  if (mode !== 'element' && mode !== 'region') throw new ModelError('target.mode 只支持 element / region')
  const viewport = normalizeSize(target.viewport, fallbackViewport)
  const scroll = { x: px(target.scroll?.x), y: px(target.scroll?.y) }
  if (mode === 'element') {
    const selector = typeof target.selector === 'string' ? target.selector.trim() : ''
    const fingerprint = normalizeFingerprint(target.fingerprint)
    if (selector === '' && fingerprint === null) throw new ModelError('元素标注需要 selector 或 fingerprint')
    return {
      mode,
      selector,
      path: normalizePath(target.path),
      fingerprint,
      rect: target.rect ? normalizeRect(target.rect, viewport) : normalizeRect({}, viewport),
      viewport,
      scroll,
      anchor: normalizeAnchor(target.anchor),
      anchorTriedAt: isIso(target.anchorTriedAt) ? target.anchorTriedAt : null,
    }
  }
  const region = normalizeRegion(target.region ?? target.rect)
  const container = typeof target.container === 'string' && target.container.trim() !== '' ? target.container.trim() : ''
  const view = typeof target.view === 'string' && target.view.trim() !== '' ? target.view.trim() : ''
  return {
    mode,
    // `container` pins a framed addition to the page/tab/modal section it was
    // drawn on, so its pin only appears while that section is on screen.
    ...(container ? { container } : {}),
    ...(view ? { view } : {}),
    region: {
      ...normalizeRect(region, viewport),
      covers: normalizeCovers(region.covers ?? target.region?.covers),
    },
    viewport,
    scroll,
    anchor: normalizeAnchor(target.anchor),
    anchorTriedAt: isIso(target.anchorTriedAt) ? target.anchorTriedAt : null,
  }
}

/** Normalize an annotation before storage */
export function normalizeItem(raw, ctx = {}) {
  if (typeof raw !== 'object' || raw === null) throw new ModelError('item 必填')
  const now = nowIso(ctx.clock)
  const kind = raw.kind
  if (!KINDS.includes(kind)) throw new ModelError('kind 只支持 modify / delete / add')
  const status = raw.status ?? 'open'
  if (!STATUSES.includes(status)) throw new ModelError('status 只支持 open / applied / dismissed')
  const comment = typeof raw.comment === 'string' ? raw.comment.trim() : ''
  // History is the server's record of earlier revisions. Clients echo it back
  // with every upsert, so it is capped and merged (never concatenated) below.
  const history = Array.isArray(raw.history) ? raw.history.filter(entry => typeof entry === 'object' && entry !== null).slice(-MAX_HISTORY).map(entry => ({
    comment: typeof entry.comment === 'string' ? entry.comment : '',
    kind: KINDS.includes(entry.kind) ? entry.kind : kind,
    at: isIso(entry.at) ? entry.at : now,
  })) : []
  let normalizedKind = kind
  if (kind === 'add' && comment === '') throw new ModelError('新增标注必须填写内容')
  if (kind === 'modify' && comment === '') {
    normalizedKind = 'delete'
    history.push({ comment: '', kind: 'modify', at: now })
  }
  const target = normalizeTarget(raw.target, ctx.defaultViewport ?? { w: 1920, h: 1080 })
  return {
    id: typeof raw.id === 'string' && /^pa_[0-9a-f]{8}$/.test(raw.id) ? raw.id : newId(ctx.random),
    kind: normalizedKind,
    status,
    target,
    comment,
    author: typeof raw.author === 'string' && raw.author.trim() !== '' ? raw.author : 'user',
    capturedRevision: typeof raw.capturedRevision === 'string' && raw.capturedRevision !== ''
      ? raw.capturedRevision
      : (ctx.revision ?? ''),
    createdAt: isIso(raw.createdAt) ? raw.createdAt : now,
    updatedAt: now,
    history,
  }
}

/**
 * Merge an incoming annotation into the list.
 *
 * Element annotations merge by selector (one opinion per component, with the
 * previous text kept in `history`). Region additions never merge: two boxes
 * drawn over the same area are two separate things to add.
 */
export function mergeItems(items, incoming, ctx = {}) {
  const list = Array.isArray(items) ? items.slice() : []
  const now = nowIso(ctx.clock)
  let index = -1
  if (typeof incoming.id === 'string') index = list.findIndex(item => item.id === incoming.id)
  if (index < 0 && incoming.target?.mode === 'element') {
    index = list.findIndex(item => item.target?.mode === 'element'
      && incoming.target.selector !== '' && item.target?.selector === incoming.target.selector)
  }
  if (index < 0) {
    list.push(incoming)
    return { items: list, item: incoming, created: true }
  }
  const previous = list[index]
  const sameRect = JSON.stringify(previous.target?.rect ?? previous.target?.region ?? null)
    === JSON.stringify(incoming.target?.rect ?? incoming.target?.region ?? null)
  const changed = previous.kind !== incoming.kind
    || previous.comment !== incoming.comment
    || previous.status !== incoming.status
    || (previous.target?.selector || '') !== (incoming.target?.selector || '')
    || !sameRect
  const history = Array.isArray(previous.history) ? previous.history.slice() : []
  // An anchor re-sync (element moved from exact to fuzzy to orphan …) is not a
  // revision: recording it would grow the file on every redraw.
  if (changed) history.push({ comment: previous.comment ?? '', kind: previous.kind, at: now })
  const merged = {
    ...incoming,
    id: previous.id,
    createdAt: previous.createdAt,
    capturedRevision: incoming.capturedRevision || previous.capturedRevision,
    updatedAt: now,
    history: history.slice(-MAX_HISTORY),
  }
  list[index] = merged
  return { items: list, item: merged, created: false }
}

/** Remove one item by id */
export function deleteItem(items, id) {
  const list = Array.isArray(items) ? items.slice() : []
  const index = list.findIndex(item => item.id === id)
  if (index < 0) throw new ModelError('标注不存在', 404)
  const [removed] = list.splice(index, 1)
  return { items: list, removed }
}

/** Move one item to a new status through the state machine */
export function setItemStatus(items, id, status, ctx = {}) {
  if (!STATUSES.includes(status)) throw new ModelError('status 只支持 open / applied / dismissed')
  const list = Array.isArray(items) ? items.slice() : []
  const index = list.findIndex(item => item.id === id)
  if (index < 0) throw new ModelError('标注不存在', 404)
  const current = list[index]
  if (current.status === status) return { items: list, item: current, changed: false }
  const allowed = TRANSITIONS[current.status] ?? []
  if (!allowed.includes(status)) throw new ModelError(`状态不能从 ${current.status} 变为 ${status}`)
  const item = { ...current, status, updatedAt: nowIso(ctx.clock) }
  list[index] = item
  return { items: list, item, changed: true }
}

/** Count annotations still awaiting action */
export function openCountOf(items) {
  return Array.isArray(items) ? items.filter(item => item.status === 'open').length : 0
}

/** Counts per kind and status, used by the panel and tool output */
export function countItems(items) {
  const list = Array.isArray(items) ? items : []
  const counts = { total: list.length, open: 0, applied: 0, dismissed: 0, modify: 0, delete: 0, add: 0 }
  for (const item of list) {
    if (STATUSES.includes(item.status)) counts[item.status] += 1
    if (KINDS.includes(item.kind)) counts[item.kind] += 1
  }
  return counts
}

/** How many annotations were captured against an older revision */
export function staleCountOf(items, revision) {
  if (!revision) return 0
  return (Array.isArray(items) ? items : []).filter(item => item.capturedRevision && item.capturedRevision !== revision).length
}

/** Refresh sidecar page metadata after a read or write without touching items */
export function hydrateSidecar(sidecar, meta) {
  const base = sidecar && typeof sidecar === 'object' ? sidecar : emptySidecar(meta)
  const items = Array.isArray(base.items) ? base.items : []
  return {
    schemaVersion: SCHEMA_VERSION,
    page: {
      path: meta.path,
      relPath: meta.relPath,
      revision: meta.revision,
      title: meta.title ?? base.page?.title ?? '',
      viewport: base.page?.viewport ?? { w: 1920, h: 1080 },
      openCount: openCountOf(items),
    },
    items,
  }
}

/** Normalize a viewport size */
function normalizeSize(value, fallback) {
  const w = Number(value?.w)
  const h = Number(value?.h)
  return { w: w > 0 ? px(w) : fallback.w, h: h > 0 ? px(h) : fallback.h }
}

/** Normalize a fingerprint, or null when it carries nothing */
function normalizeFingerprint(value) {
  if (typeof value !== 'object' || value === null) return null
  const fingerprint = {
    tag: typeof value.tag === 'string' ? value.tag.toLowerCase() : '',
    role: typeof value.role === 'string' ? value.role : '',
    text: typeof value.text === 'string' ? value.text.slice(0, 120) : '',
    ariaLabel: typeof value.ariaLabel === 'string' ? value.ariaLabel.slice(0, 120) : '',
    component: typeof value.component === 'string' ? value.component : '',
  }
  if (fingerprint.tag === '' && fingerprint.text === '' && fingerprint.ariaLabel === '' && fingerprint.component === '') return null
  return fingerprint
}

/** Normalize an element path (root-first or leaf-first arrays both accepted) */
function normalizePath(value) {
  if (!Array.isArray(value)) return []
  return value.slice(0, 16).map(segment => ({
    tag: typeof segment?.tag === 'string' ? segment.tag.toLowerCase() : '',
    nthOfType: Number.isFinite(Number(segment?.nthOfType)) ? Number(segment.nthOfType) : 1,
  })).filter(segment => segment.tag !== '')
}

/** Normalize a drawn region */
function normalizeRegion(value = {}) {
  return { x: px(value?.x), y: px(value?.y), w: Math.max(0, px(value?.w)), h: Math.max(0, px(value?.h)) }
}

/** Normalize the selectors covering a drawn region */
function normalizeCovers(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim() !== '' && !out.includes(entry.trim())) out.push(entry.trim())
  }
  return out
}

/** Normalize the anchor verdict */
function normalizeAnchor(value) {
  return value === 'exact' || value === 'fuzzy' || value === 'orphan' ? value : 'exact'
}

/** Whether a value is a parseable ISO date string */
function isIso(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}
