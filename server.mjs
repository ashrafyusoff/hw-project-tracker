import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Lightweight zero-dependency .env loader (does not overwrite existing process.env vars)
function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return
  try {
    const raw = fs.readFileSync(envPath, 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eqIdx = trimmed.indexOf('=')
      if (eqIdx <= 0) continue
      const key = trimmed.slice(0, eqIdx).trim()
      let val = trimmed.slice(eqIdx + 1).trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1)
      }
      if (key && !(key in process.env)) {
        process.env[key] = val
      }
    }
  } catch {
    // Ignore unreadable .env
  }
}

loadEnvFile(path.join(__dirname, '.env'))

function getServerAnthropicKey() {
  return (process.env.ANTHROPIC_API_KEY || '').trim()
}

function getServerAnthropicModel() {
  return (process.env.ANTHROPIC_MODEL || '').trim() || null
}

const PORT = Number(process.env.PORT || 3001)
const HOST = '0.0.0.0'
const DIST_DIR = path.join(__dirname, 'dist')
const DATA_DIR = path.join(__dirname, 'data')
const DB_FILE = path.join(DATA_DIR, 'db.json')

const EMPTY_TABLES = {
  projects: [],
  workstreams: [],
  suppliers: [],
  projectSuppliers: [],
  tasks: [],
  milestones: [],
  quotations: [],
  petRecords: [],
  prRecords: [],
  poRecords: [],
  meetings: [],
  meetingActions: [],
  risks: [],
  issues: [],
  activityLogs: [],
}

function createEmptyDb() {
  return {
    app: 'npi-project-manager',
    version: 1,
    exportedAt: new Date().toISOString(),
    data: { ...EMPTY_TABLES },
  }
}

function ensureDbFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(createEmptyDb(), null, 2), 'utf8')
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function readRequestBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('Payload too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

ensureDbFile()

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const pathname = decodeURIComponent(reqUrl.pathname)

  // Health check
  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      hostname: os.hostname(),
      port: PORT,
      dbPath: DB_FILE,
    })
  }

  // Server AI configuration status (never exposes the actual secret key)
  if (req.method === 'GET' && pathname === '/api/ai/status') {
    return sendJson(res, 200, {
      hasServerKey: Boolean(getServerAnthropicKey()),
      defaultModel: getServerAnthropicModel(),
    })
  }

  // Read database JSON
  if (req.method === 'GET' && pathname === '/api/db') {
    try {
      ensureDbFile()
      const raw = fs.readFileSync(DB_FILE, 'utf8')
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      return res.end(raw)
    } catch (err) {
      return sendJson(res, 500, { error: String(err) })
    }
  }

  // Save database JSON atomically
  if (req.method === 'PUT' && pathname === '/api/db') {
    try {
      const raw = await readRequestBody(req)
      const parsed = JSON.parse(raw)
      if (!parsed || parsed.app !== 'npi-project-manager' || !parsed.data) {
        return sendJson(res, 400, { error: 'Invalid database payload' })
      }
      ensureDbFile()
      const tmpFile = `${DB_FILE}.tmp`
      fs.writeFileSync(tmpFile, JSON.stringify(parsed, null, 2), 'utf8')
      fs.renameSync(tmpFile, DB_FILE)
      return sendJson(res, 200, { ok: true, savedAt: new Date().toISOString() })
    } catch (err) {
      return sendJson(res, 500, { error: String(err) })
    }
  }

  // AI Proxy endpoint (avoids browser CORS issues for Anthropic Claude API)
  if (req.method === 'POST' && pathname === '/api/ai/chat') {
    try {
      const raw = await readRequestBody(req, 5 * 1024 * 1024)
      const parsed = JSON.parse(raw)
      const targetUrl = typeof parsed?.url === 'string' ? parsed.url.trim() : ''
      if (!targetUrl || !targetUrl.startsWith('https://')) {
        return sendJson(res, 400, { error: 'Invalid AI target URL. Only https:// endpoints are allowed.' })
      }
      const allowedHeaders = { 'Content-Type': 'application/json' }
      if (parsed?.headers && typeof parsed.headers === 'object') {
        for (const [k, v] of Object.entries(parsed.headers)) {
          const lower = k.toLowerCase()
          if (typeof v === 'string' && v.trim() && ['x-api-key', 'anthropic-version', 'authorization'].includes(lower)) {
            allowedHeaders[k] = v.trim()
          }
        }
      }
      // Inject server-side ANTHROPIC_API_KEY from .env when targeting Anthropic and client didn't send a key
      const hasClientKey = Object.keys(allowedHeaders).some((k) => k.toLowerCase() === 'x-api-key')
      if (targetUrl.startsWith('https://api.anthropic.com/') && !hasClientKey) {
        const serverKey = getServerAnthropicKey()
        if (!serverKey) {
          return sendJson(res, 400, {
            error: 'No Claude API key provided. Add ANTHROPIC_API_KEY in .env or enter your key in Settings.',
          })
        }
        allowedHeaders['x-api-key'] = serverKey
      }
      const upstream = await fetch(targetUrl, {
        method: 'POST',
        headers: allowedHeaders,
        body: JSON.stringify(parsed?.body ?? {}),
      })
      const text = await upstream.text()
      res.writeHead(upstream.status, {
        'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      return res.end(text)
    } catch (err) {
      return sendJson(res, 502, { error: `AI proxy error: ${err instanceof Error ? err.message : String(err)}` })
    }
  }

  // Serve static files from dist/
  if (req.method === 'GET' || req.method === 'HEAD') {
    const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '')
    let filePath = path.join(DIST_DIR, safePath === '/' || safePath === '\\' ? 'index.html' : safePath)

    if (!filePath.startsWith(DIST_DIR)) {
      res.writeHead(403)
      return res.end('Forbidden')
    }

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback to dist/index.html
      filePath = path.join(DIST_DIR, 'index.html')
    }

    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      return res.end('Production build not found. Run "npm run build" first.')
    }

    const ext = path.extname(filePath).toLowerCase()
    const mime = MIME_TYPES[ext] || 'application/octet-stream'
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    })
    if (req.method === 'HEAD') return res.end()
    return fs.createReadStream(filePath).pipe(res)
  }

  res.writeHead(405)
  res.end('Method Not Allowed')
})

server.listen(PORT, HOST, () => {
  const pcName = os.hostname()
  console.log(`HW Tracker server running:`)
  console.log(`  Local:   http://localhost:${PORT}`)
  console.log(`  Network: http://${pcName}:${PORT}`)
  console.log(`  DB File: ${DB_FILE}`)
})
