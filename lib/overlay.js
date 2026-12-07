(() => {
  'use strict'
  const info = window.__PA_PAGE__
  if (!info || document.querySelector('[data-pa="root"]')) return
  const root = document.createElement('div')
  root.dataset.pa = 'root'
  document.body.append(root)
  const el = (tag, cls, text, parent = root) => {
    const node = document.createElement(tag)
    node.dataset.pa = ''
    node.className = cls || ''
    if (text) node.textContent = text
    parent.append(node)
    return node
  }
  const toolbar = el('div', 'pa-toolbar'), notice = el('span', 'pa-notice', '', toolbar)
  const hover = el('div', 'pa-hover'), region = el('div', 'pa-region'), shade = el('div', 'pa-shade')
  hover.hidden = region.hidden = shade.hidden = true
  let mode = '', showPins = true, spec = { items: [] }, popup, drag, raf, lastPointer, busy = false, timer
  let draft = null
  const key = 'pa-pending:' + info.page
  let pending = []
  try { pending = JSON.parse(localStorage.getItem(key) || '[]'); if (!Array.isArray(pending)) pending = [] } catch { notice.textContent = '无法读取本地草稿' }
  // Drafts written by older builds carried the whole `history` array, which made
  // a single item too large to POST. Strip it and drop anything still absurd.
  let dropped = 0
  pending = pending.filter(operation => {
    if (!operation || typeof operation !== 'object') return false
    if (operation.item && typeof operation.item === 'object') {
      const { history: _ignored, ...rest } = operation.item
      operation.item = rest
      if (JSON.stringify(rest).length > 200 * 1024) { dropped++; return false }
    }
    return true
  })
  if (dropped) notice.textContent = `已丢弃 ${dropped} 条超大本地草稿`
  // The notifier floats above the bar; transient "已同步" clears itself so it does
  // not sit there as a permanent second line.
  let noticeTimer
  const message = text => {
    clearTimeout(noticeTimer)
    notice.textContent = pending.length ? `${pending.length} 条未保存${text ? ' · ' + text : ''}` : (text || '已同步')
    if (!pending.length) noticeTimer = setTimeout(() => { notice.textContent = '' }, 3000)
  }
  const persist = () => { try { localStorage.setItem(key, JSON.stringify(pending)); message('') } catch { message('本地存储不可用，请勿关闭页面并导出 JSON') } }
  function button(text, action, parent = toolbar) {
    const b = el('button', '', text, parent)
    b.type = 'button'
    b.addEventListener('click', action)
    return b
  }
  const own = node => node instanceof Element && !!node.closest('[data-pa]')
  const textOf = node => (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim()
  function component(node) {
    const semantic = ({ BUTTON: '按钮', INPUT: '输入框', A: '链接', TABLE: '表格', TD: '表格单元格', TH: '表头', SELECT: '下拉框', TEXTAREA: '文本框' })[node.tagName]
    return node.dataset.component || node.dataset.ui || semantic || node.dataset.testid || String(node.className || '').split(/\s+/).find(s => /card|panel|table|button|alert/i.test(s)) || '元素'
  }
  function identify(node) {
    const segments = [], path = []
    let current = node
    for (let depth = 0; current && depth < 6; depth++, current = current.parentElement) {
      const tag = current.tagName.toLowerCase()
      const nth = current.parentElement ? [...current.parentElement.children].filter(n => n.tagName === current.tagName).indexOf(current) + 1 : 1
      path.unshift({ tag, nthOfType: nth, ...(current.id ? { id: current.id } : {}), ...(current.dataset.component ? { component: current.dataset.component } : {}) })
      let segment = tag + ':nth-of-type(' + nth + ')'
      if (current.id && current.id.length <= 100) segment = '#' + CSS.escape(current.id)
      else for (const attr of ['data-testid', 'data-component']) {
        const value = current.getAttribute(attr)
        if (value && value.length <= 100) { segment = tag + '[' + attr + '="' + CSS.escape(value) + '"]'; break }
      }
      segments.unshift(segment)
      const candidate = segments.join(' > ')
      try { if (document.querySelectorAll(candidate).length === 1) break } catch {}
    }
    return { selector: segments.join(' > '), path, fingerprint: { tag: node.tagName.toLowerCase(), role: node.getAttribute('role') || '', ariaLabel: node.getAttribute('aria-label') || '', text: textOf(node).slice(0, 40), component: component(node) } }
  }
  function geometry(r) {
    const round = n => Math.round(n * 1e6) / 1e6
    return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, nx: round(r.left / innerWidth), ny: round(r.top / innerHeight), nw: round(r.width / innerWidth), nh: round(r.height / innerHeight) }
  }
  function target(node) {
    return { mode: 'element', ...identify(node), rect: geometry(node.getBoundingClientRect()), viewport: { w: innerWidth, h: innerHeight }, scroll: { x: scrollX, y: scrollY }, anchor: 'exact', anchorTriedAt: new Date().toISOString() }
  }
  function box(node, r) {
    node.style.left = r.x + 'px'; node.style.top = r.y + 'px'
    node.style.width = r.w + 'px'; node.style.height = r.h + 'px'
    node.hidden = false
  }
  function setMode(next) {
    mode = next
    shade.hidden = next !== 'region'
    hover.hidden = region.hidden = true
    drag = null
    message(next === 'element' ? '元素模式 E' : next === 'region' ? '框选模式 R' : '已退出标注')
  }
  const collapsed = (() => { try { return localStorage.getItem('pa-toolbar-collapsed') === '1' } catch { return false } })()
  const collapseButton = button('收起', () => setCollapsed(true))
  const expandButton = button('标注', () => setCollapsed(false))
  expandButton.className = 'pa-expand'
  function setCollapsed(next) {
    toolbar.classList.toggle('pa-collapsed', next)
    try { localStorage.setItem('pa-toolbar-collapsed', next ? '1' : '0') } catch {}
  }
  setCollapsed(collapsed)
  const recordButton = button('记录 (L)', () => openList())
  const retryButton = button('重试保存', () => { retryButton.hidden = true; void flush() })
  retryButton.hidden = true
  button('元素 (E)', () => setMode('element'))
  button('框选 (R)', () => setMode('region'))
  button('退出 (Esc)', () => { closePopup(); setMode('') })
  const pinButton = button('隐藏图钉', () => {
    if (!spec.items.length) { message('本页还没有标注：按 E 点组件，或按 R 框选区域'); return }
    showPins = !showPins
    drawPins()
  })
  // Fixed width keeps the bar from resizing when the label flips between 隐藏/显示
  pinButton.className = 'pa-pin-toggle'
  const copyButton = button('复制 MD', async () => {
    await copyMarkdown('all', '复制 MD')
  })
  copyButton.className = 'pa-md'
  button('导出JSON', async () => {
    const text = JSON.stringify({ ...spec, pending }, null, 2)
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    const a = el('a', '', '')
    a.href = url; a.download = info.rel.split('/').pop() + '.annotations-export.json'; a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    try { await navigator.clipboard.writeText(text); message('JSON 已复制并下载') } catch { message('JSON 已下载；剪贴板不可用') }
  })
  /** Copy the change brief of this page; `status=all` includes handled entries */
  async function copyMarkdown(status, label) {
    try {
      await flush()
      const response = await fetch(
        '/proto-annotate/api/brief?page=' + encodeURIComponent(info.page) + '&status=' + status + '&format=md',
        { credentials: 'same-origin' },
      )
      const result = await response.json()
      if (!response.ok || !result.ok) throw new Error(result.error?.message || '生成修改单失败')
      const total = result.data.total ?? 0
      if (total === 0) { message('本页还没有标注：按 E 点组件，或按 R 框选区域'); return }
      const unsaved = pending.length > 0 ? `（另有 ${pending.length} 条未保存）` : ''
      await copyToClipboard(result.data.markdown, `${label}：${total} 条 Markdown 已复制${unsaved}；回会话粘贴即可`)
    } catch (error) {
      message('复制失败：' + (error?.message || '未知错误'), true)
    }
  }

  /** Clipboard write with a selectable fallback (headless / unfocused window) */
  async function copyToClipboard(text, okMessage) {
    try {
      await navigator.clipboard.writeText(text)
      message(okMessage)
      return true
    } catch {}
    const box = el('div', 'pa-fallback')
    const area = el('textarea', '', '', box)
    area.value = text
    area.style.width = '520px'
    area.style.height = '220px'
    const close = button('关闭 (Esc)', () => box.remove(), box)
    box.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2147483647;background:#111;color:#fff;padding:12px;border-radius:10px;display:flex;flex-direction:column;gap:8px'
    root.append(box)
    area.focus()
    area.select()
    message('剪贴板不可用：请在弹层里按 ⌘C 复制')
    return false
  }

  async function api(operation) {
    const response = await fetch('/proto-annotate/api/spec' + (operation ? '' : '?page=' + encodeURIComponent(info.page)), { credentials: 'same-origin', ...(operation ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...operation, page: info.page }) } : {}) })
    const result = await response.json()
    if (!response.ok || !result.ok) throw new Error(result.error?.message || '接口失败')
    return result.data
  }
  async function flush() {
    if (busy || !pending.length) return
    busy = true
    try {
      while (pending.length) {
        spec = await api(pending[0])
        pending.shift(); persist()
      }
      retryButton.hidden = true; notice.classList.remove('pa-bad')
      message('已保存'); drawPins()
    } catch (e) {
      retryButton.hidden = false; notice.classList.add('pa-bad')
      message('保存失败，已存在本地草稿：' + e.message)
    }
    finally {
      busy = false
      // Redrawing after a save can queue an anchor sync; without this it would
      // sit in the draft list until the 15 s retry timer.
      if (pending.length) setTimeout(() => void flush(), 0)
    }
  }
  function queue(operation) {
    pending.push(operation); persist(); void flush()
  }
  function closePopup() { popup?.remove(); popup = null; draft = null; region.hidden = true }
  /** Persist whatever the open editor holds; a no-op when nothing changed. */
  function commitDraft() {
    if (!draft) return
    const pendingDraft = draft
    draft = null
    pendingDraft.commit()
  }
  function editor(item, isNew = false) {
    closePopup()
    setMode('')
    const t = item.target, r = t.rect || t.region, f = t.fingerprint || {}
    popup = el('div', 'pa-popup')
    popup.style.left = Math.max(8, Math.min(r.x - scrollX, innerWidth - 370)) + 'px'
    popup.style.top = Math.max(8, Math.min(r.y - scrollY + r.h + 8, innerHeight - 460)) + 'px'
    el('strong', '', item.kind === 'add' ? '新增内容' : `<${f.tag || '元素'}> ${f.component || ''}`, popup)
    el('p', '', t.anchor === 'orphan' ? '元素已丢失，按原位置显示' : `锚定：${t.anchor || '框选区域'}`, popup)
    el('p', '', item.kind === 'add' ? `框选区域 ${r.x},${r.y} ${r.w}×${r.h}` : `role: ${f.role || '—'} · aria-label: ${f.ariaLabel || '—'}\n${f.text || ''}\n${t.selector}\n${r.w}×${r.h} · 页面坐标 ${r.x}, ${r.y}`, popup)
    const input = el('textarea', '', '', popup)
    input.value = item.comment || ''; input.placeholder = item.kind === 'add' ? '请填写新增内容（必填）' : '填写修改意见；留空回车表示删除此项'
    const hint = el('div', '', '', popup), actions = el('div', 'pa-actions', '', popup)
    const save = kind => {
      if (item.kind === 'add' && !input.value.trim()) { hint.textContent = '新增内容不能为空'; return }
      queue({ op: 'upsert', item: { ...item, kind, comment: input.value, capturedRevision: item.capturedRevision || spec.page?.revision } })
      closePopup()
    }
    const saveButton = button(item.kind === 'add' ? '保存新增' : '保存修改', () => save(item.kind === 'add' ? 'add' : 'modify'), actions)
    saveButton.className = 'pa-primary'
    const validate = () => { saveButton.disabled = item.kind === 'add' && !input.value.trim(); hint.textContent = saveButton.disabled ? '新增内容不能为空' : '' }
    input.addEventListener('input', validate); validate()
    if (item.kind !== 'add') button('删除此项', () => save('delete'), actions)
    if (!isNew) {
      const status = el('select', '', '', popup)
      for (const [value, label] of [['open', '未处理'], ['applied', '已处理'], ['dismissed', '已忽略']]) { const option = el('option', '', label, status); option.value = value }
      status.value = item.status
      status.addEventListener('change', () => { queue({ op: 'status', id: item.id, status: status.value }); closePopup() })
      button('删除标注记录', () => { queue({ op: 'delete', id: item.id }); closePopup() }, popup)
    }
    draft = {
      commit: () => {
        if (item.kind === 'add') { if (input.value.trim()) save('add'); return }
        if (input.value.trim() !== (item.comment || '').trim()) save(input.value.trim() ? 'modify' : 'delete')
      },
    }
    button('取消 (Esc)', closePopup, actions)
    let submitted = false
    const submitFromInput = () => {
      if (submitted) return
      submitted = true
      // Empty text on an existing element means "delete it" — the documented
      // convention. For a new region the save button stays disabled until text exists.
      save(item.kind === 'add' ? 'add' : input.value.trim() ? 'modify' : 'delete')
    }
    input.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.shiftKey) return
      if (e.isComposing || e.keyCode === 229) return // an IME candidate is being committed
      e.preventDefault()
      submitFromInput()
    })
    // Some IME/browser combinations finish the composition after the keydown
    // that looked "composing"; this keyup fallback is why Enter never gets lost.
    input.addEventListener('keyup', e => {
      if (e.key !== 'Enter' || e.shiftKey) return
      if (e.isComposing || e.keyCode === 229) return
      submitFromInput()
    })
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submitFromInput() } })
    el('div', 'pa-tip', '输入法上屏后再按回车保存；Shift+回车换行；点页面空白处也会自动保存。', popup)
    input.focus()
  }
  function similarity(a, b) {
    if (a === b) return 1
    if (!a || !b) return 0
    const grams = s => new Set(s.length === 1 ? [s] : Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)))
    const x = grams(a), y = grams(b)
    return 2 * [...x].filter(g => y.has(g)).length / (x.size + y.size)
  }
  /** Whether an element is actually on screen right now (tab, modal, page state). */
  function visible(node) {
    if (!node || !node.isConnected) return false
    if (own(node)) return false
    if (typeof node.checkVisibility === 'function') {
      try {
        if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false
      } catch {}
    }
    for (let el = node; el && el !== document.documentElement; el = el.parentElement) {
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) return false
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
      if (Number(style.opacity) === 0) return false
    }
    const box = node.getBoundingClientRect()
    return box.width > 0 && box.height > 0
  }

  /** The page/tab/modal section a framed addition belongs to (id or role marker). */
  function containerAt(rect) {
    const cx = rect.x + rect.w / 2
    const cy = rect.y + rect.h / 2
    let node = (document.elementsFromPoint(cx, cy) || []).find(candidate => !own(candidate)) ?? null
    for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
      if (node.id) return '#' + CSS.escape(node.id)
      const role = node.getAttribute?.('role')
      if (role === 'tabpanel' || role === 'dialog') return `[role="${role}"]`
    }
    return ''
  }

  /**
   * The page state an annotation was written in: page address, active tab labels
   * and whether a dialog is open. Two states that look the same share a key.
   */
  function viewKey() {
    const tabs = [...document.querySelectorAll('[role="tab"][aria-selected="true"], .tab.active, [data-active="true"]')]
      .map(node => (node.dataset?.tab || textOf(node)).slice(0, 24))
      .join('|')
    const open = [...document.querySelectorAll('[role="dialog"], .modal-mask.open, [aria-modal="true"]')]
      .filter(node => visible(node)).length
    return [location.pathname, location.hash, document.title, tabs, open].join('::')
  }

  /** A framed addition shows only while the section it was drawn on is visible. */
  function regionVisible(item) {
    const container = item.target?.container
    if (container) {
      let host = null
      try { host = document.querySelector(container) } catch {}
      if (host) return visible(host)
    }
    const view = item.target?.view
    if (view) {
      // No containing section (drawn on empty page space): fall back to the
      // page/tab/dialog state it was captured in.
      if (!item.target.container) return view === viewKey()
    }
    const covers = item.target?.region?.covers || []
    if (!covers.length) return true
    let resolved = 0
    for (const selector of covers) {
      let node = null
      try { node = document.querySelector(selector) } catch {}
      if (!node) continue
      resolved++
      if (visible(node)) return true
    }
    return resolved === 0
  }

  function rebind(item) {
    const t = item.target
    if (t.mode !== 'element') return { rect: t.rect || t.region }
    let node
    try { node = document.querySelector(t.selector); if (own(node)) node = null } catch {}
    let anchor = 'exact'
    if (!node) {
      anchor = 'fuzzy'
      let best = 0.6
      const tag = t.fingerprint?.tag
      if (/^[a-z][a-z0-9-]*$/.test(tag || '')) for (const candidate of document.getElementsByTagName(tag)) {
        if (own(candidate)) continue
        const score = similarity(t.fingerprint.text || t.fingerprint.ariaLabel, textOf(candidate).slice(0, 40) || candidate.getAttribute('aria-label'))
        if (score >= best) { best = score; node = candidate }
      }
    }
    if (!node) anchor = 'orphan'
    if (t.anchor !== anchor || !t.anchorTriedAt) {
      t.anchor = anchor; t.anchorTriedAt = new Date().toISOString()
      const { history: _history, ...core } = item
      queue({ op: 'upsert', item: { ...core, target: { ...t } } })
    }
    return { rect: node ? geometry(node.getBoundingClientRect()) : t.rect, anchor, node }
  }
  /** All annotations in one scrollable list, reachable from the bottom toolbar. */
  function openList() {
    commitDraft()
    closePopup()
    setMode('')
    popup = el('div', 'pa-popup pa-list')
    popup.style.left = 'auto'; popup.style.top = 'auto'
    popup.style.right = '18px'; popup.style.bottom = '86px'
    const open = spec.items.filter(item => item.status === 'open').length
    el('strong', '', `标注记录：${spec.items.length} 条（未处理 ${open}）`, popup)
    if (!spec.items.length) el('p', 'pa-tip', '还没有标注。按 E 点组件提修改（留空回车=删除），或按 R 框选区域写新增。', popup)
    else el('p', 'pa-tip', '标注已存到原型同目录的 .annotations.json；右侧栏「原型标注」可看全部页面。', popup)
    spec.items.forEach((item, index) => {
      const { node } = item.target?.mode === 'region' ? { node: null } : rebind(item)
      const here = item.target?.mode === 'region' ? regionVisible(item) : visible(node)
      const kind = item.kind === 'add' ? '新增' : item.kind === 'delete' ? '删除' : '修改'
      const row = button(`${index + 1}. ${kind}｜${item.comment || '（未填写，视为删除）'}${here ? '' : '｜其他页面/弹窗/页签状态'}`, () => editor(item), popup)
      row.className = 'pa-row-item' + (item.status === 'open' ? '' : ' pa-row-' + item.status)
      row.title = item.target?.selector || '框选区域'
      if (!here) row.style.opacity = '0.55'
    })
    const foot = el('div', 'pa-actions', '', popup)
    button('关闭 (Esc)', closePopup, foot)
    const first = popup.querySelector('button')
    if (first) first.focus()
  }
  function drawPins() {
    recordButton.textContent = spec.items.length ? `记录 (L) ${spec.items.length}` : '记录 (L)'
    pinButton.textContent = showPins ? '隐藏图钉' : '显示图钉'
    root.querySelectorAll('.pa-pin, .pa-area').forEach(n => n.remove())
    if (!showPins) return
    let shown = 0
    let elsewhere = 0
    spec.items.forEach((item, i) => {
      const { rect, node } = rebind(item)
      // Only what the current page/tab/modal state actually shows gets a pin;
      // annotations of other states stay in the list and the side panel.
      const onScreen = item.target?.mode === 'region' ? regionVisible(item) : visible(node)
      if (!onScreen) { elsewhere++; return }
      shown++
      // A framed addition keeps its dashed box on the page, so a reviewer sees
      // exactly where the new element is meant to go without opening the list.
      if (item.target?.mode === 'region') {
        const area = document.createElement('div')
        area.className = 'pa-area pa-' + item.status
        area.title = `新增 · ${item.comment || ''}`
        area.style.left = rect.x + 'px'
        area.style.top = rect.y + 'px'
        area.style.width = Math.max(8, rect.w) + 'px'
        area.style.height = Math.max(8, rect.h) + 'px'
        root.append(area)
      }
      const pin = button(String(i + 1), () => editor(item), root)
      pin.className = 'pa-pin pa-' + item.status
      pin.title = `${item.kind} · ${item.comment || '（未填写，视为删除）'}`
      // Anchored just outside the element's top-left corner (and clamped to the
      // viewport) so the badge never covers the text a reviewer is judging or
      // the element itself when they click it again.
      pin.style.left = Math.max(10, rect.x - 10) + 'px'
      pin.style.top = Math.max(10, rect.y - 10) + 'px'
    })
    pinButton.title = elsewhere
      ? `当前状态显示 ${shown} 条，其余 ${elsewhere} 条属于其他页面/弹窗/页签`
      : '隐藏或显示本页图钉'
  }
  function block(e) { e.preventDefault(); e.stopImmediatePropagation() }
  window.addEventListener('pointermove', e => {
    lastPointer = e
    if (raf) return
    raf = requestAnimationFrame(() => {
      raf = null
      const e = lastPointer
      if (drag) {
        const x = Math.min(drag.x, e.clientX), y = Math.min(drag.y, e.clientY)
        box(region, { x: x + scrollX, y: y + scrollY, w: Math.abs(e.clientX - drag.x), h: Math.abs(e.clientY - drag.y) })
      } else if (mode === 'element' && !own(e.target)) box(hover, geometry(e.target.getBoundingClientRect()))
      else hover.hidden = true
    })
  }, { capture: true })
  window.addEventListener('pointerdown', e => {
    if (popup && !popup.contains(e.target) && !own(e.target)) commitDraft()
    if (mode === 'region' && (!own(e.target) || e.target === shade)) { block(e); drag = { x: e.clientX, y: e.clientY }; box(region, { x: e.pageX, y: e.pageY, w: 0, h: 0 }) }
    else if (mode === 'element' && !own(e.target)) block(e)
  }, { capture: true })
  window.addEventListener('pointerup', e => {
    if (mode === 'element' && !own(e.target)) { block(e); return }
    if (!drag) return
    block(e)
    const left = Math.min(drag.x, e.clientX), top = Math.min(drag.y, e.clientY)
    const width = Math.abs(e.clientX - drag.x), height = Math.abs(e.clientY - drag.y)
    drag = null
    if (width < 3 || height < 3) { region.hidden = true; return }
    suppressClick = true
    setTimeout(() => { suppressClick = false }, 200)
    const rect = geometry({ left, top, width, height }), covers = []
    // Eight bounded samples; prefer outermost content container, excluding html/body.
    for (const [fx, fy] of [[.1, .1], [.5, .1], [.9, .1], [.1, .5], [.9, .5], [.1, .9], [.5, .9], [.9, .9]]) {
      const nodes = document.elementsFromPoint(left + width * fx, top + height * fy).filter(n => !own(n) && !['HTML', 'BODY'].includes(n.tagName))
      const node = nodes.at(-1)
      if (node) { const selector = identify(node).selector; if (!covers.includes(selector)) covers.push(selector) }
    }
    const captured = { mode: 'region', rect, container: containerAt(rect), view: viewKey(), region: { ...rect, covers }, viewport: { w: innerWidth, h: innerHeight }, scroll: { x: scrollX, y: scrollY } }
    setMode('')
    message('已退出标注模式，页面可正常点击；再按 R 继续框选')
    editor({ kind: 'add', status: 'open', comment: '', capturedRevision: spec.page?.revision, target: captured }, true)
    box(region, rect)
  }, { capture: true })
  let suppressClick = false
  window.addEventListener('click', e => {
    if (own(e.target)) return
    if (suppressClick) { block(e); suppressClick = false; return }
    if (mode === 'element') {
      block(e)
      const picked = e.target
      // One-shot shield also prevents handlers on the selected node from firing.
      picked.addEventListener('click', block, { capture: true, once: true })
      setTimeout(() => picked.removeEventListener('click', block, true), 0)
      const captured = target(picked)
      setMode('')
      message('已退出标注模式，页面可正常点击；再按 E 继续标注')
      editor({ kind: 'modify', status: 'open', comment: '', capturedRevision: spec.page?.revision, target: captured }, true)
    } else if (mode === 'region') block(e)
  }, { capture: true })
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') { commitDraft(); closePopup(); setMode(''); return }
    if (e.target.closest?.('input,textarea,select,[contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key.toLowerCase() === 'l') { openList(); return }
    if (e.key.toLowerCase() === 'e') setMode('element')
    if (e.key.toLowerCase() === 'r') setMode('region')
  }, { capture: true })
  window.addEventListener('beforeunload', e => {
    if (!pending.length && !draft) return
    e.preventDefault()
    e.returnValue = ''
  })
  const schedule = () => { clearTimeout(timer); timer = setTimeout(drawPins, 180) }
  new MutationObserver(records => {
    if (records.some(r => !own(r.target) && (r.type !== 'attributes'
      || [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType !== 1 || !own(n))))) schedule()
  }).observe(document.body, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-hidden', 'aria-selected', 'aria-expanded', 'data-active', 'data-state'],
  })
  window.addEventListener('click', schedule, { capture: true })
  window.addEventListener('resize', schedule)
  window.addEventListener('scroll', schedule, { passive: true })
  window.addEventListener('online', flush)
  setInterval(flush, 15000)
  notice.textContent = '加载中'
  api().then(data => { spec = data; drawPins(); message(''); if (pending.length) void flush() }).catch(e => message('加载失败：' + e.message))
})()

