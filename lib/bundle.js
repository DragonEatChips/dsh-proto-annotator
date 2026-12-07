/**
 * Annotation copies.
 *
 * The main flow is "annotate a copy, edit the original": the plugin copies the
 * page (and the assets it references) into `原型库/标注副本-<stamp>/`, the user
 * annotates that copy, and every instruction points back at the original file.
 * The original prototype is never touched, so a sidecar can never pollute a
 * deliverable and the model always edits the file the user actually ships.
 *
 * The copy→original mapping lives in `原型库/.copies.json` instead of the
 * sidecar, because sidecars are re-hydrated from the page on every write and
 * would lose extra fields.
 */
import fsMod from 'node:fs'
import path from 'node:path'
import { libraryDir } from './library.js'

/** File that records copy → original */
const REGISTRY = '.copies.json'

/** Prefix of every annotation-copy directory */
export const COPY_PREFIX = '标注副本-'

/** Guard rails for one copy job */
const MAX_FILES = 200
const MAX_BYTES = 32 * 1024 * 1024

/** Same reference syntax the import warnings use */
const ASSET_REF = /(?:src|href)\s*=\s*["']([^"']+)["']/gi
const CSS_URL = /url\(\s*["']?([^"')]+)["']?\s*\)/gi

/** Absolute path of the copy registry */
export function copyRegistryPath(cwd) {
  return path.join(libraryDir(cwd), REGISTRY)
}

/** Read the copy registry (empty when missing or corrupt) */
export function readCopies(cwd, fs = fsMod) {
  try {
    const parsed = JSON.parse(String(fs.readFileSync(copyRegistryPath(cwd), 'utf8')))
    if (parsed && typeof parsed === 'object' && parsed.copies && typeof parsed.copies === 'object') return parsed.copies
  } catch {}
  return {}
}

/** Record one copy → original mapping */
export function addCopy(cwd, entry, fs = fsMod) {
  const copies = readCopies(cwd, fs)
  copies[entry.copyPath] = {
    originPath: entry.originPath,
    originRevision: entry.originRevision,
    createdAt: new Date().toISOString(),
  }
  const file = copyRegistryPath(cwd)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, copies }, null, 2)}\n`, { mode: 0o600 })
  return copies[entry.copyPath]
}

/** Original file behind a copy page, or null when the page is not a copy */
export function findOrigin(cwd, pagePath, fs = fsMod) {
  const copies = readCopies(cwd, fs)
  const hit = copies[pagePath]
  if (hit) return hit
  // A copied directory may be renamed or the registry copied along; fall back to
  // a unique basename match inside recorded copies.
  const base = path.basename(pagePath)
  const loose = Object.entries(copies).filter(([copy]) => path.basename(copy) === base)
  return loose.length === 1 ? loose[0][1] : null
}

/** Whether a directory already is an annotation copy */
export function isCopyDir(dir) {
  return path.basename(dir).startsWith(COPY_PREFIX) || path.basename(path.dirname(dir)).startsWith(COPY_PREFIX)
}

/** Turn a page name into a directory-safe slug */
function slugOf(pagePath) {
  const base = path.basename(pagePath, path.extname(pagePath))
  const cleaned = base.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned === '' ? 'prototype' : cleaned.slice(0, 40)
}

/** UTC stamp that sorts chronologically */
function stampOf(clock) {
  const raw = typeof clock === 'function' ? clock() : new Date()
  const now = raw instanceof Date ? raw : new Date(raw)
  return now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '')
}

/** Local, relative asset references of one HTML or CSS file */
function referencesOf(text, ext) {
  const out = []
  const pattern = ext === '.css' ? CSS_URL : ASSET_REF
  for (const match of String(text).matchAll(pattern)) {
    const ref = String(match[1] ?? '').trim()
    if (ref === '' || /^(?:[a-z]+:|#|\/\/|data:)/i.test(ref) || ref.startsWith('/')) continue
    const clean = ref.split(/[?#]/)[0]
    if (clean !== '') out.push(clean)
  }
  return out
}

/**
 * Copy one page and its local assets into a fresh annotation-copy directory.
 *
 * Returns `{ dir, copyPath, files, bytes, warnings }`. Assets that are missing
 * are reported instead of failing: a prototype that already renders without
 * them still renders in the copy.
 */
export function copyPageBundle(cwd, pagePath, options = {}) {
  const fs = options.fs ?? fsMod
  const sourceDir = path.dirname(pagePath)
  const dir = path.join(libraryDir(cwd), `${COPY_PREFIX}${stampOf(options.clock)}`, slugOf(pagePath))
  fs.mkdirSync(dir, { recursive: true })
  let files = 0
  let bytes = 0
  const warnings = []
  const copied = new Set()
  const copyOne = (from, rel) => {
    if (copied.has(rel)) return
    let info
    try { info = fs.statSync(from) } catch { warnings.push(rel); return }
    if (!info.isFile()) return
    bytes += info.size
    files += 1
    if (files > MAX_FILES) throw new Error(`关联文件太多（超过 ${MAX_FILES} 个），请先精简原型再标注`)
    if (bytes > MAX_BYTES) throw new Error('关联文件过大（超过 32MB），请先精简原型再标注')
    const target = path.join(dir, rel)
    if (!target.startsWith(dir + path.sep)) throw new Error(`资源路径越界：${rel}`)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(from, target)
    copied.add(rel)
  }
  const base = path.basename(pagePath)
  copyOne(pagePath, base)
  const queue = [{ rel: base, ext: path.extname(base).toLowerCase() }]
  while (queue.length > 0) {
    const current = queue.shift()
    let text = ''
    try { text = String(fs.readFileSync(path.join(dir, current.rel), 'utf8')) } catch { continue }
    for (const ref of referencesOf(text, current.ext)) {
      const rel = path.normalize(path.join(path.dirname(current.rel), ref))
      if (rel.startsWith('..')) continue
      const ext = path.extname(rel).toLowerCase()
      const existed = copied.has(rel)
      copyOne(path.join(sourceDir, rel), rel)
      if (!existed && copied.has(rel) && (ext === '.css' || ext === '.html' || ext === '.htm')) {
        queue.push({ rel, ext })
      }
    }
  }
  return { dir, copyPath: path.join(dir, base), files, bytes, warnings }
}
