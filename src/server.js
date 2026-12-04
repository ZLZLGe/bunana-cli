import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { redactError } from './storage.js'
const secret = () => randomBytes(32).toString('hex')
const same = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.length === 64 &&
  b.length === 64 &&
  Buffer.byteLength(a) === 64 &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b))
const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
}
export async function serve(actions, { pingGraceMs = 240000, idleTimeoutMs = 900000 } = {}) {
  let nonce,
    expires,
    origin,
    cookieName,
    lastPing = Date.now(),
    lastUse = Date.now()
  const sid = secret(),
    csrf = secret()
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    )
    const reject = (code) => {
      res.writeHead(code)
      res.end()
    }
    if (
      req.headers.host !== new URL(origin).host ||
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers['sec-fetch-site'] === 'cross-site'
    )
      return reject(403)
    let url
    try {
      url = new URL(req.url, origin)
    } catch {
      return reject(400)
    }
    if (url.origin !== origin) return reject(403)
    const fetchSite = req.headers['sec-fetch-site']
    if (url.pathname.startsWith('/api/') && fetchSite && fetchSite !== 'same-origin')
      return reject(403)
    const cookie = (req.headers.cookie || '')
      .split(';')
      .map((v) => v.trim())
      .find((v) => v.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1)
    const authenticated = same(cookie, sid)
    if (req.method === 'GET' && url.pathname === '/' && url.searchParams.has('token')) {
      const validLink = Date.now() < expires && same(url.searchParams.get('token'), nonce)
      if (!authenticated && !validLink) return reject(403)
      if (validLink) nonce = null
      if (!authenticated)
        res.setHeader('Set-Cookie', cookieName + '=' + sid + '; HttpOnly; SameSite=Strict; Path=/')
      lastPing = Date.now()
      res.writeHead(302, { Location: '/' })
      return res.end()
    }
    if (!authenticated) return reject(401)
    try {
      if (req.method === 'GET' && Object.hasOwn(assets, url.pathname)) {
        const [file, type] = assets[url.pathname]
        res.setHeader('Content-Type', type)
        return res.end(readFileSync(new URL('../ui/' + file, import.meta.url)))
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      if (req.method === 'GET' && url.pathname === '/api/state') {
        lastUse = lastPing = Date.now()
        return res.end(JSON.stringify({ ...(await actions.overview()), csrf }))
      }
      if (
        req.method !== 'POST' ||
        req.headers.origin !== origin ||
        !same(req.headers['x-bunana-csrf'], csrf)
      )
        return reject(403)
      if (!req.headers['content-type']?.startsWith('application/json')) return reject(415)
      let size = 0
      const chunks = []
      for await (const chunk of req) {
        size += chunk.length
        if (size > 32768) return reject(413)
        chunks.push(chunk)
      }
      let input
      try {
        input = JSON.parse(Buffer.concat(chunks).toString() || '{}')
      } catch {
        return reject(400)
      }
      const verb = url.pathname.slice(5)
      if (!url.pathname.startsWith('/api/')) return reject(404)
      lastPing = Date.now()
      if (verb === 'ping') return res.end('{}')
      lastUse = Date.now()
      if (verb === 'close') {
        res.end('{}')
        setImmediate(close)
        return
      }
      if (
        !['apply', 'restore', 'switch', 'test', 'diagnose'].includes(verb) ||
        !Object.hasOwn(actions, verb)
      )
        return reject(404)
      const reply = await actions[verb](input)
      res.end(JSON.stringify(reply || {}))
    } catch (e) {
      res.statusCode = 400
      res.end(JSON.stringify({ message: redactError(e) }))
    }
  })
  server.requestTimeout = 30000
  server.headersTimeout = 10000
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = 'http://127.0.0.1:' + server.address().port
  cookieName = 'bunana_' + server.address().port
  const timer = setInterval(() => {
    if (Date.now() - lastPing > pingGraceMs || Date.now() - lastUse > idleTimeoutMs) close()
  }, 5000)
  function close() {
    clearInterval(timer)
    server.close()
    server.closeIdleConnections?.()
  }
  return {
    origin,
    close,
    server,
    launch() {
      nonce = secret()
      expires = Date.now() + 60000
      lastPing = Date.now()
      return origin + '/?token=' + nonce
    },
  }
}
