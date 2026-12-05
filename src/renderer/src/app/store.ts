import { create } from 'zustand'
import { BOOK_EXTENSIONS, extensionOf } from '@shared/formats'
import { DEFAULT_SETTINGS, type DocumentRecord, type Settings } from '@shared/model'

const lumen = window.lumen

export interface OpenBook {
  doc: DocumentRecord
  /** Annotation to show once the book is open (requested by an AI agent or the OS). */
  revealId?: string
}

interface AppState {
  ready: boolean
  docs: DocumentRecord[]
  settings: Settings
  book: OpenBook | null
  toast: { id: number; text: string } | null
}

export const useApp = create<AppState>(() => ({
  ready: false,
  docs: [],
  settings: DEFAULT_SETTINGS,
  book: null,
  toast: null,
}))

export async function initApp() {
  const [docs, settings] = await Promise.all([lumen.library.list(), lumen.settings.get()])
  useApp.setState({ ready: true, docs, settings })
  lumen.library.onChanged((docs) => useApp.setState({ docs }))
}

export async function openBook(docId: string, revealId?: string) {
  const doc = await lumen.library.open(docId)
  useApp.setState({ book: { doc, revealId } })
}

export async function closeBook() {
  useApp.setState({ book: null, docs: await lumen.library.list() })
}

export async function updateSettings(patch: Partial<Settings>) {
  useApp.setState((state) => ({ settings: { ...state.settings, ...patch } }))
  await lumen.settings.set(patch)
}

export function showToast(text: string) {
  useApp.setState({ toast: { id: Date.now(), text } })
}

/** Adds dropped files to the library; a single dropped book opens right away. */
export async function importFiles(files: File[]) {
  const books = files.filter((file) => BOOK_EXTENSIONS.includes(extensionOf(file.name)))
  const skipped = files.length - books.length
  if (skipped > 0) showToast(`Skipped ${skipped} file${skipped > 1 ? 's' : ''} · Lumen opens ${BOOK_EXTENSIONS.join(', ')}`)
  if (books.length === 0) return
  const docs = await lumen.library.importFiles(books)
  if (docs.length === 1) await openBook(docs[0].id)
}

export async function pickFiles() {
  const docs = await lumen.library.pick()
  if (docs.length === 1) await openBook(docs[0].id)
}
