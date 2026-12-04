import {
  parse,
  modify,
  applyEdits,
  findNodeAtLocation,
  parseTree,
  createScanner,
  SyntaxKind,
} from 'jsonc-parser'
import { parse as parseToml, parseDocument, patch } from '@decimalturn/toml-patch'
import { parse as validateToml } from 'smol-toml'
import { isDeepStrictEqual as equal } from 'node:util'

const envLine =
  /^(\s*(?:export\s+)?)([A-Za-z_][\w]*)(\s*=\s*)("(?:\\.|[^"\\])*"|'[^']*'|[^#\r\n]*?)(\s*(?:#.*)?)$/
function envValue(raw) {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"'))
    return raw
      .slice(1, -1)
      .replace(/\\([nr"\\])/g, (_, ch) => (ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch))
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1)
  return raw.trim()
}
export function document(format, raw) {
  if (raw?.startsWith('\uFEFF')) raw = raw.slice(1)
  if (format === 'env') {
    const out = Object.create(null)
    for (const line of (raw || '').split(/\r?\n/)) {
      const m = line.match(envLine)
      if (m) {
        const val = m[4]
        const unclosed =
          (val.startsWith('"') && !/^"(?:\\.|[^"\\])*"$/.test(val)) ||
          (val.startsWith("'") && !/^'[^']*'$/.test(val))
        if (unclosed || Object.hasOwn(out, m[2])) out[m[2]] = { duplicate: true }
        else out[m[2]] = envValue(val)
      }
    }
    return out
  }
  if (format === 'toml') {
    try {
      validateToml(raw || '')
      return parseToml(raw || '')
    } catch {
      // TOML parser diagnostics can include entire lines containing unrelated credentials.
      throw Error('TOML 配置格式有误，已保留原文件。请检查引号和重复表名。')
    }
  }
  const errors = []
  const data = parse(raw ?? '{}', errors, { allowTrailingComma: true })
  if (errors.length || !data || typeof data !== 'object' || Array.isArray(data))
    throw Error('JSON 配置格式有误，已保留原文件')
  if (format === 'desktop-profile-index' && Object.hasOwn(data, 'entries')) {
    // Track profile ownership by ID. Desktop may reorder the array or add other profiles.
    if (!Array.isArray(data.entries)) throw Error('Claude 桌面版的配置列表格式有误')
    const entries = Object.create(null)
    for (const entry of data.entries) {
      if (typeof entry?.id !== 'string' || !entry.id || Object.hasOwn(entries, entry.id))
        throw Error('Claude 桌面版配置缺少唯一的档案 ID')
      entries[entry.id] = entry
    }
    data.entries = entries
  }
  return data
}
export function field(doc, keys) {
  let ptr = doc
  for (const key of keys) {
    if (ptr == null || typeof ptr !== 'object' || !Object.hasOwn(ptr, key)) return {}
    ptr = ptr[key]
  }
  // TOML tables have a null prototype. Store their field values in portable JSON.
  if (ptr && typeof ptr === 'object') return { value: JSON.parse(JSON.stringify(ptr)) }
  return { value: ptr }
}
// Delete just an object property or array element and its comma, keeping neighboring comments.
function removeJsonItem(source, keys, eol) {
  const value = findNodeAtLocation(parseTree(source, [], { allowTrailingComma: true }), keys)
  const item = value?.parent?.type === 'property' ? value.parent : value
  if (!item?.parent) return source
  const siblings = item.parent.children
  const index = siblings.indexOf(item),
    end = item.offset + item.length
  const scanner = createScanner(source)
  const edits = []
  scanner.setPosition(item.offset)
  const notes = []
  for (
    let kind = scanner.scan();
    scanner.getTokenOffset() < end && kind !== SyntaxKind.EOF;
    kind = scanner.scan()
  ) {
    if (kind === SyntaxKind.LineCommentTrivia || kind === SyntaxKind.BlockCommentTrivia)
      notes.push(source.slice(scanner.getTokenOffset(), scanner.getPosition()))
  }
  edits.push({
    offset: item.offset,
    length: item.length,
    content: notes.length ? notes.join(eol) + eol : '',
  })
  const separator = createScanner(source, true)
  separator.setPosition(end)
  if (separator.scan() !== SyntaxKind.CommaToken && index > 0) {
    const prev = siblings[index - 1]
    separator.setPosition(prev.offset + prev.length)
    separator.scan()
  }
  if (separator.getToken() === SyntaxKind.CommaToken)
    edits.push({ offset: separator.getTokenOffset(), length: 1, content: '' })
  return applyEdits(source, edits)
}

function tomlRows(raw) {
  const rows = []
  for (const block of parseDocument(raw).cst) {
    rows.push(block)
    if (block.items) rows.push(...block.items)
  }
  return rows.sort(
    (a, b) => a.loc.start.line - b.loc.start.line || a.loc.start.column - b.loc.start.column,
  )
}

function preserveTomlComments(before, after, eol) {
  if (!before.includes('#')) return after
  const rows = tomlRows(after)
  const counts = new Map()
  for (const row of rows)
    if (row.type === 'Comment') counts.set(row.raw, (counts.get(row.raw) || 0) + 1)
  const missing = []
  for (const row of tomlRows(before)) {
    if (row.type !== 'Comment') continue
    const count = counts.get(row.raw) || 0
    if (count) counts.set(row.raw, count - 1)
    else missing.push(row.raw)
  }
  if (!missing.length) return after
  // TOML Patch considers adjacent comments owned by the deleted field. Retain them at the
  // next surviving setting, or the end of the document, outside any multiline value.
  const oldLines = before.split(/\r?\n/),
    lines = after.split(/\r?\n/)
  let changed = 0
  while (
    changed < oldLines.length &&
    changed < lines.length &&
    oldLines[changed] === lines[changed]
  )
    changed++
  const next = rows.find((row) => row.type !== 'Comment' && row.loc.start.line - 1 >= changed)
  const at = next ? next.loc.start.line - 1 : lines.length - Number(lines.at(-1) === '')
  lines.splice(at, 0, ...missing)
  return lines.join(eol)
}
export function edit(format, raw, keys, desired) {
  if (raw?.startsWith('\uFEFF')) return '\uFEFF' + edit(format, raw.slice(1), keys, desired)
  const doc = document(format, raw)
  if (equal(field(doc, keys), desired)) return raw
  if (
    keys.some((k) => typeof k !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(k))
  )
    throw Error('不支持的字段名')
  for (let i = 1; i < keys.length; i++) {
    const parent = field(doc, keys.slice(0, i))
    if (
      'value' in parent &&
      (!parent.value || typeof parent.value !== 'object' || Array.isArray(parent.value))
    )
      throw Error('已有字段结构与工具配置不兼容：' + keys.slice(0, i).join('.'))
  }
  const eol = raw?.includes('\r\n') ? '\r\n' : '\n'
  let out
  if (format === 'env') {
    const name = keys[0]
    if (doc[name]?.duplicate) throw Error('请先合并 .env 中重复的 ' + name)
    const lines = (raw || '').split(/\r?\n/)
    const index = lines.findIndex((l) => l.match(envLine)?.[2] === name)
    if (!('value' in desired)) {
      if (index >= 0) {
        const comment = lines[index].match(envLine)[5].trimStart()
        if (comment) lines[index] = lines[index].match(/^\s*/)[0] + comment
        else lines.splice(index, 1)
      }
    } else {
      const val = /^[A-Za-z0-9_.:/@+-]+$/.test(desired.value)
        ? desired.value
        : JSON.stringify(desired.value)
      if (index >= 0) {
        const m = lines[index].match(envLine)
        lines[index] = m[1] + name + m[3] + val + m[5]
      } else {
        if (lines.at(-1) === '') lines.pop()
        lines.push(name + '=' + val, '')
      }
    }
    out = lines.join(eol)
  } else if (format === 'toml') {
    let ptr = doc
    for (const key of keys.slice(0, -1)) ptr = ptr[key] ??= {}
    if ('value' in desired) ptr[keys.at(-1)] = desired.value
    else delete ptr[keys.at(-1)]
    try {
      out = patch(raw ?? '', doc).replace(/\r?\n/g, eol)
      if (!('value' in desired)) out = preserveTomlComments(raw || '', out, eol)
    } catch {
      throw Error('无法更新 TOML 配置，已保留原文件。')
    }
  } else {
    const source = raw ?? '{}\n'
    const options = {
      formattingOptions: {
        insertSpaces: !source.includes('\n\t'),
        tabSize: source.match(/\n( +)"/)?.[1].length || 2,
        eol,
      },
    }
    let location = keys
    if (format === 'desktop-profile-index' && keys[0] === 'entries' && keys.length === 2) {
      const entries = document('json', source).entries || []
      const index = entries.findIndex((entry) => entry.id === keys[1])
      location = ['entries', index]
    }
    out =
      'value' in desired
        ? applyEdits(source, modify(source, location, desired.value, options))
        : removeJsonItem(source, location, eol)
  }
  if (!equal(field(document(format, out), keys), desired))
    throw Error('写入校验失败：' + keys.join('.'))
  return out
}
export function prune(format, raw, original, keys) {
  if (format === 'env') return raw
  for (let i = keys.length - 1; i > 0; i--) {
    const prefix = keys.slice(0, i)
    const val = field(document(format, raw), prefix).value
    if (
      !val ||
      typeof val !== 'object' ||
      Object.keys(val).length ||
      'value' in field(original, prefix)
    )
      break
    if (format === 'json' || format === 'desktop-profile-index') {
      const node = findNodeAtLocation(parseTree(raw, [], { allowTrailingComma: true }), prefix)
      if (node && /\/\/|\/\*/.test(raw.slice(node.offset, node.offset + node.length))) break
    }
    raw = edit(format, raw, prefix, {})
  }
  return raw
}
