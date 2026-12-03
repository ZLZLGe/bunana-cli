import fs from 'node:fs'
import path from 'node:path'
import { setting } from '../backups.js'
import { document } from '../formats.js'
import { checkPath, readText } from '../storage.js'

// The direct gateway profile layout follows CC Switch v4.0.47 (MIT, see licenses/cc-switch.txt).
// This ID belongs to BuNaNa. Other profiles, including CC Switch's, stay in the library.
export const desktopProfileId = 'a907be89-dbc3-4fc2-abe0-b341081370aa'

function windowsProfileDir(root, name, paths) {
  const exact = paths.join(root, name)
  if (fs.existsSync(exact) || !fs.existsSync(root)) return exact
  const candidates = fs
    .readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name.startsWith('Claude') &&
        entry.name.includes('-3p') === (name === 'Claude-3p') &&
        fs.existsSync(paths.join(root, entry.name, 'claude_desktop_config.json')),
    )
  return candidates.length === 1 ? paths.join(root, candidates[0].name) : exact
}

export const claudeDesktop = {
  name: 'Claude 桌面版',
  protocols: ['anthropic'],
  acceptsModel: (name) =>
    /^(?:anthropic\/)?claude-(?:sonnet|opus|haiku)-[a-z0-9][a-z0-9._-]*$/i.test(name),
  restartHint: '接入或恢复后，请完全退出并重新打开 Claude 桌面版。',
  retainedOnRestore(ctx, book, choose) {
    const retained = new Set()
    const index = Object.keys(book.active).find(
      (file) => book.active[file].format === 'desktop-profile-index',
    )
    if (!index) return
    const meta = document('desktop-profile-index', readText(checkPath(ctx, index)))
    if (
      !meta.appliedId ||
      meta.appliedId === desktopProfileId ||
      !Object.hasOwn(meta.entries || {}, meta.appliedId)
    )
      return
    // An explicitly retained third-party profile needs both startup files to stay in 3p mode.
    // Use the ledger's original paths, including when the configuration directory has since moved.
    const thirdPartyDir = path.dirname(path.dirname(index))
    let desktopUsesThirdParty = false
    for (const [file, record] of Object.entries(book.active)) {
      const field = record.owned[JSON.stringify(['deploymentMode'])]
      if (!field || document(record.format, readText(checkPath(ctx, file))).deploymentMode !== '3p')
        continue
      if (path.dirname(file) !== thirdPartyDir) desktopUsesThirdParty = true
      if (field.before.value !== '3p') retained.add(JSON.stringify([file, 'deploymentMode']))
    }
    // A previously dormant profile may have exactly the same ID as the baseline. Switching back
    // to official mode would still override the user's later selection, so ask in that case too.
    if (desktopUsesThirdParty && retained.size && choose(index, ['appliedId']) === 'keep')
      return retained
  },
  paths(ctx, paths = path, platform = process.platform) {
    let normal, thirdParty
    if (platform === 'win32') {
      const root = paths.resolve(ctx.env.LOCALAPPDATA || paths.join(ctx.home, 'AppData', 'Local'))
      normal = windowsProfileDir(root, 'Claude', paths)
      thirdParty = windowsProfileDir(root, 'Claude-3p', paths)
    } else {
      const root =
        platform === 'darwin'
          ? paths.join(ctx.home, 'Library', 'Application Support')
          : paths.resolve(ctx.env.XDG_CONFIG_HOME || paths.join(ctx.home, '.config'))
      normal = paths.join(root, 'Claude')
      thirdParty = paths.join(root, 'Claude-3p')
    }
    const library = paths.join(thirdParty, 'configLibrary')
    return [
      paths.join(library, desktopProfileId + '.json'),
      paths.join(library, '_meta.json'),
      paths.join(thirdParty, 'claude_desktop_config.json'),
      paths.join(normal, 'claude_desktop_config.json'),
    ]
  },
  files(ctx, { key, model }) {
    const [profile, index, thirdParty, normal] = this.paths(ctx)
    return [
      {
        path: profile,
        format: 'json',
        fields: [
          setting('inferenceProvider', 'gateway'),
          setting('inferenceGatewayBaseUrl', ctx.gateway),
          setting('inferenceGatewayApiKey', key),
          setting('inferenceGatewayAuthScheme', 'bearer'),
          setting('inferenceModels', [model.id]),
        ],
      },
      {
        path: index,
        format: 'desktop-profile-index',
        fields: [
          setting(['entries', desktopProfileId], { id: desktopProfileId, name: 'BuNaNa API' }),
          setting('appliedId', desktopProfileId),
        ],
      },
      ...[thirdParty, normal].map((file) => ({
        path: file,
        format: 'json',
        fields: [setting('deploymentMode', '3p')],
      })),
    ]
  },
}
