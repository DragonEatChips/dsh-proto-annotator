/**
 * Prototype library: the plugin no longer requires prototypes to live inside
 * the workspace root. Files can be uploaded, zipped, fetched from a URL, or
 * mounted from any local directory; everything imported lands under
 * `<workspace>/原型库/导入-<stamp>/` so page scanning still has one place to
 * look, while mounts point at the original directory (nothing is copied).
 */
import * as fsMod from 'node:fs'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { unzip } from './zip.js'
import { SKIP_DIRS } from './paths.js'

/** Directory (relative to the workspace root) that holds imports and mounts. */
export const LIBRARY_DIRNAME = '原型库'
const MOUNTS_FILE = '.mounts.json'
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024
const MAX_FILE_BYTES = 8 * 1024 * 1024

/** Absolute library directory for a workspace root */
export function libraryDir(cwd) {
  return path.join(cwd, LIBRARY_DIRNAME)
}

/** Read the persisted mount list (absolute directories) */
export function readMounts(cwd) {
  const file = path.join(libraryDir(cwd), MOUNTS_FILE)
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const list = Array.isArray(parsed?.mounts) ? parsed.mounts : []
    return list.filter(item => typeof item === 'string' && item !== '')
  } catch {
    return []
  }
}

/** Persist the mount list, creating the library directory when needed */
export function writeMounts(cwd, mounts) {
  const dir = libraryDir(cwd)
  mkdirSync(dir, { recursive: true })
  const unique = [...new Set(mounts)]
  writeFileSync(path.join(dir, MOUNTS_FILE), JSON.stringify({ version: 1, mounts: unique }, null, 2), { mode: 0o600 })
  return unique
}

/** Roots actually scanned: configured roots + the library + every live mount */
export function effectiveRoots(cwd, configured = []) {
  const roots = [...configured]
  const lib = libraryDir(cwd)
  if (existsSync(lib)) roots.push(lib)
  for (const mount of readMounts(cwd)) {
    try {
      if (statSync(mount).isDirectory()) roots.push(mount)
    } catch {}
  }
  return [...new Set(roots)]
}

/**
 * Mount one local directory — or one `.html` file, whose directory is mounted so
 * the prototype's relative assets keep working. Nothing is copied.
 */
export function addMount(cwd, input) {
  const target = normalizeLocalPath(input)
  let real
  try {
    real = realpathSync(target)
  } catch {
    throw new Error(`路径不存在：${target}`)
  }
  const stat = statSync(real)
  if (!stat.isDirectory()) {
    if (stat.isFile() && /\.html?$/i.test(real)) {
      // A single prototype file: mount the directory it lives in.
      real = realpathSync(path.dirname(real))
    } else {
      throw new Error(`只能挂载目录或 .html 文件：${real}`)
    }
  }
  if (!containsHtml(real)) throw new Error(`目录里没有 .html 原型（最多 4 层）：${real}`)
  const mounts = readMounts(cwd)
  if (!mounts.includes(real)) mounts.push(real)
  writeMounts(cwd, mounts)
  return { dir: real, mounts: readMounts(cwd) }
}

/** Drop one mount */
export function removeMount(cwd, input) {
  const target = normalizeLocalPath(input)
  let real = target
  try {
    real = realpathSync(target)
  } catch {}
  const mounts = readMounts(cwd).filter(item => item !== real && item !== target)
  writeMounts(cwd, mounts)
  return mounts
}

/** Write one generated prototype set into the library, one directory per preset */
export function writeGenerated(cwd, dir, files) {
  const safeDir = safeSegment(dir)
  if (!safeDir) throw new Error('生成目录名不合法')
  const target = path.join(libraryDir(cwd), safeDir)
  mkdirSync(target, { recursive: true })
  let written = 0
  for (const file of files) {
    const rel = safeRelative(file.rel)
    if (!rel) throw new Error(`生成文件名不合法：${file.rel}`)
    const full = path.join(target, rel)
    if (!full.startsWith(target + path.sep)) throw new Error(`生成文件越界：${file.rel}`)
    mkdirSync(path.dirname(full), { recursive: true })
    const payload = Buffer.isBuffer(file.html) ? file.html : Buffer.from(String(file.html), 'utf8')
    if (payload.length > MAX_FILE_BYTES) throw new Error(`生成文件过大：${file.rel}`)
    writeFileSync(full, payload, { mode: 0o644 })
    written += 1
  }
  return { dir: target, written }
}

/** Store uploaded files (text or base64) under one import directory */
export function importFiles(cwd, files) {
  if (!Array.isArray(files) || files.length === 0) throw new Error('没有收到文件')
  const dir = nextImportDir(cwd)
  let written = 0
  for (const file of files) {
    const rel = safeRelative(file?.path ?? file?.name)
    const data = decodeFile(file)
    if (data.length > MAX_UPLOAD_BYTES) throw new Error(`文件过大：${rel}`)
    const target = path.join(dir, rel)
    if (!target.startsWith(dir + path.sep)) throw new Error(`非法路径：${rel}`)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, data)
    written++
  }
  return { dir, files: written, warnings: missingAssets(dir) }
}

/** Unzip one uploaded archive under one import directory */
export function importZip(cwd, name, content) {
  const entries = unzip(Buffer.from(String(content ?? ''), 'base64'))
  const root = path.join(nextImportDir(cwd), safeSegment(String(name ?? 'archive').replace(/\.zip$/i, '')) || 'archive')
  for (const entry of entries) {
    const rel = safeRelative(entry.path)
    const target = path.join(root, rel)
    if (!target.startsWith(root + path.sep)) throw new Error(`非法路径：${entry.path}`)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, entry.data)
  }
  return { dir: root, files: entries.length, warnings: missingAssets(root) }
}

/** Fetch one HTML page from a URL and store it as a prototype */
export async function importUrl(cwd, input) {
  if (/^file:/i.test(String(input ?? '').trim())) {
    const local = fileUrlToPath(input)
    const result = copyToLibrary(cwd, local)
    return { dir: result.dir, file: path.join(result.dir, path.basename(local)), warnings: result.warnings }
  }
  let url
  try {
    url = new URL(String(input))
  } catch {
    throw new Error('网址不合法')
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('只支持 http/https 网址')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  let response
  try {
    response = await fetch(url, { signal: controller.signal, redirect: 'follow' })
  } catch (error) {
    throw new Error(`抓取失败：${error?.message ?? error}`)
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) throw new Error(`抓取失败：HTTP ${response.status}`)
  const type = String(response.headers.get('content-type') ?? '')
  if (!type.includes('html')) throw new Error(`不是 HTML 页面（${type || '未知类型'}）`)
  const html = await response.text()
  if (Buffer.byteLength(html) > MAX_UPLOAD_BYTES) throw new Error('页面超过 64MB')
  const dir = nextImportDir(cwd)
  const file = path.join(dir, slugOf(url) + '.html')
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, html)
  return { dir, file }
}

/**
 * Turn a pasted `file://` link (very common: the user copies the address bar of a
 * prototype opened by double-click) into a filesystem path. Chinese characters arrive
 * percent-encoded, so the pathname has to be decoded.
 */
export function fileUrlToPath(input) {
  const value = String(input ?? '').trim()
  if (!/^file:/i.test(value)) return value
  let url
  try { url = new URL(value) } catch { throw new Error('本地链接不合法') }
  if (url.hostname && url.hostname !== 'localhost') throw new Error('只支持本机的 file:// 链接')
  let pathname = url.pathname
  try { pathname = decodeURIComponent(pathname) } catch { /* 已经解码过就原样用 */ }
  return pathname
}

/** Expand `~` and resolve a user-supplied local path */
function normalizeLocalPath(input) {
  let value = fileUrlToPath(input)
  if (value === '') throw new Error('路径为空')
  // Users also paste paths with an in-page anchor: /a/b.html#modules
  if (value.includes('#')) value = value.slice(0, value.indexOf('#'))
  const home = process.env.HOME ?? ''
  const expanded = value === '~' ? home : value.startsWith('~/') ? path.join(home, value.slice(2)) : value
  const resolved = path.isAbsolute(expanded) ? expanded : path.resolve(process.cwd(), expanded)
  // A path copied from a URL bar can still be percent-encoded without the scheme.
  if (/%[0-9A-Fa-f]{2}/.test(resolved)) {
    try {
      const decoded = decodeURIComponent(resolved)
      if (decoded !== resolved && existsSync(decoded)) return decoded
    } catch { /* 非法转义按原样用 */ }
  }
  return resolved
}

/** True when a directory holds at least one HTML file within four levels */
function containsHtml(dir, depth = 0) {
  if (depth > 4) return false
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return false
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const full = path.join(dir, entry.name)
    if (entry.isFile() && /\.html?$/i.test(entry.name)) return true
    if (entry.isDirectory() && containsHtml(full, depth + 1)) return true
  }
  return false
}

/** A fresh `<library>/导入-YYYYMMDD-HHmmss[-n]` directory */
function nextImportDir(cwd) {
  const base = libraryDir(cwd)
  mkdirSync(base, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  let candidate = path.join(base, `导入-${stamp}`)
  for (let i = 2; existsSync(candidate); i++) candidate = path.join(base, `导入-${stamp}-${i}`)
  mkdirSync(candidate, { recursive: true })
  return candidate
}

/** Decode `{content}` as base64 or utf8 text, whichever the caller supplied */
function decodeFile(file) {
  if (typeof file?.base64 === 'string') return Buffer.from(file.base64, 'base64')
  if (typeof file?.content === 'string') return Buffer.from(file.content, 'utf8')
  throw new Error('文件内容为空')
}

/** Reject traversal and absolute paths from archives or uploads */
function safeRelative(input) {
  const value = String(input ?? '').replace(/\\/g, '/')
  const parts = value.split('/').filter(part => part !== '' && part !== '.' && part !== '..')
  if (parts.length === 0) throw new Error('文件名为空')
  return parts.map(safeSegment).join('/')
}

/** One path segment, stripped of bytes that upset filesystems */
function safeSegment(value) {
  return String(value).replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120)
}

/** A readable file name for a URL */
function slugOf(url) {
  const last = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '')
  const base = last.replace(/\.html?$/i, '') || url.hostname.replace(/\./g, '-')
  return safeSegment(base) || 'prototype'
}

export { pathToFileURL }

const ASSET_REF = /\b(?:src|href)\s*=\s*["']([^"'>]+)["']/gi

/** Relative local files an imported page points at that did not come along. */
export function missingAssets(dir, fs = fsMod, limit = 8) {
  const missing = []
  const walk = current => {
    let entries
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name) && entry.name !== LIBRARY_DIRNAME) walk(full); continue }
      if (!/\.html?$/i.test(entry.name)) continue
      let html = ''
      try { html = String(fs.readFileSync(full, 'utf8')) } catch { continue }
      for (const match of html.matchAll(ASSET_REF)) {
        const ref = match[1].trim()
        if (!ref || /^(?:[a-z]+:|#|\/\/)/i.test(ref) || ref.startsWith('/')) continue
        const clean = ref.split(/[?#]/)[0]
        const target = path.join(path.dirname(full), clean)
        try { fs.statSync(target) } catch {
          const relative = path.relative(dir, target)
          if (!missing.includes(relative) && missing.length < limit) missing.push(relative)
        }
      }
    }
  }
  walk(dir)
  return missing
}

const COPY_SKIP = new Set(['node_modules', '.git', '.svn', '.hg', '.next', '.cache', '.tmp', 'dist', 'build', 'Library', '__pycache__', '.DS_Store'])
const MAX_COPY_FILES = 600
const MAX_COPY_BYTES = 64 * 1024 * 1024

/** Copy a file or a folder the user picked from disk into the plugin-owned library. */
export function copyToLibrary(cwd, input, fs = fsMod) {
  const source = normalizeLocalPath(input)
  if (!source) throw new Error('请填写要复制的本地路径')
  let stat
  try { stat = fs.statSync(source) } catch { throw new Error('路径不存在：' + source) }
  const root = nextImportDir(cwd)
  const base = stat.isDirectory() ? path.basename(source) : path.basename(source, path.extname(source))
  const target = path.join(root, safeSegment(base) || 'prototype')
  let files = 0
  let bytes = 0
  const copy = (from, to) => {
    const info = fs.statSync(from)
    if (info.isDirectory()) {
      fs.mkdirSync(to, { recursive: true })
      for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
        if (COPY_SKIP.has(entry.name)) continue
        copy(path.join(from, entry.name), path.join(to, entry.name))
        if (files > MAX_COPY_FILES) throw new Error(`文件太多（超过 ${MAX_COPY_FILES} 个），请先精简目录或用 zip 导入`)
      }
      return
    }
    bytes += info.size
    if (bytes > MAX_COPY_BYTES) throw new Error('目录过大（超过 64MB），请先精简或用 zip 导入')
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(from, to)
    files++
  }
  if (stat.isDirectory()) copy(source, target)
  else {
    fs.mkdirSync(target, { recursive: true })
    fs.copyFileSync(source, path.join(target, path.basename(source)))
    files = 1
  }
  return { dir: target, files, warnings: missingAssets(target, fs) }
}
