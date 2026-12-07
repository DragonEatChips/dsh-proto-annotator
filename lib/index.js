import { readFileSync, promises as fsPromises } from 'node:fs'
import fsSync from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_ROOTS, PathError, listPages, normalizeRoots, resolvePagePath } from './paths.js'
import { applyOp, readSpec, statusOf } from './store.js'
import { countItems, staleCountOf } from './models.js'
import { renderMarkdown, renderSummaryLine } from './markdown.js'
import { MAX_BODY_BYTES, MAX_IMPORT_BYTES, PREFIX, handle } from './routes.js'

/**
 * Tool description.
 *
 * It is the only thing the model reads before calling, so it spells out the
 * order (open → user annotates → brief → edit original → setStatus) and the
 * token-saving contract: `brief` is self-contained, no need to re-read the page.
 */
const TOOL_DESCRIPTION = [
  '原型标注工具：读取用户在原型页面上留下的修改意见（修改 / 删除 / 新增），并把它们变成可以直接执行的改码指令。',
  '典型流程：用户说「我要标注」→ 调 open（省略 page 表示取最近修改的原型）→ 把返回的 url 给用户 → 用户在浏览器里标注，点页面右下「复制 MD」把修改单复制走 → 调 brief 取修改单 → 按条改 originPath 指向的原型文件 → setStatus 回填。',
  'brief 自带每条的源码行号与片段，通常不需要再整份读原型；只有 brief 里写「源码里没定位到」时才按选择器去搜。',
  '改的永远是 originPath（原始文件），copyPath 只是标注副本；未处理条默认不包含已处理项，status=all 才包含。',
].join('\n')

/** Synchronous filesystem adapter handed to `paths.js` (it calls `*Sync` methods). */
const fsDefault = fsSync

/**
 * Defaults for every configuration field. A linked plugin cannot resolve the
 * profile's `@deepseek-ai/schemastery`, so the plugin validates by hand instead
 * of importing a schema: `undefined` fields simply take these values.
 */
const CONFIG_DEFAULTS = Object.freeze({ roots: [], maxHtmlBytes: 8 * 1024 * 1024, maxPages: 800, allowAnyPath: true })

/** Merge user configuration over the defaults (invalid values are handled by {@link resolveConfig}). */
const Config = (value) => ({ ...CONFIG_DEFAULTS, ...(value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}) })

/** Services that must exist before `apply` runs; `tools` is taken lazily. */
export const inject = ['webServer']

/** Cordis entry point */
export function apply(ctx, config) {
  const cfg = resolveConfig(ctx, config)
  const overlay = readOverlay()
  const env = {
    roots: cfg.roots,
    maxHtmlBytes: cfg.maxHtmlBytes,
    maxPages: cfg.maxPages,
    allowAnyPath: cfg.allowAnyPath,
    fs: fsDefault,
    io: fsPromises,
    logger: ctx.logger,
  }
  const deps = {
    ...env,
    cwd: (Array.isArray(DEFAULT_ROOTS) ? DEFAULT_ROOTS[0] : process.cwd()),
    overlay,
    logger: ctx.logger,
  }
  // Tool calls have no HTTP request, so the absolute site URL has to come from
  // the running server. A getter keeps it current if the port ever changes.
  Object.defineProperty(deps, 'publicBase', {
    enumerable: true,
    get: () => (typeof ctx.webServer?.getOrigin === 'function' ? ctx.webServer.getOrigin() : undefined),
  })

  const serve = async (request) => {
      const url = new URL(request.url)
      const method = request.method.toUpperCase()
      const limit = url.pathname.includes('/api/import') || url.pathname.includes('/api/mount') ? MAX_IMPORT_BYTES : MAX_BODY_BYTES
      if (method === 'POST' && Number(request.headers.get('content-length') ?? 0) > limit) {
        return new Response(JSON.stringify({ ok: false, error: { message: '请求体过大' } }), {
          status: 413,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        })
      }
      let body = null
      let bodyBytes = 0
      if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
        const text = await request.text()
        bodyBytes = Buffer.byteLength(text)
        if (bodyBytes > limit) {
          return new Response(JSON.stringify({ ok: false, error: { message: '请求体过大' } }), {
            status: 413,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          })
        }
        try {
          body = JSON.parse(text)
        } catch {
          body = text
        }
      }
      const result = await handle(method, url.pathname, Object.fromEntries(url.searchParams), body, {
        ...deps,
        headers: request.headers,
        host: url.host,
        bodyBytes,
      })
      return new Response(result.body, { status: result.status, headers: result.headers })
  }

  // A resource route only answers GET/HEAD (any other method gets 405 before
  // matching), so the surface registers a raw node handler instead: POST
  // mutations then share the prefix and the same tested dispatcher.
  const disposeRoute = ctx.webServer.register({
    kind: 'prefix',
    path: '/proto-annotate',
    handler: async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`)
        const headers = new Headers()
        for (const [key, value] of Object.entries(req.headers)) {
          if (typeof value === 'string') headers.set(key, value)
        }
        if (url.pathname.endsWith('/overlay.js') || url.pathname.endsWith('/overlay.css')) refreshOverlay(deps.overlay)
        const limit = url.pathname.includes('/api/import') || url.pathname.includes('/api/mount') ? MAX_IMPORT_BYTES : MAX_BODY_BYTES
        let bodyText
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          const chunks = []
          let total = 0
          for await (const chunk of req) {
            total += chunk.length
            if (total > limit) return respond(res, 413, { ok: false, error: { message: '请求体过大' } })
            chunks.push(chunk)
          }
          bodyText = Buffer.concat(chunks)
        }
        const request = new Request(url, { method: req.method ?? 'GET', headers, body: bodyText })
        const response = await serve(request)
        res.statusCode = response.status
        response.headers.forEach((value, key) => res.setHeader(key, value))
        res.end(Buffer.from(await response.arrayBuffer()))
      } catch (error) {
        deps.logger?.error?.(`[proto-annotator] ${error?.stack ?? error}`)
        respond(res, 500, { ok: false, error: { message: '服务内部错误' } })
      }
    },
  })
  if (typeof disposeRoute === 'function') ctx.effect(() => disposeRoute)

  ctx.inject(['tools'], (toolCtx) => {
    const dispose = toolCtx.tools.register({
      name: 'proto_annotations',
      description: TOOL_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['open', 'link', 'pending', 'brief', 'save', 'list', 'read', 'instructions', 'setStatus'], description: 'open 复制一份标注副本并给出浏览器地址；link 只取某个已有页面的地址（不复制）；pending 看所有未处理项（省 token）；brief 取可执行修改单；save 把修改单存进会话工作区；list 概览；read 单页完整 Markdown；instructions 同 brief（兼容）；setStatus 回填状态。' },
          page: { type: 'string', description: '原型页面：绝对路径、工作区相对路径或文件名均可；open 省略表示取最近修改的原型。' },
          root: { type: 'string', description: '要扫描的目录（跨工作区时用，例如别的会话的原型目录）；省略表示当前插件配置的根目录。' },
          dir: { type: 'string', description: 'save 的落盘目录，省略为 <工作区>/任务/原型修改单。' },
          status: { type: 'string', enum: ['open', 'applied', 'dismissed'], description: 'setStatus 的目标状态；对 brief/pending 表示筛选（all 需要配合 format）。' },
          id: { type: 'string', description: 'setStatus 的标注 id，形如 pa_ab12cd34。' },
          ids: { type: 'array', items: { type: 'string' }, description: 'setStatus 批量处理的标注 id 列表。' },
          },
        required: ['action'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          properties: {
            ok: { type: 'boolean' },
            text: { type: 'string' },
            markdown: { type: 'string' },
            message: { type: 'string' },
            pages: { type: 'array', items: { type: 'object', additionalProperties: true } },
            error: { type: 'object', additionalProperties: true },
          },
          required: ['ok', 'text'],
        },
        render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
      },
      async execute(args) {
        try {
          return await runToolAction(args, deps)
        } catch (error) {
          const mapped = error instanceof PathError ? { status: error.status, message: error.message } : statusOf(error)
          return { ok: false, text: `操作失败：${mapped.message}`, error: { message: mapped.message } }
        }
      },
    })
    if (typeof dispose === 'function') toolCtx.effect(() => dispose)
  })
}

/** Dispatch one tool action */
async function runToolAction(args, deps) {
  const action = args?.action
  if (action === 'open') return openAction(args, deps)
  if (action === 'link') return linkAction(args, deps)
  if (action === 'pending') return pendingAction(args, deps)
  if (action === 'brief' || action === 'instructions') return briefAction(args, deps)
  if (action === 'save') return saveAction(args, deps)
  if (action === 'list') return listAnnotations(args, deps)
  if (action === 'read') return readAnnotations(args, deps)
  if (action === 'setStatus') return updateStatus(args, deps)
  throw new PathError('action 只支持 open / link / pending / brief / save / list / read / setStatus', 400)
}

/** Parse a `handle()` result into its data payload */
function payloadOf(result) {
  let body
  try { body = JSON.parse(result.body) } catch { throw new PathError('插件返回了无法解析的响应', 500) }
  if (!body.ok) throw new PathError(body.error?.message ?? '操作失败', result.status ?? 400)
  return body.data
}

/** Copy the page (or the newest prototype) for annotation and hand back a URL */
async function openAction(args, deps) {
  const data = payloadOf(await handle('POST', `${PREFIX}/api/open`, {}, { page: args?.page, root: args?.root }, deps))
  const lines = [
    `标注副本已就绪：${data.copyPath}`,
    `改的原始文件：${data.originPath}`,
    data.url
      ? `在浏览器打开（复制整行到浏览器地址栏）：\n${data.url}`
      : '（这次没取到绝对地址：调 action=link 带上 copyPath 可以补取）',
    `同步了 ${data.files} 个关联文件${data.warnings?.length ? `；缺 ${data.warnings.join('、')}` : ''}`,
    '步骤：用户在页面里标注 → 点「结束并复制」→ 回会话，我再调 brief。',
  ]
  return { ok: true, text: lines.join('\n'), pages: [{ path: data.copyPath, relPath: data.copyPath, counts: {} }] }
}

/** Recover the browser address of an existing page, without copying it */
async function linkAction(args, deps) {
  const page = typeof args?.page === 'string' ? args.page : ''
  if (page === '') throw new PathError('link 需要 page', 400)
  const data = payloadOf(await handle('GET', `${PREFIX}/api/link`, { page }, null, deps))
  const lines = [
    `页面：${data.relPath}`,
    data.url ? `在浏览器打开（复制整行到浏览器地址栏）：\n${data.url}` : '（没有取到绝对地址）',
  ]
  if (data.originPath) lines.push(`对应的原始文件：${data.originPath}`)
  return { ok: true, text: lines.join('\n'), pages: [{ path: data.path, relPath: data.relPath, counts: {} }] }
}

/** Compact cross-page list of open annotations */
async function pendingAction(args, deps) {
  const query = { status: 'open', format: 'json' }
  if (typeof args?.page === 'string' && args.page !== '') query.page = args.page
  if (typeof args?.root === 'string' && args.root !== '') query.root = args.root
  const data = payloadOf(await handle('GET', `${PREFIX}/api/brief`, query, null, deps))
  if (data.total === 0) return { ok: true, text: '没有未处理的标注。', pages: [] }
  const lines = [`未处理标注 ${data.total} 条，分布在 ${data.pages.length} 个原型：`]
  for (const entry of data.pages) {
    lines.push(`## ${entry.page.title || entry.page.relPath}（${entry.page.relPath}）`)
    if (entry.page.originPath) lines.push(`改：${entry.page.originPath}`)
    entry.items.forEach((item, index) => {
      const label = { modify: '修改', delete: '删除', add: '新增' }[item.kind] ?? item.kind
      const where = item.source ? `第 ${item.source.line} 行` : (item.target?.selector || '区域')
      const comment = String(item.comment ?? '').trim().replace(/\s+/g, ' ').slice(0, 80) || '（删除该元素）'
      lines.push(`${index + 1}. [${label}] ${where} — ${comment}`)
    })
  }
  return { ok: true, text: lines.join('\n'), pages: data.pages }
}

/** Self-contained change brief: the model should not need to re-read the page */
async function briefAction(args, deps) {
  const query = { status: args?.status === 'all' ? 'all' : 'open', format: 'md' }
  if (typeof args?.page === 'string' && args.page !== '') query.page = args.page
  if (typeof args?.root === 'string' && args.root !== '') query.root = args.root
  const data = payloadOf(await handle('GET', `${PREFIX}/api/brief`, query, null, deps))
  return { ok: true, text: data.markdown, markdown: data.markdown, pages: data.pages.map(entry => ({ path: entry.page.path, relPath: entry.page.relPath, counts: { total: entry.items.length } })) }
}

/** Persist the brief under the session workspace */
async function saveAction(args, deps) {
  const body = { status: args?.status === 'all' ? 'all' : 'open' }
  if (typeof args?.page === 'string' && args.page !== '') body.page = args.page
  if (typeof args?.root === 'string' && args.root !== '') body.root = args.root
  if (typeof args?.dir === 'string' && args.dir !== '') body.dir = args.dir
  const data = payloadOf(await handle('POST', `${PREFIX}/api/brief/save`, {}, body, deps))
  const preview = String(data.markdown ?? '').split('\n').slice(0, 12).join('\n')
  return {
    ok: true,
    text: `修改单已保存：${data.file}\n${data.total} 条，${data.bytes} 字节。可直接复制该文件内容到任意会话。\n\n${preview}\n…`,
    markdown: data.markdown,
    message: data.file,
  }
}

/** List annotated pages, or one page, with per-item one-liners */
async function listAnnotations(args, deps) {
  let metas
  if (typeof args?.page === 'string' && args.page !== '') {
    metas = [resolvePagePath(deps.roots, args.page, { fs: deps.fs, allowAnyPath: deps.allowAnyPath })]
  } else {
    const listed = listPages({ roots: deps.roots, maxHtmlBytes: deps.maxHtmlBytes, maxPages: deps.maxPages })
    metas = listed.pages.map(page => ({ path: page.path, relPath: page.relPath, title: page.title, revision: page.revision }))
  }
  const pages = []
  const warnings = []
  for (const meta of metas) {
    try {
      const { sidecar } = await readSpec(meta, deps)
      if (metas.length > 1 && sidecar.items.length === 0) continue
      const stale = staleCountOf(sidecar.items, meta.revision)
      pages.push({
        path: meta.path,
        relPath: meta.relPath,
        title: sidecar.page.title,
        counts: countItems(sidecar.items),
        stale,
        items: sidecar.items.map((item, index) => ({
          id: item.id,
          kind: item.kind,
          status: item.status,
          label: renderSummaryLine(item, index),
          comment: item.comment,
        })),
      })
    } catch (error) {
      warnings.push(`${meta.relPath}：${error.message}`)
    }
  }
  const withItems = pages.filter(page => page.counts.total > 0)
  const lines = []
  if (withItems.length === 0) {
    lines.push(typeof args?.page === 'string' && args.page !== ''
      ? `该原型没有标注意见：${pages[0]?.relPath ?? args.page}`
      : '没有标注意见。让用户在原型页上打开「原型标注」工具，用元素/框选模式提意见。')
  } else {
    lines.push(`有标注的原型 ${withItems.length} 个：`)
    for (const page of withItems) {
      const stale = page.stale > 0 ? `，原型已更新，${page.stale} 条标注基于旧版本` : ''
      lines.push(`- ${page.title}（${page.relPath}）· ${page.counts.total} 条 · ${page.counts.open} 未处理${stale}`)
      for (const item of page.items) lines.push(`  ${item.label}`)
    }
  }
  if (warnings.length > 0) lines.push(`未能读取：${warnings.join('；')}`)
  return { ok: true, text: lines.join('\n'), pages }
}

/** Return the full Markdown for one page */
async function readAnnotations(args, deps) {
  if (typeof args?.page !== 'string' || args.page === '') throw new PathError('read 需要 page（原型 HTML 的绝对路径）', 400)
  const meta = resolvePagePath(deps.roots, args.page, { fs: deps.fs, allowAnyPath: deps.allowAnyPath })
  const { sidecar } = await readSpec(meta, deps)
  const stale = staleCountOf(sidecar.items, meta.revision)
  const markdown = renderMarkdown(sidecar, { staleCount: stale })
  return {
    ok: true,
    text: markdown,
    markdown,
    pages: [{ path: meta.path, relPath: meta.relPath, counts: countItems(sidecar.items), stale }],
  }
}

/** Move one annotation, or a batch, to a new status */
async function updateStatus(args, deps) {
  const ids = Array.isArray(args?.ids) && args.ids.length > 0
    ? args.ids.map(String).filter(id => id !== '')
    : (typeof args?.id === 'string' && args.id !== '' ? [args.id] : [])
  if (ids.length === 0) throw new PathError('setStatus 需要 id 或 ids', 400)
  if (typeof args?.status !== 'string' || !['open', 'applied', 'dismissed'].includes(args.status)) {
    throw new PathError('setStatus 需要 status（open / applied / dismissed）', 400)
  }
  if (typeof args?.page !== 'string' || args.page.trim() === '') throw new PathError('setStatus 需要 page', 400)
  const meta = resolvePagePath(deps.roots, args.page, { fs: deps.fs, allowAnyPath: deps.allowAnyPath })
  let sidecar = null
  let changed = 0
  const missing = []
  for (const id of ids) {
    const result = await applyOp({ pagePath: meta.path, meta, op: 'status', body: { id, status: args.status } }, deps)
    sidecar = result.sidecar
    if (result.changed) changed += 1
    else missing.push(id)
  }
  const counts = countItems(sidecar?.items ?? [])
  const tail = missing.length > 0 ? `；${missing.length} 条已经是该状态或不存在` : ''
  return {
    ok: true,
    text: `已把 ${changed} 条标为 ${args.status}（${meta.relPath}）${tail}。剩余未处理 ${counts.open} 条，共 ${counts.total} 条。`,
    pages: [{ path: meta.path, relPath: meta.relPath, counts }],
  }
}

/** Validate configuration with the declared schema, falling back to defaults */
function resolveConfig(ctx, config) {
  let parsed
  try {
    parsed = Config(config ?? {})
  } catch (error) {
    ctx.logger?.warn?.(`[proto-annotator] 配置不合法，使用默认值：${error.message}`)
    parsed = Config({})
  }
  const positive = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback)
  return {
    roots: normalizeRoots(Array.isArray(parsed.roots) && parsed.roots.length > 0 ? parsed.roots : DEFAULT_ROOTS),
    maxHtmlBytes: positive(parsed.maxHtmlBytes, 8 * 1024 * 1024),
    maxPages: Math.floor(positive(parsed.maxPages, 800)),
    allowAnyPath: parsed.allowAnyPath !== false,
  }
}

/** Read the browser assets shipped beside this module, with their mtimes */
function readOverlay() {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const out = {}
  for (const name of ['js', 'css']) {
    const file = path.join(here, `overlay.${name}`)
    try {
      out[name] = readFileSync(file, 'utf8')
      out[`${name}Stamp`] = fsSync.statSync(file).mtimeMs
    } catch {
      // A missing asset surfaces as a 500 when requested, not as a broken plugin.
    }
  }
  return out
}

/**
 * Re-read the browser assets when their files changed on disk.
 *
 * The overlay is served from memory, so without this every tweak to
 * `overlay.js` needed a full plugin reload before a page would see it.
 */
function refreshOverlay(target) {
  const here = path.dirname(fileURLToPath(import.meta.url))
  for (const name of ['js', 'css']) {
    const file = path.join(here, `overlay.${name}`)
    try {
      const stamp = fsSync.statSync(file).mtimeMs
      if (stamp !== target[`${name}Stamp`]) {
        target[name] = fsSync.readFileSync(file, 'utf8')
        target[`${name}Stamp`] = stamp
      }
    } catch {}
  }
}

/** Write one JSON envelope onto a raw node response */
function respond(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(JSON.stringify(payload))
}
