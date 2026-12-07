/**
 * Markdown rendering for annotations.
 *
 * The exact text this module produces is user-visible and copied into chats, so
 * `test/markdown.test.mjs` asserts it character by character. The browser bundle
 * in `lib/client.js` mirrors these rules; keep the two in sync.
 */
import { px } from './geometry.js'

/** Chinese labels for annotation kinds. */
export const KIND_LABELS = { modify: '修改', delete: '删除', add: '新增' }

/** Render one annotation block */
export function renderItem(item, sidecar, index) {
  const viewport = item.target?.viewport ?? sidecar.page?.viewport ?? { w: 1920, h: 1080 }
  const heading = `## ${index + 1}. [${KIND_LABELS[item.kind] ?? item.kind}] ${titleOf(item)}${item.status === 'applied' ? ' — 已处理' : ''}`
  const lines = [heading]
  if (item.kind === 'add') {
    const covers = item.target?.region?.covers ?? []
    if (covers.length > 0) lines.push(`- 覆盖：${covers.map(selector => `\`${selector}\``).join(', ')}`)
  } else {
    lines.push(`- 选择器：\`${item.target?.selector ?? ''}\``)
    const rect = item.target?.rect ?? {}
    lines.push(`- 位置：x ${num(rect.x)}, y ${num(rect.y)}, ${num(rect.w)}×${num(rect.h)}（视口 ${num(viewport.w)}×${num(viewport.h)}）`)
  }
  lines.push(`- 意见：${item.comment && item.comment.trim() !== '' ? item.comment : '（未填写，视为删除）'}`)
  return lines.join('\n')
}

/** Render a complete Markdown document for one prototype */
export function renderMarkdown(sidecar, options = {}) {
  const items = Array.isArray(sidecar.items) ? sidecar.items : []
  const open = items.filter(item => item.status === 'open').length
  const page = sidecar.page ?? {}
  const viewport = page.viewport ?? { w: 1920, h: 1080 }
  const lines = [
    `# 原型修改意见 — ${page.relPath ?? ''}（${items.length} 条 / ${open} 未处理）`,
    '',
    `- 页面：${page.path ?? ''}`,
    `- 版本：${page.revision ?? ''}`,
    `- 视口：${num(viewport.w)}×${num(viewport.h)}`,
  ]
  if (options.staleCount > 0) lines.push(`- 提示：原型已更新，${options.staleCount} 条标注基于旧版本`)
  lines.push('')
  for (const [index, item] of items.entries()) {
    lines.push(renderItem(item, sidecar, index))
    if (index < items.length - 1) lines.push('')
  }
  return `${lines.join('\n')}\n`
}

/** One-line summary used by the `proto_annotations` list action */
export function renderSummaryLine(item, index) {
  const status = item.status === 'open' ? '' : item.status === 'applied' ? '（已处理）' : '（已忽略）'
  const comment = item.comment && item.comment.trim() !== '' ? item.comment : '（未填写，视为删除）'
  return `${index + 1}. [${KIND_LABELS[item.kind] ?? item.kind}] ${titleOf(item)}${status} — ${comment}`
}

/** Human title of the annotated target */
export function titleOf(item) {
  if (item.kind === 'add') {
    const region = item.target?.region ?? {}
    return `框选区域 ${num(region.x)},${num(region.y)} ${num(region.w)}×${num(region.h)}`
  }
  const fingerprint = item.target?.fingerprint ?? {}
  const name = fingerprint.component || fingerprint.tag || '元素'
  const text = typeof fingerprint.text === 'string' ? fingerprint.text.replace(/\s+/g, ' ').trim() : ''
  if (text === '') return name
  const chars = Array.from(text)
  return `${name}「${chars.slice(0, 40).join('')}」`
}

/** Format a number for display: integers stay bare, fractions keep one decimal */
function num(value) {
  return String(px(value))
}

/**
 * Render the change brief an agent acts on.
 *
 * One renderer for the panel button and the `proto_annotations brief` tool, so
 * clipboard text and tool output can never disagree. Each entry is
 * self-contained (location + current snippet + requested change), which is what
 * keeps the model from re-reading the whole file.
 *
 * @param {Array<object>} pages - resolved pages: `{page, items, stale}` where
 *   `page` carries `path`, `relPath`, `revision`, and optional
 *   `originPath`/`copyPath`.
 * @param {{generatedAt?: string, status?: string}} [options]
 */
export function renderBrief(pages, options = {}) {
  const list = Array.isArray(pages) ? pages : []
  const lines = []
  for (const entry of list) {
    const page = entry.page ?? {}
    const items = Array.isArray(entry.items) ? entry.items : []
    if (items.length === 0) continue
    const open = items.filter(item => item.status === 'open').length
    const title = page.title && page.title !== '' ? page.title : page.relPath
    lines.push(`# 原型修改单 — ${title}`)
    lines.push('')
    lines.push(`- 改这个文件：${page.originPath || page.path}`)
    if (page.originPath && page.copyPath) lines.push(`- 标注副本（只看不改）：${page.copyPath}`)
    lines.push(`- 页面：${page.relPath}`)
    lines.push(`- 版本：${page.revision}${page.capturedRevision ? `（标注基于 ${page.capturedRevision}）` : ''}`)
    lines.push(`- 共 ${items.length} 条，未处理 ${open} 条${options.status === 'all' ? '（含已处理）' : ''}`)
    if (entry.stale > 0) lines.push(`- ⚠ 原型已更新：${entry.stale} 条标注基于旧版本，改前先按选择器确认元素还在`)
    if (typeof options.generatedAt === 'string' && options.generatedAt !== '') lines.push(`- 生成：${options.generatedAt}`)
    lines.push('')
    items.forEach((item, index) => {
      lines.push(...briefItem(item, index))
      if (index < items.length - 1) lines.push('')
    })
    lines.push('')
  }
  if (lines.length === 0) return '# 原型修改单\n\n没有待处理的标注。\n'
  return `${lines.join('\n').replace(/\n+$/, '')}\n`
}

/** One entry of the brief */
function briefItem(item, index) {
  const label = KIND_LABELS[item.kind] ?? item.kind
  const target = item.target ?? {}
  const fingerprint = target.fingerprint ?? {}
  const name = fingerprint.text
    ? `${fingerprint.component || fingerprint.tag || '元素'}「${String(fingerprint.text).replace(/\s+/g, ' ').trim().slice(0, 40)}」`
    : (target.selector || (target.mode === 'region' ? '框选区域' : '元素'))
  const lines = [`## ${index + 1}. [${label}] ${name}`]
  const source = item.source
  if (source && source.line > 0) {
    // 'tag' means the text was not found and we fell back to the tag: the line
    // is a hint, not proof, so say so instead of letting the model blind-edit.
    const weak = source.method && source.method !== 'text'
    lines.push(`- 位置：第 ${source.line} 行${weak ? '（仅按标签估算，元素可能是脚本动态渲染，改前先在页面里确认）' : ''}`)
    if (source.snippet) lines.push('```html', String(source.snippet).trim().slice(0, 600), '```')
  } else if (target.mode === 'region') {
    const region = target.region ?? {}
    lines.push(`- 位置：页面区域 x ${num(region.x)}, y ${num(region.y)}, ${num(region.w)}×${num(region.h)}（按坐标新增）`)
  } else {
    lines.push(`- 位置：选择器 \`${target.selector || '-'}\`（源码里没定位到，按选择器处理）`)
  }
  const comment = typeof item.comment === 'string' ? item.comment.trim() : ''
  if (item.kind === 'delete') {
    lines.push('- 删除这个元素，不保留占位')
  } else if (item.kind === 'add') {
    const covers = target.region?.covers ?? []
    if (covers.length > 0) lines.push(`- 覆盖元素：${covers.map(selector => `\`${selector}\``).join('、')}`)
    lines.push(`- 新增：${comment === '' ? '（未填写）' : comment}`)
  } else if (comment !== '') {
    lines.push(`- 改为：${comment}`)
  } else {
    lines.push('- 删除这个元素（意见留空）')
  }
  if (item.status && item.status !== 'open') lines.push(`- 状态：${item.status === 'applied' ? '已处理' : '已忽略'}`)
  return lines
}
