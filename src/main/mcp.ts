import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { HIGHLIGHT_COLORS, type Annotation, type DocumentRecord, type ReadingContext } from '@shared/model'
import type { Library } from './library'

/** What the MCP server needs from the reader window. */
export interface ReaderBridge {
  /** The panes on screen, the focused pane first. */
  context(): ReadingContext[]
  /** The text on screen in each reported pane, in the same order. */
  visibleText(): Promise<string[]>
  reveal(docId: string, annotationId: string): Promise<void>
}

const VISIBLE_TEXT_LIMIT = 12_000

const percent = (fraction: number | undefined) => Math.round((fraction ?? 0) * 100)

function describeDocument(library: Library, doc: DocumentRecord) {
  const annotations = library.annotations(doc.id)
  const highlights = annotations.filter((a) => a.kind === 'highlight')
  return {
    id: doc.id,
    title: doc.title,
    author: doc.author || undefined,
    format: doc.format,
    progressPercent: percent(doc.location?.fraction),
    currentSection: doc.location?.section,
    currentPage: doc.location?.page,
    highlights: highlights.length,
    notes: highlights.filter((a) => a.note.trim()).length,
    bookmarks: annotations.length - highlights.length,
    lastOpened: doc.openedAt,
  }
}

function describeAnnotation(annotation: Annotation, doc: DocumentRecord | undefined, includeContext: boolean) {
  const position = {
    section: annotation.locator.section,
    page: annotation.locator.page,
    progressPercent: percent(annotation.locator.fraction),
  }
  const base = {
    id: annotation.id,
    documentId: annotation.docId,
    documentTitle: doc?.title,
    kind: annotation.kind,
    ...position,
    createdAt: annotation.createdAt,
    updatedAt: annotation.updatedAt,
  }
  if (annotation.kind === 'bookmark') return base
  return {
    ...base,
    color: annotation.color,
    text: annotation.quote.text,
    note: annotation.note || undefined,
    ...(annotation.unplaced ? { unplaced: true } : {}),
    ...(includeContext ? { contextBefore: annotation.quote.before, contextAfter: annotation.quote.after } : {}),
  }
}

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 1) }] })
const failure = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true })

function matches(annotation: Annotation, query: string) {
  const needle = query.toLocaleLowerCase()
  const haystack =
    annotation.kind === 'highlight'
      ? [annotation.quote.text, annotation.note, annotation.locator.section]
      : [annotation.locator.section]
  return haystack.some((text) => text?.toLocaleLowerCase().includes(needle))
}

export function createMcpServer(library: Library, reader: ReaderBridge): McpServer {
  const server = new McpServer(
    { name: 'lumen-reader', version: '1.0.0' },
    {
      instructions:
        'Lumen is the user\'s PDF/EPUB reader. Use it to see what the user is reading and the highlights, notes and bookmarks they made. ' +
        'A highlight is a passage the user marked; its "note" is what the user wrote about it. Quote the user\'s own words when discussing notes.',
    },
  )

  server.registerTool(
    'list_documents',
    {
      title: 'List books',
      description: 'Books in the user\'s library, most recently opened first, with reading progress and annotation counts.',
      annotations: { readOnlyHint: true },
    },
    async () => json(library.documents().map((doc) => describeDocument(library, doc))),
  )

  server.registerTool(
    'get_annotations',
    {
      title: 'Get highlights and notes',
      description:
        'The user\'s highlights (with their notes) and bookmarks. Filter by book, keyword (matches highlighted text, note or chapter), ' +
        'color, or notes only. Within one book results are in reading order; across books the most recently edited come first. ' +
        'A highlight with "unplaced": true was not found in the current version of the book file; its page and progress are where it was in an earlier version.',
      inputSchema: {
        documentId: z.string().optional().describe('Restrict to one book (id from list_documents).'),
        query: z.string().optional().describe('Case-insensitive keyword.'),
        color: z.enum(HIGHLIGHT_COLORS).optional(),
        notesOnly: z.boolean().optional().describe('Only highlights the user wrote a note on.'),
        includeContext: z.boolean().optional().describe('Include ~200 characters of surrounding text. Default true.'),
        limit: z.number().int().min(1).max(500).optional().describe('Default 50.'),
        offset: z.number().int().min(0).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ documentId, query, color, notesOnly, includeContext = true, limit = 50, offset = 0 }) => {
      if (documentId && !library.get(documentId)) return failure(`No book with id ${documentId}. Call list_documents first.`)
      const docs = documentId ? [library.require(documentId)] : library.documents()
      let found = docs.flatMap((doc) => library.annotations(doc.id))
      if (query) found = found.filter((a) => matches(a, query))
      if (color) found = found.filter((a) => a.kind === 'highlight' && a.color === color)
      if (notesOnly) found = found.filter((a) => a.kind === 'highlight' && a.note.trim())
      if (!documentId) found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      const page = found.slice(offset, offset + limit)
      return json({
        total: found.length,
        offset,
        annotations: page.map((a) => describeAnnotation(a, library.get(a.docId), includeContext)),
      })
    },
  )

  server.registerTool(
    'get_reading_context',
    {
      title: 'What the user is reading now',
      description:
        'The book and position the user is currently reading, their current text selection, the text visible on screen, ' +
        'and their annotations in the current chapter. When the reader is split into two side-by-side panes, the top level ' +
        'describes the pane the user is working in and `otherPane` describes the one beside it (the same book at another ' +
        'place, or a second book they are comparing).',
      annotations: { readOnlyHint: true },
    },
    async () => {
      const contexts = reader.context()
      if (!contexts.some((context) => library.get(context.docId))) return json({ reading: false, message: 'No book is open in the reader.' })
      const visible = await reader.visibleText().catch(() => [])
      const panes = contexts
        .map((context, index) => ({ context, doc: library.get(context.docId), visibleText: visible[index] ?? '' }))
        .filter((pane): pane is { context: ReadingContext; doc: DocumentRecord; visibleText: string } => pane.doc !== undefined)
      const describePane = ({ context, doc, visibleText }: (typeof panes)[number]) => ({
        document: describeDocument(library, doc),
        position: {
          section: context.locator.section,
          page: context.locator.page,
          progressPercent: percent(context.locator.fraction),
        },
        selection: context.selection || undefined,
        visibleText: visibleText.slice(0, VISIBLE_TEXT_LIMIT),
      })
      const [focused, other] = panes
      const section = focused.context.locator.section
      const nearby = library
        .annotations(focused.doc.id)
        .filter((a) => section && a.locator.section === section)
        .map((a) => describeAnnotation(a, focused.doc, false))
      return json({
        reading: true,
        ...describePane(focused),
        annotationsInThisChapter: nearby,
        ...(other ? { otherPane: describePane(other) } : {}),
      })
    },
  )

  server.registerTool(
    'show_in_reader',
    {
      title: 'Show an annotation in the reader',
      description:
        'Opens the book in the user\'s reader and scrolls to the given highlight or bookmark. For an unplaced highlight it opens ' +
        'near its earlier place with the highlight\'s card ready for the user to place it on the text.',
      inputSchema: { annotationId: z.string().describe('Annotation id from get_annotations.') },
    },
    async ({ annotationId }) => {
      const annotation = library.findAnnotation(annotationId)
      if (!annotation) return failure(`No annotation with id ${annotationId}.`)
      await reader.reveal(annotation.docId, annotation.id)
      return json({ shown: true, documentTitle: library.get(annotation.docId)?.title })
    },
  )

  return server
}

/** Browsers always send Origin; MCP clients do not. Rejecting it blocks web pages from reading notes. */
function isTrusted(req: IncomingMessage, port: number) {
  if (req.headers.origin) return false
  const host = req.headers.host ?? ''
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

export interface McpHttpServer {
  url: string
  close(): Promise<void>
}

export function startMcpHttpServer(library: Library, reader: ReaderBridge, port: number): Promise<McpHttpServer> {
  const http: Server = createServer(async (req, res) => {
    const { port: actualPort } = http.address() as AddressInfo
    if (!isTrusted(req, actualPort)) {
      res.writeHead(403).end('Forbidden')
      return
    }
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/mcp') {
      res.writeHead(404).end('Not found')
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end('Method not allowed')
      return
    }
    const server = createMcpServer(library, reader)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res)
    } catch (error) {
      if (!res.headersSent) res.writeHead(500).end(String(error))
    }
  })
  return new Promise((resolve, reject) => {
    http.once('error', reject)
    http.listen(port, '127.0.0.1', () => {
      const { port: actualPort } = http.address() as AddressInfo
      resolve({
        url: `http://127.0.0.1:${actualPort}/mcp`,
        close: () => new Promise((done) => http.close(() => done())),
      })
    })
  })
}
