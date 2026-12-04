// Build an isolated copy of the audited site's web application with the local archive as its package source.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const root = process.cwd(),
  gateway = path.resolve(
    process.argv[2] || process.env.PREVIEW_GATEWAY_DIR || '../bananacode-gateway',
  )
const rev = execFileSync('git', ['-C', gateway, 'rev-parse', 'HEAD^{commit}'], {
  encoding: 'utf8',
}).trim()
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const name = pkg.name + '-' + pkg.version + '.tgz'
const bytes = fs.readFileSync(path.join('artifacts', name))
const digest = createHash('sha256').update(bytes).digest('hex')
const work = path.resolve(process.env.PREVIEW_BUILD_DIR || '.work/site-build'),
  site = path.join(work, 'web')
fs.mkdirSync(work, { recursive: true })
const archive = execFileSync(
  'git',
  [
    '-C',
    gateway,
    'archive',
    rev,
    'web',
    'docs/gpt-image-2.md',
    'docs/gpt-image-2.en.md',
    'docs/images',
  ],
  { maxBuffer: 128 * 1024 * 1024 },
)
execFileSync('tar', ['-x', '-C', work], { input: archive })
if (!fs.existsSync(path.join(site, 'node_modules')))
  fs.symlinkSync(path.join(gateway, 'web/node_modules'), path.join(site, 'node_modules'), 'dir')
const lib = path.join(site, 'src/features/keys/lib/cli-setup.ts')
const src = fs.readFileSync(lib, 'utf8')
const start = src.indexOf('  const packageSpec = getCliSetupPackage()'),
  end = src.indexOf('\n}', start)
if (start < 0 || end < 0) throw Error('网关网页的命令生成器已变更')
const packagePath = '/__bunana/' + digest.slice(0, 16) + '/' + name
const replace = [
  '  const origin = window.location.origin',
  "  if (!/^http:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(origin)) return ''",
  "  if (!/^[\\p{L}\\p{N}_•-]+$/u.test(code)) return ''",
  "  const archive = document.querySelector('meta[name=bu-preview-package]')?.getAttribute('content')",
  "  if (!archive || !/^\\/__bunana\\/[a-f0-9]{16}\\/bunana-[0-9.]+\\.tgz$/.test(archive)) return ''",
  '  return \x60npx --yes --package=\x24{origin}\x24{archive} -- bunana --local-preview=\x24{origin} --code=\x24{masked ? maskCliSetupCode(code) : code}\x60',
].join('\n')
fs.writeFileSync(lib, src.slice(0, start) + replace + src.slice(end))
execFileSync('bun', ['run', 'build'], {
  cwd: site,
  env: { ...process.env, VITE_CLI_SETUP_VERSION: pkg.version },
  stdio: 'inherit',
})
fs.writeFileSync(
  path.join(work, 'archive.json'),
  JSON.stringify({ packagePath, digest, version: pkg.version, gateway: rev }),
)
console.log('Local preview built', packagePath)
