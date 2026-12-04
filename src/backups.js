import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { document, edit, field, prune } from './formats.js'
import {
  checkPath,
  findPathKey,
  jsonText,
  locked,
  pathKey,
  readJSON,
  readText,
  writeText,
} from './storage.js'

const ledgerPath = (ctx, tool) => checkPath(ctx, path.join(ctx.state, 'backups', tool + '.json'))
export function ledger(ctx, tool, { resolveActive = false, legacyDir } = {}) {
  const book = readJSON(ledgerPath(ctx, tool), { baseline: {}, history: [], active: {} })
  if (!resolveActive) return book
  // A pre-release ledger may have recorded a relative override. Only migrate it when the
  // current directory contains the exact file that was last written. An empty directory
  // must never be treated as evidence that a credential was already removed.
  const groups = [book.active, book.baseline, ...book.history.map((h) => h.files)]
  // Inactive relative history carries no current path evidence; ordinary status and restore
  // never need it. Resolve that history only when its owner explicitly selects the snapshot.
  const relative = Object.keys(book.active).filter((p) => !path.isAbsolute(p))
  for (const old of relative) {
    const explicit = typeof legacyDir === 'string' && path.isAbsolute(legacyDir)
    const target = checkPath(ctx, path.resolve(explicit ? legacyDir : process.cwd(), old))
    const rendered = book.active[old]?.rendered
    if (!explicit && (typeof rendered !== 'string' || readText(target) !== rendered))
      throw Error(
        '旧备份使用相对路径，请回到最初接入的项目目录，或用 --snapshot-dir 指定原项目目录：' + old,
      )
    for (const group of groups)
      if (Object.hasOwn(group, old)) {
        if (findPathKey(group, target)) throw Error('备份中存在冲突路径，请核对：' + old)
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
  const isPrivate =
    Boolean(state.private) ||
    (process.platform !== 'win32' &&
      typeof state.mode === 'number' &&
      (state.mode & 0o077) === 0)
  await writeText(file, state.raw, { private: isPrivate })
  if (state.raw !== null && typeof state.mode === 'number' && process.platform !== 'win32')
    fs.chmodSync(file, state.mode)
}
export function pendingTool(ctx) {
  return readJSON(checkPath(ctx, journalPath(ctx)))?.tool
}
async function recover(ctx, decisions = {}) {
  const journal = readJSON(journalPath(ctx))
  if (!journal) return { applied: false, conflicts: [] }
  // The cursor is persisted before each write. Never roll back a later file which
  // another program changed before we reached it. Older journals stored the operations alone.
  const attempted = Array.isArray(journal) ? journal : journal.ops.slice(0, journal.started)
  const conflicts = [],
    rollback = []
  for (const op of attempted.reverse()) {
    checkPath(ctx, op.file)
    const current = capture(op.file)
    if (equal(current, op.before)) continue
    let target = op.before
    if (current.raw !== op.after.raw && current.raw !== op.before.raw) {
      if (!op.format || !op.fields || current.raw === null) {
        const choice = conflictChoice(conflicts, decisions, op.file, ['整份文件'])
        if (choice !== 'replace') continue
      } else {
        const before = document(op.format, op.before.raw)
        const after = document(op.format, op.after.raw)
        const live = document(op.format, current.raw)
        let raw = current.raw
        for (const keys of op.fields) {
          const old = field(before, keys),
            written = field(after, keys),
            observed = field(live, keys)
          if (equal(old, written) || equal(observed, old)) continue
          if (
            !equal(observed, written) &&
            conflictChoice(conflicts, decisions, op.file, keys) !== 'replace'
          )
            continue
          raw = edit(op.format, raw, keys, old)
          raw = prune(op.format, raw, before, keys)
        }
        target = { raw, mode: op.before.mode ?? current.mode }
      }
    }
    if (target.raw !== null && current.mode !== null && current.mode !== op.after.mode)
      target = { ...target, mode: current.mode }
    if (!equal(current, target)) rollback.push({ file: op.file, current, target })
  }
  if (conflicts.length) return { applied: false, conflicts }
  for (const op of rollback) {
    if (!equal(capture(op.file), op.current))
      throw Error('文件再次被修改，已保留恢复记录：' + op.file)
    await replace(op.file, op.target)
  }
  await writeText(journalPath(ctx), null)
  return { applied: attempted.length > 0, conflicts: [] }
}
function conflictChoice(conflicts, decisions, file, keys) {
  const id = JSON.stringify([file, ...keys])
  const choice = decisions?.[id] || decisions?.all
  if (!['keep', 'replace'].includes(choice) && !conflicts.some((item) => item.id === id))
    conflicts.push({ id, file, field: keys.join('.') })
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
  {
    mode = 'apply',
    decisions = {},
    snapshot,
    snapshotDir,
    metadata,
    retainedOnRestore,
    writer = replace,
  } = {},
) {
  return locked(ctx, 'configuration', async () => {
    const recovery = await recover(ctx, decisions)
    if (recovery.conflicts.length) return recovery
    const file = ledgerPath(ctx, tool)
    const book = ledger(ctx, tool, { resolveActive: true, legacyDir: snapshotDir })
    const ops = [],
      conflicts = [],
      snapshots = {}
    const retained =
      mode === 'restore' &&
      retainedOnRestore?.(ctx, book, (target, keys) =>
        conflictChoice(conflicts, decisions, target, keys),
      )
    if (mode === 'snapshot') {
      const saved =
        snapshot === 'baseline' ? book.baseline : book.history.find((h) => h.id === snapshot)?.files
      if (!saved || !Object.keys(saved).length) throw Error('快照不存在')
      const restored = new Set()
      for (const [recorded, after] of Object.entries(saved)) {
        if (!path.isAbsolute(recorded) && !path.isAbsolute(snapshotDir || ''))
          throw Error('该旧快照使用相对路径，请用 --snapshot-dir=原项目的绝对路径 指定恢复位置')
        const target = path.isAbsolute(recorded) ? recorded : path.resolve(snapshotDir, recorded)
        checkPath(ctx, target)
        // A legacy baseline may also contain a newer absolute baseline for the same location.
        // The earliest file captured is the original baseline promised to the user.
        const key = pathKey(target)
        if (restored.has(key)) continue
        restored.add(key)
        snapshots[target] = capture(target)
        ops.push({ file: target, before: snapshots[target], after })
        const activeKey = findPathKey(book.active, target)
        if (activeKey) delete book.active[activeKey]
      }
    } else {
      const targets =
        mode === 'restore'
          ? Object.entries(book.active).map(([path, a]) => ({ path, format: a.format, fields: [] }))
          : specs
      for (const spec of targets) {
        const resolved = checkPath(ctx, path.resolve(spec.path))
        const existingKey = findPathKey(book.active, resolved)
        const target = mode === 'restore' && existingKey ? existingKey : resolved
        const before = capture(target)
        const active = (existingKey && book.active[existingKey]) || {
          format: spec.format,
          original: before,
          owned: {},
        }
        const doc = document(spec.format, before.raw)
        const original = document(spec.format, active.original.raw)
        let raw = before.raw
        let retainedField = false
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
          if (retained && retained.has(JSON.stringify([target, ...keys]))) {
            delete active.owned[id]
            retainedField = true
            continue
          }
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
          if (!retainedField && before.raw === active.rendered && active.pristine)
            raw = active.original.raw
          delete book.active[target]
        } else {
          active.pristine =
            active.pristine === undefined || (active.pristine && before.raw === active.rendered)
          active.rendered = raw
          if (existingKey && existingKey !== target) delete book.active[existingKey]
          book.active[target] = active
          if (!findPathKey(book.baseline, target)) book.baseline[target] = before
        }
        snapshots[target] = before
        const isPrivate = mode === 'apply' && Boolean(spec.private)
        const newMode =
          mode === 'restore' && raw === active.original.raw
            ? active.original.mode
            : retainedField && raw === before.raw
              ? before.mode
              : isPrivate
                ? 0o600
                : before.mode
        if (
          raw !== before.raw ||
          (raw !== null && process.platform !== 'win32' && newMode !== before.mode)
        )
          ops.push({
            file: target,
            before,
            after: { raw, mode: newMode, ...(isPrivate && { private: true }) },
            format: spec.format,
            fields: changes.map((c) => c.keys),
          })
      }
    }
    if (conflicts.length) return { applied: false, conflicts }
    if (!Object.keys(snapshots).length) return recovery
    remember(book, snapshots)
    if (metadata) book.metadata = metadata
    if (!Object.keys(book.active).length) delete book.metadata
    ops.push({
      file,
      before: capture(file),
      after: { raw: jsonText(book), mode: 0o600, private: true },
    })
    const journal = { tool, ops, started: 0 }
    try {
      for (const op of ops) {
        if (!equal(capture(op.file), op.before)) throw Error('文件已被其他程序修改：' + op.file)
        journal.started++
        await writeText(journalPath(ctx), jsonText(journal), { private: true })
        await writer(op.file, op.after, replace)
      }
      await writeText(journalPath(ctx), null)
    } catch (err) {
      const recovered = await recover(ctx)
      if (recovered.conflicts.length) return recovered
      throw err
    }
    return { applied: true, conflicts: [] }
  })
}
export const setting = (keys, value) => ({
  keys: Array.isArray(keys) ? keys : [keys],
  set: value === undefined ? {} : { value },
})
