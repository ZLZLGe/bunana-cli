import { build } from 'esbuild'
import fs from 'node:fs'
fs.mkdirSync('dist/bin', { recursive: true })
await build({
  entryPoints: ['src/cli.js'],
  outfile: 'dist/bin/bunana.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  mainFields: ['module', 'main'],
  legalComments: 'eof',
})
fs.chmodSync('dist/bin/bunana.mjs', 0o755)
fs.cpSync('ui', 'dist/ui', { recursive: true })
const notices = ['jsonc-parser', 'smol-toml', '@decimalturn/toml-patch'].map((name) => {
  const dir = 'node_modules/' + name
  const file = fs.readdirSync(dir).find((f) => /^licen[cs]e(?:\.|$)/i.test(f))
  return name + '\n' + fs.readFileSync(dir + '/' + file, 'utf8')
})
notices.push('CC Switch v4.0.47\n' + fs.readFileSync('licenses/cc-switch.txt', 'utf8'))
fs.writeFileSync('dist/THIRD-PARTY-LICENSES.txt', notices.join('\n\n'))
