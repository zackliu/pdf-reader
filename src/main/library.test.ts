import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chosenLibraryFolder, libraryFolderIn, moveLibrary } from './dataFolder'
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

describe('Book versions', () => {
  it('offers books with a similar name and highlights as earlier versions of a new file, until the reader makes it their own', async () => {
    const library = await Library.load(join(dir, 'data'))
    const add = async (name: string, highlighted: boolean) => {
      const doc = await library.importFile(await bookFile(name, name))
      if (highlighted) await library.addAnnotation(highlight(doc.id))
      return doc
    }
    const book = await add('Thinking in Bets.pdf', true)
    const chinese = await add('价格行为学.pdf', true)
    await add('Thinking in Bets (1).epub', true)
    await add('Thinking in Bets summary.pdf', false)
    await add('Superforecasting.pdf', true)

    const copy = await add('Thinking in Bets v2 (1).pdf', false)
    expect(library.versionCandidates(copy.id)).toEqual([book])
    const edition = await add('价格行为学 第二版.pdf', false)
    expect(library.versionCandidates(edition.id)).toEqual([chinese])
    const final = await add('Superforecasting_final_2024-03-01.pdf', false)
    expect(library.versionCandidates(final.id).map((d) => d.fileName)).toEqual(['Superforecasting.pdf'])

    await library.keepSeparate(copy.id)
    expect(library.versionCandidates(copy.id)).toEqual([])
    library.setLocation(edition.id, edition.fingerprint, { anchor: 'pdf:{"p":3}', fraction: 0.2 })
    expect(library.versionCandidates(edition.id)).toEqual([])
  })

  it('gives a book the file of its new version, with the notes made on it, and drops the new record', async () => {
    const library = await Library.load(join(dir, 'data'))
    const book = await library.importFile(await bookFile('paper.pdf', 'first draft'))
    const firstPrint = book.fingerprint
    await library.addAnnotation(highlight(book.id, { anchoredTo: firstPrint }))
    library.setLocation(book.id, firstPrint, { anchor: 'pdf:{"p":3}', fraction: 0.5 })
    const version = await library.importFile(await bookFile('paper v2.pdf', 'second draft'))
    await library.updateInfo(version.id, { title: 'Paper, revised', author: 'A. Author' })
    await library.saveCover(version.id, new Uint8Array([1, 2, 3]))
    await library.addAnnotation(highlight(version.id, { id: 'h2', anchoredTo: version.fingerprint }))

    await library.takeFile(book.id, version.id)
    const reloaded = await Library.load(join(dir, 'data'))
    expect(reloaded.documents()).toEqual([
      expect.objectContaining({
        id: book.id,
        fingerprint: version.fingerprint,
        fileName: 'paper v2.pdf',
        title: 'Paper, revised',
        location: { anchor: '', fraction: 0.5 },
        hasCover: true,
      }),
    ])
    await expect(readFile(reloaded.coverPath(reloaded.get(book.id)!))).resolves.toEqual(Buffer.from([1, 2, 3]))
    expect(reloaded.annotations(book.id).map((a) => [a.id, a.docId, a.anchoredTo])).toEqual([
      ['h1', book.id, firstPrint],
      ['h2', book.id, version.fingerprint],
    ])
    await expect(readFile(join(dir, 'data', 'annotations', `${version.id}.json`))).rejects.toThrow()
  })

  it('finds books whose files moved: the one located, then others from its old folder by name in the new one', async () => {
    const library = await Library.load(join(dir, 'data'))
    await mkdir(join(dir, 'old'))
    await mkdir(join(dir, 'elsewhere'))
    const paper = await library.importFile(await bookFile('old/paper.pdf', 'first draft'))
    const firstPrint = paper.fingerprint
    await library.addAnnotation(highlight(paper.id, { anchoredTo: firstPrint }))
    const novel = await library.importFile(await bookFile('old/novel.epub', 'novel'))
    const notes = await library.importFile(await bookFile('elsewhere/notes.pdf', 'my notes'))
    const other = await library.importFile(await bookFile('other.pdf', 'other'))
    await rm(join(dir, 'old'), { recursive: true })
    await rm(join(dir, 'elsewhere'), { recursive: true })
    await mkdir(join(dir, 'new'))
    await bookFile('new/paper.pdf', 'second draft')
    await bookFile('new/novel.epub', 'novel')
    await bookFile('new/notes.pdf', 'someone else’s notes')
    expect((await library.missing()).sort()).toEqual([paper.id, novel.id, notes.id].sort())

    await expect(library.setFile(paper.id, join(dir, 'new', 'novel.epub'))).rejects.toThrow()
    await library.setFile(paper.id, join(dir, 'new', 'paper.pdf'))
    expect(await library.relinkFrom(join(dir, 'old'), join(dir, 'new'))).toBe(1)
    expect(await library.missing()).toEqual([notes.id])
    const reloaded = await Library.load(join(dir, 'data'))
    expect(reloaded.get(paper.id)).toMatchObject({ filePath: join(dir, 'new', 'paper.pdf') })
    expect(reloaded.get(paper.id)?.fingerprint).not.toBe(firstPrint)
    expect(reloaded.get(novel.id)).toMatchObject({ filePath: join(dir, 'new', 'novel.epub'), fingerprint: novel.fingerprint })
    expect(reloaded.annotations(paper.id).map((a) => a.anchoredTo)).toEqual([firstPrint])

    await library.setFile(paper.id, other.filePath)
    expect(library.documents().map((d) => [d.id, d.fileName]).sort()).toEqual(
      [
        [paper.id, 'other.pdf'],
        [novel.id, 'novel.epub'],
        [notes.id, 'notes.pdf'],
      ].sort(),
    )
  })
})

describe('Library folder', () => {
  const userData = () => join(dir, 'userData')

  it('moves the library into a chosen folder and keeps working there', async () => {
    const library = await Library.load(join(dir, 'data'))
    const doc = await library.importFile(await bookFile('Attention.pdf'))
    await library.addAnnotation(highlight(doc.id))
    await library.saveCover(doc.id, new Uint8Array([1, 2, 3]))
    await mkdir(join(dir, 'OneDrive'))
    await writeFile(join(dir, 'OneDrive', 'resume.docx'), 'other files')
    const changed: string[] = []
    library.on('annotations', (docId) => changed.push(docId))

    const change = await moveLibrary(library, join(dir, 'OneDrive'), userData())
    const target = join(dir, 'OneDrive', 'Lumen')
    expect(change).toEqual({ kind: 'moved', path: target })
    expect(library.dir).toBe(target)
    expect(changed).toEqual([doc.id])
    await library.addAnnotation(highlight(doc.id, { id: 'h2' }))

    expect(await chosenLibraryFolder(userData())).toBe(target)
    const reopened = await Library.load(target)
    expect(reopened.documents()).toMatchObject([{ id: doc.id, hasCover: true }])
    expect(reopened.annotations(doc.id).map((a) => a.id)).toEqual(['h1', 'h2'])
    expect((await Library.load(join(dir, 'data'))).annotations(doc.id).map((a) => a.id)).toEqual(['h1'])
  })

  it('merges with a library already in the chosen folder, keeping the latest of each note and every book file found here', async () => {
    const here = await Library.load(join(dir, 'here'))
    const book = await bookFile('Attention.pdf', 'shared book')
    const doc = await here.importFile(book)
    await here.addAnnotation(highlight(doc.id, { note: 'older edit' }))
    await here.addAnnotation(highlight(doc.id, { id: 'mine' }))
    const removed = await here.importFile(await bookFile('Old.epub', 'removed book'))
    await here.addAnnotation(highlight(removed.id, { id: 'kept' }))
    await here.remove(removed.id)

    const there = await Library.load(join(dir, 'there'))
    const elsewhere = await bookFile('copy-on-other-computer.pdf', 'shared book')
    await there.importFile(elsewhere)
    await rm(elsewhere)
    await there.addAnnotation(highlight(doc.id, { note: 'newer edit' }))
    await there.addAnnotation(highlight(doc.id, { id: 'theirs' }))

    expect(await moveLibrary(here, join(dir, 'there'), userData())).toMatchObject({ kind: 'merged' })
    expect(here.documents()).toMatchObject([{ id: doc.id, filePath: book }])
    expect(here.annotations(doc.id).map((a) => [a.id, a.kind === 'highlight' && a.note])).toEqual(
      expect.arrayContaining([['h1', 'newer edit'], ['mine', 'key idea'], ['theirs', 'key idea']]),
    )
    const back = await here.importFile(await bookFile('Old again.epub', 'removed book'))
    expect(back.id).toBe(removed.id)
    expect(here.annotations(back.id).map((a) => a.id)).toEqual(['kept'])
  })

  it('takes a chosen folder as is when it is empty or holds a library, and refuses one inside the library folder', async () => {
    const library = await Library.load(join(dir, 'data'))
    await library.flush()
    await mkdir(join(dir, 'empty'))
    expect(await libraryFolderIn(join(dir, 'empty'))).toBe(join(dir, 'empty'))
    expect(await libraryFolderIn(join(dir, 'data'))).toBe(join(dir, 'data'))
    expect(await libraryFolderIn(dir)).toBe(join(dir, 'Lumen'))

    await mkdir(join(dir, 'data', 'inside'))
    expect(await moveLibrary(library, join(dir, 'data', 'inside'), userData())).toEqual({ kind: 'overlapping' })
    expect(await moveLibrary(library, join(dir, 'data'), userData())).toEqual({ kind: 'unchanged' })
    expect(library.dir).toBe(join(dir, 'data'))
  })

  it('takes in notes another computer wrote to the folder', async () => {
    const library = await Library.load(join(dir, 'data'))
    const doc = await library.importFile(await bookFile('Attention.pdf'))
    await library.addAnnotation(highlight(doc.id))
    await library.watch()
    try {
      const changed = new Promise((resolve) => library.once('annotations', resolve))
      const synced = { version: 1, annotations: [highlight(doc.id, { note: 'written elsewhere' })] }
      await writeFile(join(dir, 'data', 'annotations', `${doc.id}.json`), JSON.stringify(synced))
      await changed
      expect(library.annotations(doc.id)).toMatchObject([{ note: 'written elsewhere' }])
    } finally {
      library.unwatch()
    }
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

  it('tells an agent which highlights were not found in the current version of the book', async () => {
    const [attention] = library.documents()
    await library.addAnnotation(highlight(attention.id, { id: 'h2', unplaced: true, note: '' }))
    const response = await call({ method: 'tools/call', params: { name: 'get_annotations', arguments: { documentId: attention.id } } })
    const { annotations } = JSON.parse((await response.json()).result.content[0].text)
    expect(annotations.find((a: { id: string }) => a.id === 'h2')).toMatchObject({ unplaced: true })
    expect(annotations.find((a: { id: string }) => a.id === 'h1')).not.toHaveProperty('unplaced')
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
