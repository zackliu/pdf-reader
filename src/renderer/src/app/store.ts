import { create } from 'zustand'
import { BOOK_EXTENSIONS, extensionOf } from '@shared/formats'
import { DEFAULT_SETTINGS, type DocumentRecord, type Locator, type Settings } from '@shared/model'
import { ReaderSession } from '../reader/session'

const lumen = window.lumen

export interface OpenBook {
  doc: DocumentRecord
  /** Annotation to show once the book is open (requested by an AI agent or the OS). */
  revealId?: string
  /** Where to start instead of the saved position: the other pane's place when the same book opens beside it. */
  start?: Locator
  /** The book's file was not found when it was opened. */
  missing?: boolean
}

/** One reading pane. The reader shows one pane, or two side by side. */
export interface Pane {
  id: number
  book: OpenBook
  session: ReaderSession
}

interface AppState {
  ready: boolean
  docs: DocumentRecord[]
  /** Ids of library books whose file is gone. */
  missing: string[]
  settings: Settings
  panes: Pane[]
  /** The pane the keyboard, the window title and AI agents follow. */
  focusedPane: number | null
  /** Side-by-side panes turn pages together. */
  linked: boolean
  toast: Toast | null
}

export interface Toast {
  id: number
  text: string
  action?: { label: string; run: () => void }
}

export const useApp = create<AppState>(() => ({
  ready: false,
  docs: [],
  missing: [],
  settings: DEFAULT_SETTINGS,
  panes: [],
  focusedPane: null,
  linked: false,
  toast: null,
}))

export async function initApp() {
  const [docs, settings] = await Promise.all([lumen.library.list(), lumen.settings.get()])
  useApp.setState({ ready: true, docs, settings })
  void refreshMissing()
  lumen.library.onChanged((docs) => {
    useApp.setState({ docs })
    void refreshMissing()
  })
  // Files may have been moved back or elsewhere while the window was in the background.
  window.addEventListener('focus', () => {
    void refreshMissing()
    retryMissing().catch((error: unknown) => showToast(String(error)))
  })
}

async function refreshMissing() {
  useApp.setState({ missing: await lumen.library.missing() })
}

let paneCount = 0

function newPane(book: OpenBook): Pane {
  return { id: ++paneCount, book, session: new ReaderSession() }
}

function focusedPane() {
  const { panes, focusedPane } = useApp.getState()
  return panes.find((pane) => pane.id === focusedPane)
}

export function focusedSession() {
  return focusedPane()?.session
}

/** Library books whose title, author or file name contain every word of `filter`. */
export function filterBooks(docs: DocumentRecord[], filter: string) {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  return docs.filter((doc) => words.every((w) => `${doc.title} ${doc.author} ${doc.fileName}`.toLowerCase().includes(w)))
}

/** Where the pane is, as a place in `doc`: exact in the same version of the file, otherwise as far into the book. */
function placeIn(pane: Pane | undefined, doc: DocumentRecord): Locator | undefined {
  const locator = pane?.session.state.view?.currentLocator()
  if (!pane || !locator) return undefined
  return pane.book.doc.fingerprint === doc.fingerprint ? locator : { anchor: '', fraction: locator.fraction }
}

/** Panes showing an older version of `doc`'s file reopen on the current one, at about the same place. */
function onCurrentVersion(panes: Pane[], doc: DocumentRecord) {
  return panes.map((pane) =>
    pane.book.doc.id === doc.id && pane.book.doc.fingerprint !== doc.fingerprint ? newPane({ doc, start: placeIn(pane, doc) }) : pane,
  )
}

/** Opens a book in a pane, the focused one unless `pane` says otherwise; from the library it starts the reader. */
export async function openBook(docId: string, options: { revealId?: string; pane?: number } = {}) {
  const { doc, missing } = await lumen.library.open(docId)
  const { panes, focusedPane } = useApp.getState()
  const target = options.pane ?? focusedPane
  const index = panes.findIndex((p) => p.id === target)
  // The pane was closed or given another book while this one was loading.
  if (index < 0 && panes.length > 0) return
  const beside = panes.find((p) => p.id !== target && p.book.doc.id === docId)
  const pane = newPane({ doc, missing, revealId: options.revealId, start: placeIn(beside, doc) })
  useApp.setState({ panes: onCurrentVersion(index < 0 ? [pane] : panes.with(index, pane), doc), focusedPane: pane.id })
}

/** Opens a second pane with the same book at the same place, or closes the pane not in use. */
export async function toggleSplit() {
  const { panes, focusedPane } = useApp.getState()
  if (panes.length > 1) return closePane(panes.find((pane) => pane.id !== focusedPane)!.id)
  const [only] = panes
  if (!only) return
  const { doc, missing } = await lumen.library.open(only.book.doc.id)
  // The reader changed while the file was checked.
  if (useApp.getState().panes[0] !== only || useApp.getState().panes.length !== 1) return
  const pane = newPane({ doc, missing, start: placeIn(only, doc) })
  useApp.setState({ panes: onCurrentVersion([only, pane], doc), focusedPane: pane.id })
}

export function closePane(id: number) {
  const panes = useApp.getState().panes.filter((pane) => pane.id !== id)
  if (panes.length === 0) return closeBook()
  keepPlace(panes[0])
  useApp.setState({ panes, focusedPane: panes[0].id, linked: false })
}

/** A book open on both sides saves whichever side moved last; the side the reader stays with is the place to keep. */
function keepPlace(pane: Pane | undefined) {
  const locator = pane?.session.state.view?.currentLocator()
  if (pane && locator && pane.session.state.moved) lumen.library.saveLocation(pane.book.doc.id, pane.book.doc.fingerprint, locator)
}

/**
 * The book the pane's file was found to be a new version of takes this file, with the notes made on it so far.
 * Panes showing either record reopen as that book: this pane where the reader is, or at the book's own reading place
 * when they have not moved yet.
 */
export async function updateToNewVersion(paneId: number) {
  const pane = useApp.getState().panes.find((p) => p.id === paneId)
  const earlier = pane?.session.state.earlierVersion
  if (!pane || !earlier) return
  const version = pane.book.doc
  const showing = (p: Pane) => p.book.doc.id === version.id || p.book.doc.id === earlier.doc.id
  let doc: DocumentRecord
  try {
    // A note still being typed belongs to the record it was typed on; it moves along only once stored.
    await Promise.all(useApp.getState().panes.filter(showing).map((p) => p.session.flushNote()))
    doc = await lumen.library.takeFile(earlier.doc.id, version.id)
  } catch (error) {
    showToast(`Couldn't update: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  const { panes, focusedPane } = useApp.getState()
  const reopened = panes.map((p) =>
    showing(p) ? newPane({ doc, start: p.session.state.moved ? placeIn(p, doc) : undefined }) : p,
  )
  const focused = reopened[panes.findIndex((p) => p.id === focusedPane)]
  useApp.setState({ panes: reopened, focusedPane: focused?.id ?? reopened[0]?.id ?? null })
}

/** Panes that found their book's file missing open the book once its file is back. */
async function retryMissing() {
  for (const waiting of useApp.getState().panes.filter((pane) => pane.book.missing)) {
    const { doc, missing } = await lumen.library.open(waiting.book.doc.id)
    const { panes, focusedPane } = useApp.getState()
    const index = panes.indexOf(waiting)
    if (missing || index < 0) continue
    const pane = newPane({ doc })
    useApp.setState({ panes: panes.with(index, pane), focusedPane: focusedPane === waiting.id ? pane.id : focusedPane })
  }
}

/** Asks the reader where the book's file is now; books missing beside it are found too, and panes waiting for them open. */
export async function locateFile(docId: string) {
  const found = await lumen.library.locate(docId)
  if (!found) return
  if (found.relinked > 0) showToast(`Found ${found.relinked} more book${found.relinked > 1 ? 's' : ''} in that folder`)
  await retryMissing()
}

/** A single file of the book's format dropped on a library book becomes its file; other drops are imported. */
export async function dropOnBook(docId: string, files: File[]) {
  const doc = useApp.getState().docs.find((d) => d.id === docId)
  if (!doc || files.length !== 1 || extensionOf(files[0].name) !== doc.format) return importFiles(files)
  await lumen.library.replaceFile(docId, files[0])
}

export async function removeBook(docId: string) {
  await lumen.library.remove(docId)
  for (const pane of useApp.getState().panes) if (pane.book.doc.id === docId) closePane(pane.id)
}

export function focusPane(id: number) {
  if (useApp.getState().focusedPane !== id) useApp.setState({ focusedPane: id })
}

export function swapPanes() {
  useApp.setState(({ panes }) => ({ panes: panes.toReversed() }))
}

export function toggleLinked() {
  useApp.setState(({ linked }) => ({ linked: !linked }))
}

export async function closeBook() {
  keepPlace(focusedPane())
  useApp.setState({ panes: [], focusedPane: null, linked: false, docs: await lumen.library.list() })
}

export async function updateSettings(patch: Partial<Settings>) {
  useApp.setState((state) => ({ settings: { ...state.settings, ...patch } }))
  await lumen.settings.set(patch)
}

export function showToast(text: string, action?: Toast['action']) {
  useApp.setState({ toast: { id: Date.now(), text, action } })
}

/** Adds dropped files to the library; a single dropped book opens right away, in the pane it was dropped on. */
export async function importFiles(files: File[], pane?: number) {
  const books = files.filter((file) => BOOK_EXTENSIONS.includes(extensionOf(file.name)))
  const skipped = files.length - books.length
  if (skipped > 0) showToast(`Skipped ${skipped} file${skipped > 1 ? 's' : ''} · Lumen opens ${BOOK_EXTENSIONS.join(', ')}`)
  if (books.length === 0) return
  const docs = await lumen.library.importFiles(books)
  if (docs.length === 1) await openBook(docs[0].id, { pane })
}

export async function pickFiles(pane?: number) {
  const docs = await lumen.library.pick()
  if (docs.length === 1) await openBook(docs[0].id, { pane })
}
