import '@foliate/view.js'
import { compare as compareCfi } from '@foliate/epubcfi.js'
import { Overlayer } from '@foliate/overlayer.js'
import type { FoliateLocation, FoliateTocItem, View } from '@foliate/view.js'
import { QUOTE_CONTEXT_CHARS, type HighlightColor, type Locator, type Theme } from '@shared/model'
import { THEME_CHROME } from '@shared/theme'
import { CURRENT_HIT_FILL, HIGHLIGHT_FILL } from '../../palette'
import { Emitter } from '../emitter'
import type {
  Appearance,
  BookSource,
  DocumentView,
  DocumentViewEvents,
  FormatAdapter,
  HighlightMark,
  NavigationTarget,
  SearchHit,
  SearchOptions,
  SearchProgress,
  TextSelection,
  TextUnits,
  TocItem,
  ZoomCommand,
} from '../types'
import { WheelPager } from '../wheelPager'
import { snapSelectionToWords } from '../words'

export const foliateAdapter: FormatAdapter = {
  async open(source, host) {
    return FoliateDocumentView.open(source, host)
  },
}

const ZOOM_STEP = 1.2

class FoliateDocumentView extends Emitter<DocumentViewEvents> implements DocumentView {
  readonly #view: View
  readonly #host: HTMLElement
  readonly #abort = new AbortController()
  readonly #tocIds = new Map<string, string>()
  readonly #tocHrefs = new Map<string, string>()
  readonly #wheel = new WheelPager((forward) => {
    if (forward) void this.next()
    else void this.prev()
    this.emit('turn', forward ? 1 : -1)
  })
  readonly toc: TocItem[]
  readonly metadata
  readonly capabilities
  readonly direction

  /** Highlights by anchor (CFI); the overlay draws whatever is in here. */
  #marks = new Map<string, HighlightMark>()
  #currentHit: string | undefined
  #selectionShown = false
  #appearance: Appearance | undefined
  #zoom = 1

  private constructor(host: HTMLElement, view: View, fileName: string) {
    super()
    this.#host = host
    this.#view = view
    const { book } = view
    this.metadata = {
      title: textOf(book.metadata?.title).trim() || fileName.replace(/\.[^.]+$/, ''),
      author: authorsOf(book.metadata?.author),
    }
    this.capabilities = { fontScale: !view.isFixedLayout, zoom: view.isFixedLayout }
    this.direction = book.dir === 'rtl' ? ('rtl' as const) : ('ltr' as const)
    this.toc = this.#buildToc(book.toc ?? [], '')

    const signal = this.#abort.signal
    // Books never run code: inline scripts are refused by the app's CSP, script files are not loaded.
    book.transformTarget?.addEventListener(
      'load',
      (e) => {
        const detail = (e as CustomEvent<{ isScript: boolean; allow: boolean }>).detail
        if (detail.isScript) detail.allow = false
      },
      { signal },
    )
    view.addEventListener('relocate', (e) => this.#onRelocate((e as CustomEvent<FoliateLocation>).detail), { signal })
    view.addEventListener('load', (e) => this.#onLoad((e as CustomEvent<{ doc: Document; index: number }>).detail.doc), { signal })
    view.addEventListener('create-overlay', () => this.#redrawMarks(), { signal })
    view.addEventListener('draw-annotation', (e) => this.#onDraw((e as CustomEvent).detail), { signal })
    view.addEventListener('show-annotation', (e) => this.#onShowAnnotation((e as CustomEvent).detail), { signal })
    view.addEventListener('link', () => this.#reportJump(), { signal })
    view.addEventListener('wheel', (e) => this.#onWheel(e), { signal, passive: false })
    view.renderer.addEventListener('zoom', (e) => this.#onZoom((e as CustomEvent<number>).detail), { signal })
  }

  static async open(source: BookSource, host: HTMLElement) {
    const response = await fetch(source.url)
    if (!response.ok) throw new Error(`Cannot read ${source.fileName}: ${response.status}`)
    const file = new File([await response.blob()], source.fileName)
    const view = document.createElement('foliate-view') as View
    view.className = 'lumen-foliate'
    host.append(view)
    try {
      await view.open(file)
    } catch (error) {
      view.remove()
      throw error
    }
    return new FoliateDocumentView(host, view, source.fileName)
  }

  #buildToc(items: FoliateTocItem[], prefix: string): TocItem[] {
    return items.map((item, i) => {
      const id = prefix ? `${prefix}.${i}` : String(i)
      this.#tocHrefs.set(id, item.href)
      if (!this.#tocIds.has(item.href)) this.#tocIds.set(item.href, id)
      return { id, label: item.label?.trim() ?? '', children: this.#buildToc(item.subitems ?? [], id) }
    })
  }

  // ---- lifecycle and navigation -------------------------------------------------------------

  async start(start?: Locator) {
    this.#applyAppearance()
    await this.#view.init({ lastLocation: start && (start.anchor || { fraction: start.fraction }) })
  }

  async goTo(target: NavigationTarget) {
    if ('tocId' in target) {
      const href = this.#tocHrefs.get(target.tocId)
      if (href) await this.#view.goTo(href)
    } else if ('fraction' in target) {
      await this.#view.goToFraction(target.fraction)
    } else {
      await this.#view.goTo(target.anchor)
    }
  }

  next() {
    return this.#view.next()
  }

  prev() {
    return this.#view.prev()
  }

  describe(fraction: number) {
    const fractions = this.#view.getSectionFractions()
    let index = 0
    while (index + 1 < fractions.length && fractions[index + 1] <= fraction) index++
    const section = this.#view.getProgressOf(index).tocItem?.label
    if (this.#view.isFixedLayout) return { section, page: String(index + 1) }
    const total = this.#view.lastLocation?.location?.total
    return { section, page: total ? String(Math.max(1, Math.round(fraction * total))) : undefined }
  }

  sectionFractions() {
    const fractions = this.#view.getSectionFractions()
    return (this.#view.book.toc ?? [])
      .map((item) => this.#view.resolveNavigation(item.href)?.index)
      .filter((index): index is number => index !== undefined && index > 0)
      .map((index) => fractions[index])
      .filter((f) => f !== undefined)
  }

  compare(a: Locator, b: Locator) {
    return compareCfi(a.anchor, b.anchor)
  }

  #reportJump() {
    const from = this.currentLocator()
    if (from) this.emit('jump', { from })
  }

  #onRelocate(location: FoliateLocation) {
    const locator = this.#locatorOf(location)
    const position = this.#positionOf(location)
    this.emit('relocate', {
      locator,
      tocId: location.tocItem?.href ? this.#tocIds.get(location.tocItem.href) : undefined,
      label: position ? `${position.current} / ${position.total}` : `${Math.round(locator.fraction * 100)}%`,
    })
  }

  /** Fixed-layout books count their pages (one per section); reflowable books count foliate's text-length locations. */
  #positionOf(location: FoliateLocation) {
    const count = this.#view.isFixedLayout ? location.section : location.location
    return count && { current: count.current + 1, total: count.total }
  }

  #locatorOf(location: FoliateLocation): Locator {
    // foliate divides by section sizes, which can be zero in books with empty sections.
    const fraction = Number.isFinite(location.fraction) ? Math.min(1, Math.max(0, location.fraction)) : 0
    const position = this.#positionOf(location)
    return {
      anchor: location.cfi,
      fraction,
      page: location.pageItem?.label ?? (position ? String(position.current) : undefined),
      section: location.tocItem?.label?.trim(),
    }
  }

  currentLocator() {
    const location = this.#view.lastLocation
    return location ? this.#locatorOf(location) : undefined
  }

  // ---- content documents --------------------------------------------------------------------

  /** Wires a newly loaded section document (an iframe) into the reader. */
  #onLoad(doc: Document) {
    const signal = this.#abort.signal
    // Key presses inside the book reach the reader's shortcuts as if typed in the window.
    doc.addEventListener(
      'keydown',
      (e) => {
        const forwarded = new KeyboardEvent('keydown', {
          key: e.key,
          code: e.code,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          repeat: e.repeat,
          bubbles: true,
          cancelable: true,
        })
        if (!this.#host.dispatchEvent(forwarded)) e.preventDefault()
      },
      { signal },
    )
    doc.addEventListener('pointerdown', () => this.#host.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })), { signal })
    // A file dragged in over the page announces itself to the window, which then takes the drag.
    doc.addEventListener(
      'dragenter',
      (e) => {
        const frame = doc.defaultView?.frameElement?.getBoundingClientRect()
        if (!frame) return
        const { dataTransfer } = e
        this.#host.dispatchEvent(new DragEvent('dragenter', { dataTransfer, clientX: frame.left + e.clientX, clientY: frame.top + e.clientY, bubbles: true }))
      },
      { signal },
    )
    doc.addEventListener('pointerup', () => this.#reportSelection(doc, true), { signal })
    doc.addEventListener('keyup', () => this.#reportSelection(doc, false), { signal })
    doc.addEventListener('wheel', (e) => this.#onWheel(e), { signal, passive: false })
  }

  #onWheel(event: WheelEvent) {
    if (event.ctrlKey || this.#appearance?.layout === 'scrolled' || this.#view.isFixedLayout) return
    this.#wheel.handle(event)
  }

  /** `byPointer`: a mouse selection snaps to whole words; keyboard selection stays exact. */
  #reportSelection(doc: Document, byPointer: boolean) {
    setTimeout(() => {
      if (byPointer) snapSelectionToWords(doc.getSelection())
      const selection = this.#readSelection(doc)
      if (!selection && !this.#selectionShown) return
      this.#selectionShown = !!selection
      this.emit('selection', selection)
    })
  }

  #readSelection(doc: Document): TextSelection | null {
    const selection = doc.getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null
    const range = selection.getRangeAt(0)
    const text = range.toString().replace(/\s+/g, ' ').trim()
    if (!text) return null
    const content = this.#view.renderer.getContents().find((c) => c.doc === doc)
    if (!content) return null

    const before = doc.createRange()
    before.setStart(doc.body ?? doc.documentElement, 0)
    before.setEnd(range.startContainer, range.startOffset)
    const after = doc.createRange()
    after.setStart(range.endContainer, range.endOffset)
    after.setEndAfter(doc.body?.lastChild ?? doc.documentElement)

    const progress = this.#view.getProgressOf(content.index, range)
    const current = this.currentLocator()
    return {
      locator: {
        anchor: this.#view.getCFI(content.index, range),
        fraction: current?.fraction ?? 0,
        page: progress.pageItem?.label ?? current?.page,
        section: progress.tocItem?.label?.trim(),
      },
      quote: {
        text,
        before: before.toString().replace(/\s+/g, ' ').slice(-QUOTE_CONTEXT_CHARS),
        after: after.toString().replace(/\s+/g, ' ').slice(0, QUOTE_CONTEXT_CHARS),
      },
      rect: toWindowRect(doc, range.getBoundingClientRect()),
    }
  }

  clearSelection() {
    this.#view.deselect()
    if (this.#selectionShown) {
      this.#selectionShown = false
      this.emit('selection', null)
    }
  }

  async visibleText() {
    const range = this.#view.lastLocation?.range
    if (range) return range.toString().trim()
    return this.#view.renderer
      .getContents()
      .map((c) => c.doc.body?.innerText ?? '')
      .join('\n\n')
      .trim()
  }

  // ---- text units ---------------------------------------------------------------------------

  /** Sections read from the book, not the screen; text is their body's text nodes in order, as a selection reads. */
  textUnits(): TextUnits {
    const sections = this.#view.book.sections
    const texts = new Map<number, Promise<SectionText>>()
    const sectionText = (index: number) => {
      let text = texts.get(index)
      if (!text) {
        text = readSection(sections[index]?.createDocument)
        texts.set(index, text)
      }
      return text
    }
    const locator = (index: number, within: number, range?: Range): Locator => {
      const fraction = this.#fractionIn(index, within)
      return { anchor: this.#view.getCFI(index, range), fraction, ...this.describe(fraction) }
    }
    return {
      count: sections.length,
      text: async (unit) => (await sectionText(unit)).text,
      unitOf: (old) => (old.anchor ? this.#view.resolveNavigation(old.anchor)?.index : undefined),
      locate: async (from, to) => {
        // A CFI range stays inside one section.
        if (from.unit !== to.unit) return undefined
        const section = await sectionText(from.unit)
        if (!section.doc) return undefined
        const range = section.doc.createRange()
        range.setStart(...section.pointAt(from.offset, false))
        range.setEnd(...section.pointAt(to.offset, true))
        return locator(from.unit, from.offset / Math.max(1, section.text.length), range)
      },
      positionAt: async (fraction) => {
        const fractions = this.#view.getSectionFractions()
        let index = 0
        while (index + 1 < sections.length && (fractions[index + 1] ?? 1) <= fraction) index++
        const start = fractions[index] ?? 0
        const within = Math.min(1, Math.max(0, (fraction - start) / Math.max(Number.EPSILON, (fractions[index + 1] ?? 1) - start)))
        const section = await sectionText(index)
        if (!section.doc || !section.text) return locator(index, 0)
        const range = section.doc.createRange()
        range.setStart(...section.pointAt(Math.round(within * section.text.length), false))
        range.collapse(true)
        return locator(index, within, range)
      },
    }
  }

  /** Book fraction at `within` (0..1) of section `index`. */
  #fractionIn(index: number, within: number) {
    const fractions = this.#view.getSectionFractions()
    const start = fractions[index] ?? 0
    const end = fractions[index + 1] ?? 1
    return Math.min(1, Math.max(0, start + (end - start) * within))
  }

  // ---- highlights and search ----------------------------------------------------------------

  setHighlights(marks: HighlightMark[]) {
    const next = new Map(marks.map((m) => [m.anchor, m]))
    for (const [anchor, mark] of this.#marks) {
      const updated = next.get(anchor)
      if (!updated || updated.color !== mark.color || updated.id !== mark.id) void this.#view.deleteAnnotation({ value: anchor })
    }
    const previous = this.#marks
    this.#marks = next
    for (const [anchor, mark] of next) {
      const old = previous.get(anchor)
      if (!old || old.color !== mark.color || old.id !== mark.id) void this.#view.addAnnotation({ value: anchor })
    }
  }

  /** A section's overlay was (re)created; draw the marks that fall in it. */
  #redrawMarks() {
    for (const anchor of this.#marks.keys()) void this.#view.addAnnotation({ value: anchor })
    if (this.#currentHit) void this.#view.addAnnotation({ value: this.#currentHit })
  }

  #onDraw({ draw, annotation }: { draw: (fn: unknown, options: unknown) => void; annotation: { value: string } }) {
    const mark = this.#marks.get(annotation.value)
    if (mark) draw(Overlayer.highlight, { color: HIGHLIGHT_FILL[mark.color as HighlightColor] })
    else if (annotation.value === this.#currentHit) draw(Overlayer.highlight, { color: CURRENT_HIT_FILL })
  }

  #onShowAnnotation({ value, range }: { value: string; range: Range }) {
    const mark = this.#marks.get(value)
    if (!mark) return
    const doc = range.startContainer.ownerDocument
    if (doc) this.emit('highlight-click', { id: mark.id, rect: toWindowRect(doc, range.getBoundingClientRect()) })
  }

  async *search(query: string, options: SearchOptions, signal: AbortSignal): AsyncIterable<SearchProgress> {
    this.clearSearch()
    const fractions = this.#view.getSectionFractions()
    const results = this.#view.search({
      query,
      matchCase: options.matchCase,
      matchWholeWords: options.wholeWords,
      matchDiacritics: false,
      draw: Overlayer.outline,
      drawOptions: { color: CURRENT_HIT_FILL, width: 2, radius: 2 },
    })
    let progress = 0
    try {
      for await (const result of results) {
        if (signal.aborted) return
        if (result === 'done') break
        if ('progress' in result) {
          progress = result.progress
          yield { hits: [], progress }
          continue
        }
        const hits = result.subitems.map(({ cfi, excerpt }) => {
          const index = this.#view.resolveNavigation(cfi)?.index ?? 0
          return {
            locator: { anchor: cfi, fraction: fractions[index] ?? progress, section: result.label?.trim() || undefined },
            excerpt: { before: excerpt.pre, match: excerpt.match, after: excerpt.post },
          }
        })
        yield { hits, progress }
      }
    } finally {
      await results.return(undefined)
    }
  }

  async showSearchHit(hit: SearchHit) {
    const previous = this.#currentHit
    this.#currentHit = hit.locator.anchor
    if (previous && !this.#marks.has(previous)) void this.#view.deleteAnnotation({ value: previous })
    await this.#view.goTo(hit.locator.anchor)
    if (!this.#marks.has(hit.locator.anchor)) void this.#view.addAnnotation({ value: hit.locator.anchor })
  }

  clearSearch() {
    this.#view.clearSearch()
    if (this.#currentHit && !this.#marks.has(this.#currentHit)) void this.#view.deleteAnnotation({ value: this.#currentHit })
    this.#currentHit = undefined
  }

  // ---- appearance -----------------------------------------------------------------------------

  setAppearance(appearance: Appearance) {
    this.#appearance = appearance
    this.#applyAppearance()
  }

  #applyAppearance() {
    const appearance = this.#appearance
    if (!appearance) return
    const renderer = this.#view.renderer
    this.#host.style.background = THEME_CHROME[appearance.theme].background
    // Fixed-layout pages are shown as published; only the surround follows the theme.
    if (this.#view.isFixedLayout) return
    renderer.setAttribute('flow', appearance.layout)
    renderer.setAttribute('animated', '')
    renderer.setAttribute('margin', '56px')
    renderer.setAttribute('gap', '6%')
    renderer.setAttribute('max-inline-size', '680px')
    renderer.setAttribute('max-column-count', '2')
    renderer.setStyles(themeCss(appearance.theme, appearance.fontScale))
  }

  zoom(command: ZoomCommand) {
    if (!this.#view.isFixedLayout) return
    if (command === 'in' || command === 'out') {
      const scale = command === 'in' ? this.#zoom * ZOOM_STEP : this.#zoom / ZOOM_STEP
      this.#view.renderer.setAttribute('zoom', String(scale))
    } else {
      this.#view.renderer.setAttribute('zoom', command)
    }
  }

  /** The renderer reports the scale it actually drew at, including the one a fit mode works out. */
  #onZoom(scale: number) {
    if (scale === this.#zoom) return
    this.#zoom = scale
    this.emit('zoom', Math.round(scale * 100))
  }

  async cover() {
    return (await this.#view.book.getCover?.()) ?? null
  }

  destroy() {
    this.#abort.abort()
    this.removeAllListeners()
    const { book } = this.#view
    this.#view.close()
    this.#view.remove()
    book?.destroy?.()
  }
}

/** Maps a rectangle inside a book iframe to window coordinates. */
/** A section's text and where each of its text nodes starts in it. */
interface SectionText {
  doc: Document | null
  text: string
  /** DOM point of text offset `offset`; `end` puts an offset on a node boundary at the end of the earlier node. */
  pointAt(offset: number, end: boolean): [Node, number]
}

async function readSection(createDocument: (() => Document | Promise<Document>) | undefined): Promise<SectionText> {
  const doc = createDocument ? await createDocument() : null
  const root = doc?.body ?? doc?.documentElement
  const nodes: Text[] = []
  const starts: number[] = []
  let text = ''
  if (doc && root) {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      starts.push(text.length)
      nodes.push(node as Text)
      text += (node as Text).data
    }
  }
  const pointAt = (offset: number, end: boolean): [Node, number] => {
    if (!nodes.length) return [root!, 0]
    let lo = 0
    let hi = nodes.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (end ? starts[mid] < offset : starts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return [nodes[lo], Math.min(Math.max(0, offset - starts[lo]), nodes[lo].length)]
  }
  return { doc, text, pointAt }
}

function toWindowRect(doc: Document, rect: DOMRect): DOMRect {
  const frame = doc.defaultView?.frameElement?.getBoundingClientRect()
  return new DOMRect(rect.x + (frame?.x ?? 0), rect.y + (frame?.y ?? 0), rect.width, rect.height)
}

function themeCss(theme: Theme, fontScale: number) {
  const { background, foreground } = THEME_CHROME[theme]
  const forceColors =
    theme === 'light'
      ? ''
      : `body *:not(img):not(svg):not(svg *) { color: inherit !important; background-color: transparent !important; border-color: currentColor !important; }`
  const link = theme === 'dark' ? '#8ab4f8' : theme === 'sepia' ? '#8a4b1d' : '#1a5fb4'
  return `
    html { color-scheme: ${theme === 'dark' ? 'dark' : 'light'}; background: ${background} !important; color: ${foreground} !important; }
    body { background: transparent !important; color: inherit !important; }
    a:any-link { color: ${link} !important; }
    ::selection { background: rgb(0 100 255 / 0.28); }
    ${theme === 'dark' ? 'img { filter: brightness(0.9); }' : ''}
    ${forceColors}
    html { font-size: ${fontScale}% !important; }
    p, li, blockquote, dd { line-height: 1.6; hyphens: auto; widows: 2; orphans: 2; }`
}

function textOf(value: string | Record<string, string> | undefined): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return value[navigator.language] ?? value.en ?? Object.values(value)[0] ?? ''
}

function authorsOf(value: unknown): string {
  const list = Array.isArray(value) ? value : value ? [value] : []
  return list
    .map((entry) => (typeof entry === 'string' ? entry : textOf((entry as { name?: string | Record<string, string> }).name)))
    .filter(Boolean)
    .join(', ')
}
