import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Library, UnsupportedFileError } from './library'
import { startMcpHttpServer, type McpHttpServer } from './mcp'
import type { ReadingContext } from '@shared/model'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lumen-test-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function bookFile(name: string, content = 'book content') {
  const path = join(dir, name)
  await writeFile(path, content)
  return path
}

function highlight(docId: string, overrides: Record<string, unknown> = {}) {
  return {
    kind: 'highlight',
    id: 'h1',
    docId,
    locator: { anchor: 'pdf:{"p":1}', fraction: 0.4, section: 'Chapter 2' },
    anchoredTo: docId,
    quote: { text: 'multi-head attention', before: 'uses ', after: ' to' },
    color: 'yellow',
    note: 'key idea',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('Library', () => {
  it('keeps books and annotations across restarts, in reading order', async () => {
    const library = await Library.load(join(dir, 'data'))
    const doc = await library.importFile(await bookFile('Attention.pdf'))
    expect(doc).toMatchObject({ title: 'Attention', format: 'pdf' })
    await library.addAnnotation(highlight(doc.id))
    await library.addAnnotation(highlight(doc.id, { id: 'h0', locator: { anchor: 'pdf:{"p":0}', fraction: 0.1 } }))

    const reloaded = await Library.load(join(dir, 'data'))
    expect(reloaded.documents().map((d) => d.id)).toEqual([doc.id])
    expect(reloaded.annotations(doc.id).map((a) => a.id)).toEqual(['h0', 'h1'])
  })

  it('recognizes a moved book by content and keeps its annotations after removal and re-import', async () => {
    const library = await Library.load(join(dir, 'data'))
    const doc = await library.importFile(await bookFile('a.epub', 'same bytes'))
    await library.addAnnotation(highlight(doc.id))
    await library.remove(doc.id)
    const again = await library.importFile(await bookFile('renamed.epub', 'same bytes'))
    expect(again.id).toBe(doc.id)
    expect(again.fileName).toBe('renamed.epub')
    expect(library.annotations(doc.id)).toHaveLength(1)
  })

  it('keeps a book and its notes when its file is edited in place', async () => {
    const library = await Library.load(join(dir, 'data'))
    const path = await bookFile('paper.pdf', 'first draft')
    const doc = await library.importFile(path)
    await library.addAnnotation(highlight(doc.id))
    library.setLocation(doc.id, doc.fingerprint, { anchor: 'pdf:{"p":3}', fraction: 0.5, page: '4' })

    await writeFile(path, 'second draft, longer')
    const { doc: opened, missing } = await library.open(doc.id)
    expect(missing).toBe(false)
    expect(opened.id).toBe(doc.id)
    expect(opened.fingerprint).not.toBe(doc.id)
    expect(opened.location).toEqual({ anchor: '', fraction: 0.5 })
    expect(library.annotations(doc.id)[0].anchoredTo).toBe(doc.id)

    library.setLocation(doc.id, doc.id, { anchor: 'pdf:{"p":9}', fraction: 0.9 })
    expect(library.get(doc.id)?.location?.fraction).toBe(0.5)

    await rm(path)
    await expect(library.open(doc.id)).resolves.toMatchObject({ missing: true })
  })

  it('stores relocations only for annotations still waiting in the current version, and keeps edits made meanwhile', async () => {
    const library = await Library.load(join(dir, 'data'))
    const path = await bookFile('paper.pdf', 'first draft')
    const doc = await library.importFile(path)
    await library.addAnnotation(highlight(doc.id))
    await writeFile(path, 'second draft')
    const { doc: opened } = await library.open(doc.id)
    const print = opened.fingerprint
    await library.updateAnnotation(doc.id, 'h1', { note: 'edited while finding' })

    await library.relocate(doc.id, 'some-other-version', [{ id: 'h1', unplaced: true }])
    expect(library.annotations(doc.id)[0]).toMatchObject({ anchoredTo: doc.id })

    const locator = { anchor: 'pdf:{"p":2}', fraction: 0.45 }
    await library.relocate(doc.id, print, [{ id: 'h1', locator }])
    expect(library.annotations(doc.id)[0]).toMatchObject({ anchoredTo: print, locator, note: 'edited while finding' })

    await library.relocate(doc.id, print, [{ id: 'h1', unplaced: true }])
    expect(library.annotations(doc.id)[0]).toMatchObject({ locator })
    expect(library.annotations(doc.id)[0]).not.toHaveProperty('unplaced')
    await expect(library.updateAnnotation(doc.id, 'h1', { locator })).rejects.toThrow()
  })

  it('rejects unsupported files and malformed annotations', async () => {
    const library = await Library.load(join(dir, 'data'))
    await expect(library.importFile(await bookFile('notes.txt'))).rejects.toBeInstanceOf(UnsupportedFileError)
    const doc = await library.importFile(await bookFile('b.pdf'))
    await expect(library.addAnnotation(highlight(doc.id, { color: 'orange' }))).rejects.toThrow()
    await expect(library.addAnnotation(highlight('unknown-doc'))).rejects.toThrow()
    expect(library.annotations(doc.id)).toEqual([])
  })

  it('only touches files that belong to a known book', async () => {
    const library = await Library.load(join(dir, 'data'))
    const outside = await bookFile('outside.png', 'not a cover')
    await expect(library.remove('../../outside')).rejects.toThrow()
    await expect(library.removeAnnotation('../outside', 'h1')).rejects.toThrow()
    await expect(readFile(outside, 'utf8')).resolves.toBe('not a cover')
  })
})

describe('MCP server', () => {
  let library: Library
  let server: McpHttpServer
  let screen: { contexts: ReadingContext[]; text: string[] }

  beforeEach(async () => {
    library = await Library.load(join(dir, 'data'))
    const doc = await library.importFile(await bookFile('Attention.pdf'))
    await library.addAnnotation(highlight(doc.id))
    screen = { contexts: [], text: [] }
    const reader = { context: () => screen.contexts, visibleText: async () => screen.text, reveal: async () => {} }
    server = await startMcpHttpServer(library, reader, 0)
  })

  afterEach(() => server.close())

  const call = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(server.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...(body as object) }),
    })

  it('serves the user\'s notes to an agent', async () => {
    const response = await call({ method: 'tools/call', params: { name: 'get_annotations', arguments: { notesOnly: true } } })
    expect(response.status).toBe(200)
    const { result } = await response.json()
    const payload = JSON.parse(result.content[0].text)
    expect(payload.total).toBe(1)
    expect(payload.annotations[0]).toMatchObject({ text: 'multi-head attention', note: 'key idea', documentTitle: 'Attention' })
  })

  it('describes both sides of a split reader, the pane the user works in first', async () => {
    const [attention] = library.documents()
    const other = await library.importFile(await bookFile('Notes.epub', 'another book'))
    screen.contexts = [
      { docId: attention.id, locator: { anchor: 'pdf:{"p":3}', fraction: 0.4, section: 'Chapter 2', page: '3' }, selection: 'heads' },
      { docId: other.id, locator: { anchor: 'epubcfi(/6/4)', fraction: 0.1, section: 'Intro' } },
    ]
    screen.text = ['attention page text', 'notes page text']
    const response = await call({ method: 'tools/call', params: { name: 'get_reading_context', arguments: {} } })
    const payload = JSON.parse((await response.json()).result.content[0].text)
    expect(payload).toMatchObject({
      reading: true,
      document: { title: 'Attention' },
      position: { section: 'Chapter 2', page: '3' },
      selection: 'heads',
      visibleText: 'attention page text',
      annotationsInThisChapter: [{ text: 'multi-head attention' }],
      otherPane: { document: { title: 'Notes' }, position: { section: 'Intro' }, visibleText: 'notes page text' },
    })
  })

  it('refuses requests from web pages', async () => {
    const response = await call({ method: 'tools/list' }, { Origin: 'https://example.com' })
    expect(response.status).toBe(403)
  })
})
