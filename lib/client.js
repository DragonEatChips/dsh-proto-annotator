window.__ModuleLoader__.load({ id: 'dsh-proto-annotator', factory: require => {
  const React = require('react')
  const h = React.createElement
  const NS = 'dsh-proto-annotator'
  const API = '/proto-annotate/api/'
  const KIND = { modify: '修改', delete: '删除', add: '新增' }
  const STATUS = { open: '未处理', applied: '已处理', dismissed: '已忽略' }

  const STYLES = `
.pa-panel { --pa-line: rgba(128,128,128,.26); --pa-soft: rgba(128,128,128,.08); --pa-muted: rgba(128,128,128,.95);
  --pa-accent: #2864df; --pa-accent-soft: rgba(40,100,223,.12); --pa-danger: #d64545; --pa-ok: #1f9d63;
  box-sizing: border-box; width: 100%; min-width: 0; padding: 14px 14px 24px; font-size: 14.5px; line-height: 1.6;
  color: inherit; background: transparent; overflow: auto; }
.pa-panel * { box-sizing: border-box; }
.pa-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
.pa-head h2 { margin: 0; font-size: 17px; font-weight: 650; letter-spacing: .2px; }
.pa-head p { margin: 4px 0 0; font-size: 13px; color: var(--pa-muted); }
.pa-card { border: 1px solid var(--pa-line); border-radius: 12px; padding: 12px; margin: 10px 0; background: var(--pa-soft); }
.pa-card > strong { display: block; font-size: 14px; margin-bottom: 8px; }
.pa-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.pa-row + .pa-row { margin-top: 8px; }
.pa-btn { white-space: nowrap; font: inherit; font-size: 13.5px; line-height: 1.2; color: inherit; background: Canvas; border: 1px solid var(--pa-line);
  border-radius: 8px; padding: 8px 11px; cursor: pointer; max-width: 100%; transition: background .12s ease, border-color .12s ease; }
.pa-btn:hover:not(:disabled) { background: var(--pa-soft); border-color: rgba(128,128,128,.5); }
.pa-btn:disabled { opacity: .45; cursor: not-allowed; }
.pa-primary { background: var(--pa-accent); border-color: var(--pa-accent); color: #fff; font-weight: 600; }
.pa-primary:hover:not(:disabled) { background: #1d4fbd; border-color: #1d4fbd; }
.pa-ghost { background: transparent; }
.pa-icon { padding: 6px 10px; font-size: 13px; }
.pa-select, .pa-input { font: inherit; font-size: 13.5px; color: inherit; background: Canvas; border: 1px solid var(--pa-line);
  border-radius: 8px; padding: 8px 10px; min-width: 0; flex: 1 1 160px; max-width: 100%; }
.pa-select option { color: CanvasText; background: Canvas; }
.pa-label { display: block; font-size: 12.5px; color: var(--pa-muted); margin-bottom: 6px; }
.pa-dragging { outline: 2px dashed var(--pa-accent); outline-offset: -6px; background: var(--pa-accent-soft); }
.pa-drop { margin: 8px 0 0; padding: 8px 10px; border-radius: 10px; background: var(--pa-accent-soft); color: var(--pa-accent); font-size: 13px; }
.pa-url { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--pa-muted);
  overflow-wrap: anywhere; margin-top: 8px; }
.pa-chips { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 12px 0; }
.pa-chip { border: 1px solid var(--pa-line); border-radius: 10px; padding: 9px 10px; background: Canvas; }
.pa-chip b { display: block; font-size: 20px; line-height: 1.15; font-variant-numeric: tabular-nums; }
.pa-chip span { font-size: 12px; color: var(--pa-muted); }
.pa-chip.pa-open b { color: var(--pa-accent); }
.pa-tabs { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 4px; margin: 14px 0 6px; }
.pa-tab { flex: 0 0 auto; white-space: nowrap; font: inherit; font-size: 13px; padding: 6px 11px; border-radius: 999px; cursor: pointer;
  border: 1px solid var(--pa-line); background: transparent; color: inherit; }
.pa-tab[aria-pressed="true"] { background: var(--pa-accent); border-color: var(--pa-accent); color: #fff; font-weight: 600; }
.pa-item { border: 1px solid var(--pa-line); border-radius: 12px; padding: 12px; margin: 10px 0; background: Canvas; }
.pa-item-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
.pa-item-head strong { font-size: 14px; }
.pa-badge { font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--pa-accent-soft); color: var(--pa-accent); }
.pa-badge.delete { background: rgba(214,69,69,.14); color: var(--pa-danger); }
.pa-badge.add { background: rgba(31,157,99,.14); color: var(--pa-ok); }
.pa-badge.applied, .pa-badge.dismissed { background: var(--pa-soft); color: var(--pa-muted); }
.pa-hint-line { font-size: 12.5px; color: var(--pa-muted); overflow-wrap: anywhere; }
.pa-comment { margin: 8px 0; font-size: 14.5px; line-height: 1.6; overflow-wrap: anywhere; white-space: pre-wrap; }
.pa-comment.pa-missing { color: var(--pa-danger); font-style: italic; }
.pa-meta { font-size: 12.5px; color: var(--pa-muted); }
.pa-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.pa-detail { margin-top: 10px; padding: 10px; border-radius: 8px; background: var(--pa-soft);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.pa-hint { font-size: 13px; color: var(--pa-muted); margin: 10px 0; }
.pa-empty { text-align: center; padding: 22px 12px; border: 1px dashed var(--pa-line); border-radius: 12px; margin-top: 10px; }
.pa-empty strong { display: block; font-size: 14px; margin-bottom: 4px; }
.pa-error { font-size: 13px; color: var(--pa-danger); font-weight: 600; margin: 10px 0; }
.pa-busy { font-size: 13px; color: var(--pa-accent); margin: 10px 0; }
.pa-mount { display: flex; gap: 8px; align-items: center; justify-content: space-between; margin-top: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; overflow-wrap: anywhere; }
.pa-rail { font-size: 16px; }
`

  /** Round the way the host does, so copied text is byte-identical. */
  function num(value) {
    const n = Number(value)
    return String(Number.isFinite(n) ? Math.round(n * 10) / 10 : 0)
  }

  function titleOf(item) {
    if (item.kind === 'add') {
      const r = item.target?.region || {}
      return `框选区域 ${num(r.x)},${num(r.y)} ${num(r.w)}×${num(r.h)}`
    }
    const f = item.target?.fingerprint || {}
    const name = f.component || f.tag || '元素'
    const text = typeof f.text === 'string' ? f.text.replace(/\s+/g, ' ').trim() : ''
    if (!text) return name
    return `${name}「${Array.from(text).slice(0, 40).join('')}」`
  }

  function itemBlock(item, index, fallbackViewport) {
    const viewport = item.target?.viewport || fallbackViewport || { w: 1920, h: 1080 }
    const line = `## ${index + 1}. [${KIND[item.kind] || item.kind}] ${titleOf(item)}${item.status === 'applied' ? ' — 已处理' : ''}`
    const lines = [line]
    if (item.kind === 'add') {
      const covers = item.target?.region?.covers || []
      if (covers.length) lines.push(`- 覆盖：${covers.map(s => '`' + s + '`').join(', ')}`)
    } else {
      const r = item.target?.rect || {}
      lines.push(`- 选择器：\`${item.target?.selector || ''}\``)
      lines.push(`- 位置：x ${num(r.x)}, y ${num(r.y)}, ${num(r.w)}×${num(r.h)}（视口 ${num(viewport.w)}×${num(viewport.h)}）`)
    }
    const comment = item.comment && item.comment.trim() !== '' ? item.comment : '（未填写，视为删除）'
    lines.push(`- 意见：${comment}`)
    return lines.join('\n')
  }

  /** Mirrors lib/markdown.js renderMarkdown exactly. */
  function renderMarkdown(spec) {
    const items = Array.isArray(spec?.items) ? spec.items : []
    const page = spec?.page || {}
    const viewport = page.viewport || { w: 1920, h: 1080 }
    const open = items.filter(item => item.status === 'open').length
    const lines = [
      `# 原型修改意见 — ${page.relPath || ''}（${items.length} 条 / ${open} 未处理）`,
      '',
      `- 页面：${page.path || ''}`,
      `- 版本：${page.revision || ''}`,
      `- 视口：${num(viewport.w)}×${num(viewport.h)}`,
    ]
    const stale = items.filter(item => item.capturedRevision && item.capturedRevision !== page.revision).length
    if (stale > 0) lines.push(`- 提示：原型已更新，${stale} 条标注基于旧版本`)
    lines.push('')
    items.forEach((item, index) => {
      lines.push(itemBlock(item, index, viewport))
      if (index < items.length - 1) lines.push('')
    })
    return lines.join('\n') + '\n'
  }

  function encodeToken(dir) {
    const bytes = new TextEncoder().encode(dir)
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }

  function siteLink(page) {
    if (page && typeof page.url === 'string' && page.url !== '') return page.url
    const dir = page.dir || ''
    const rel = dir !== '' && String(page.path || '').startsWith(`${dir}/`)
      ? String(page.path).slice(dir.length + 1)
      : (page.relPath || page.path)
    const encoded = String(rel).split('/').map(encodeURIComponent).join('/')
    return `/proto-annotate/site/${encodeToken(page.dir)}/${encoded}?pa=1`
  }

  /**
   * Open the annotated page in the system browser.
   *
   * The desktop shell runs on the `dsh-app://app/` origin, so a relative link
   * would resolve to a scheme no browser can open; the Host therefore returns
   * an absolute `http://host:port` URL in `page.url`.
   */
  function openInBrowser(url, notify, onAddress) {
    if (!url || /^\//.test(url)) {
      notify('没有拿到绝对地址，点「刷新」后再试')
      return
    }
    if (onAddress) onAddress(url)
    try {
      const opened = window.open(url, '_blank', 'noopener,noreferrer')
      // The desktop shell runs on dsh-app:// and may refuse http URLs; give
      // the address back so it can be copied instead of silently doing nothing.
      if (!opened) {
        notify('窗口没有打开，地址已显示在下方，复制到浏览器即可')
        if (navigator.clipboard) navigator.clipboard.writeText(url).catch(() => {})
        return
      }
      notify('已请求系统浏览器打开；没反应就复制下方地址')
    } catch (error) {
      notify(`打开失败：${error && error.message ? error.message : error}`)
    }
  }

  async function copyUrl(url, notify, label = '地址') {
    if (!url) {
      notify('没有拿到可用的绝对地址，点「刷新」重试')
      return
    }
    try {
      await navigator.clipboard.writeText(url)
      notify(`${label}已复制`)
    } catch {
      notify(url)
    }
  }

  async function api(path, operation) {
    const init = { credentials: 'same-origin', cache: 'no-store' }
    if (operation) {
      init.method = 'POST'
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(operation)
    }
    const response = await fetch(API + path, init)
    let payload
    try {
      payload = await response.json()
    } catch {
      throw new Error(`服务返回了非 JSON 响应（HTTP ${response.status}）`)
    }
    if (!response.ok || !payload.ok) {
      const error = new Error(payload.error?.message || `请求失败（HTTP ${response.status}）`)
      error.status = response.status
      throw error
    }
    return payload.data
  }

  /** Absolute origin the Host is reachable at, so new tabs escape `dsh-app://`. */
  function originOf(page) {
    if (page && typeof page.url === 'string' && page.url !== '') {
      try { return new URL(page.url).origin } catch {}
    }
    return location.origin
  }

  /** Read a File as base64 (works for HTML, assets and zip archives alike). */
  async function asBase64(file) {
    const buffer = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (let i = 0; i < buffer.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, buffer.subarray(i, i + 0x8000))
    }
    return btoa(binary)
  }

  function timeText(value) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { hour12: false })
  }

  /**
   * Shared button factory. It used to live inside the annotate view, which made
   * the other tabs crash with "button is not defined" and blank the panel.
   */
  function button(text, onClick, extra) {
    return h('button', {
      type: 'button',
      className: 'pa-btn' + (extra?.tone === 'primary' ? ' pa-primary' : '') + (extra?.tone === 'ghost' ? ' pa-ghost' : ''),
      onClick: () => { void onClick() }, disabled: extra?.disabled, title: extra?.title,
    }, text)
  }

  function AnnotatorPanel() {
    const [pages, setPages] = React.useState([])
    const [selected, setSelected] = React.useState('')
    const [spec, setSpec] = React.useState(null)
    const [loading, setLoading] = React.useState(false)
    const [error, setError] = React.useState('')
    const [note, setNote] = React.useState('')
    const [detail, setDetail] = React.useState('')
    const [library, setLibrary] = React.useState(null)
    const [busy, setBusy] = React.useState('')
    const [showImport, setShowImport] = React.useState(false)
    const [shownUrl, setShownUrl] = React.useState('')
    const [mountPath, setMountPath] = React.useState('')
    const [urlValue, setUrlValue] = React.useState('')
    const [dragging, setDragging] = React.useState(false)
    const [filter, setFilter] = React.useState('all')
    const generation = React.useRef(0)
    const selectedRef = React.useRef('')
    selectedRef.current = selected

    async function loadPages() {
      setLoading(true)
      setError('')
      try {
        const data = await api('pages')
        const next = Array.isArray(data.pages) ? data.pages : []
        setPages(next)
        setSelected(current => (next.some(page => page.path === current) ? current : (next[0]?.path || '')))
        return next
      } catch (e) {
        setError(`加载原型列表失败：${e.message}`)
        return []
      } finally {
        setLoading(false)
      }
    }

    /** After an import or a mount, jump straight to the first page that appeared. */
    async function focusImported(before, label) {
      const next = await loadPages()
      const fresh = next.find(item => !before.has(item.path))
      if (!fresh) { setNote(`${label}完成，但没有找到新的 .html 页面`); return }
      setSelected(fresh.path)
      setNote(`${label}完成，已选中 ${fresh.relPath}；点「在浏览器打开」直接看页面`)
    }

    async function loadSpec(page = selected) {
      const run = ++generation.current
      if (!page) { setSpec(null); return }
      setLoading(true)
      setError('')
      try {
        const data = await api('spec?page=' + encodeURIComponent(page))
        if (run === generation.current && selectedRef.current === page) setSpec(data)
      } catch (e) {
        if (run === generation.current) setError(`加载标注失败：${e.message}`)
      } finally {
        if (run === generation.current) setLoading(false)
      }
    }

    const loadLibrary = async () => {
      try { setLibrary(await api('library')) } catch { /* library info is optional */ }
    }
    React.useEffect(() => { void loadPages(); void loadLibrary() }, [])
    React.useEffect(() => {
      setSpec(null); setDetail(''); void loadSpec(selected)
      return () => { generation.current++ }
    }, [selected])
    React.useEffect(() => {
      const refresh = () => { if (selectedRef.current) void loadSpec(selectedRef.current) }
      // Annotations are written from another window/tab, so the panel polls; the
      // focus and visibility hooks make the update feel immediate when switching back.
      const timer = window.setInterval(refresh, 4000)
      const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
      window.addEventListener('focus', refresh)
      document.addEventListener('visibilitychange', onVisible)
      return () => {
        window.clearInterval(timer)
        window.removeEventListener('focus', refresh)
        document.removeEventListener('visibilitychange', onVisible)
      }
    }, [])

    function warnSuffix(data) {
      const missing = Array.isArray(data?.warnings) ? data.warnings : []
      if (missing.length === 0) return ''
      return `；有 ${missing.length} 个相对资源没跟过来（如 ${missing[0]}），页面可能显示不全，建议整目录或 zip 导入`
    }

    async function importFiles(files) {
      const list = Array.from(files || [])
      if (list.length === 0) return
      const before = new Set(pages.map(item => item.path))
      setBusy('import'); setNote('')
      try {
        const payload = []
        for (const file of list) {
          payload.push({ path: file.webkitRelativePath || file.name, base64: await asBase64(file) })
        }
        const data = await api('import', { kind: 'files', files: payload })
        setNote(`已导入 ${data.files} 个文件到 ${data.dir}${warnSuffix(data)}`)
        await loadLibrary()
        await focusImported(before, '导入')
      } catch (e) {
        setError(`导入失败：${e.message}`)
      } finally { setBusy('') }
    }

    /** Copy a mounted folder into the plugin-owned library (a real copy, like imports). */
    async function copyIntoLibrary(target) {
      if (!target) return
      const before = new Set(pages.map(item => item.path))
      setBusy('copy'); setNote('')
      try {
        const data = await api('copy', { path: target })
        setNote(`已复制 ${data.files} 个文件到 ${data.dir}${warnSuffix(data)}`)
        await loadLibrary()
        await focusImported(before, '复制')
      } catch (e) {
        setError(`复制失败：${e.message}`)
      } finally { setBusy('') }
    }

    async function importZip(file) {
      if (!file) return
      const before = new Set(pages.map(item => item.path))
      setBusy('zip'); setNote('')
      try {
        const data = await api('import', { kind: 'zip', name: file.name, content: await asBase64(file) })
        setNote(`已从 zip 解出 ${data.files} 个文件到 ${data.dir}${warnSuffix(data)}`)
        await loadLibrary()
        await focusImported(before, '解压')
      } catch (e) {
        setError(`导入 zip 失败：${e.message}`)
      } finally { setBusy('') }
    }

    async function importUrl() {
      if (!urlValue.trim()) return
      const before = new Set(pages.map(item => item.path))
      setBusy('url'); setNote('')
      try {
        const data = await api('import', { kind: 'url', url: urlValue.trim() })
        setNote(`已导入 ${data.file}`)
        setUrlValue(''); await loadLibrary()
        await focusImported(before, '抓取')
      } catch (e) {
        setError(`导入失败：${e.message}`)
      } finally { setBusy('') }
    }

    async function mountDir() {
      if (!mountPath.trim()) return
      const before = new Set(pages.map(item => item.path))
      setBusy('mount'); setNote('')
      try {
        const data = await api('mount', { path: mountPath.trim() })
        setNote(`已挂载 ${data.dir}（不复制文件）`)
        setMountPath(''); await loadLibrary()
        await focusImported(before, '挂载')
      } catch (e) {
        setError(`挂载失败：${e.message}`)
      } finally { setBusy('') }
    }

    async function unmountDir(dir) {
      setBusy('unmount'); setNote('')
      try {
        await api('unmount', { path: dir })
        setNote('已取消挂载')
        await loadPages(); await loadLibrary()
      } catch (e) {
        setError(`取消挂载失败：${e.message}`)
      } finally { setBusy('') }
    }

    async function copyInstructions() {
      if (!selected) return
      try {
        const data = await api('brief?page=' + encodeURIComponent(selected) + '&format=md')
        await copy(data.markdown, `给 agent 的修改单（${data.total} 条）`)
      } catch (e) {
        setError(`生成修改单失败：${e.message}`)
      }
    }

    async function mutate(operation) {
      if (!selected) return
      const page = selected
      setNote('')
      try {
        const data = await api('spec', { page, ...operation })
        if (selectedRef.current === page) { setSpec(data); setError('') }
      } catch (e) {
        setError(`操作失败：${e.message}`)
      }
    }

    async function copy(text, label) {
      try {
        await navigator.clipboard.writeText(text)
        setNote(`${label} 已复制到剪贴板`)
      } catch {
        setNote('剪贴板不可用；可在原型页用「导出JSON」，或手动选中复制')
      }
    }

    async function copyAll() {
      try {
        const data = await api('brief?page=' + encodeURIComponent(selected) + '&status=all&format=md')
        await copy(data.markdown, `全部 Markdown（${data.total} 条，含已处理）`)
      } catch (e) {
        setError(`复制失败：${e.message}`)
      }
    }

    /** Persist the change brief into the session workspace */
    async function saveBrief() {
      if (!selected) return
      try {
        const data = await api('brief/save', { page: selected })
        setNote(`修改单已保存：${data.file}（可直接复制到会话）`)
      } catch (e) {
        setError(`保存失败：${e.message}`)
      }
    }

    const page = pages.find(item => item.path === selected)
    const items = spec?.items || []
    const stats = { open: 0, modify: 0, delete: 0, add: 0 }
    for (const item of items) {
      if (item.status === 'open') stats.open += 1
      if (stats[item.kind] !== undefined) stats[item.kind] += 1
    }
    const chip = (key, label, value) => h('div', { className: 'pa-chip ' + key, key },
      h('b', null, String(value)), h('span', null, label))
    const TAB = [
      ['all', `全部 ${items.length}`],
      ['open', `未处理 ${items.filter(i => i.status === 'open').length}`],
      ['modify', `修改 ${stats.modify}`],
      ['delete', `删除 ${stats.delete}`],
      ['add', `新增 ${stats.add}`],
    ]
    const visible = items.filter(item => filter === 'all' ? true : filter === 'open' ? item.status === 'open' : item.kind === filter)
    const hintOf = item => item.kind === 'add'
      ? (item.target?.region?.covers || []).join(' · ') || '框选区域'
      : item.target?.fingerprint?.component || item.target?.selector || '元素'
    const locationOf = item => {
      const target = item.target || {}
      const viewport = `（视口 ${num(target.viewport?.w)}×${num(target.viewport?.h)}）`
      return item.kind === 'add'
        ? `区域 x ${num(target.region?.x)}, y ${num(target.region?.y)}, ${num(target.region?.w)}×${num(target.region?.h)}${viewport}`
        : `x ${num(target.rect?.x)}, y ${num(target.rect?.y)}, ${num(target.rect?.w)}×${num(target.rect?.h)}${viewport}`
    }

    // The import card belongs directly under the page picker (above the counters), so opening
    // it does not push the rest of the panel around.
    const importCard = showImport ? (
      h('div', { className: 'pa-card' },
      h('strong', null, '导入原型'),
      h('p', { className: 'pa-meta' }, library ? `原型库：${library.dir}` : '原型库：加载中…'),
      h('div', { className: 'pa-row' },
      h('label', { className: 'pa-btn' }, '上传 HTML',
      h('input', { type: 'file', accept: '.html,.htm', multiple: true, style: { display: 'none' },
      onChange: event => { void importFiles(event.target.files); event.target.value = '' } })),
      h('label', { className: 'pa-btn' }, '上传文件夹',
      h('input', { type: 'file', multiple: true, webkitdirectory: '', style: { display: 'none' },
      onChange: event => { void importFiles(event.target.files); event.target.value = '' } })),
      h('label', { className: 'pa-btn' }, '上传 zip',
      h('input', { type: 'file', accept: '.zip', style: { display: 'none' },
      onChange: event => { void importZip(event.target.files?.[0]); event.target.value = '' } }))),
      h('div', { className: 'pa-row' },
      h('input', { className: 'pa-input', placeholder: '网址或 file:// 本地链接（可直接粘贴地址栏）', value: urlValue,
      onChange: event => setUrlValue(event.target.value) }),
      button('抓取', importUrl, { disabled: busy !== '' })),
      h('div', { className: 'pa-row' },
      h('input', { className: 'pa-input', placeholder: '目录或 .html 路径，可粘贴 file:// 链接', value: mountPath,
      onChange: event => setMountPath(event.target.value) }),
      button('挂载', mountDir, { disabled: busy !== '' })),
      library && library.mounts && library.mounts.length > 0 && h('div', null,
      h('p', { className: 'pa-label', style: { marginTop: '10px' } }, '已挂载位置（不复制文件）'),
      ...library.mounts.map(dir => h('div', { className: 'pa-mount', key: dir },
      h('span', { style: { overflowWrap: 'anywhere' } }, dir),
      button('复制进原型库', () => copyIntoLibrary(dir), { tone: 'ghost' }),
      button('取消挂载', () => unmountDir(dir), { tone: 'ghost' })))),
      busy !== '' && h('p', { className: 'pa-busy' }, '正在处理…'))
    ) : null

    return h('section', {
      className: 'pa-panel' + (dragging ? ' pa-dragging' : ''),
      onDragOver: event => { event.preventDefault(); if (!dragging) setDragging(true) },
      onDragLeave: event => { if (event.currentTarget === event.target) setDragging(false) },
      onDrop: event => {
        event.preventDefault()
        setDragging(false)
        const dropped = event.dataTransfer?.files
        if (dropped && dropped.length > 0) void importFiles(dropped)
      },
    },
      h('style', null, STYLES),
      h('header', { className: 'pa-head' },
        h('div', null,
          h('h2', null, '原型标注'),
          h('p', null, '页面上按 E 点组件、R 框选；意见留空即删除该元素。'))),

      h('div', { className: 'pa-card' },
        h('label', { className: 'pa-label', htmlFor: 'pa-page-select' }, '原型页面'),
        h('select', {
          id: 'pa-page-select', className: 'pa-select', 'aria-label': '选择原型页面', value: selected,
          onChange: event => setSelected(event.target.value),
        }, !pages.length && h('option', { value: '' }, '暂无原型页面'),
        ...pages.map(item => h('option', { key: item.path, value: item.path }, item.relPath))),
        h('div', { className: 'pa-row', style: { marginTop: '10px' } },
          button('在浏览器打开', () => {
            const page = pages.find(item => item.path === selected)
            if (page) openInBrowser(siteLink(page), setNote, setShownUrl)
          }, { tone: 'primary', disabled: !selected }),
          button(showImport ? '收起导入' : '导入 / 挂载原型', () => setShowImport(value => !value), { tone: 'ghost' }),
          button('刷新', () => { void loadPages().then(() => loadSpec()) }, { tone: 'ghost', title: '重新读取原型与标注' })),
        note ? h('p', { className: 'pa-meta' }, note) : null,
        shownUrl
          ? h('div', { className: 'pa-urlrow' },
            h('input', { className: 'pa-urlinput', value: shownUrl, readOnly: true, onFocus: event => event.target.select() }),
            button('复制地址', () => copyUrl(shownUrl, setNote), { tone: 'ghost' }))
          : null),

      importCard,

      dragging && h('p', { className: 'pa-drop' }, '松手即导入这些文件'),
      h('div', { className: 'pa-chips' },
        chip('pa-open', '未处理', stats.open),
        chip('modify', '修改', stats.modify),
        chip('delete', '删除', stats.delete),
        chip('add', '新增', stats.add)),

      h('div', { className: 'pa-row' },
        button('给 agent 的指令', copyInstructions, { disabled: !selected, title: '复制带源码行的修改单' }),
        button('存到本次会话', saveBrief, { disabled: !selected, title: '把修改单写到工作区 任务/原型修改单/' }),
        ),



      h('div', { className: 'pa-tabs', role: 'tablist' },
        ...TAB.map(([key, label]) => h('button', {
          key, type: 'button', className: 'pa-tab', role: 'tab', 'aria-pressed': filter === key ? 'true' : 'false',
          onClick: () => setFilter(key),
        }, label))),

      loading && h('p', { className: 'pa-hint', role: 'status' }, '正在加载原型标注…'),
      error && h('p', { className: 'pa-error', role: 'alert' }, error),
      !loading && !error && !page && pages.length === 0 && h('div', { className: 'pa-empty' },
        h('strong', null, '还没有原型'),
        h('span', { className: 'pa-meta' }, '点「导入原型」上传 HTML / 文件夹 / zip，或挂载本地目录。')),
      !loading && !error && page && spec && items.length === 0 && h('div', { className: 'pa-empty' },
        h('strong', null, '这页还没有标注'),
        h('span', { className: 'pa-meta' }, '在浏览器里打开原型，按 E 点组件或 R 框选区域；保存后这里自动刷新。')),
      !loading && !error && page && spec && items.length > 0 && visible.length === 0 && h('p', { className: 'pa-hint' }, '这个筛选下没有标注。'),
      ...visible.map(item => {
        const index = items.indexOf(item)
        return h('article', { key: item.id, className: 'pa-item' },
          h('div', { className: 'pa-item-head' },
            h('strong', null, `${index + 1}.`),
            h('span', { className: 'pa-badge ' + item.kind }, KIND[item.kind] || item.kind),
            h('span', { className: 'pa-badge ' + item.status }, STATUS[item.status] || item.status),
            h('span', { className: 'pa-meta' }, `#${item.id}`)),
          h('div', { className: 'pa-hint-line' }, hintOf(item)),
          h('p', { className: 'pa-comment' + (item.comment ? '' : ' pa-missing') }, item.comment || '（未填写，视为删除该元素）'),
          h('div', { className: 'pa-meta' },
            `${timeText(item.createdAt)}${item.anchor === 'orphan' ? ' · 元素已丢失，按原位置显示' : ''}`),
          h('div', { className: 'pa-actions' },
            button('复制', () => copy(itemBlock(item, index, spec.page?.viewport) + '\n', '该条 Markdown'), { tone: 'ghost' }),
            item.status !== 'applied' && button('标记已处理', () => mutate({ op: 'status', id: item.id, status: 'applied' }), { tone: 'ghost' }),
            button(detail === item.id ? '收起定位' : '查看定位', () => setDetail(current => (current === item.id ? '' : item.id)), { tone: 'ghost' }),
            button('删除', () => mutate({ op: 'delete', id: item.id }), { tone: 'ghost' })),
          detail === item.id && h('div', { className: 'pa-detail' },
            `${locationOf(item)}\n选择器：${item.target?.selector || item.target?.region?.covers?.join(', ') || '—'}\n锚定：${item.target?.anchor || 'exact'}`))
      }),
      items.length > 0 && h('p', { className: 'pa-meta', style: { marginTop: '14px' } }, '面板每 4 秒自动刷新；也可以点右上「刷新」。'))
  }


  /** Icon shown in the collapsed sidebar rail. */
  function RailIcon() {
    return h('span', { className: 'pa-rail', title: '原型标注' }, '◎')
  }



  return {
    inject: ['slots', 'locale'],
    apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, {
        zh: { title: '原型标注' },
        en: { title: 'Prototype annotations' },
      }))
      const t = ctx.locale.bind(NS)
      const slot = (name, fields, Component) => {
        try {
          return ctx.slots.inject(name, () => {
            const dispose = ctx.slots.register({ name, order: 900, label: () => t('title'), locale: NS, ...fields }, Component)
            if (typeof dispose === 'function') ctx.effect(() => dispose)
            return dispose
          })
        } catch (error) {
          console.warn('[proto-annotator] 注册槽位失败', name, error)
          return undefined
        }
      }
      slot('sidebar.panellist', { id: NS }, RailIcon)
      slot('main', { key: NS }, AnnotatorPanel)
      slot('sidebar.right.pane.tab', { key: 'proto-annotations' }, AnnotatorPanel)
      slot('sidebar.right.pane.tab.title', { key: 'proto-annotations' }, () => h('span', null, t('title')))
      try {
        ctx.inject(['sidebarRightTabs'], tabs => {
          try {
            const dispose = tabs.sidebarRightTabs.register({
              id: 'proto-annotations',
              kind: 'proto-annotations',
              title: () => t('title'),
              guide: [{ id: 'proto-annotations', order: 900, title: t('title'), description: '在原型页面上标注修改意见' }],
            })
            if (typeof dispose === 'function') tabs.effect(() => dispose)
          } catch (error) {
            console.warn('[proto-annotator] 注册右侧栏标签页失败', error)
          }
        })
      } catch (error) {
        console.warn('[proto-annotator] sidebarRightTabs 不可用', error)
      }
    },
  }
} })
