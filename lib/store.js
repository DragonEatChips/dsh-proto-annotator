/**
 * Sidecar persistence: read, hydrate, mutate and replace atomically.
 *
 * A sidecar lives next to its prototype as `<name>.annotations.json`. Writes go to
 * a temporary file in the same directory and are renamed into place, so a crash
 * never leaves a half-written JSON document. Mutations for one file are serialized
 * in-process, which is what keeps two quick clicks from overwriting each other.
 */
import { promises as fsDefault } from 'node:fs'
import path from 'node:path'
import {
  hydrateSidecar, mergeItems, normalizeItem, deleteItem, setItemStatus,
  openCountOf, emptySidecar, ModelError, SCHEMA_VERSION,
} from './models.js'
import { sidecarPathOf } from './paths.js'

/** An expected sidecar failure carrying its HTTP status. */
export class StoreError extends Error {
  /** @param {string} message - user-facing reason */
  constructor(message, status = 500) {
    super(message)
    this.name = 'StoreError'
    this.status = status
  }
}

/** In-process write queues, keyed by sidecar path. */
const locks = new Map()

/** Run a task with exclusive access to one sidecar path */
export function withFileLock(key, task) {
  const previous = locks.get(key) ?? Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.then(() => {}, () => {})
  locks.set(key, tail)
  tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key)
  })
  return run
}

/** Read a sidecar, or null when the page has none yet */
export async function readSidecar(pagePath, deps = {}) {
  const io = deps.io ?? fsDefault
  const file = sidecarPathOf(pagePath)
  let text
  try {
    text = await io.readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw new StoreError(`读取标注文件失败：${error.message}`)
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new StoreError('标注文件不是合法 JSON，请检查或先备份该文件')
  }
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray(parsed.items)) {
    throw new StoreError('标注文件结构不合法：缺少 items 数组')
  }
  if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== SCHEMA_VERSION) {
    throw new StoreError(`不支持的标注文件版本：${parsed.schemaVersion}`)
  }
  return parsed
}

/** Write a sidecar atomically: temp file, then rename over the target */
export async function writeSidecar(pagePath, sidecar, deps = {}) {
  const io = deps.io ?? fsDefault
  const file = sidecarPathOf(pagePath)
  const dir = path.dirname(file)
  await io.mkdir(dir, { recursive: true })
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`)
  const json = `${JSON.stringify(sidecar, null, 2)}\n`
  try {
    await io.writeFile(temp, json, { encoding: 'utf8', mode: 0o600 })
    await io.rename(temp, file)
  } catch (error) {
    try {
      await io.rm(temp, { force: true })
    } catch {
      // A leftover temp file is harmless; the original document is intact.
    }
    throw new StoreError(`写入标注文件失败：${error.message}`)
  }
  return file
}

/** Read and hydrate the sidecar for a live page revision */
export async function readSpec(meta, deps = {}) {
  const existing = await readSidecar(meta.path, deps)
  const sidecar = hydrateSidecar(existing ?? emptySidecar(meta), meta)
  return { sidecar, existed: existing !== null }
}

/** Fill a partial upsert (the overlay writes back only `target.anchor`) from the */
function mergePatch(items, patch) {
  if (typeof patch.id !== 'string') return patch
  const previous = items.find(item => item.id === patch.id)
  if (!previous) return patch
  const merged = { ...previous, ...patch }
  delete merged.history
  if (Array.isArray(patch.history)) merged.history = patch.history
  if (typeof previous.target === 'object' && previous.target !== null
    && typeof patch.target === 'object' && patch.target !== null) {
    merged.target = { ...previous.target, ...patch.target }
  }
  return merged
}

/** Apply one `api/spec` operation under the per-file lock */
export async function applyOp(input, deps = {}) {
  const { pagePath, meta, op, body = {} } = input
  if (op !== 'upsert' && op !== 'delete' && op !== 'status') {
    throw new StoreError('op 只支持 upsert / delete / status', 400)
  }
  return withFileLock(sidecarPathOf(pagePath), async () => {
    const existing = await readSidecar(pagePath, deps)
    const base = hydrateSidecar(existing ?? emptySidecar(meta), meta)
    const clock = deps.clock
    let items = base.items
    let item
    let removed
    let changed = true
    if (op === 'upsert') {
      if (typeof body.item !== 'object' || body.item === null) throw new StoreError('upsert 需要 item', 400)
      const candidate = mergePatch(items, body.item)
      const normalized = normalizeItem(candidate, {
        revision: meta.revision,
        clock,
        random: deps.random,
        defaultViewport: existing?.page?.viewport,
      })
      const merged = mergeItems(items, normalized, { clock })
      items = merged.items
      item = merged.item
      changed = true
    } else if (op === 'delete') {
      if (typeof body.id !== 'string' || body.id === '') throw new StoreError('delete 需要 id', 400)
      const result = deleteItem(items, body.id)
      items = result.items
      removed = result.removed
      item = result.removed
    } else {
      if (typeof body.id !== 'string' || body.id === '') throw new StoreError('status 需要 id', 400)
      if (typeof body.status !== 'string' || body.status === '') throw new StoreError('status 需要 status', 400)
      const result = setItemStatus(items, body.id, body.status, { clock })
      items = result.items
      item = result.item
      changed = result.changed
    }
    const viewport = existing?.page?.viewport ?? item?.target?.viewport ?? { w: 1920, h: 1080 }
    const next = {
      schemaVersion: SCHEMA_VERSION,
      page: { ...base.page, title: meta.title ?? base.page.title, viewport, openCount: openCountOf(items) },
      items,
    }
    await writeSidecar(pagePath, next, deps)
    return { sidecar: next, item, removed, changed }
  })
}

/** Map model/store errors to an HTTP status without leaking internals */
export function statusOf(error) {
  if (error instanceof StoreError || error instanceof ModelError) return { status: error.status, message: error.message }
  return { status: 500, message: error instanceof Error ? error.message : String(error) }
}
