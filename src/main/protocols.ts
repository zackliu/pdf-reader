import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import type { Library } from './library'

/** Must run before the app is ready. */
export function registerSchemes() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'book', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  ])
}

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.epub': 'application/epub+zip',
}

/** Serves a file, honouring a single `Range: bytes=a-b` request so pdf.js can load lazily. */
async function serveFile(path: string, request: Request): Promise<Response> {
  let size: number
  try {
    size = (await stat(path)).size
  } catch {
    return new Response('Not found', { status: 404 })
  }
  const headers: Record<string, string> = {
    'Content-Type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    // A book file can be replaced by a new version under the same URL.
    'Cache-Control': 'no-store',
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') ?? '')
  if (!range) {
    headers['Content-Length'] = String(size)
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers })
  }
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
  }
  headers['Content-Length'] = String(end - start + 1)
  headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, { status: 206, headers })
}

/** `book://doc/<id>/<name>` → the book file, `book://cover/<id>` → its cover image. */
export function handleBookProtocol(library: Library) {
  protocol.handle('book', (request) => {
    const url = new URL(request.url)
    const docId = url.pathname.split('/')[1] ?? ''
    const doc = library.get(docId)
    if (!doc) return new Response('Not found', { status: 404 })
    if (url.host === 'cover') return serveFile(library.coverPath(doc), request)
    if (url.host !== 'doc') return new Response('Not found', { status: 404 })
    return serveFile(doc.filePath, request)
  })
}

/** Serves the built renderer from `app://reader/`, giving it a secure origin that can fetch its own assets. */
export function handleAppProtocol(rendererDir: string) {
  protocol.handle('app', (request) => {
    const url = new URL(request.url)
    const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)
    const path = normalize(join(rendererDir, relative))
    if (!path.startsWith(rendererDir + sep)) return new Response('Forbidden', { status: 403 })
    return serveFile(path, request)
  })
}
