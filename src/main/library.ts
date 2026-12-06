import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { access, rm, writeFile, mkdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { z } from 'zod'
import { BOOK_EXTENSIONS, extensionOf } from '@shared/formats'
import {
  DEFAULT_SETTINGS,
  HIGHLIGHT_COLORS,
  type Annotation,
  type DocumentRecord,
  type Locator,
  type Settings,
} from '@shared/model'
import { fingerprint } from './fingerprint'
import { JsonFile } from './jsonFile'

interface LibraryData {
  version: 1
  documents: DocumentRecord[]
  settings: Settings
  /** Fingerprint → id of books removed while they had annotations; adding that file again brings the book back. */
  removed: Record<string, string>
}

interface AnnotationData {
  version: 1
  annotations: Annotation[]
}

const locatorSchema = z.object({
  anchor: z.string().min(1),
  fraction: z.number().min(0).max(1),
  page: z.string().optional(),
  section: z.string().optional(),
})

const quoteSchema = z.object({ text: z.string(), before: z.string(), after: z.string() })

const annotationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('highlight'),
    id: z.string().min(1),
    docId: z.string().min(1),
    locator: locatorSchema,
    anchoredTo: z.string().min(1),
    quote: quoteSchema,
    color: z.enum(HIGHLIGHT_COLORS),
    note: z.string(),
    unplaced: z.literal(true).optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  z.object({
    kind: z.literal('bookmark'),
    id: z.string().min(1),
    docId: z.string().min(1),
    locator: locatorSchema,
    anchoredTo: z.string().min(1),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
])

const relocationsSchema = z.array(
  z.union([
    z.object({ id: z.string(), locator: locatorSchema, quote: quoteSchema.optional() }),
    z.object({ id: z.string(), unplaced: z.literal(true) }),
  ]),
)

const highlightEditSchema = z.object({ color: z.enum(HIGHLIGHT_COLORS).optional(), note: z.string().optional() }).strict()

const LOCATION_SAVE_DELAY_MS = 1000

const byPosition = (a: Annotation, b: Annotation) => a.locator.fraction - b.locator.fraction

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b)

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

export class UnsupportedFileError extends Error {}

/**
 * The user's books, reading positions, annotations and settings. The only writer of the
 * library directory; the IPC layer and the MCP server both work through it.
 */
export class Library extends EventEmitter<{ documents: []; annotations: [docId: string]; settings: [Settings] }> {
  #file: JsonFile<LibraryData>
  #data: LibraryData
  #annotations = new Map<string, Annotation[]>()
  #locationTimer: NodeJS.Timeout | undefined

  private constructor(readonly dir: string, file: JsonFile<LibraryData>, data: LibraryData) {
    super()
    this.#file = file
    this.#data = data
  }

  static async load(dir: string): Promise<Library> {
    const file = new JsonFile<LibraryData>(join(dir, 'library.json'))
    const stored = await file.read()
    const data: LibraryData = {
      version: 1,
      // Books added before versions were tracked: their id is the fingerprint of their file.
      documents: (stored?.documents ?? []).map((doc) => ({ ...doc, fingerprint: doc.fingerprint ?? doc.id })),
      settings: { ...DEFAULT_SETTINGS, ...stored?.settings },
      removed: stored?.removed ?? {},
    }
    const library = new Library(dir, file, data)
    await Promise.all(data.documents.map((doc) => library.#loadAnnotations(doc)))
    return library
  }

  // ---------------------------------------------------------------- documents

  documents(): DocumentRecord[] {
    return [...this.#data.documents].sort((a, b) => b.openedAt.localeCompare(a.openedAt))
  }

  get(docId: string): DocumentRecord | undefined {
    return this.#data.documents.find((doc) => doc.id === docId)
  }

  require(docId: string): DocumentRecord {
    const doc = this.get(docId)
    if (!doc) throw new Error(`Unknown document ${docId}`)
    return doc
  }

  /**
   * Adds a file. A file already in the library is the same book even when its content changed; a known content at
   * a new path is that book moved; the content of a book removed with notes brings that book back.
   */
  async importFile(filePath: string): Promise<DocumentRecord> {
    const fileName = basename(filePath)
    const format = extensionOf(fileName)
    if (!BOOK_EXTENSIONS.includes(format)) throw new UnsupportedFileError(`Unsupported file type: ${fileName}`)
    const { id: print, size } = await fingerprint(filePath)
    const now = new Date().toISOString()
    const known =
      this.#data.documents.find((doc) => samePath(doc.filePath, filePath)) ?? (await this.#movedBook(print))
    if (known) {
      Object.assign(known, { filePath, fileName, openedAt: now })
      if (known.fingerprint !== print) await this.#replaceContent(known, print, size)
      await this.#saveDocuments()
      return known
    }
    const removed = this.#data.removed[print]
    const id = removed && !this.get(removed) ? removed : this.#idTaken(print) ? randomUUID() : print
    for (const [key, value] of Object.entries(this.#data.removed)) {
      if (key === print || value === id) delete this.#data.removed[key]
    }
    const doc: DocumentRecord = {
      id,
      fingerprint: print,
      title: fileName.slice(0, fileName.length - format.length - 1),
      author: '',
      format,
      filePath,
      fileName,
      size,
      addedAt: now,
      openedAt: now,
      hasCover: false,
    }
    this.#data.documents.push(doc)
    await this.#loadAnnotations(doc)
    await this.#saveDocuments()
    return doc
  }

  /** The book with this content whose file has moved; with several copies, one whose file is gone. */
  async #movedBook(print: string) {
    const copies = this.#data.documents.filter((doc) => doc.fingerprint === print)
    for (const doc of copies) if (!(await exists(doc.filePath))) return doc
    return copies[0]
  }

  /** Ids of books in the library and of removed books whose notes wait on disk. */
  #idTaken(id: string) {
    return this.get(id) !== undefined || Object.values(this.#data.removed).includes(id)
  }

  /** Removes the book from the library. Its annotations stay on disk and return if the same file is added again. */
  async remove(docId: string) {
    const doc = this.require(docId)
    this.#data.documents = this.#data.documents.filter((d) => d !== doc)
    if (this.annotations(docId).length > 0) this.#data.removed[doc.fingerprint] = docId
    this.#annotations.delete(docId)
    await rm(this.coverPath(doc), { force: true })
    await this.#saveDocuments()
  }

  /**
   * Marks the book opened now. Its file is checked first: a missing file is reported, and changed content becomes
   * the book's current version, which its annotations are found again in when the reader shows it.
   */
  async open(docId: string): Promise<{ doc: DocumentRecord; missing: boolean }> {
    const doc = this.require(docId)
    let current: { id: string; size: number }
    try {
      current = await fingerprint(doc.filePath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return { doc, missing: true }
      throw error
    }
    doc.openedAt = new Date().toISOString()
    if (current.id !== doc.fingerprint) await this.#replaceContent(doc, current.id, current.size)
    await this.#saveDocuments()
    return { doc, missing: false }
  }

  /** The reading position keeps its fraction only, and the cover is made again from the new file. */
  async #replaceContent(doc: DocumentRecord, print: string, size: number) {
    doc.fingerprint = print
    doc.size = size
    if (doc.location) doc.location = { anchor: '', fraction: doc.location.fraction }
    doc.hasCover = false
    await rm(this.coverPath(doc), { force: true })
  }

  async updateInfo(docId: string, info: { title: string; author: string }) {
    const doc = this.require(docId)
    if (doc.title === info.title && doc.author === info.author) return
    Object.assign(doc, info)
    await this.#saveDocuments()
  }

  /** Paths are derived only from documents in the library, never from a caller's id string. */
  coverPath(doc: DocumentRecord) {
    return join(this.dir, 'covers', `${doc.id}.png`)
  }

  async saveCover(docId: string, png: Uint8Array) {
    const doc = this.require(docId)
    await mkdir(join(this.dir, 'covers'), { recursive: true })
    await writeFile(this.coverPath(doc), png)
    doc.hasCover = true
    await this.#saveDocuments()
  }

  /** Reading positions change constantly; they are coalesced into one write per second. Positions in another version of the file are dropped. */
  setLocation(docId: string, print: string, location: Locator | undefined) {
    const doc = this.get(docId)
    if (!doc || doc.fingerprint !== print) return
    doc.location = location
    clearTimeout(this.#locationTimer)
    this.#locationTimer = setTimeout(() => void this.flush(), LOCATION_SAVE_DELAY_MS)
  }

  async flush() {
    clearTimeout(this.#locationTimer)
    this.#locationTimer = undefined
    await this.#file.write(this.#data)
  }

  // ---------------------------------------------------------------- settings

  settings(): Settings {
    return { ...this.#data.settings }
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    this.#data.settings = { ...this.#data.settings, ...patch }
    await this.#file.write(this.#data)
    this.emit('settings', this.settings())
    return this.settings()
  }

  // ---------------------------------------------------------------- annotations

  annotations(docId: string): Annotation[] {
    return this.#annotations.get(docId) ?? []
  }

  findAnnotation(annotationId: string): Annotation | undefined {
    for (const list of this.#annotations.values()) {
      const found = list.find((a) => a.id === annotationId)
      if (found) return found
    }
    return undefined
  }

  async addAnnotation(input: unknown): Promise<Annotation> {
    const annotation = annotationSchema.parse(input) as Annotation
    this.require(annotation.docId)
    annotation.updatedAt = new Date().toISOString()
    const list = this.annotations(annotation.docId).filter((a) => a.id !== annotation.id)
    list.push(annotation)
    list.sort(byPosition)
    await this.#saveAnnotations(annotation.docId, list)
    return annotation
  }

  /** Changes what the user can edit on a highlight; its place stays as stored, which a running relocation may be updating. */
  async updateAnnotation(docId: string, annotationId: string, input: unknown) {
    this.require(docId)
    const patch = highlightEditSchema.parse(input)
    const now = new Date().toISOString()
    const list = this.annotations(docId).map((a) => (a.id === annotationId && a.kind === 'highlight' ? { ...a, ...patch, updatedAt: now } : a))
    await this.#saveAnnotations(docId, list)
  }

  async removeAnnotation(docId: string, annotationId: string) {
    this.require(docId)
    const list = this.annotations(docId).filter((a) => a.id !== annotationId)
    await this.#saveAnnotations(docId, list)
  }

  /**
   * Stores where annotations were found in the book's current version `print`, found by re-anchoring or placed by
   * the user. Results apply to annotations that still exist and are not yet placed in this version; edits and notes
   * made meanwhile stay as they are.
   */
  async relocate(docId: string, print: string, input: unknown) {
    const doc = this.require(docId)
    const results = new Map(relocationsSchema.parse(input).map((result) => [result.id, result]))
    if (doc.fingerprint !== print) return
    let changed = false
    const list = this.annotations(docId).map((annotation) => {
      const result = results.get(annotation.id)
      const placedHere = annotation.anchoredTo === print && !(annotation.kind === 'highlight' && annotation.unplaced)
      if (!result || placedHere) return annotation
      changed = true
      const next: Annotation = { ...annotation, anchoredTo: print }
      if ('unplaced' in result) {
        if (next.kind === 'highlight') next.unplaced = true
        return next
      }
      next.locator = result.locator
      if (next.kind === 'highlight') {
        delete next.unplaced
        if (result.quote) next.quote = result.quote
      }
      return next
    })
    if (changed) await this.#saveAnnotations(docId, list.sort(byPosition))
  }

  // ---------------------------------------------------------------- persistence

  #annotationFiles = new Map<string, JsonFile<AnnotationData>>()

  #annotationFile(docId: string) {
    let file = this.#annotationFiles.get(docId)
    if (!file) {
      file = new JsonFile<AnnotationData>(join(this.dir, 'annotations', `${docId}.json`))
      this.#annotationFiles.set(docId, file)
    }
    return file
  }

  async #loadAnnotations(doc: DocumentRecord) {
    const stored = await this.#annotationFile(doc.id).read()
    const list = (stored?.annotations ?? []).map((a) => ({ ...a, anchoredTo: a.anchoredTo ?? doc.fingerprint }))
    this.#annotations.set(doc.id, list.sort(byPosition))
  }

  async #saveAnnotations(docId: string, list: Annotation[]) {
    this.#annotations.set(docId, list)
    await this.#annotationFile(docId).write({ version: 1, annotations: list })
    this.emit('annotations', docId)
  }

  async #saveDocuments() {
    await this.flush()
    this.emit('documents')
  }
}
