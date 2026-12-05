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
  before: string
  after: string
}

interface AnnotationBase {
  id: string
  docId: string
  locator: Locator
  createdAt: string
  updatedAt: string
}

export interface Highlight extends AnnotationBase {
  kind: 'highlight'
  quote: Quote
  color: HighlightColor
  /** Markdown note; empty for a plain highlight. */
  note: string
}

export interface Bookmark extends AnnotationBase {
  kind: 'bookmark'
}

export type Annotation = Highlight | Bookmark

export interface DocumentRecord {
  id: string
  title: string
  author: string
  /** Lower-case file extension without the dot ("pdf", "epub"). */
  format: string
  filePath: string
  fileName: string
  size: number
  addedAt: string
  openedAt: string
  /** Last reading position. */
  location?: Locator
  hasCover: boolean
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
