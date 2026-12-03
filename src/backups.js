import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { document, edit, field, prune } from './formats.js'
import { checkPath, locked, readJSON, readText, writeText, jsonText } from './storage.js'

const ledgerPath = (ctx, tool) => checkPath(ctx, path.join(ctx.state, 'backups', tool + '.json'))
export function ledger(ctx, tool) {
  const book = readJSON(ledgerPath(ctx, tool), { baseline: {}, history: [], active: {} })
  // A pre-release ledger may have recorded a relative override. Only migrate it when the
  // current directory contains the exact file that was last written. An empty directory
  // must never be treated as evidence that a credential was already removed.
  const groups = [book.active, book.baseline, ...book.history.map((h) => h.files)]
  const relative = new Set(groups.flatMap((g) => Object.keys(g)).filter((p) => !path.isAbsolute(p)))
  for (const old of relative) {
    const target = checkPath(ctx, path.resolve(old))
    const rendered = book.active[old]?.rendered
    if (typeof rendered !== 'string' || readText(target) !== rendered)
      throw Error('旧备份使用相对路径，请回到最初接入的项目目录核对文件：' + old)
    for (const group of groups)
      if (Object.hasOwn(group, old)) {
        if (Object.hasOwn(group, target)) throw Error('备份中存在冲突路径，请核对：' + old)
        group[target] = group[old]
        delete group[old]
      }
  }
  return book
}
const journalPath = (ctx) => path.join(ctx.state, 'pending.json')
function capture(file) {
  const raw = readText(file)
  return { raw, mode: raw === null ? null : fs.statSync(file).mode & 0o777 }
}
async function replace(file, state) {
  await writeText(file, state.raw)
  if (state.raw !== null && state.mode !== null && process.platform !== 'win32')
    fs.chmodSync(file, state.mode)
}
async function recover(ctx) {
  const journal = readJSON(journalPath(ctx))
  if (!journal) return
  const externallyChanged = []
  for (const op of [...journal].reverse()) {
    checkPath(ctx, op.file)
    const current = capture(op.file)
    if (equal(current, op.before)) continue
    if (current.raw !== op.after.raw) {
      externallyChanged.push(op.file)
      continue
    }
    await replace(op.file, op.before)
  }
  await writeText(journalPath(ctx), null)
  if (externallyChanged.length)
    throw Error('已回滚本次写入并保留外部修改：' + externallyChanged.join('、'))
}
function conflictChoice(conflicts, decisions, file, keys) {
  const id = JSON.stringify([file, ...keys])
  const choice = decisions?.[id] || decisions?.all
  if (!['keep', 'replace'].includes(choice)) conflicts.push({ id, file, field: keys.join('.') })
  return choice
}
function remember(book, snapshots) {
  book.history.push({ id: randomUUID(), at: new Date().toISOString(), files: snapshots })
  book.history = book.history.slice(-10)
}
export async function configure(
  ctx,
  tool,
  specs,
  { mode = 'apply', decisions = {}, snapshot, metadata, writer = replace } = {},
) {
  return locked(ctx, 'configuration', async () => {
    await recover(ctx)
    const file = ledgerPath(ctx, tool)
    const book = ledger(ctx, tool)
    const ops = [],
      conflicts = [],
      snapshots = {}
    if (mode === 'snapshot') {
      const saved =
        snapshot === 'baseline' ? book.baseline : book.history.find((h) => h.id === snapshot)?.files
      if (!saved || !Object.keys(saved).length) throw Error('快照不存在')
      for (const [target, after] of Object.entries(saved)) {
        checkPath(ctx, target)
        snapshots[target] = capture(target)
        ops.push({ file: target, before: snapshots[target], after })
      }
      // A full-file recovery detaches the restored files. Other paths retain their ownership.
      for (const target of Object.keys(saved)) delete book.active[target]
    } else {
      const targets =
        mode === 'restore'
          ? Object.entries(book.active).map(([path, a]) => ({ path, format: a.format, fields: [] }))
          : specs
      for (const spec of targets) {
        const target = checkPath(ctx, path.resolve(spec.path))
        const before = capture(target)
        const active = book.active[target] ?? { format: spec.format, original: before, owned: {} }
        const doc = document(spec.format, before.raw)
        const original = document(spec.format, active.original.raw)
        let raw = before.raw
        const wanted = new Set(spec.fields.map((f) => JSON.stringify(f.keys)))
        const retired = Object.values(active.owned).filter(
          (f) => !wanted.has(JSON.stringify(f.keys)),
        )
        const changes =
          mode === 'restore' ? Object.values(active.owned) : [...spec.fields, ...retired]
        for (const change of changes) {
          const keys = change.keys,
            id = JSON.stringify(keys)
          const prior = active.owned[id],
            current = field(doc, keys)
          const releasing = mode === 'restore' || !wanted.has(id)
          const goal = releasing ? prior.before : change.set
          if (prior && !equal(current, prior.last) && !equal(current, goal)) {
            const choice = conflictChoice(conflicts, decisions, target, keys)
            if (choice !== 'replace') {
              if (choice === 'keep' && releasing) delete active.owned[id]
              continue
            }
          }
          raw = edit(spec.format, raw, keys, goal)
          if (releasing) {
            raw = prune(spec.format, raw, original, keys)
            delete active.owned[id]
          } else active.owned[id] = { keys, before: prior?.before ?? current, last: goal }
        }
        if (mode === 'restore') {
          // Exact inverse for an unedited file, including whitespace, original permissions and absence.
          if (before.raw === active.rendered && active.pristine) raw = active.original.raw
          delete book.active[target]
        } else {
          active.pristine =
            active.pristine === undefined || (active.pristine && before.raw === active.rendered)
          active.rendered = raw
          book.active[target] = active
          book.baseline[target] ??= before
        }
        snapshots[target] = before
        const newMode =
          mode === 'restore' && raw === active.original.raw ? active.original.mode : 0o600
        if (
          raw !== before.raw ||
          (raw !== null && process.platform !== 'win32' && newMode !== before.mode)
        )
          ops.push({ file: target, before, after: { raw, mode: newMode } })
      }
    }
    if (conflicts.length) return { applied: false, conflicts }
    if (!Object.keys(snapshots).length) return { applied: false, conflicts: [] }
    remember(book, snapshots)
    if (metadata) book.metadata = metadata
    if (!Object.keys(book.active).length) delete book.metadata
    ops.push({ file, before: capture(file), after: { raw: jsonText(book), mode: 0o600 } })
    await writeText(journalPath(ctx), jsonText(ops))
    try {
      for (const op of ops) {
        if (!equal(capture(op.file), op.before)) throw Error('文件已被其他程序修改：' + op.file)
        await writer(op.file, op.after, replace)
      }
      await writeText(journalPath(ctx), null)
    } catch (err) {
      await recover(ctx)
      throw err
    }
    return { applied: true, conflicts: [] }
  })
}
export const setting = (keys, value) => ({
  keys: Array.isArray(keys) ? keys : [keys],
  set: value === undefined ? {} : { value },
})
