import { EventEmitter } from 'node:events'
import { rm, writeFile, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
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

const annotationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('highlight'),
    id: z.string().min(1),
    docId: z.string().min(1),
    locator: locatorSchema,
    quote: z.object({ text: z.string(), before: z.string(), after: z.string() }),
    color: z.enum(HIGHLIGHT_COLORS),
    note: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  z.object({
    kind: z.literal('bookmark'),
    id: z.string().min(1),
    docId: z.string().min(1),
    locator: locatorSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
])

const LOCATION_SAVE_DELAY_MS = 1000

const byPosition = (a: Annotation, b: Annotation) => a.locator.fraction - b.locator.fraction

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
      documents: stored?.documents ?? [],
      settings: { ...DEFAULT_SETTINGS, ...stored?.settings },
    }
    const library = new Library(dir, file, data)
    await Promise.all(data.documents.map((doc) => library.#loadAnnotations(doc.id)))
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

  /** Adds a file, or re-links an already known book (same content) to its new path. */
  async importFile(filePath: string): Promise<DocumentRecord> {
    const fileName = basename(filePath)
    const format = extensionOf(fileName)
    if (!BOOK_EXTENSIONS.includes(format)) throw new UnsupportedFileError(`Unsupported file type: ${fileName}`)
    const { id, size } = await fingerprint(filePath)
    const now = new Date().toISOString()
    const existing = this.get(id)
    if (existing) {
      Object.assign(existing, { filePath, fileName, openedAt: now })
    } else {
      this.#data.documents.push({
        id,
        title: fileName.slice(0, fileName.length - format.length - 1),
        author: '',
        format,
        filePath,
        fileName,
        size,
        addedAt: now,
        openedAt: now,
        hasCover: false,
      })
      await this.#loadAnnotations(id)
    }
    await this.#saveDocuments()
    return this.require(id)
  }

  /** Removes the book from the library. Its annotations stay on disk and return if the same book is added again. */
  async remove(docId: string) {
    const doc = this.require(docId)
    this.#data.documents = this.#data.documents.filter((d) => d !== doc)
    this.#annotations.delete(docId)
    await rm(this.coverPath(doc), { force: true })
    await this.#saveDocuments()
  }

  async markOpened(docId: string): Promise<DocumentRecord> {
    const doc = this.require(docId)
    doc.openedAt = new Date().toISOString()
    await this.#saveDocuments()
    return doc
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

  /** Reading positions change constantly; they are coalesced into one write per second. */
  setLocation(docId: string, location: Locator | undefined) {
    const doc = this.get(docId)
    if (!doc) return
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

  async saveAnnotation(input: unknown): Promise<Annotation> {
    const annotation = annotationSchema.parse(input) as Annotation
    this.require(annotation.docId)
    annotation.updatedAt = new Date().toISOString()
    const list = this.annotations(annotation.docId).filter((a) => a.id !== annotation.id)
    list.push(annotation)
    list.sort(byPosition)
    await this.#saveAnnotations(annotation.docId, list)
    return annotation
  }

  async removeAnnotation(docId: string, annotationId: string) {
    this.require(docId)
    const list = this.annotations(docId).filter((a) => a.id !== annotationId)
    await this.#saveAnnotations(docId, list)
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

  async #loadAnnotations(docId: string) {
    const stored = await this.#annotationFile(docId).read()
    this.#annotations.set(docId, (stored?.annotations ?? []).sort(byPosition))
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
