import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { constants, watch, type FSWatcher } from 'node:fs'
import { access, copyFile, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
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
import { ALIKE_NAMES, nameLikeness } from './bookNames'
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

/** At most this many books are checked as the earlier version of a new file. */
const VERSION_CANDIDATES = 3

const byPosition = (a: Annotation, b: Annotation) => a.locator.fraction - b.locator.fraction

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b)

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

export class UnsupportedFileError extends Error {}

const WATCH_DELAY_MS = 300

/** Library data as stored, completed with what older versions did not store. */
function libraryData(stored: LibraryData | undefined): LibraryData {
  return {
    version: 1,
    // Books added before versions were tracked: their id is the fingerprint of their file.
    documents: (stored?.documents ?? []).map((doc) => ({ ...doc, fingerprint: doc.fingerprint ?? doc.id })),
    settings: { ...DEFAULT_SETTINGS, ...stored?.settings },
    removed: stored?.removed ?? {},
  }
}

const annotationFile = (dir: string, docId: string) =>
  new JsonFile<AnnotationData>(join(dir, 'annotations', `${docId}.json`))

/** Annotations stored before versions were tracked belong to `print`, the version their book had then. */
const annotationList = (stored: AnnotationData | undefined, print: string): Annotation[] =>
  (stored?.annotations ?? []).map((a) => ({ ...a, anchoredTo: a.anchoredTo ?? print })).sort(byPosition)

const readAnnotations = async (file: JsonFile<AnnotationData>, print: string) => annotationList(await file.read(), print)

/** The version a book's annotations were last stored against: the book's, or the removed book's; old ids are fingerprints. */
const printOf = (data: LibraryData, docId: string) =>
  data.documents.find((doc) => doc.id === docId)?.fingerprint ??
  Object.keys(data.removed).find((print) => data.removed[print] === docId) ??
  docId

/** Of items sharing an id, the one with the latest time; on a tie, the earlier in the list. */
function latestById<T extends { id: string }>(items: T[], time: (item: T) => string) {
  const kept = new Map<string, T>()
  for (const item of items) {
    const other = kept.get(item.id)
    if (!other || time(item) > time(other)) kept.set(item.id, item)
  }
  return [...kept.values()]
}

async function filesIn(dir: string) {
  try {
    return await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/**
 * Merges the library in folder `from` into the library in folder `to`, which may be empty; nothing is deleted. A book
 * keeps the record opened last, with a book file path that exists on this computer when either record has one.
 * Annotations, also those of removed books, are merged by id and keep their latest edit. Settings come from `from`.
 */
export async function mergeLibraryInto(from: string, to: string) {
  const source = libraryData(await new JsonFile<LibraryData>(join(from, 'library.json')).read())
  const targetFile = new JsonFile<LibraryData>(join(to, 'library.json'))
  const target = libraryData(await targetFile.read())

  for (const name of await filesIn(join(from, 'annotations'))) {
    if (extname(name) !== '.json') continue
    const docId = basename(name, '.json')
    const ours = annotationList(await annotationFile(from, docId).read(), printOf(source, docId))
    const file = annotationFile(to, docId)
    const theirs = annotationList(await file.read(), printOf(target, docId))
    const annotations = latestById([...theirs, ...ours], (a) => a.updatedAt).sort(byPosition)
    await file.write({ version: 1, annotations })
  }

  await mkdir(join(to, 'covers'), { recursive: true })
  for (const name of await filesIn(join(from, 'covers'))) {
    await copyFile(join(from, 'covers', name), join(to, 'covers', name), constants.COPYFILE_EXCL).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    })
  }

  const records = [...target.documents, ...source.documents]
  const documents: DocumentRecord[] = []
  for (const doc of latestById(records, (d) => d.openedAt)) {
    const other = records.find((d) => d.id === doc.id && d !== doc)
    const file = !(await exists(doc.filePath)) && other && (await exists(other.filePath)) ? other : doc
    const hasCover = await exists(join(to, 'covers', `${doc.id}.png`))
    documents.push({ ...doc, filePath: file.filePath, fileName: file.fileName, hasCover })
  }
  const removed = { ...target.removed, ...source.removed }
  for (const [print, docId] of Object.entries(removed)) {
    if (documents.some((doc) => doc.id === docId)) delete removed[print]
  }
  await targetFile.write({ version: 1, documents, settings: source.settings, removed })
}

/**
 * The user's books, reading positions, annotations and settings. The only writer of the
 * library directory; the IPC layer and the MCP server both work through it.
 */
export class Library extends EventEmitter<{ documents: []; annotations: [docId: string]; settings: [Settings] }> {
  #dir = ''
  #file!: JsonFile<LibraryData>
  #data!: LibraryData
  #annotationFiles = new Map<string, JsonFile<AnnotationData>>()
  #annotations = new Map<string, Annotation[]>()
  #locationTimer: NodeJS.Timeout | undefined
  #watcher: FSWatcher | undefined

  private constructor() {
    super()
  }

  static async load(dir: string): Promise<Library> {
    const library = new Library()
    await library.#open(dir)
    return library
  }

  /** The folder holding the library; books stay where they are. */
  get dir() {
    return this.#dir
  }

  /** Reads the library in `dir` and makes it this library. */
  async #open(dir: string) {
    const file = new JsonFile<LibraryData>(join(dir, 'library.json'))
    const data = libraryData(await file.read())
    const files = new Map(data.documents.map((doc) => [doc.id, annotationFile(dir, doc.id)]))
    const annotations = new Map<string, Annotation[]>()
    for (const doc of data.documents) annotations.set(doc.id, await readAnnotations(files.get(doc.id)!, doc.fingerprint))
    this.#dir = dir
    this.#file = file
    this.#data = data
    this.#annotationFiles = files
    this.#annotations = annotations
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
    this.#annotations.set(doc.id, await readAnnotations(this.#annotationFile(doc.id), print))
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

  // ---------------------------------------------------------------- versions

  /**
   * Books the file of `docId` may be a new version of, most alike first: same format, a similar file name or title,
   * and highlights to confirm it with. Asked only while the file is new to the reader: no notes, no reading place
   * yet, and no earlier answer.
   */
  versionCandidates(docId: string): DocumentRecord[] {
    const doc = this.require(docId)
    if (doc.keptSeparate || doc.location || this.annotations(docId).length > 0) return []
    return this.#data.documents
      .filter((other) => other !== doc && other.format === doc.format)
      .filter((other) => this.annotations(other.id).some((a) => a.kind === 'highlight'))
      .map((other) => ({ other, likeness: nameLikeness(doc, other) }))
      .filter(({ likeness }) => likeness >= ALIKE_NAMES)
      .sort((a, b) => b.likeness - a.likeness)
      .slice(0, VERSION_CANDIDATES)
      .map(({ other }) => other)
  }

  async keepSeparate(docId: string) {
    this.require(docId).keptSeparate = true
    await this.#saveDocuments()
  }

  /**
   * Book `bookId` takes the file of `versionId`, a newer version of it: file, title and cover, and the annotations
   * made on that record. `versionId` leaves the library. The book's own annotations are then found again in the new
   * file, its reading place keeps its fraction.
   */
  async takeFile(bookId: string, versionId: string): Promise<DocumentRecord> {
    const book = this.require(bookId)
    const version = this.require(versionId)
    if (book === version || book.format !== version.format) throw new Error(`${version.fileName} can't replace the file of ${book.fileName}`)
    const moved = this.annotations(versionId).map((a) => ({ ...a, docId: bookId }))
    await this.#saveAnnotations(bookId, [...this.annotations(bookId), ...moved].sort(byPosition))
    if (version.fingerprint !== book.fingerprint) await this.#replaceContent(book, version.fingerprint, version.size)
    const { filePath, fileName, title, author } = version
    Object.assign(book, { filePath, fileName, title, author, openedAt: new Date().toISOString() })
    // A cover is made again from the file when the book is shown, so one that never arrived (e.g. still syncing) is no loss.
    if (version.hasCover) book.hasCover = await rename(this.coverPath(version), this.coverPath(book)).then(() => true, () => book.hasCover)
    this.#data.documents = this.#data.documents.filter((d) => d !== version)
    const versionFile = this.#annotationFile(versionId)
    this.#annotations.delete(versionId)
    this.#annotationFiles.delete(versionId)
    await this.#saveDocuments()
    await versionFile.remove()
    return book
  }

  // ---------------------------------------------------------------- book files

  /**
   * Book `bookId` uses the file at `filePath` from now on (the reader located or replaced its file). A file that is
   * already another book merges that book into this one; changed content becomes the book's current version.
   */
  async setFile(bookId: string, filePath: string): Promise<DocumentRecord> {
    const book = this.require(bookId)
    const fileName = basename(filePath)
    if (extensionOf(fileName) !== book.format) throw new Error(`${fileName} can't replace the file of ${book.fileName}`)
    const other = this.#data.documents.find((doc) => doc !== book && samePath(doc.filePath, filePath))
    if (other) return this.takeFile(bookId, other.id)
    const { id: print, size } = await fingerprint(filePath)
    Object.assign(book, { filePath, fileName })
    if (print !== book.fingerprint) await this.#replaceContent(book, print, size)
    await this.#saveDocuments()
    return book
  }

  /**
   * Books whose file was in `oldFolder` and is gone take the file of the same name in `folder`, as after moving a
   * folder or reading on another computer; returns how many.
   */
  async relinkFrom(oldFolder: string, folder: string): Promise<number> {
    const gone = await this.missing()
    let relinked = 0
    for (const docId of gone) {
      const book = this.require(docId)
      if (!samePath(dirname(book.filePath), oldFolder)) continue
      const candidate = join(folder, book.fileName)
      if (this.#data.documents.some((doc) => samePath(doc.filePath, candidate)) || !(await exists(candidate))) continue
      await this.setFile(docId, candidate)
      relinked++
    }
    return relinked
  }

  /** Ids of books whose file is not where the library last saw it. */
  async missing(): Promise<string[]> {
    const found = await Promise.all(this.#data.documents.map(async (doc) => ((await exists(doc.filePath)) ? undefined : doc.id)))
    return found.filter((id) => id !== undefined)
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

  // ---------------------------------------------------------------- folder

  /**
   * Makes `target` the library folder: the library is merged into the one already there, if any, and becomes the
   * merged library. The old folder stays as it was.
   */
  async moveTo(target: string) {
    await this.flush()
    await mergeLibraryInto(this.#dir, target)
    const watching = this.#watcher !== undefined
    this.unwatch()
    await this.#open(target)
    if (watching) await this.watch()
    this.emit('documents')
    this.emit('settings', this.settings())
    for (const docId of this.#annotations.keys()) this.emit('annotations', docId)
  }

  /** Follows changes other programs make in the folder, such as OneDrive bringing edits made on another computer. */
  async watch() {
    await mkdir(this.#dir, { recursive: true })
    const changed = new Set<string>()
    let timer: NodeJS.Timeout | undefined
    const watcher = watch(this.#dir, { recursive: true }, (_event, name) => {
      if (!name || extname(name) !== '.json') return
      changed.add(name)
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (this.#watcher !== watcher) return
        const names = [...changed]
        changed.clear()
        this.#reload(names).catch((error) => console.error('Reading a changed library file failed', error))
      }, WATCH_DELAY_MS)
    })
    watcher.on('error', (error) => console.error('Watching the library folder failed', error))
    this.#watcher = watcher
  }

  unwatch() {
    this.#watcher?.close()
    this.#watcher = undefined
  }

  /** Takes in library files that were written by someone else; the library's own writes are already known. */
  async #reload(names: string[]) {
    for (const name of names) {
      if (name === 'library.json') {
        const stored = await this.#file.readIfChanged()
        if (!stored) continue
        this.#data = libraryData(stored)
        const annotations = new Map<string, Annotation[]>()
        for (const doc of this.#data.documents) {
          const known = this.#annotations.get(doc.id)
          annotations.set(doc.id, known ?? (await readAnnotations(this.#annotationFile(doc.id), doc.fingerprint)))
        }
        this.#annotations = annotations
        this.emit('documents')
        this.emit('settings', this.settings())
      } else if (dirname(name) === 'annotations') {
        const doc = this.get(basename(name, '.json'))
        const stored = doc && (await this.#annotationFile(doc.id).readIfChanged())
        if (!doc || !stored) continue
        this.#annotations.set(doc.id, annotationList(stored, doc.fingerprint))
        this.emit('annotations', doc.id)
      }
    }
  }

  // ---------------------------------------------------------------- persistence

  #annotationFile(docId: string) {
    let file = this.#annotationFiles.get(docId)
    if (!file) {
      file = annotationFile(this.#dir, docId)
      this.#annotationFiles.set(docId, file)
    }
    return file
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
