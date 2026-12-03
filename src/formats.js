import { parse, modify, applyEdits, findNodeAtLocation, parseTree } from 'jsonc-parser'
import { parse as parseToml, patch } from '@decimalturn/toml-patch'
import { parse as validateToml } from 'smol-toml'
import { isDeepStrictEqual as equal } from 'node:util'

const envLine =
  /^(\s*(?:export\s+)?)([A-Za-z_][\w]*)(\s*=\s*)("(?:\\.|[^"\\])*"|'[^']*'|[^#\r\n]*?)(\s*(?:#.*)?)$/
function envValue(raw) {
  if (raw.startsWith('"') && raw.endsWith('"'))
    return raw.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"')
  if (raw.startsWith("'")) return raw.slice(1, -1)
  return raw.trim()
}
export function document(format, raw) {
  if (raw?.startsWith('\uFEFF')) raw = raw.slice(1)
  if (format === 'env') {
    const out = Object.create(null)
    for (const line of (raw || '').split(/\r?\n/)) {
      const m = line.match(envLine)
      if (m) {
        if ((/^["']/.test(m[4]) && m[4].at(-1) !== m[4][0]) || Object.hasOwn(out, m[2]))
          out[m[2]] = { duplicate: true }
        else out[m[2]] = envValue(m[4])
      }
    }
    return out
  }
  if (format === 'toml') {
    validateToml(raw || '')
    return parseToml(raw || '')
  }
  const errors = []
  const data = parse(raw ?? '{}', errors, { allowTrailingComma: true })
  if (errors.length || !data || typeof data !== 'object' || Array.isArray(data))
    throw Error('JSON 配置格式有误，已保留原文件')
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
      if (index >= 0) lines.splice(index, 1)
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
    out = patch(raw ?? '', doc).replace(/\r?\n/g, eol)
  } else {
    const source = raw ?? '{}\n'
    const options = {
      formattingOptions: {
        insertSpaces: !source.includes('\n\t'),
        tabSize: source.match(/\n( +)"/)?.[1].length || 2,
        eol,
      },
    }
    out = applyEdits(source, modify(source, keys, desired.value, options))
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
    if (format === 'json') {
      const node = findNodeAtLocation(parseTree(raw, [], { allowTrailingComma: true }), prefix)
      if (node && /\/\/|\/\*/.test(raw.slice(node.offset, node.offset + node.length))) break
    }
    raw = edit(format, raw, prefix, {})
  }
  return raw
}
