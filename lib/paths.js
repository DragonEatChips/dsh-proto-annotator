/**
 * Path policy: allowed roots, escape-proof resolution, and prototype page enumeration.
 *
 * Every function here takes an optional dependency object, so tests can drive the
 * filesystem without touching the real profile. Nothing in this module writes.
 */
import { createHash } from 'node:crypto'
import fsDefault from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Default root: the workspace that holds the HTML prototypes. */
export const DEFAULT_ROOTS = ['/Users/long/Desktop/Job/Job/PD工作/产品/DSHarness']

/**
 * The plugin is used by one person on their own machine, so the default policy is
 * "read and write anywhere in the workspace tree and the home directory". Roots
 * only decide what shows up in the page list; ``allowAnyPath`` (on by default)
 * lets a page be opened by absolute path even when it sits outside every root.
 */
export const DEFAULT_EXTRA_ROOTS = [os.homedir()]

/** Directories never descended into while scanning prototypes. */
export const SKIP_DIRS = new Set([
  'node_modules', '.git', '.tmp', '.cache', '归档', 'dist', 'build',
  'Library', 'Applications', 'System', '.Trash', 'Pods', '.venv', 'venv',
  '.next', '.nuxt', 'coverage', 'vendor',
])

/** Extensions that count as a prototype page. */
export const PAGE_EXTS = new Set(['.html', '.htm'])

/** Extensions the site proxy may serve (everything else is refused). */
export const ASSET_EXTS = new Set([
  '.html', '.htm', '.css', '.js', '.mjs', '.json', '.svg', '.png', '.jpg', '.jpeg',
  '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.map', '.txt',
])

/** MIME table for the site proxy. */
const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
])

/** An expected, user-facing failure carrying the HTTP status it maps to. */
export class PathError extends Error {
  /** @param {string} message - what the user should read */
  constructor(message, status = 400) {
    super(message)
    this.name = 'PathError'
    this.status = status
  }
}

/** Resolve configured roots against the working directory */
export function normalizeRoots(roots = DEFAULT_ROOTS, cwd = process.cwd()) {
  const out = []
  const wanted = Array.isArray(roots) && roots.length > 0 ? roots : [cwd]
  for (const root of wanted) {
    if (typeof root !== 'string' || root.trim() === '') continue
    const abs = path.resolve(cwd, root)
    if (!out.includes(abs)) out.push(abs)
  }
  return out
}

/** Whether one path is the parent itself or lives below it */
export function isInside(parent, child) {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}

/** Base64url without padding, used as the site-proxy directory token */
export function encodeToken(value) {
  return Buffer.from(value, 'utf8').toString('base64url')
}

/** Decode a site-proxy directory token */
export function decodeToken(token) {
  if (typeof token !== 'string' || token === '') throw new PathError('缺少目录 token', 400)
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new PathError('目录 token 格式不合法', 400)
  let value
  try {
    value = Buffer.from(token, 'base64url').toString('utf8')
  } catch {
    throw new PathError('目录 token 解码失败', 400)
  }
  if (!path.isAbsolute(value) || value.includes('\0')) throw new PathError('目录 token 必须编码绝对目录', 400)
  return value
}

/** Sidecar filename for a prototype: same directory, `<name>.annotations.json` */
export function sidecarPathOf(pagePath) {
  const ext = path.extname(pagePath)
  const base = path.basename(pagePath, ext)
  return path.join(path.dirname(pagePath), `${base}.annotations.json`)
}

/** SHA-256 of content, first 16 hex characters: the page revision */
export function revisionOf(content) {
  return createHash('sha256').update(content).digest('hex').slice(0, 16)
}

/** Visible title of an HTML document, decoded and trimmed */
export function titleOf(html, fallback = '') {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  if (!match) return fallback
  const text = match[1]
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (_, entity) => decodeEntity(entity))
    .replace(/\s+/g, ' ')
    .trim()
  return text || fallback
}

/** Decode the small entity set a title is likely to use */
function decodeEntity(entity) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  const key = entity.toLowerCase()
  if (Object.hasOwn(named, key)) return named[key]
  if (key.startsWith('#x')) return String.fromCodePoint(Number.parseInt(key.slice(2), 16) || 32)
  if (key.startsWith('#')) return String.fromCodePoint(Number.parseInt(key.slice(1), 10) || 32)
  return `&${entity};`
}

/** MIME type for a served asset */
export function contentTypeFor(ext) {
  return MIME.get(ext.toLowerCase()) ?? 'application/octet-stream'
}

/** Real paths of roots that currently exist */
export function realRoots(roots, fs = fsDefault) {
  const out = []
  for (const root of roots) {
    try {
      const real = fs.realpathSync(root)
      if (!out.includes(real)) out.push(real)
    } catch {
      // A root that does not exist simply contributes nothing.
    }
  }
  return out
}

/** Refuse a real path that no configured root contains */
export function assertWithinRoots(realPath, roots, fs = fsDefault) {
  for (const root of realRoots(roots, fs)) {
    if (isInside(root, realPath)) return root
  }
  throw new PathError('目标不在允许的原型根目录内', 403)
}

/** Path of a file relative to one root, labelled with the root when it is not the workspace */
export function labelInRoot(root, realPath, roots, fs = fsDefault) {
  const relative = path.relative(root, realPath)
  const first = realRoots(roots, fs)[0]
  if (!first || root === first) return relative
  return path.join(path.basename(root), relative)
}

/** Relative path of a file against the first root that contains it */
export function relativeToRoots(realPath, roots, fs = fsDefault) {
  for (const root of realRoots(roots, fs)) {
    if (isInside(root, realPath)) return labelInRoot(root, realPath, roots, fs)
  }
  return path.basename(realPath)
}

/** Validate an absolute page path and return its resolved identity */
export function resolvePagePath(roots, page, deps = {}) {
  const fs = deps.fs ?? fsDefault
  if (typeof page !== 'string' || page.trim() === '') throw new PathError('page 参数必填', 400)
  if (page.includes('\0') || !path.isAbsolute(page)) throw new PathError('page 必须是绝对路径', 400)
  const ext = path.extname(page).toLowerCase()
  if (!PAGE_EXTS.has(ext)) throw new PathError('page 只支持 .html / .htm', 400)
  let real
  try {
    real = fs.realpathSync(page)
  } catch {
    throw new PathError('页面不存在', 404)
  }
  let stat
  try {
    stat = fs.statSync(real)
  } catch {
    throw new PathError('页面不存在', 404)
  }
  if (!stat.isFile()) throw new PathError('页面不存在', 404)
  if (deps.allowAnyPath === false) assertWithinRoots(real, roots, fs)
  let html
  try {
    html = fs.readFileSync(real, 'utf8')
  } catch {
    throw new PathError('页面不存在', 404)
  }
  return {
    path: real,
    relPath: relativeToRoots(real, roots, fs),
    title: titleOf(html, path.basename(real, ext)),
    revision: revisionOf(html),
    bytes: stat.size,
    mtime: new Date(stat.mtimeMs).toISOString(),
    dir: path.dirname(real),
  }
}

/**
 * Resolve a page the way a person writes it: absolute path, workspace-relative
 * path, or a bare file name.
 *
 * The tool surface is used from chat, where the model often only knows
 * `原型库/审批/首页.html` or `首页.html`; requiring a full absolute path made
 * those calls fail with a confusing 400.
 */
export function resolvePageLoose(roots, page, deps = {}) {
  const fs = deps.fs ?? fsDefault
  if (typeof page !== 'string' || page.trim() === '') throw new PathError('page 参数必填', 400)
  const input = page.trim()
  const ext = path.extname(input).toLowerCase()
  if (ext !== '' && !PAGE_EXTS.has(ext)) throw new PathError('page 只支持 .html / .htm', 400)
  if (path.isAbsolute(input)) return resolvePagePath(roots, input, deps)
  const list = normalizeRoots(roots, deps.cwd ?? process.cwd())
  for (const root of list) {
    const abs = path.resolve(root, input)
    let real
    try {
      real = fs.realpathSync(abs)
      if (!fs.statSync(real).isFile()) continue
    } catch {
      continue
    }
    return resolvePagePath(list, real, deps)
  }
  if (!input.includes('/') && !input.includes(path.sep)) {
    const listed = listPages({
      roots: list,
      maxHtmlBytes: deps.maxHtmlBytes,
      maxPages: deps.maxPages,
    })
    const hits = listed.pages.filter(candidate => path.basename(candidate.path) === input)
    if (hits.length === 1) return hits[0]
    if (hits.length > 1) {
      // A copy created by /api/open carries the same file name. Prefer the
      // original: that is the file the user means when typing a bare name.
      const originals = hits.filter(hit => !String(hit.relPath).includes('标注副本-'))
      const pool = originals.length > 0 ? originals : hits
      if (pool.length === 1) return pool[0]
      const shortest = [...pool].sort((a, b) => a.relPath.length - b.relPath.length)
      if (shortest.length > 1 && shortest[0].relPath.length < shortest[1].relPath.length) return shortest[0]
      throw new PathError(`找到多个同名页面：${pool.map(hit => hit.relPath).join('、')}`, 400)
    }
  }
  throw new PathError(`页面不存在：${input}`, 404)
}

/** Resolve one asset served under `/proto-annotate/site/<token>/<rel>` */
export function resolveAsset(roots, token, rel, deps = {}) {
  const fs = deps.fs ?? fsDefault
  const dir = decodeToken(token)
  if (typeof rel !== 'string' || rel === '' || rel.includes('\0')) throw new PathError('缺少资源路径', 404)
  const ext = path.extname(rel).toLowerCase()
  if (!ASSET_EXTS.has(ext)) throw new PathError('不允许的资源类型', 403)
  const target = path.resolve(dir, rel)
  let real
  try {
    real = fs.realpathSync(target)
  } catch {
    throw new PathError('资源不存在', 404)
  }
  let stat
  try {
    stat = fs.statSync(real)
  } catch {
    throw new PathError('资源不存在', 404)
  }
  if (!stat.isFile()) throw new PathError('资源不存在', 404)
  assertWithinRoots(real, roots, fs)
  return { path: real, ext, bytes: stat.size }
}

/** Enumerate prototype pages below the configured roots */
export function listPages(options = {}) {
  const fs = options.fs ?? fsDefault
  const roots = normalizeRoots(options.roots ?? DEFAULT_ROOTS, options.cwd ?? process.cwd())
  const maxHtmlBytes = positive(options.maxHtmlBytes, 8 * 1024 * 1024)
  const maxPages = positive(options.maxPages, 800)
  const maxDepth = options.maxDepth ?? 6
  const pages = []
  const seen = new Set()

  const firstRealRoot = roots.length > 0 ? (() => { try { return fs.realpathSync(roots[0]) } catch { return null } })() : null
  for (const root of roots) {
    let realRoot
    try {
      realRoot = fs.realpathSync(root)
    } catch {
      continue
    }
    const queue = [[realRoot, 0]]
    while (queue.length > 0 && pages.length < maxPages) {
      const [dir, depth] = queue.shift()
      let entries
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      const subdirs = []
      for (const entry of entries) {
        if (pages.length >= maxPages) break
        const full = path.join(dir, entry.name)
        let isFile = entry.isFile()
        let isDir = entry.isDirectory()
        if (!isFile && !isDir) {
          try {
            const stat = fs.statSync(full)
            isFile = stat.isFile()
            isDir = stat.isDirectory()
          } catch {
            continue
          }
        }
        if (isDir) {
          if (depth < maxDepth && !SKIP_DIRS.has(entry.name)) subdirs.push([full, depth + 1])
          continue
        }
        if (!isFile) continue
        if (!PAGE_EXTS.has(path.extname(entry.name).toLowerCase())) continue
        let real
        let stat
        try {
          real = fs.realpathSync(full)
          stat = fs.statSync(real)
        } catch {
          continue
        }
        if (!stat.isFile() || stat.size > maxHtmlBytes) continue
        if (!isInside(realRoot, real)) continue
        if (seen.has(real)) continue
        let html
        try {
          html = fs.readFileSync(real, 'utf8')
        } catch {
          continue
        }
        seen.add(real)
        // Pages inside a mounted directory keep that directory's name, so two
        // roots with the same file name stay distinguishable in the picker.
        const relPath = realRoot === firstRealRoot ? path.relative(realRoot, real) : path.join(path.basename(realRoot), path.relative(realRoot, real))
        pages.push({
          path: real,
          relPath,
          title: titleOf(html, path.basename(real, path.extname(real))),
          revision: revisionOf(html),
          bytes: stat.size,
          mtime: new Date(stat.mtimeMs).toISOString(),
          dir: path.dirname(real),
        })
      }
      queue.push(...subdirs)
    }
  }
  return { roots, pages }
}

/** Coerce a configured number to a positive value */
function positive(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}
