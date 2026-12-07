/**
 * HTTP surface of the plugin, as a pure `(method, path, query, body, deps)`
 * dispatcher. `lib/index.js` turns the returned plain object into a `Response`;
 * tests call this directly, with no server and no browser.
 */
import { promises as fsPromises } from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_ROOTS, PathError, contentTypeFor, encodeToken, listPages, normalizeRoots,
  resolveAsset, resolvePagePath, resolvePageLoose, revisionOf,
} from './paths.js'
import { applyOp, readSpec, statusOf } from './store.js'
import { countItems, staleCountOf } from './models.js'
import { injectOverlay } from './pageproxy.js'
import { addMount, copyToLibrary, effectiveRoots, importFiles, importUrl, importZip, libraryDir, readMounts, removeMount, writeGenerated } from './library.js'
import { locateInSource } from './source.js'
import { renderBrief, renderMarkdown } from './markdown.js'
import { addCopy, copyPageBundle, findOrigin, isCopyDir } from './bundle.js'

/** URL prefix owned by the plugin. */
export const PREFIX = '/proto-annotate'

/** Largest accepted JSON mutation body. */
export const MAX_BODY_BYTES = 1024 * 1024

/** One annotation may not exceed this serialized size */
export const MAX_ITEM_BYTES = 256 * 1024

/** Largest accepted import body (uploaded prototypes travel as JSON base64). */
export const MAX_IMPORT_BYTES = 72 * 1024 * 1024

/** Recent rejected writes, newest last: kept so a 403 can be diagnosed */
const REJECTS = []
const REJECT_LIMIT = 20

/** Remember one rejected write with the headers that explain the decision */
function recordReject(deps, urlPath, headers) {
  const pick = name => {
    const value = deps[name]
    if (value !== undefined) return String(value)
    return String(headers?.get?.(name) ?? headers?.[name] ?? '')
  }
  REJECTS.push({
    at: new Date().toISOString(),
    path: urlPath,
    origin: pick('origin'),
    host: pick('host'),
    secFetchSite: pick('sec-fetch-site'),
    secFetchMode: pick('sec-fetch-mode'),
    referer: pick('referer'),
    userAgent: pick('user-agent'),
  })
  if (REJECTS.length > REJECT_LIMIT) REJECTS.shift()
}

/** Hostnames treated as the local machine (desktop shell, loopback servers) */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** Hostname part of a `Host` header or URL host, lower-cased */
function hostnameOf(value) {
  const raw = String(value ?? '').trim().toLowerCase()
  if (raw === '') return ''
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']')
    return end < 0 ? raw : raw.slice(0, end + 1)
  }
  return raw.split(':')[0]
}

/** Whether a hostname points at this machine */
export function isLoopback(value) {
  return LOOPBACK.has(hostnameOf(value))
}

/**
 * Whether a request may mutate annotations.
 *
 * The desktop shell serves its Web UI and sidebar browser from `dsh-app://app/`,
 * and those pages reach this server over loopback. Requests from them carry
 * either `Origin: dsh-app://app`, `Origin: null`, or a loopback host whose port
 * can differ from ours, while `Sec-Fetch-Site` still says `cross-site` because
 * a custom scheme and `http:` count as different sites. So a loopback-to-loopback
 * hop, a `null` origin, or the shell scheme is treated as first-party, and
 * `cross-site` is only decisive when no Origin header came along at all.
 */
export function isSameOrigin(input) {
  const site = String(input.secFetchSite ?? '').toLowerCase()
  const origin = input.origin
  const host = String(input.host ?? '').toLowerCase()
  if (!origin) return site !== 'cross-site'
  if (origin === 'null') return isLoopback(host)
  let parsed
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (parsed.protocol === 'dsh-app:') return true
  if (host !== '' && parsed.host.toLowerCase() === host) return true
  return isLoopback(parsed.hostname) && isLoopback(host)
}

/** Human-readable detail for a rejected write, so a failure is diagnosable */
export function describeOriginMismatch(input) {
  const origin = input.origin === undefined ? '无' : String(input.origin)
  const host = String(input.host ?? '').trim() || '无'
  const site = String(input.secFetchSite ?? '').trim() || '无'
  return `origin=${origin} host=${host} sec-fetch-site=${site}`
}

/** Dispatch one request */
export async function handle(method, pathname, query = {}, body = null, deps = {}) {
  const verb = String(method ?? 'GET').toUpperCase()
  const urlPath = String(pathname ?? '')
  const headers = deps.headers ?? {}
  // `原型库/` and every mounted directory join the configured roots, so an
  // imported prototype becomes a normal page without a restart.
  // When the caller names a workspace, the prototype library (`原型库/`) and
  // every mounted directory join the configured roots; without one (unit
  // tests, tool calls) only the configured roots are scanned.
  const workspace = typeof deps.cwd === 'string' && deps.cwd !== ''
    ? deps.cwd
    : (Array.isArray(DEFAULT_ROOTS) ? DEFAULT_ROOTS[0] : process.cwd())
  const roots = typeof deps.cwd === 'string' && deps.cwd !== ''
    ? effectiveRoots(workspace, deps.roots ?? DEFAULT_ROOTS)
    : (deps.roots ?? DEFAULT_ROOTS)
  const env = {
    cwd: workspace,
    roots: normalizeRoots(roots),
    maxHtmlBytes: deps.maxHtmlBytes ?? 8 * 1024 * 1024,
    maxPages: deps.maxPages ?? 800,
    fs: deps.fs,
    io: deps.io,
    clock: deps.clock,
    random: deps.random,
    logger: deps.logger,
  }
  try {
    if (urlPath === `${PREFIX}/api/pages`) {
      if (verb !== 'GET' && verb !== 'HEAD') return fail(405, '只支持 GET')
      return await pages({ ...env, base: publicBase(deps) })
    }
    if (urlPath === `${PREFIX}/api/spec`) {
      if (verb === 'GET' || verb === 'HEAD') return await spec(env, query)
      if (verb === 'POST') {
        const origin = {
          origin: deps.origin ?? header(headers, 'origin'),
          secFetchSite: deps.secFetchSite ?? header(headers, 'sec-fetch-site'),
          host: deps.host ?? header(headers, 'host'),
        }
        if (!isSameOrigin(origin)) {
          recordReject(deps, urlPath, deps.headers)
          return fail(403, `跨站请求被拒绝（${describeOriginMismatch(origin)}）`)
        }
        if (deps.bodyBytes > MAX_BODY_BYTES) return fail(413, '请求体过大')
        return await mutate(env, body)
      }
      return fail(405, '只支持 GET / POST')
    }
    if (urlPath === `${PREFIX}/api/rejects`) {
      if (verb !== 'GET' && verb !== 'HEAD') return fail(405, '只支持 GET')
      return ok({ rejects: REJECTS.slice() })
    }
    if (urlPath === `${PREFIX}/api/overview`) {
      if (verb !== 'GET' && verb !== 'HEAD') return fail(405, '只支持 GET')
      return await overview({ ...env, base: publicBase(deps) })
    }
    if (urlPath === `${PREFIX}/api/brief`) {
      if (verb !== 'GET' && verb !== 'HEAD') return fail(405, '只支持 GET')
      return await brief(env, query)
    }
    if (urlPath === `${PREFIX}/api/brief/save`) {
      if (verb !== 'POST') return fail(405, '只支持 POST')
      const origin = {
        origin: deps.origin ?? header(headers, 'origin'),
        secFetchSite: deps.secFetchSite ?? header(headers, 'sec-fetch-site'),
        host: deps.host ?? header(headers, 'host'),
      }
      if (!isSameOrigin(origin)) {
        recordReject(deps, urlPath, deps.headers)
        return fail(403, `跨站请求被拒绝（${describeOriginMismatch(origin)}）`)
      }
      try {
        return ok(await saveBrief(env, { ...parseBody(body), ...query }))
      } catch (error) {
        return fail(error?.status ?? 400, error?.message || '保存修改单失败')
      }
    }
    if (urlPath === `${PREFIX}/api/open`) {
      if (verb !== 'POST') return fail(405, '只支持 POST')
      const origin = {
        origin: deps.origin ?? header(headers, 'origin'),
        secFetchSite: deps.secFetchSite ?? header(headers, 'sec-fetch-site'),
        host: deps.host ?? header(headers, 'host'),
      }
      if (!isSameOrigin(origin)) {
        recordReject(deps, urlPath, deps.headers)
        return fail(403, `跨站请求被拒绝（${describeOriginMismatch(origin)}）`)
      }
      try {
        return ok(await openCopy(env, { ...parseBody(body), ...query }, deps))
      } catch (error) {
        return fail(error?.status ?? 400, error?.message || '打开副本失败')
      }
    }
    if (urlPath === `${PREFIX}/api/link`) {
      // Recover the browser address for an existing page (for example a copy
      // made in an earlier session) without copying it again.
      if (verb !== 'GET' && verb !== 'HEAD') return fail(405, '只支持 GET')
      try {
        const page = typeof query?.page === 'string' ? query.page.trim() : ''
        if (page === '') return fail(400, 'link 需要 page')
        const meta = resolvePageLoose(env.roots, page, { fs: env.fs, allowAnyPath: env.allowAnyPath, maxPages: env.maxPages })
        const origin = findOrigin(env.cwd, meta.path, env.fs)
        const base = publicBase(deps)
        return ok({ path: meta.path, relPath: meta.relPath, url: siteUrlOf(base, meta), originPath: origin?.originPath })
      } catch (error) {
        return fail(error?.status ?? 400, error?.message || '取地址失败')
      }
    }
    if (urlPath === `${PREFIX}/api/instructions`) {
      if (verb !== 'GET' && verb !== 'HEAD') return fail(405, '只支持 GET')
      return await instructions(env, query, deps)
    }
    if (urlPath === `${PREFIX}/api/library`) {
      if (verb !== 'GET' && verb !== 'HEAD') return fail(405, '只支持 GET')
      return ok({ dir: libraryDir(env.cwd), mounts: readMounts(env.cwd) })
    }
    if (urlPath === `${PREFIX}/api/copy`) {
      if (verb !== 'POST') return fail(405, '只支持 POST')
      const origin = {
        origin: deps.origin ?? header(headers, 'origin'),
        secFetchSite: deps.secFetchSite ?? header(headers, 'sec-fetch-site'),
        host: deps.host ?? header(headers, 'host'),
      }
      if (!isSameOrigin(origin)) {
        recordReject(deps, urlPath, deps.headers)
        return fail(403, `跨站请求被拒绝（${describeOriginMismatch(origin)}）`)
      }
      if (deps.bodyBytes > MAX_IMPORT_BYTES) return fail(413, '请求体过大')
      try {
        return ok(copyToLibrary(env.cwd, parseBody(body)?.path))
      } catch (error) {
        return fail(400, error?.message || '复制失败')
      }
    }
    if (urlPath === `${PREFIX}/api/import` || urlPath === `${PREFIX}/api/mount` || urlPath === `${PREFIX}/api/unmount`) {
      if (verb !== 'POST') return fail(405, '只支持 POST')
      const origin = {
        origin: deps.origin ?? header(headers, 'origin'),
        secFetchSite: deps.secFetchSite ?? header(headers, 'sec-fetch-site'),
        host: deps.host ?? header(headers, 'host'),
      }
      if (!isSameOrigin(origin)) {
        recordReject(deps, urlPath, deps.headers)
        return fail(403, `跨站请求被拒绝（${describeOriginMismatch(origin)}）`)
      }
      if (deps.bodyBytes > MAX_IMPORT_BYTES) return fail(413, '请求体过大')
      // Import/mount errors are user errors (bad path, unsupported file), not
      // crashes, so they answer 400 with the message the panel shows.
      try {
        if (urlPath === `${PREFIX}/api/mount`) return ok(addMount(env.cwd, parseBody(body)?.path))
        if (urlPath === `${PREFIX}/api/unmount`) return ok({ mounts: removeMount(env.cwd, parseBody(body)?.path) })
        return ok(await importPrototype(env, parseBody(body)))
      } catch (error) {
        return fail(400, error?.message || '导入失败')
      }
    }
    if (urlPath === `${PREFIX}/overlay.js`) {
      if (verb !== 'GET' && verb !== 'HEAD') return fail(405, '只支持 GET')
      return staticAsset(deps.overlay?.js, 'text/javascript; charset=utf-8', 'overlay.js')
    }
    if (urlPath === `${PREFIX}/overlay.css`) {
      if (verb !== 'GET' && verb !== 'HEAD') return fail(405, '只支持 GET')
      return staticAsset(deps.overlay?.css, 'text/css; charset=utf-8', 'overlay.css')
    }
    if (urlPath.startsWith(`${PREFIX}/site/`)) {
      if (verb !== 'GET' && verb !== 'HEAD') return fail(405, '只支持 GET')
      return await site(env, urlPath.slice(`${PREFIX}/site/`.length), deps)
    }
    return fail(404, '接口不存在')
  } catch (error) {
    const mapped = error instanceof PathError
      ? { status: error.status, message: error.message }
      : statusOf(error)
    if (mapped.status >= 500) deps.logger?.error?.(`[proto-annotator] ${mapped.message}`)
    return fail(mapped.status, mapped.message)
  }
}

/** Import one prototype: uploaded files, a zip, or a URL */
async function importPrototype(env, body) {
  const kind = String(body?.kind ?? 'files')
  if (kind === 'files') {
    const result = importFiles(env.cwd, body?.files)
    return { kind, ...result }
  }
  if (kind === 'zip') {
    const result = importZip(env.cwd, body?.name, body?.content)
    return { kind, ...result }
  }
  if (kind === 'url') {
    const result = await importUrl(env.cwd, body?.url)
    return { kind, ...result }
  }
  throw new PathError('未知的导入类型', 400)
}

/** Every page plus its annotation counters, for whole-site management */
async function overview(env) {
  const listed = listPages({ roots: env.roots, maxHtmlBytes: env.maxHtmlBytes, maxPages: env.maxPages, cwd: env.cwd ?? deps.cwd })
  const base = typeof env.base === 'string' && env.base !== '' ? env.base : ''
  const groups = new Map()
  const pages = await Promise.all(listed.pages.map(async (page) => {
    // One corrupt .annotations.json must not take the whole overview down.
    let sidecar, broken = false
    try { ({ sidecar } = await readSpec(page, env)) } catch { sidecar = null; broken = true }
    const items = Array.isArray(sidecar?.items) ? sidecar.items : []
    const dir = page.dir ?? ''
    if (!groups.has(dir)) groups.set(dir, { dir, pages: 0, total: 0, open: 0 })
    const group = groups.get(dir)
    group.pages++
    group.total += items.length
    group.open += items.filter(item => item.status === 'open').length
    return {
      ...page,
      ...(base === '' ? {} : { url: siteUrlOf(base, page) }),
      count: items.length,
      open: items.filter(item => item.status === 'open').length,
      stale: staleCountOf(items, page.revision),
      kinds: countItems(items),
    }
  }))
  return ok({ pages, groups: [...groups.values()], roots: listed.roots })
}

/**
 * Collect annotations across pages, with origin mapping and source lines.
 *
 * `root` scans another workspace (the session that owns the prototype), `page`
 * narrows to one file (absolute, relative or bare name), `status=all` keeps
 * handled entries for the clipboard copy.
 */
async function collectBrief(env, query = {}) {
  const status = query.status === 'all' ? 'all' : 'open'
  const root = typeof query.root === 'string' && query.root.trim() !== ''
    ? path.resolve(env.cwd ?? process.cwd(), query.root.trim())
    : ''
  let metas
  if (typeof query.page === 'string' && query.page.trim() !== '') {
    metas = [resolvePageLoose(env.roots, query.page, { fs: env.fs, allowAnyPath: env.allowAnyPath, maxPages: env.maxPages })]
  } else if (root !== '') {
    metas = listPages({ roots: [root], maxHtmlBytes: env.maxHtmlBytes, maxPages: env.maxPages }).pages
  } else {
    metas = listPages({ roots: env.roots, maxHtmlBytes: env.maxHtmlBytes, maxPages: env.maxPages }).pages
  }
  const pages = []
  for (const meta of metas) {
    let sidecar
    try {
      ({ sidecar } = await readSpec(meta, env))
    } catch {
      continue
    }
    const all = Array.isArray(sidecar?.items) ? sidecar.items : []
    const items = status === 'all' ? all : all.filter(item => item.status === 'open')
    if (items.length === 0) continue
    const origin = findOrigin(env.cwd, meta.path, env.fs)
    let currentRevision = meta.revision
    if (origin?.originPath) {
      try { currentRevision = revisionOf(env.fs.readFileSync(origin.originPath, 'utf8')) } catch {}
    }
    let html = ''
    try { html = await readSource(env, meta.path) } catch {}
    const located = items.map(item => ({ ...item, source: locateInSource(html, item) }))
    const originPath = origin?.originPath
    const annotating = originPath !== undefined && originPath !== meta.path
    // The brief must name the file you edit. When annotating a copy, that is
    // the original, so `path`/`relPath` describe the original too.
    let relPath = meta.relPath
    if (annotating) {
      try { relPath = path.relative(env.cwd, originPath) } catch { relPath = originPath }
    }
    pages.push({
      page: {
        path: annotating ? originPath : meta.path,
        relPath,
        title: sidecar?.page?.title || meta.title,
        revision: currentRevision,
        originPath,
        copyPath: annotating ? meta.path : undefined,
        capturedRevision: located.find(item => item.capturedRevision)?.capturedRevision,
      },
      stale: staleCountOf(all, currentRevision),
      items: located,
    })
  }
  return { pages, status }
}

/** Changed-items brief as Markdown, or the same data as JSON */
async function brief(env, query) {
  const collected = await collectBrief(env, query)
  const total = collected.pages.reduce((sum, entry) => sum + entry.items.length, 0)
  const generatedAt = new Date().toISOString()
  const markdown = renderBrief(collected.pages, { generatedAt, status: collected.status })
  if (query.format === 'json') return ok({ ...collected, total, generatedAt })
  return ok({ pages: collected.pages, total, generatedAt, markdown })
}

/** Persist the brief under the session workspace so it can be pasted later */
async function saveBrief(env, input = {}) {
  const collected = await collectBrief(env, input)
  const total = collected.pages.reduce((sum, entry) => sum + entry.items.length, 0)
  if (total === 0) throw new PathError('没有待处理的标注，修改单未保存', 400)
  const generatedAt = new Date().toISOString()
  const markdown = renderBrief(collected.pages, { generatedAt, status: collected.status })
  const baseDir = typeof input.dir === 'string' && input.dir.trim() !== ''
    ? path.resolve(env.cwd ?? process.cwd(), input.dir.trim())
    : path.join(env.cwd ?? process.cwd(), '任务', '原型修改单')
  const first = collected.pages[0].page
  const slug = String(first.relPath || first.path || 'prototype')
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'prototype'
  const stamp = generatedAt.replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
  const io = env.io ?? fsPromises
  await io.mkdir(baseDir, { recursive: true })
  let file = path.join(baseDir, `${stamp}-${slug}.md`)
  for (let index = 2; index < 100; index += 1) {
    try {
      await io.access(file)
      file = path.join(baseDir, `${stamp}-${slug}-${index}.md`)
    } catch {
      break
    }
  }
  await io.writeFile(file, markdown, { encoding: 'utf8', mode: 0o644 })
  return { file, markdown, total, pages: collected.pages.length, bytes: Buffer.byteLength(markdown) }
}

/**
 * Copy one page for annotation and return a browser URL for the copy.
 *
 * Without `page` the newest HTML under the roots is used, which covers the
 * "the session just produced a prototype" case. The original is never written.
 */
async function openCopy(env, input = {}, deps = {}) {
  let meta
  if (typeof input.page === 'string' && input.page.trim() !== '') {
    meta = resolvePageLoose(env.roots, input.page, { fs: env.fs, allowAnyPath: env.allowAnyPath, maxPages: env.maxPages })
  } else {
    const root = typeof input.root === 'string' && input.root.trim() !== ''
      ? path.resolve(env.cwd ?? process.cwd(), input.root.trim())
      : ''
    const listed = listPages({ roots: root === '' ? env.roots : [root], maxHtmlBytes: env.maxHtmlBytes, maxPages: env.maxPages }).pages
    if (listed.length === 0) throw new PathError('没有找到可标注的原型页面', 404)
    const newest = listed.slice().sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)))[0]
    meta = resolvePagePath(env.roots, newest.path, { fs: env.fs, allowAnyPath: true })
  }
  const existing = findOrigin(env.cwd, meta.path, env.fs)
  let copyPath = meta.path
  let files = 0
  let warnings = []
  let dir = meta.dir
  if (existing && isCopyDir(meta.dir)) {
    copyPath = meta.path
  } else {
    const bundle = copyPageBundle(env.cwd, meta.path, { fs: env.fs })
    copyPath = bundle.copyPath
    dir = bundle.dir
    files = bundle.files
    warnings = bundle.warnings
    addCopy(env.cwd, { copyPath, originPath: meta.path, originRevision: meta.revision }, env.fs)
  }
  const copyMeta = resolvePagePath(env.roots, copyPath, { fs: env.fs, allowAnyPath: true })
  const base = publicBase(deps)
  return {
    url: base === null ? null : siteUrlOf(base, copyMeta),
    copyPath,
    originPath: existing?.originPath ?? meta.path,
    dir,
    files,
    warnings,
    revision: meta.revision,
  }
}

/** Source-level change instructions for one page (kept for the panel button) */
async function instructions(env, query) {
  const collected = await collectBrief(env, query)
  const entry = collected.pages[0]
  if (!entry) return ok({ page: null, total: 0, located: 0, items: [], markdown: renderBrief([], {}), file: null })
  const markdown = renderBrief([entry], { generatedAt: new Date().toISOString(), status: collected.status })
  return ok({
    page: entry.page,
    total: entry.items.length,
    located: entry.items.filter(item => item.source).length,
    items: entry.items,
    file: entry.page.originPath || entry.page.path,
    markdown,
  })
}

/** Read a prototype's source, capped like the page scanner */
async function readSource(env, file) {
  const bytes = await (env.io ?? fsPromises).readFile(file)
  if (bytes.length > env.maxHtmlBytes) throw new PathError('原型文件超过大小上限', 413)
  return bytes.toString('utf8')
}

/** List prototype pages under the configured roots */
async function pages(env) {
  const listed = listPages({
    roots: env.roots,
    maxHtmlBytes: env.maxHtmlBytes,
    maxPages: env.maxPages,
  })
  const base = typeof env.base === 'string' && env.base !== '' ? env.base : ''
  return ok({
    roots: listed.roots,
    pages: listed.pages.map((page) => (base === '' ? page : { ...page, url: siteUrlOf(base, page) })),
  })
}

/**
 * Absolute URL of one page as served by the site proxy.
 *
 * The panel runs inside the desktop shell, whose origin is `dsh-app://app/` and
 * therefore useless to an external browser; handing out an absolute http(s) URL
 * lets the user open the annotated page in a real browser.
 */
export function siteUrlOf(base, page) {
  const dir = page.dir ?? ''
  const inside = dir !== '' && String(page.path ?? '').startsWith(`${dir}/`)
    ? String(page.path).slice(dir.length + 1)
    : String(page.relPath ?? '')
  const rel = inside.split('/').map(encodeURIComponent).join('/')
  return `${base}${PREFIX}/site/${encodeToken(dir)}/${rel}?pa=1`
}

/** Public `scheme://host` of the current request, or null when the header is missing */
function publicBase(deps) {
  // The shell runs on dsh-app:// and proxies requests, so the Host header may
  // be plain `app`; the server's own origin is the only trustworthy one.
  const origin = typeof deps.publicBase === 'string' ? deps.publicBase.trim() : ''
  if (origin !== '') return origin.replace(/\/+$/, '')
  const headers = deps.headers ?? {}
  const host = deps.host ?? header(headers, 'host')
  if (typeof host !== 'string' || host === '' || host === 'app' || host.startsWith('dsh-app')) return null
  if (!/^[\w.-]+(:\d+)?$/.test(host)) return null
  const proto = String(deps.publicProto ?? header(headers, 'x-forwarded-proto') ?? 'http').split(',')[0].trim().toLowerCase()
  return `${proto === 'https' ? 'https' : 'http'}://${host}`
}

/** Return the sidecar for one page, creating an empty answer when none exists */
async function spec(env, query) {
  const meta = pageMeta(env, query.page)
  const { sidecar, existed } = await readSpec(meta, env)
  const stale = staleMeta(sidecar, meta.revision)
  return ok({ ...sidecar, existed, stale })
}

/** Apply one mutation to a page sidecar */
async function mutate(env, rawBody) {
  const body = parseBody(rawBody)
  if (typeof body.page !== 'string' || body.page === '') return fail(400, 'page 参数必填')
  const meta = pageMeta(env, body.page)
  // A pathological annotation (an element containing a whole page, or a history
  // that grew out of control) is rejected before it can bloat the sidecar.
  const size = Buffer.byteLength(JSON.stringify(body.item ?? body), 'utf8')
  if (size > MAX_ITEM_BYTES) {
    return fail(413, `单条标注过大（${Math.round(size / 1024)}KB，上限 ${MAX_ITEM_BYTES / 1024}KB）：请删掉该条重新标注`)
  }
  const result = await applyOp({ pagePath: meta.path, meta, op: body.op, body }, env)
  return ok({
    ...result.sidecar,
    item: result.item,
    removed: result.removed,
    changed: result.changed,
    stale: staleMeta(result.sidecar, meta.revision),
  })
}

/** Serve one asset (and inject the overlay into HTML) */
async function site(env, rest, deps) {
  const slash = rest.indexOf('/')
  if (slash <= 0) return fail(404, '资源不存在')
  const token = rest.slice(0, slash)
  let rel
  try {
    rel = decodeURIComponent(rest.slice(slash + 1))
  } catch {
    return fail(400, '资源路径编码不合法')
  }
  // Dot segments are allowed through: the resolver realpaths the target and
  // refuses anything outside a configured root, which is the actual boundary.
  const resolved = resolveAsset(env.roots, token, rel, { fs: env.fs })
  const limit = resolved.ext === '.html' || resolved.ext === '.htm' ? env.maxHtmlBytes : (deps.maxAssetBytes ?? 32 * 1024 * 1024)
  if (resolved.bytes > limit) return fail(413, '资源超过大小上限')
  let bytes
  try {
    bytes = await (env.io ?? fsPromises).readFile(resolved.path)
  } catch (error) {
    if (error?.code === 'ENOENT') return fail(404, '资源不存在')
    throw error
  }
  if (resolved.ext === '.html' || resolved.ext === '.htm') {
    const html = bytes.toString('utf8')
    const injected = injectOverlay(html, {
      page: resolved.path,
      token,
      rel,
      cssUrl: `${PREFIX}/overlay.css`,
      jsUrl: `${PREFIX}/overlay.js`,
    })
    return {
      status: 200,
      headers: textHeaders('text/html; charset=utf-8'),
      body: injected,
    }
  }
  return {
    status: 200,
    headers: textHeaders(contentTypeFor(resolved.ext)),
    body: bytes,
  }
}

/** Resolve and validate a page parameter */
function pageMeta(env, page) {
  if (typeof page !== 'string' || page === '') throw new PathError('page 参数必填', 400)
  return resolvePagePath(env.roots, page, { fs: env.fs, allowAnyPath: env.allowAnyPath })
}

/** Staleness summary for one sidecar */
function staleMeta(sidecar, revision) {
  const count = staleCountOf(sidecar.items, revision)
  return { count, changed: count > 0, revision }
}

/** Parse a body that may already be an object or a JSON string */
function parseBody(raw) {
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) throw new PathError('请求体过大', 413)
    try {
      const parsed = JSON.parse(raw)
      if (typeof parsed !== 'object' || parsed === null) throw new Error('not an object')
      return parsed
    } catch {
      throw new PathError('请求体必须是 JSON 对象', 400)
    }
  }
  if (typeof raw !== 'object' || raw === null) throw new PathError('请求体必须是 JSON 对象', 400)
  return raw
}

/** Read one header from a plain object or a Headers instance */
function header(headers, name) {
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined
  const direct = headers[name] ?? headers[name.toLowerCase()]
  const value = Array.isArray(direct) ? direct[0] : direct
  return value === undefined || value === null ? undefined : String(value)
}

/** Successful envelope */
function ok(data) {
  return response(200, { ok: true, data })
}

/** Failed envelope */
function fail(status, message) {
  return response(status, { ok: false, error: { message } })
}

/** JSON response with the no-store headers every plugin response carries */
function response(status, payload) {
  return {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
    body: JSON.stringify(payload),
  }
}

/** Headers for a proxied asset */
function textHeaders(type) {
  return {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  }
}

/** Serve a static overlay file from memory */
function staticAsset(content, type, name) {
  if (typeof content !== 'string') {
    return fail(500, `缺少 ${name} 内容，请检查插件安装是否完整`)
  }
  return { status: 200, headers: textHeaders(type), body: content }
}

/** Re-exported so tests and index share one content-type table. */
export { contentTypeFor }
