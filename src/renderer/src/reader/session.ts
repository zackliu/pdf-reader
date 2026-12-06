import { createContext, useContext } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { Annotation, Bookmark, DocumentRecord, Highlight, HighlightColor, Locator, Relocation } from '@shared/model'
import type { DocumentView, NavigationTarget, Position, SearchHit, SearchOptions, TextSelection } from '../formats/types'
import { showToast, useApp } from '../app/store'
import { holdsHighlights, reanchor } from './reanchor'

const lumen = window.lumen

/** A search stops collecting hits here; the panel shows "2000+". */
export const MAX_SEARCH_HITS = 2000

const NOTE_SAVE_DELAY_MS = 400
/** Files whose annotations from an earlier version are being placed now, as `docId:fingerprint`. */
const placingFiles = new Set<string>()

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

export interface ReaderState {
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
  /** Annotation whose card the notes panel brings into view. */
  noteFocus: string | null
  /** Highlight armed from its card to be placed by hand; see `placingTarget`. */
  placing: string | null
  /** The reader has left the page the book opened at; the reading place is saved from then on. */
  moved: boolean
  /** The book this file was found to be a new version of, offered to take the file; see `ReaderSession.#findEarlierVersion`. */
  earlierVersion: EarlierVersion | null
}

export interface EarlierVersion {
  doc: DocumentRecord
  /** Highlights (with or without a note) that come along. */
  highlights: number
}

const emptySearch: SearchState = {
  query: '',
  options: { matchCase: false, wholeWords: false },
  hits: [],
  progress: 1,
  current: -1,
}

/** The way back, when the reader is somewhere other than where the last jump started. */
export function wayBack(state: Pick<ReaderState, 'back' | 'position'>) {
  return state.back && state.back.label !== state.position?.label ? state.back : null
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

/**
 * Where an annotation stands in the version of the book that is open: placed in it, not yet looked for in it
 * (pending, its locator is from an earlier version), or looked for and not found (unplaced).
 */
export function placement(annotation: Annotation, doc: DocumentRecord): 'placed' | 'pending' | 'unplaced' {
  if (annotation.anchoredTo !== doc.fingerprint) return 'pending'
  return annotation.kind === 'highlight' && annotation.unplaced ? 'unplaced' : 'placed'
}

/** Whether the annotation's locator points into the version of the book that is open. */
export function isPlaced(annotation: Annotation, doc: DocumentRecord) {
  return placement(annotation, doc) === 'placed'
}

/** The highlight armed for placing, while it is still not found in this version. */
export function placingTarget(state: Pick<ReaderState, 'placing' | 'annotations' | 'doc'>): Highlight | undefined {
  const { placing, annotations, doc } = state
  const target = placing ? annotations.find((a) => a.id === placing) : undefined
  return target?.kind === 'highlight' && doc && placement(target, doc) === 'unplaced' ? target : undefined
}

/** Where to go for an annotation: its exact spot when placed in this version, otherwise about as far into the book. */
export function annotationTarget(annotation: Annotation, doc: DocumentRecord): NavigationTarget {
  return isPlaced(annotation, doc) ? { anchor: annotation.locator.anchor } : { fraction: annotation.locator.fraction }
}

/** The text the reader has selected, if any. */
export function selectedText(state: Pick<ReaderState, 'popover'>) {
  return state.popover?.kind === 'selection' ? state.popover.selection.quote.text : undefined
}

/** Everything about one open book: position, annotations, panels, search. Each reading pane owns one. */
export class ReaderSession {
  readonly store = createStore<ReaderState>(() => ({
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
    noteFocus: null,
    placing: null,
    moved: false,
    earlierVersion: null,
  }))

  #searchAbort: AbortController | null = null
  /** Note text typed but not yet saved; saved when typing pauses, and at once when the editor or the book closes. */
  #pendingNote: { id: string; text: string; timer: ReturnType<typeof setTimeout> } | null = null
  readonly #turnListeners = new Set<(direction: 1 | -1) => void>()

  get state() {
    return this.store.getState()
  }

  #set(patch: Partial<ReaderState> | ((state: ReaderState) => Partial<ReaderState>)) {
    this.store.setState(patch)
  }

  // ---------------------------------------------------------------- lifecycle

  attach(doc: DocumentRecord, view: DocumentView, annotations: Annotation[]) {
    this.#set({
      doc,
      view,
      annotations: inReadingOrder(view, annotations),
      position: null,
      popover: null,
      back: null,
      zoom: null,
      search: emptySearch,
      moved: false,
      earlierVersion: null,
    })
    const offs = [
      view.on('relocate', (position) => {
        // The page, not the label: a label like "1–2 / 9" also changes while the first spread lays out.
        const moved = this.state.moved || (this.state.position !== null && pageOf(this.state.position) !== pageOf(position))
        this.#set((state) => ({
          position,
          moved,
          popover: state.popover?.kind === 'highlight' && state.popover.editNote ? state.popover : null,
          // Being back on the screen the jump started from makes the way back pointless.
          back: state.back?.label === position.label ? null : state.back,
        }))
        // A book only opened and closed keeps the place it had, and a new file stays new (see `versionCandidates`).
        if (moved) lumen.library.saveLocation(doc.id, doc.fingerprint, position.locator)
      }),
      view.on('selection', (selection) => this.#set({ popover: selection ? { kind: 'selection', selection } : null })),
      view.on('highlight-click', ({ id, rect }) => this.#set({ popover: { kind: 'highlight', id, rect, editNote: false } })),
      view.on('jump', ({ from }) => this.#set({ back: { locator: from, label: this.state.position?.label ?? '' } })),
      view.on('zoom', (zoom) => this.#set({ zoom })),
      view.on('turn', (direction) => this.#announceTurn(direction)),
    ]
    const offAnnotations = lumen.annotations.onChanged(async (docId) => {
      if (docId !== doc.id) return
      const stored = await lumen.annotations.list(doc.id)
      if (this.state.view === view) this.#set({ annotations: inReadingOrder(view, stored) })
    })
    // An answer given in the other pane showing this file answers here too.
    const offLibrary = lumen.library.onChanged((docs) => {
      if (this.state.earlierVersion && docs.find((d) => d.id === doc.id)?.keptSeparate) this.#set({ earlierVersion: null })
    })
    const reanchoring = new AbortController()
    void this.#reanchor(doc, view, annotations, reanchoring.signal)
    this.#findEarlierVersion(doc, view, reanchoring.signal).catch((error: unknown) => console.warn('Version check failed:', error))
    return () => {
      offLibrary()
      reanchoring.abort()
      void this.flushNote()
      for (const off of offs) off()
      offAnnotations()
      this.#searchAbort?.abort()
      this.#searchAbort = null
      this.#set({
        doc: null,
        view: null,
        position: null,
        annotations: [],
        popover: null,
        back: null,
        zoom: null,
        search: emptySearch,
        placing: null,
        moved: false,
        earlierVersion: null,
      })
    }
  }

  /**
   * Looks for the book this new file is a newer version of: among books with a similar name (not open in another
   * pane), the first whose highlights are found in this file with the text around them. Nothing shows while checking.
   */
  async #findEarlierVersion(doc: DocumentRecord, view: DocumentView, signal: AbortSignal) {
    const open = new Set(useApp.getState().panes.map((pane) => pane.book.doc.id))
    for (const candidate of await lumen.library.versionCandidates(doc.id)) {
      if (signal.aborted) return
      if (open.has(candidate.id)) continue
      const highlights = (await lumen.annotations.list(candidate.id)).filter((a): a is Highlight => a.kind === 'highlight')
      if (await holdsHighlights(highlights, view.textUnits(), signal)) {
        if (!signal.aborted) this.#set({ earlierVersion: { doc: candidate, highlights: highlights.length } })
        return
      }
    }
  }

  /** The reader's answer that this file is a book of its own; it is not asked again. */
  async keepSeparate() {
    const { doc } = this.state
    this.#set({ earlierVersion: null })
    if (doc) await lumen.library.keepSeparate(doc.id)
  }

  /**
   * Finds annotations made on an earlier version of the file in this one, in the background. Places found so far are
   * kept when the book closes midway; the rest are looked for next time. Highlights not found are reported once.
   */
  async #reanchor(doc: DocumentRecord, view: DocumentView, annotations: Annotation[], signal: AbortSignal) {
    const pending = annotations.filter((a) => placement(a, doc) === 'pending')
    // Two panes on the same file share the work: the other pane takes the places from the library when they arrive.
    const key = `${doc.id}:${doc.fingerprint}`
    if (!pending.length || placingFiles.has(key)) return
    placingFiles.add(key)
    let results: Relocation[]
    try {
      results = await reanchor(pending, view.textUnits(), signal)
      if (results.length) await lumen.annotations.relocate(doc.id, doc.fingerprint, results)
    } catch (error) {
      if (!signal.aborted) showToast(`Couldn't place notes in this version: ${error instanceof Error ? error.message : String(error)}`)
      return
    } finally {
      placingFiles.delete(key)
    }
    const lost = results.filter((r) => 'unplaced' in r)
    if (signal.aborted || !lost.length) return
    const count = `${lost.length} highlight${lost.length > 1 ? 's' : ''} not found in this version`
    const split = useApp.getState().panes.length > 1
    showToast(split ? `${doc.title} · ${count}` : count, { label: 'Show', run: () => this.showNote(lost[0].id) })
  }

  // --------------------------------------------------------------- navigation

  /** A page turn the reader asked for: keys, page-edge buttons, wheel. Linked panes follow these. */
  turn(direction: 1 | -1) {
    this.follow(direction)
    this.#announceTurn(direction)
  }

  /** Turns the page without announcing it, for a pane following another one. */
  follow(direction: 1 | -1) {
    const { view } = this.state
    if (direction === 1) void view?.next()
    else void view?.prev()
  }

  onTurn(listener: (direction: 1 | -1) => void) {
    this.#turnListeners.add(listener)
    return () => void this.#turnListeners.delete(listener)
  }

  #announceTurn(direction: 1 | -1) {
    for (const listener of this.#turnListeners) listener(direction)
  }

  /**
   * Remembers the screen a jump leaves. The way back is offered only while the reader is on another
   * screen (see `wayBack`); returning to that screen by any means forgets it.
   */
  #rememberLeaving() {
    const { view, position } = this.state
    const locator = view?.currentLocator()
    if (locator && position) this.#set({ back: { locator, label: position.label } })
  }

  /** Every jump the reader asks for remembers where it came from, so one click brings them back. */
  async navigate(target: NavigationTarget, rememberFrom = true) {
    const { view } = this.state
    if (!view) return
    if (rememberFrom) this.#rememberLeaving()
    this.#set({ popover: null })
    await view.goTo(target)
  }

  async goBack() {
    const { view } = this.state
    const back = wayBack(this.state)
    if (!view || !back) return
    this.#set({ back: null, popover: null })
    await view.goTo({ anchor: back.locator.anchor })
  }

  dismissBack() {
    this.#set({ back: null })
  }

  revealAnnotation(id: string) {
    const { annotations, doc } = this.state
    const annotation = annotations.find((a) => a.id === id)
    if (annotation && doc) void this.navigate(annotationTarget(annotation, doc))
  }

  /** Opens the notes panel at an annotation's card. */
  showNote(id: string) {
    this.#set({ panel: 'notes', noteFocus: id })
  }

  /** Arms placing a highlight not found in this version: the next text selection offers to put it there. */
  startPlacing(id: string) {
    this.#set({ placing: id })
  }

  stopPlacing() {
    this.#set({ placing: null })
  }

  /** For a highlight not found in this version, an outside request to show it opens its card, armed for placing. */
  offerPlacing(id: string) {
    const { annotations, doc } = this.state
    const annotation = annotations.find((a) => a.id === id)
    if (!annotation || !doc || placement(annotation, doc) !== 'unplaced') return
    this.startPlacing(id)
    this.showNote(id)
  }

  noteShown() {
    this.#set({ noteFocus: null })
  }

  toggleToc(open = !this.state.toc) {
    this.#set({ toc: open })
  }

  togglePanel(panel: Panel) {
    const open = this.state.panel === panel
    if (panel === 'search' && open) this.closeSearch()
    this.#set({ panel: open ? null : panel })
  }

  closePopover() {
    if (this.state.popover?.kind === 'selection') this.state.view?.clearSelection()
    this.#set({ popover: null })
  }

  // -------------------------------------------------------------- annotations

  #upsertLocal(annotation: Annotation) {
    const view = this.state.view
    if (!view) return
    this.#set((state) => ({
      annotations: inReadingOrder(view, [...state.annotations.filter((a) => a.id !== annotation.id), annotation]),
    }))
  }

  /** Annotation edits show at once; a failed write is reported and the list returns to what is actually stored. */
  async #persist(write: Promise<unknown>) {
    try {
      await write
    } catch (error) {
      showToast(`Couldn't save: ${error instanceof Error ? error.message : String(error)}`)
      const { doc, view } = this.state
      if (doc && view) this.#set({ annotations: inReadingOrder(view, await lumen.annotations.list(doc.id)) })
    }
  }

  async createHighlight(selection: TextSelection, color: HighlightColor, editNote: boolean) {
    const { doc, view } = this.state
    if (!doc || !view) return
    const now = new Date().toISOString()
    const highlight: Highlight = {
      id: crypto.randomUUID(),
      kind: 'highlight',
      docId: doc.id,
      locator: selection.locator,
      anchoredTo: doc.fingerprint,
      quote: selection.quote,
      color,
      note: '',
      createdAt: now,
      updatedAt: now,
    }
    this.#upsertLocal(highlight)
    view.clearSelection()
    this.#set({ popover: editNote ? { kind: 'highlight', id: highlight.id, rect: selection.rect, editNote: true } : null })
    await this.#persist(lumen.annotations.add(highlight))
  }

  async updateHighlight(id: string, patch: Partial<Pick<Highlight, 'color' | 'note'>>) {
    const current = this.state.annotations.find((a): a is Highlight => a.id === id && a.kind === 'highlight')
    if (!current) return
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() }
    this.#upsertLocal(next)
    await this.#persist(lumen.annotations.update(current.docId, id, patch))
  }

  /** Puts the highlight armed for placing on the selected text; it keeps its colour and note. */
  async placeHighlight(selection: TextSelection) {
    const { doc, view } = this.state
    const highlight = placingTarget(this.state)
    if (!doc || !view || !highlight) return
    const placed: Highlight = { ...highlight, locator: selection.locator, quote: selection.quote, anchoredTo: doc.fingerprint }
    delete placed.unplaced
    this.#upsertLocal(placed)
    view.clearSelection()
    this.#set((state) => ({ popover: null, placing: null, noteFocus: state.panel === 'notes' ? placed.id : state.noteFocus }))
    await this.#persist(lumen.annotations.relocate(doc.id, doc.fingerprint, [{ id: placed.id, locator: placed.locator, quote: placed.quote }]))
  }

  draftNote(id: string, text: string) {
    if (this.#pendingNote && this.#pendingNote.id !== id) void this.flushNote()
    if (this.#pendingNote) clearTimeout(this.#pendingNote.timer)
    this.#pendingNote = { id, text, timer: setTimeout(() => void this.flushNote(), NOTE_SAVE_DELAY_MS) }
  }

  /** Saves the note being typed now; resolves once it is stored. */
  async flushNote() {
    const note = this.#pendingNote
    if (!note) return
    clearTimeout(note.timer)
    this.#pendingNote = null
    await this.updateHighlight(note.id, { note: note.text })
  }

  async removeAnnotation(id: string) {
    const { doc, popover } = this.state
    if (!doc) return
    this.#set((state) => ({
      annotations: state.annotations.filter((a) => a.id !== id),
      popover: popover?.kind === 'highlight' && popover.id === id ? null : popover,
      placing: state.placing === id ? null : state.placing,
    }))
    await this.#persist(lumen.annotations.remove(doc.id, id))
  }

  async toggleBookmark() {
    const { doc, view, annotations, position } = this.state
    if (!doc || !view) return
    const existing = bookmarkAt(annotations, position)
    if (existing) return this.removeAnnotation(existing.id)
    const locator = view.currentLocator()
    if (!locator) return
    const now = new Date().toISOString()
    const bookmark: Bookmark = { id: crypto.randomUUID(), kind: 'bookmark', docId: doc.id, locator, anchoredTo: doc.fingerprint, createdAt: now, updatedAt: now }
    this.#upsertLocal(bookmark)
    await this.#persist(lumen.annotations.add(bookmark))
  }

  // ------------------------------------------------------------------- search

  openSearch(query?: string) {
    this.#set((state) => ({ panel: 'search', searchFocus: state.searchFocus + 1 }))
    if (query !== undefined) void this.runSearch(query, this.state.search.options)
  }

  async runSearch(query: string, options: SearchOptions) {
    const { view } = this.state
    if (!view) return
    this.#searchAbort?.abort()
    view.clearSearch()
    const abort = new AbortController()
    this.#searchAbort = abort
    const text = query.trim()
    this.#set({ search: { query, options, hits: [], progress: text ? 0 : 1, current: -1 } })
    if (!text) return
    try {
      for await (const step of view.search(text, options, abort.signal)) {
        if (abort.signal.aborted) return
        const hits = this.state.search.hits.concat(step.hits).slice(0, MAX_SEARCH_HITS)
        this.#set((state) => ({ search: { ...state.search, hits, progress: step.progress } }))
        if (hits.length >= MAX_SEARCH_HITS) break
      }
    } catch (error) {
      if (!abort.signal.aborted) throw error
    } finally {
      if (this.#searchAbort === abort) {
        abort.abort()
        this.#set((state) => ({ search: { ...state.search, progress: 1 } }))
      }
    }
  }

  async showHit(index: number) {
    const { view, search } = this.state
    const hit = search.hits[index]
    if (!view || !hit) return
    if (search.current < 0) this.#rememberLeaving()
    this.#set({ search: { ...search, current: index }, popover: null })
    await view.showSearchHit(hit)
  }

  /** Enter goes to the next hit after the one shown, or after the reading position for the first one. */
  stepHit(direction: 1 | -1) {
    const { search, position, view } = this.state
    const count = search.hits.length
    if (count === 0 || !view) return
    let index: number
    if (search.current >= 0) {
      index = (search.current + direction + count) % count
    } else {
      const here = position?.locator
      const after = here ? search.hits.findIndex((hit) => view.compare(hit.locator, here) >= 0) : 0
      index = direction === 1 ? (after < 0 ? 0 : after) : after <= 0 ? count - 1 : after - 1
    }
    void this.showHit(index)
  }

  closeSearch() {
    this.#searchAbort?.abort()
    this.#searchAbort = null
    this.state.view?.clearSearch()
    this.#set({ search: { ...emptySearch, options: this.state.search.options } })
  }
}

function pageOf(position: Position) {
  return position.locator.page ?? position.label
}

function inReadingOrder(view: DocumentView, annotations: Annotation[]) {
  return annotations.sort((a, b) => view.compare(a.locator, b.locator))
}

export const SessionContext = createContext<ReaderSession | null>(null)

/** The session of the pane a component sits in. */
export function useSession() {
  const session = useContext(SessionContext)
  if (!session) throw new Error('useSession outside a reading pane')
  return session
}

export function useReader<T>(selector: (state: ReaderState) => T): T {
  return useStore(useSession().store, selector)
}
