import { create } from 'zustand'
import type { Annotation, Bookmark, DocumentRecord, Highlight, HighlightColor, Locator } from '@shared/model'
import type { DocumentView, NavigationTarget, Position, SearchHit, SearchOptions, TextSelection } from '../formats/types'
import { showToast } from '../app/store'

const lumen = window.lumen

/** A search stops collecting hits here; the panel shows "2000+". */
export const MAX_SEARCH_HITS = 2000

export type Popover =
  | { kind: 'selection'; selection: TextSelection }
  | { kind: 'highlight'; id: string; rect: DOMRect; editNote: boolean }

export type Panel = 'notes' | 'search'

/** Where the reader was before a jump, with the position text of the screen they left. */
export interface BackTarget {
  locator: Locator
  label: string
}

export interface SearchState {
  query: string
  options: SearchOptions
  hits: SearchHit[]
  /** 0..1 while running, 1 when finished. */
  progress: number
  /** Index of the hit shown in the book, -1 before the first one. */
  current: number
}

interface ReaderState {
  doc: DocumentRecord | null
  view: DocumentView | null
  position: Position | null
  annotations: Annotation[]
  toc: boolean
  panel: Panel | null
  popover: Popover | null
  /** Where the reader was before the last jump (link, TOC, search, note, scrub) that left the screen. */
  back: BackTarget | null
  /** Page scale in percent, for formats with zoom. */
  zoom: number | null
  search: SearchState
  /** Bumped to ask the search field for focus. */
  searchFocus: number
}

const emptySearch: SearchState = {
  query: '',
  options: { matchCase: false, wholeWords: false },
  hits: [],
  progress: 1,
  current: -1,
}

export const useReader = create<ReaderState>(() => ({
  doc: null,
  view: null,
  position: null,
  annotations: [],
  toc: false,
  panel: null,
  popover: null,
  back: null,
  zoom: null,
  search: emptySearch,
  searchFocus: 0,
}))

const get = useReader.getState
const set = useReader.setState

let searchAbort: AbortController | null = null

/** Note text typed but not yet saved; saved when typing pauses, and at once when the editor or the book closes. */
let pendingNote: { id: string; text: string; timer: ReturnType<typeof setTimeout> } | null = null
const NOTE_SAVE_DELAY_MS = 400

// ------------------------------------------------------------------ lifecycle

export function attach(doc: DocumentRecord, view: DocumentView, annotations: Annotation[]) {
  set({ doc, view, annotations: inReadingOrder(view, annotations), position: null, popover: null, back: null, zoom: null, search: emptySearch })
  const offs = [
    view.on('relocate', (position) => {
      set((state) => ({
        position,
        popover: state.popover?.kind === 'highlight' && state.popover.editNote ? state.popover : null,
        // Being back on the screen the jump started from makes the way back pointless.
        back: state.back?.label === position.label ? null : state.back,
      }))
      lumen.library.saveLocation(doc.id, position.locator)
      lumen.reading.report({ docId: doc.id, locator: position.locator })
    }),
    view.on('selection', (selection) => {
      set({ popover: selection ? { kind: 'selection', selection } : null })
      const locator = selection?.locator ?? get().position?.locator
      if (locator) lumen.reading.report({ docId: doc.id, locator, selection: selection?.quote.text })
    }),
    view.on('highlight-click', ({ id, rect }) => set({ popover: { kind: 'highlight', id, rect, editNote: false } })),
    view.on('jump', ({ from }) => set({ back: { locator: from, label: get().position?.label ?? '' } })),
    view.on('zoom', (zoom) => set({ zoom })),
  ]
  const offAnnotations = lumen.annotations.onChanged(async (docId) => {
    if (docId !== doc.id) return
    const stored = await lumen.annotations.list(doc.id)
    if (get().view === view) set({ annotations: inReadingOrder(view, stored) })
  })
  return () => {
    flushNote()
    for (const off of offs) off()
    offAnnotations()
    searchAbort?.abort()
    searchAbort = null
    set({ doc: null, view: null, position: null, annotations: [], popover: null, back: null, zoom: null, search: emptySearch })
    lumen.reading.report(null)
  }
}

// ----------------------------------------------------------------- navigation

/**
 * Remembers the screen a jump leaves. The way back is offered only while the reader is on another
 * screen (see `wayBack`); returning to that screen by any means forgets it.
 */
function rememberLeaving() {
  const { view, position } = get()
  const locator = view?.currentLocator()
  if (locator && position) set({ back: { locator, label: position.label } })
}

/** The way back, when the reader is somewhere other than where the last jump started. */
export function wayBack(state: Pick<ReaderState, 'back' | 'position'>) {
  return state.back && state.back.label !== state.position?.label ? state.back : null
}

/** Every jump the reader asks for remembers where it came from, so one click brings them back. */
export async function navigate(target: NavigationTarget, rememberFrom = true) {
  const { view } = get()
  if (!view) return
  if (rememberFrom) rememberLeaving()
  set({ popover: null })
  await view.goTo(target)
}

export async function goBack() {
  const { view } = get()
  const back = wayBack(get())
  if (!view || !back) return
  set({ back: null, popover: null })
  await view.goTo({ anchor: back.locator.anchor })
}

export function dismissBack() {
  set({ back: null })
}

export function revealAnnotation(id: string) {
  const annotation = get().annotations.find((a) => a.id === id)
  if (annotation) void navigate({ anchor: annotation.locator.anchor })
}

export function togglePanel(panel: Panel) {
  const open = get().panel === panel
  if (panel === 'search' && open) closeSearch()
  set({ panel: open ? null : panel })
}

export function closePopover() {
  if (get().popover?.kind === 'selection') get().view?.clearSelection()
  set({ popover: null })
}

// ---------------------------------------------------------------- annotations

function upsertLocal(annotation: Annotation) {
  const view = get().view
  if (!view) return
  set((state) => ({
    annotations: inReadingOrder(view, [...state.annotations.filter((a) => a.id !== annotation.id), annotation]),
  }))
}

function inReadingOrder(view: DocumentView, annotations: Annotation[]) {
  return annotations.sort((a, b) => view.compare(a.locator, b.locator))
}

/** Annotation edits show at once; a failed write is reported and the list returns to what is actually stored. */
async function persist(write: Promise<unknown>) {
  try {
    await write
  } catch (error) {
    showToast(`Couldn't save: ${error instanceof Error ? error.message : String(error)}`)
    const { doc, view } = get()
    if (doc && view) set({ annotations: inReadingOrder(view, await lumen.annotations.list(doc.id)) })
  }
}

export async function createHighlight(selection: TextSelection, color: HighlightColor, editNote: boolean) {
  const { doc, view } = get()
  if (!doc || !view) return
  const now = new Date().toISOString()
  const highlight: Highlight = {
    id: crypto.randomUUID(),
    kind: 'highlight',
    docId: doc.id,
    locator: selection.locator,
    quote: selection.quote,
    color,
    note: '',
    createdAt: now,
    updatedAt: now,
  }
  upsertLocal(highlight)
  view.clearSelection()
  set({ popover: editNote ? { kind: 'highlight', id: highlight.id, rect: selection.rect, editNote: true } : null })
  await persist(lumen.annotations.save(highlight))
}

export async function updateHighlight(id: string, patch: Partial<Pick<Highlight, 'color' | 'note'>>) {
  const current = get().annotations.find((a): a is Highlight => a.id === id && a.kind === 'highlight')
  if (!current) return
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() }
  upsertLocal(next)
  await persist(lumen.annotations.save(next))
}

export function draftNote(id: string, text: string) {
  if (pendingNote && pendingNote.id !== id) flushNote()
  if (pendingNote) clearTimeout(pendingNote.timer)
  pendingNote = { id, text, timer: setTimeout(flushNote, NOTE_SAVE_DELAY_MS) }
}

export function flushNote() {
  const note = pendingNote
  if (!note) return
  clearTimeout(note.timer)
  pendingNote = null
  void updateHighlight(note.id, { note: note.text })
}

export async function removeAnnotation(id: string) {
  const { doc, popover } = get()
  if (!doc) return
  set((state) => ({
    annotations: state.annotations.filter((a) => a.id !== id),
    popover: popover?.kind === 'highlight' && popover.id === id ? null : popover,
  }))
  await persist(lumen.annotations.remove(doc.id, id))
}

/** A bookmark marks the page on screen: same page label, or the same spot when the format has no pages. */
export function bookmarkAt(annotations: Annotation[], position: Position | null): Bookmark | undefined {
  if (!position) return undefined
  const here = position.locator
  return annotations.find(
    (a): a is Bookmark =>
      a.kind === 'bookmark' &&
      (here.page && a.locator.page ? a.locator.page === here.page : Math.abs(a.locator.fraction - here.fraction) < 0.001),
  )
}

export async function toggleBookmark() {
  const { doc, view, annotations, position } = get()
  if (!doc || !view) return
  const existing = bookmarkAt(annotations, position)
  if (existing) return removeAnnotation(existing.id)
  const locator = view.currentLocator()
  if (!locator) return
  const now = new Date().toISOString()
  const bookmark: Bookmark = { id: crypto.randomUUID(), kind: 'bookmark', docId: doc.id, locator, createdAt: now, updatedAt: now }
  upsertLocal(bookmark)
  await persist(lumen.annotations.save(bookmark))
}

// --------------------------------------------------------------------- search

export function openSearch(query?: string) {
  set((state) => ({ panel: 'search', searchFocus: state.searchFocus + 1 }))
  if (query !== undefined) void runSearch(query, get().search.options)
}

export async function runSearch(query: string, options: SearchOptions) {
  const { view } = get()
  if (!view) return
  searchAbort?.abort()
  view.clearSearch()
  const abort = new AbortController()
  searchAbort = abort
  const text = query.trim()
  set({ search: { query, options, hits: [], progress: text ? 0 : 1, current: -1 } })
  if (!text) return
  try {
    for await (const step of view.search(text, options, abort.signal)) {
      if (abort.signal.aborted) return
      const hits = get().search.hits.concat(step.hits).slice(0, MAX_SEARCH_HITS)
      set((state) => ({ search: { ...state.search, hits, progress: step.progress } }))
      if (hits.length >= MAX_SEARCH_HITS) break
    }
  } catch (error) {
    if (!abort.signal.aborted) throw error
  } finally {
    if (searchAbort === abort) {
      abort.abort()
      set((state) => ({ search: { ...state.search, progress: 1 } }))
    }
  }
}

export async function showHit(index: number) {
  const { view, search } = get()
  const hit = search.hits[index]
  if (!view || !hit) return
  if (search.current < 0) rememberLeaving()
  set({ search: { ...search, current: index }, popover: null })
  await view.showSearchHit(hit)
}

/** Enter goes to the next hit after the one shown, or after the reading position for the first one. */
export function stepHit(direction: 1 | -1) {
  const { search, position, view } = get()
  const count = search.hits.length
  if (count === 0 || !view) return
  let index: number
  if (search.current >= 0) {
    index = (search.current + direction + count) % count
  } else {
    const here = position?.locator
    const after = here ? search.hits.findIndex((hit) => view.compare(hit.locator, here) >= 0) : 0
    index = direction === 1 ? (after < 0 ? 0 : after) : (after <= 0 ? count - 1 : after - 1)
  }
  void showHit(index)
}

export function closeSearch() {
  searchAbort?.abort()
  searchAbort = null
  get().view?.clearSearch()
  set({ search: { ...emptySearch, options: get().search.options } })
}
