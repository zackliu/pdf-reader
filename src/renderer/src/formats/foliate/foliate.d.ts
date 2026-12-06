/** Types for the parts of vendored foliate-js used by the foliate adapter. */

declare module '@foliate/overlayer.js' {
  export type DrawFunction = (rects: DOMRectList, options?: Record<string, unknown>) => SVGElement
  export class Overlayer {
    static highlight: DrawFunction
    static outline: DrawFunction
    static underline: DrawFunction
  }
}

declare module '@foliate/epubcfi.js' {
  /** Orders two CFIs by position in the book. */
  export function compare(a: string, b: string): number
}

declare module '@foliate/view.js' {
  import type { DrawFunction } from '@foliate/overlayer.js'

  export interface FoliateTocItem {
    label: string
    href: string
    subitems?: FoliateTocItem[]
  }

  export interface FoliateBook {
    metadata?: {
      title?: string | Record<string, string>
      author?: unknown
      language?: string | string[]
    }
    toc?: FoliateTocItem[]
    dir?: string
    rendition?: { layout?: string }
    sections: { linear?: string; createDocument?: () => Document | Promise<Document> }[]
    getCover?(): Promise<Blob | null>
    /** Revokes the blob URLs the book created for its sections and resources. */
    destroy?(): void
    /** EPUB: dispatches `load` with `{ isScript, allow }` before each resource is loaded. */
    transformTarget?: EventTarget
  }

  export interface FoliateLocation {
    fraction: number
    section?: { current: number; total: number }
    location?: { current: number; next: number; total: number }
    tocItem?: { label?: string; href?: string }
    pageItem?: { label?: string }
    cfi: string
    range?: Range
  }

  export interface FoliateRenderer extends HTMLElement {
    getContents(): { index: number; doc: Document; overlayer?: unknown }[]
    /** Reflowable renderer (paginator) only; the fixed-layout renderer shows pages as published. */
    setStyles(styles: string | [string, string]): void
    next(): Promise<void>
    prev(): Promise<void>
  }

  export interface FoliateSearchResult {
    label: string
    subitems: { cfi: string; excerpt: { pre: string; match: string; post: string } }[]
  }

  export interface FoliateAnnotation {
    value: string
    color?: string
  }

  export class View extends HTMLElement {
    book: FoliateBook
    renderer: FoliateRenderer
    isFixedLayout: boolean
    lastLocation: FoliateLocation | null
    open(book: string | File): Promise<void>
    close(): void
    init(options: { lastLocation?: string | { fraction: number }; showTextStart?: boolean }): Promise<void>
    goTo(target: string | number): Promise<unknown>
    goToFraction(fraction: number): Promise<void>
    next(): Promise<void>
    prev(): Promise<void>
    getCFI(index: number, range?: Range): string
    resolveNavigation(target: string): { index: number } | undefined
    getSectionFractions(): number[]
    getProgressOf(index: number, range?: Range): { tocItem?: { label?: string; href?: string }; pageItem?: { label?: string } }
    addAnnotation(annotation: FoliateAnnotation, remove?: boolean): Promise<unknown>
    deleteAnnotation(annotation: FoliateAnnotation): Promise<unknown>
    search(options: {
      query: string
      matchCase?: boolean
      matchWholeWords?: boolean
      matchDiacritics?: boolean
      draw?: DrawFunction
      drawOptions?: Record<string, unknown>
    }): AsyncGenerator<FoliateSearchResult | { progress: number } | 'done'>
    clearSearch(): void
    deselect(): void
  }
}
