/** A position in a document, understood by every layer above the format layer. */
export interface Locator {
  /** Format-owned precise position. Upper layers store and hand it back unchanged. */
  anchor: string
  /** Position in the whole document, 0..1. */
  fraction: number
  /** Human page label ("12", "xiv") when the format has pages. */
  page?: string
  /** Title of the enclosing section / chapter. */
  section?: string
}

export const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number]

export interface Quote {
  text: string
  /** Up to `QUOTE_CONTEXT_CHARS` characters of the text before and after the quote. */
  before: string
  after: string
}

export const QUOTE_CONTEXT_CHARS = 200

interface AnnotationBase {
  id: string
  docId: string
  locator: Locator
  /** Fingerprint of the file content `locator` was computed on; a different one means the locator is from another version. */
  anchoredTo: string
  createdAt: string
  updatedAt: string
}

export interface Highlight extends AnnotationBase {
  kind: 'highlight'
  quote: Quote
  color: HighlightColor
  /** Markdown note; empty for a plain highlight. */
  note: string
  /** The quote was not found in the current version of the book; `locator` still points into the old one. */
  unplaced?: true
}

export interface Bookmark extends AnnotationBase {
  kind: 'bookmark'
}

export type Annotation = Highlight | Bookmark

/** Where an annotation was found in a new version of its book: a new place, or for a highlight, nowhere. */
export type Relocation = { id: string; locator: Locator; quote?: Quote } | { id: string; unplaced: true }

export interface DocumentRecord {
  /** Stable book id; it stays when the book's file is replaced by a new version. */
  id: string
  /** Content fingerprint of the file at `filePath` as last seen. */
  fingerprint: string
  title: string
  author: string
  /** Lower-case file extension without the dot ("pdf", "epub"). */
  format: string
  filePath: string
  fileName: string
  size: number
  addedAt: string
  openedAt: string
  /** Last reading position; an empty anchor means only the fraction is known (the file changed since). */
  location?: Locator
  hasCover: boolean
  /** The user answered that this file is a book of its own, not a new version of a book with a similar name. */
  keptSeparate?: boolean
}

export type Theme = 'light' | 'sepia' | 'dark'
export type Layout = 'paginated' | 'scrolled'

export interface Settings {
  theme: Theme
  layout: Layout
  /** Reflowable text size in percent. */
  fontScale: number
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'light',
  layout: 'paginated',
  fontScale: 100,
}

/** What the user is reading right now, as reported by the reader UI. */
export interface ReadingContext {
  docId: string
  locator: Locator
  selection?: string
}

export interface McpStatus {
  url: string
  running: boolean
  error?: string
}
