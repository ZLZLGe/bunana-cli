import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
const port = Number(process.env.PREVIEW_PORT || 41325),
  backendPort = Number(process.env.PREVIEW_GATEWAY_PORT || 41326)
const origin = 'http://127.0.0.1:' + port
const buildDirectory = path.resolve(process.env.PREVIEW_BUILD_DIR || '.work/site-build')
const manifest = JSON.parse(fs.readFileSync(path.join(buildDirectory, 'archive.json'), 'utf8'))
const name = path.basename(manifest.packagePath),
  archiveFile = path.join('artifacts', name)
const recent = new Map()
let stamp, active
function currentArchive() {
  const stat = fs.statSync(archiveFile)
  if (stamp !== stat.mtimeMs) {
    const bytes = fs.readFileSync(archiveFile)
    const digest = createHash('sha256').update(bytes).digest('hex')
    active = '/__bunana/' + digest.slice(0, 16) + '/' + name
    recent.set(active, bytes)
    if (recent.size > 4) recent.delete(recent.keys().next().value)
    stamp = stat.mtimeMs
  }
  return active
}
const site = path.join(buildDirectory, 'web/dist')
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}
http
  .createServer((req, res) => {
    if (
      req.headers.host !== '127.0.0.1:' + port ||
      (req.headers.origin && req.headers.origin !== origin)
    ) {
      res.writeHead(403)
      return res.end()
    }
    const target = new URL(req.url, origin)
    if (target.origin !== origin) {
      res.writeHead(400)
      return res.end()
    }
    if (/^\/(?:api|v1|v1beta|mj|pg)(?:\/|$)/.test(target.pathname)) {
      const proxy = http.request(
        {
          hostname: '127.0.0.1',
          port: backendPort,
          path: target.pathname + target.search,
          method: req.method,
          headers: { ...req.headers, host: '127.0.0.1:' + backendPort },
        },
        (r) => {
          res.writeHead(r.statusCode, r.headers)
          r.pipe(res)
        },
      )
      proxy.on('error', () => {
        res.writeHead(502)
        res.end()
      })
      req.pipe(proxy)
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405)
      return res.end()
    }
    const active = currentArchive()
    if (recent.has(target.pathname)) {
      const archive = recent.get(target.pathname)
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': archive.length,
      })
      return res.end(archive)
    }
    const file = path.resolve(site, '.' + target.pathname)
    let asset =
      file.startsWith(site + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()
        ? file
        : null
    if (!asset && !path.extname(file) && !target.pathname.startsWith('/__bunana'))
      asset = path.join(site, 'index.html')
    if (!asset) {
      res.writeHead(404)
      return res.end()
    }
    res.writeHead(200, {
      'Content-Type': mime[path.extname(asset)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    })
    if (asset === path.join(site, 'index.html')) {
      const html = fs
        .readFileSync(asset, 'utf8')
        .replace('</head>', '<meta name="bu-preview-package" content="' + active + '"></head>')
      res.end(html)
    } else fs.createReadStream(asset).pipe(res)
  })
  .listen(port, '127.0.0.1', () => console.log(origin + '/keys'))
