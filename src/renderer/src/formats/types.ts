import type { HighlightColor, Layout, Locator, Quote, Theme } from '@shared/model'

/**
 * The format layer. Each format family implements `FormatAdapter` and `DocumentView`; the
 * reader UI, notes, search and MCP bridge only ever talk to these interfaces.
 */

export interface FormatAdapter {
  /** Opens the book served at `url` inside `host`, which the view fills. */
  open(source: BookSource, host: HTMLElement): Promise<DocumentView>
}

export interface BookSource {
  url: string
  fileName: string
}

export interface BookMetadata {
  title: string
  author: string
}

export interface TocItem {
  id: string
  label: string
  /** Page label where the entry starts, for formats with pages. */
  page?: string
  children: TocItem[]
}

export interface Position {
  locator: Locator
  /** The TOC item the position falls in. */
  tocId?: string
  /** Compact position text for the status area, e.g. "12 / 340". */
  label: string
}

export interface TextSelection {
  locator: Locator
  quote: Quote
  /** Bounding box of the selection in window coordinates. */
  rect: DOMRect
}

export interface SearchOptions {
  matchCase: boolean
  wholeWords: boolean
}

export interface SearchHit {
  locator: Locator
  excerpt: { before: string; match: string; after: string }
}

export interface SearchProgress {
  /** New hits since the previous step, in document order. */
  hits: SearchHit[]
  /** Fraction of the document searched so far, 0..1. */
  progress: number
}

export interface HighlightMark {
  id: string
  anchor: string
  color: HighlightColor
}

export interface Appearance {
  theme: Theme
  layout: Layout
  /** Reflowable text size in percent. */
  fontScale: number
}

export type ZoomCommand = 'in' | 'out' | 'fit-width' | 'fit-page'

export interface Capabilities {
  /** Text size can change (reflowable formats). */
  fontScale: boolean
  /** Page zoom (fixed-layout formats). */
  zoom: boolean
}

export type NavigationTarget = { anchor: string } | { fraction: number } | { tocId: string }

/** A raw text offset inside one text unit (a PDF page, an EPUB section). */
export interface TextPoint {
  unit: number
  offset: number
}

/** The open document as consecutive units of plain text, for finding passages of an earlier version again. */
export interface TextUnits {
  readonly count: number
  /** The unit's text as a selection of it reads, so quotes taken from selections are found in it. */
  text(unit: number): Promise<string>
  /** Unit an anchor of an earlier version of this book points into, when the anchor tells. */
  unitOf(locator: Locator): number | undefined
  /** Highlight locator of the text from `from` to `to`; undefined when the format cannot mark it. */
  locate(from: TextPoint, to: TextPoint): Promise<Locator | undefined>
  /** Position locator at a fraction of the document. */
  positionAt(fraction: number): Promise<Locator>
}

export interface DocumentViewEvents {
  relocate: Position
  /** A text selection was made (or cleared, with null). */
  selection: TextSelection | null
  /** The user clicked a highlight. */
  'highlight-click': { id: string; rect: DOMRect }
  /** The user followed a link inside the document; `from` is where they were. */
  jump: { from: Locator }
  /** Page scale in percent after it changed (formats with zoom). */
  zoom: number
  /** The reader turned the page from inside the view (wheel or trackpad); 1 is forward. */
  turn: 1 | -1
}

export interface DocumentView {
  readonly metadata: BookMetadata
  readonly toc: TocItem[]
  readonly capabilities: Capabilities
  /** Reading direction; it decides which arrow key moves forward. */
  readonly direction: 'ltr' | 'rtl'

  on<K extends keyof DocumentViewEvents>(type: K, listener: (value: DocumentViewEvents[K]) => void): () => void

  /** Renders the first view; restores `start` when given, at its fraction when its anchor is empty. */
  start(start?: Locator): Promise<void>
  goTo(target: NavigationTarget): Promise<void>
  next(): Promise<void>
  prev(): Promise<void>
  /** Describes a position without moving there; used while scrubbing the progress bar. */
  describe(fraction: number): { section?: string; page?: string }
  /** Section boundaries as fractions, for progress-bar ticks. */
  sectionFractions(): number[]
  /** Reading order of two locators of this document: negative when `a` comes first. */
  compare(a: Locator, b: Locator): number

  search(query: string, options: SearchOptions, signal: AbortSignal): AsyncIterable<SearchProgress>
  /** Goes to a hit and marks it as the current one among the outlined hits. */
  showSearchHit(hit: SearchHit): Promise<void>
  clearSearch(): void

  /** Replaces the set of drawn highlights; unchanged marks are left alone. */
  setHighlights(marks: HighlightMark[]): void
  clearSelection(): void
  /** Locator of what is on screen now, for bookmarks. */
  currentLocator(): Locator | undefined
  visibleText(): Promise<string>
  /** The document's text, read independently of what is on screen; each call reads afresh. */
  textUnits(): TextUnits

  setAppearance(appearance: Appearance): void
  zoom(command: ZoomCommand): void
  cover(): Promise<Blob | null>
  destroy(): void
}
