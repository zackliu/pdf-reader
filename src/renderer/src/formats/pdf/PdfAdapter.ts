import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions, TextLayer } from 'pdfjs-dist'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import type { TextItem } from 'pdfjs-dist/types/src/display/api'
import { EventBus, LinkTarget, PDFLinkService, PDFViewer, ScrollMode, SpreadMode } from 'pdfjs-dist/web/pdf_viewer.mjs'
import 'pdfjs-dist/web/pdf_viewer.css'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { QUOTE_CONTEXT_CHARS, type HighlightColor, type Locator } from '@shared/model'
import { HIGHLIGHT_FILL } from '../../palette'
import { Emitter } from '../emitter'
import { WheelPager } from '../wheelPager'
import { snapSelectionToWords } from '../words'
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
  TextPoint,
  TextSelection,
  TextUnits,
  TocItem,
  ZoomCommand,
} from '../types'
import { decodeAnchor, encodeAnchor, roundRect, type PdfSegment } from './anchor'
import { mergeLineRects, normalizeRect, topOf, type Rect } from './geometry'
import { excerptOf, findMatches, PageText, type TextMatch } from './pageText'
import { nextToDrawAhead, type VisibleRange } from './readAhead'
import './pdf.css'

GlobalWorkerOptions.workerSrc = workerUrl

export const pdfAdapter: FormatAdapter = {
  async open(source, host) {
    return PdfDocumentView.open(source, host)
  },
}

interface OutlineEntry {
  id: string
  label: string
  dest: unknown
  /** 1-based page the entry points to. */
  page: number
  depth: number
}

/** pdf.js page view members this adapter relies on. */
interface PageView {
  id: number
  div: HTMLDivElement
  viewport: { width: number; height: number; convertToPdfPoint(x: number, y: number): number[]; convertToViewportPoint(x: number, y: number): number[] }
  textLayer: { div: HTMLDivElement } | null
  pdfPage: { view: number[] } | null
}

interface VisiblePage {
  id: number
  y: number
  view: PageView
}

interface SearchMark {
  match: TextMatch
  /** PDF-space rectangles, resolved once the page's text layer exists. */
  rects?: Rect[]
}

const WIDE_SPREAD_RATIO = 1.35
/** Text at least this share of the largest size on page 1 belongs to the title. */
const TITLE_HEIGHT_SHARE = 0.95

/** "attention_is-all.you-need.pdf" → "attention is all you need". */
function prettyFileStem(fileName: string) {
  return fileName.replace(/\.[^.]+$/, '').replace(/[_.-]+/g, ' ').trim()
}

type PdfPointMapper = Pick<PageView['viewport'], 'convertToPdfPoint'>

function toPdfRect(viewport: PdfPointMapper, origin: DOMRect, r: DOMRect): Rect {
  const [x1, y1] = viewport.convertToPdfPoint(r.left - origin.left, r.top - origin.top)
  const [x2, y2] = viewport.convertToPdfPoint(r.right - origin.left, r.bottom - origin.top)
  return normalizeRect(x1, y1, x2, y2)
}

/** PDF-space line boxes of `match` in a text layer whose page box starts at `origin` on screen. */
function rectsOfText(viewport: PdfPointMapper, origin: DOMRect, spans: HTMLElement[], text: PageText, match: TextMatch): Rect[] {
  const from = text.positionOf(match.start)
  const to = text.positionOf(match.end)
  const rects: Rect[] = []
  for (let item = from.item; item <= to.item; item++) {
    const node = spans[item]?.firstChild
    if (!node || node.nodeType !== Node.TEXT_NODE) continue
    const length = (node.textContent ?? '').length
    const range = document.createRange()
    range.setStart(node, Math.min(item === from.item ? from.offset : 0, length))
    range.setEnd(node, Math.min(item === to.item ? to.offset : length, length))
    for (const r of range.getClientRects()) rects.push(toPdfRect(viewport, origin, r))
  }
  return mergeLineRects(rects)
}

/** Fraction of the page box `box` above PDF y `top`. */
function fractionAbove(box: number[], top: number) {
  return Math.min(Math.max((box[3] - top) / (box[3] - box[1]), 0), 1)
}

class PdfDocumentView extends Emitter<DocumentViewEvents> implements DocumentView {
  readonly capabilities = { fontScale: false, zoom: true }
  readonly direction = 'ltr' as const
  metadata = { title: '', author: '' }
  toc: TocItem[] = []

  readonly #container: HTMLDivElement
  readonly #task: PDFDocumentLoadingTask
  readonly #doc: PDFDocumentProxy
  readonly #bus = new EventBus()
  readonly #links: PDFLinkService
  readonly #viewer: PDFViewer
  readonly #abort = new AbortController()
  readonly #resize: ResizeObserver

  #outline: OutlineEntry[] = []
  #pageLabels: string[] | null = null
  #texts = new Map<number, Promise<PageText>>()
  #appearance: Appearance | undefined
  #scale: string = 'page-fit'
  #position: Locator | undefined
  #highlights = new Map<number, { id: string; color: HighlightColor; rects: Rect[] }[]>()
  #search = new Map<number, SearchMark[]>()
  #currentHit: { page: number; start: number } | undefined
  #internalNavigation = false
  #selectionShown = false
  readonly #wheel = new WheelPager((forward) => {
    // At the first or last page the wheel moves nothing, so there is no turn for a linked pane to follow.
    const moved = forward ? this.#viewer.nextPage() : this.#viewer.previousPage()
    if (moved) this.emit('turn', forward ? 1 : -1)
  })

  private constructor(host: HTMLElement, task: PDFDocumentLoadingTask, doc: PDFDocumentProxy) {
    super()
    this.#task = task
    this.#doc = doc
    this.#container = document.createElement('div')
    this.#container.className = 'lumen-pdf'
    this.#container.tabIndex = -1
    const viewerDiv = document.createElement('div')
    viewerDiv.className = 'pdfViewer'
    this.#container.append(viewerDiv)
    host.append(this.#container)

    this.#links = new PDFLinkService({ eventBus: this.#bus, externalLinkTarget: LinkTarget.BLANK })
    this.#viewer = new PDFViewer({
      container: this.#container,
      viewer: viewerDiv,
      eventBus: this.#bus,
      linkService: this.#links,
      removePageBorders: true,
      annotationMode: AnnotationMode.ENABLE,
      annotationEditorMode: AnnotationEditorType.DISABLE,
    })
    this.#links.setViewer(this.#viewer)
    this.#drawAheadWhenIdle()
    this.#interceptLinkNavigation()

    this.#bus.on('pagerendered', ({ pageNumber }: { pageNumber: number }) => this.#drawPage(pageNumber))
    this.#bus.on('textlayerrendered', ({ pageNumber }: { pageNumber: number }) => this.#drawPage(pageNumber))
    this.#bus.on('updateviewarea', () => this.#onViewChanged())
    this.#bus.on('scalechanging', ({ scale }: { scale: number }) => this.emit('zoom', Math.round(scale * 100)))

    const signal = this.#abort.signal
    this.#container.addEventListener('pointerup', (e) => this.#onPointerUp(e), { signal })
    this.#container.addEventListener('keyup', () => this.#reportSelection(false), { signal })
    this.#container.addEventListener('wheel', (e) => this.#onWheel(e), { signal, passive: false })
    this.#resize = new ResizeObserver(() => this.#fit())
    this.#resize.observe(this.#container)
  }

  static async open(source: BookSource, host: HTMLElement) {
    const task = getDocument({
      url: source.url,
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/',
      iccUrl: '/pdfjs/iccs/',
      disableAutoFetch: true,
      enableHWA: true,
    })
    const doc = await task.promise.catch(async (error: unknown) => {
      await task.destroy()
      throw error
    })
    const view = new PdfDocumentView(host, task, doc)
    try {
      await view.#load(source.fileName)
    } catch (error) {
      view.destroy()
      throw error
    }
    return view
  }

  async #load(fileName: string) {
    const [meta, outline, labels] = await Promise.all([
      this.#doc.getMetadata().catch(() => undefined),
      this.#doc.getOutline(),
      this.#doc.getPageLabels(),
    ])
    const info = (meta?.info ?? {}) as { Title?: string; Author?: string }
    this.metadata = {
      title: info.Title?.trim() || (await this.#titleOnFirstPage()) || prettyFileStem(fileName),
      author: info.Author?.trim() ?? '',
    }
    this.#pageLabels = labels
    this.toc = await this.#loadOutline(outline ?? [])
    this.#links.setDocument(this.#doc)
    this.#viewer.setDocument(this.#doc)
    if (labels) this.#viewer.setPageLabels(labels)
  }

  /** Without a stored title, the largest upright text on page 1 is the title a reader sees. */
  async #titleOnFirstPage(): Promise<string | undefined> {
    const content = await (await this.#doc.getPage(1)).getTextContent()
    const items = content.items.filter(
      (i): i is TextItem => 'str' in i && !!i.str.trim() && i.transform[1] === 0 && i.transform[2] === 0,
    )
    const largest = Math.max(0, ...items.map((i) => i.height))
    const title = items
      .filter((i) => i.height >= largest * TITLE_HEIGHT_SHARE)
      .map((i) => i.str.trim())
      .join(' ')
      .replace(/\s+/g, ' ')
    return title.length >= 4 && title.length <= 200 ? title : undefined
  }

  async #loadOutline(items: { title: string; dest: unknown; items: unknown[] }[]) {
    const entries: OutlineEntry[] = []
    const build = async (list: typeof items, prefix: string, depth: number): Promise<TocItem[]> => {
      const result: TocItem[] = []
      for (const [i, item] of list.entries()) {
        const id = prefix ? `${prefix}.${i}` : String(i)
        const page = await this.#pageOfDest(item.dest)
        // Entries are recorded parent-first, so later equal-page entries are the deeper ones.
        if (page) entries.push({ id, label: item.title, dest: item.dest, page, depth })
        const children = await build(item.items as typeof items, id, depth + 1)
        result.push({ id, label: item.title, page: page ? this.#pageLabel(page) : undefined, children })
      }
      return result
    }
    const toc = await build(items, '', 0)
    this.#outline = entries
    return toc
  }

  async #pageOfDest(dest: unknown): Promise<number | undefined> {
    try {
      const explicit = typeof dest === 'string' ? await this.#doc.getDestination(dest) : dest
      if (!Array.isArray(explicit)) return undefined
      const ref = explicit[0]
      const index = Number.isInteger(ref) ? (ref as number) : await this.#doc.getPageIndex(ref)
      return index + 1
    } catch {
      return undefined
    }
  }

  /**
   * pdf.js draws only the visible pages and the next screen. Once those are done, the queue keeps drawing
   * further ahead so quick page turns land on finished pages.
   */
  #drawAheadWhenIdle() {
    const viewer = this.#viewer
    const queue = viewer.renderingQueue!
    const nearest = queue.getHighestPriority.bind(queue)
    queue.getHighestPriority = (visible, views, forward, ...rest) => {
      const range = visible as VisibleRange
      // pdf.js keeps max(10, 2 × visible + 1) pages drawn (PDFViewer.update).
      const cache = { views: [...viewer.getCachedPageViews()], size: Math.max(10, 2 * range.views.length + 1) }
      return nearest(visible, views, forward, ...rest) ?? nextToDrawAhead(range, views, forward, (view) => queue.isViewFinished(view), cache)
    }
  }

  /** Link clicks inside the document report where the reader was, so the UI can offer a way back. */
  #interceptLinkNavigation() {
    const links = this.#links
    const goToDestination = links.goToDestination.bind(links)
    const goToPage = links.goToPage.bind(links)
    links.goToDestination = async (dest) => {
      this.#reportJump()
      return goToDestination(dest)
    }
    links.goToPage = (page) => {
      this.#reportJump()
      goToPage(page)
    }
  }

  #reportJump() {
    if (!this.#internalNavigation && this.#position) this.emit('jump', { from: this.#position })
  }

  async #navigate(action: () => unknown) {
    this.#internalNavigation = true
    try {
      await action()
    } finally {
      this.#internalNavigation = false
    }
  }

  // ---- lifecycle and navigation -------------------------------------------------------------

  async start(start?: Locator) {
    await new Promise<void>((resolve) => {
      if (this.#viewer.pagesCount && this.#viewer.getPageView(0)) resolve()
      else this.#bus.on('pagesinit', () => resolve(), { once: true })
    })
    this.#applyLayout()
    if (start) await this.goTo(start.anchor ? { anchor: start.anchor } : { fraction: start.fraction })
    this.#onViewChanged()
  }

  async goTo(target: NavigationTarget) {
    if ('tocId' in target) {
      const entry = this.#outline.find((e) => e.id === target.tocId)
      if (entry) await this.#navigate(() => this.#links.goToDestination(entry.dest as string))
      return
    }
    if ('fraction' in target) {
      const { page, within } = this.#pageAt(target.fraction)
      this.#showPage(page, within)
      return
    }
    const anchor = decodeAnchor(target.anchor)
    if (!anchor) return
    const first = anchor.segs?.[0]?.r
    const top = anchor.top ?? (first?.length ? topOf(first) : anchor.t && (await this.#pageText(anchor.p)).topOf(anchor.t[0]))
    this.#showPage(anchor.p, undefined, top === undefined ? undefined : top + 24)
  }

  /** Shows `page`; in continuous layout, scrolls to fraction `within` of it or to PDF y `top`. */
  #showPage(page: number, within?: number, top?: number) {
    const pageNumber = Math.min(Math.max(1, page), this.#doc.numPages)
    if (top !== undefined && this.#scrolled) {
      this.#viewer.scrollPageIntoView({ pageNumber, destArray: [null, { name: 'XYZ' }, null, top, null], allowNegativeOffset: true })
      return
    }
    this.#viewer.scrollPageIntoView({ pageNumber })
    if (within && this.#scrolled) {
      this.#container.scrollTop += within * this.#pageView(pageNumber).div.offsetHeight
    }
  }

  async next() {
    this.#viewer.nextPage()
  }

  async prev() {
    this.#viewer.previousPage()
  }

  #pageAt(fraction: number) {
    const exact = Math.min(Math.max(fraction, 0), 0.999999) * this.#doc.numPages
    return { page: Math.floor(exact) + 1, within: exact - Math.floor(exact) }
  }

  describe(fraction: number) {
    const { page } = this.#pageAt(fraction)
    return { section: this.#sectionAt(page)?.label, page: this.#pageLabel(page) }
  }

  sectionFractions() {
    return this.#outline.filter((e) => e.depth === 0).map((e) => (e.page - 1) / this.#doc.numPages)
  }

  /** PDF fractions are exact page-and-height positions, so they order locators directly. */
  compare(a: Locator, b: Locator) {
    return a.fraction - b.fraction
  }

  #sectionAt(page: number): OutlineEntry | undefined {
    let found: OutlineEntry | undefined
    for (const entry of this.#outline) {
      if (entry.page <= page && (!found || entry.page >= found.page)) found = entry
    }
    return found
  }

  #pageLabel(page: number) {
    return this.#pageLabels?.[page - 1] || String(page)
  }

  #locatorFor(page: number, within: number, anchor: string): Locator {
    return {
      anchor,
      fraction: (page - 1 + within) / this.#doc.numPages,
      page: this.#pageLabel(page),
      section: this.#sectionAt(page)?.label,
    }
  }

  get #scrolled() {
    return this.#viewer.scrollMode !== ScrollMode.PAGE
  }

  #onViewChanged() {
    const visible = this.#visiblePages()
    // Turning by page shows exactly one spread, read from its first page whatever the layout's vertical offsets.
    const first = this.#scrolled ? visible[0] : visible.reduce<VisiblePage | undefined>((a, b) => (a && a.id < b.id ? a : b), undefined)
    if (!first) return
    // Pages drawn ahead off-screen could not lay out their search marks; they get them on arrival.
    for (const { id, view } of visible) {
      if (this.#search.has(id) && !view.div.querySelector('.lumen-search')) this.#drawPage(id)
    }
    const height = first.view.div.offsetHeight || 1
    const within = this.#scrolled ? Math.min(Math.max((this.#container.scrollTop - first.y) / height, 0), 1) : 0
    const [, top] = first.view.viewport.convertToPdfPoint(0, within * height)
    const page = first.id
    const anchor = encodeAnchor(this.#scrolled ? { p: page, top: Math.round(top) } : { p: page })
    if (anchor === this.#position?.anchor) return
    this.#position = this.#locatorFor(page, within, anchor)
    const pages = visible.map((v) => v.id).sort((a, b) => a - b)
    const shown = pages.length > 1 && !this.#scrolled ? `${pages[0]}–${pages.at(-1)}` : String(page)
    this.emit('relocate', {
      locator: this.#position,
      tocId: this.#sectionAt(page)?.id,
      label: `${shown} / ${this.#doc.numPages}`,
    })
  }

  #visiblePages(): VisiblePage[] {
    const visible = this.#viewer._getVisiblePages() as { views: VisiblePage[] }
    // Sorted by visibility; the reading position is the topmost visible page.
    return [...visible.views].sort((a, b) => a.y - b.y || a.id - b.id)
  }

  #pageView(page: number): PageView {
    return this.#viewer.getPageView(page - 1) as PageView
  }

  currentLocator() {
    return this.#position
  }

  // ---- appearance -----------------------------------------------------------------------------

  setAppearance(appearance: Appearance) {
    const layoutChanged = appearance.layout !== this.#appearance?.layout
    this.#appearance = appearance
    this.#container.dataset.theme = appearance.theme
    this.#container.dataset.layout = appearance.layout
    if (layoutChanged && this.#viewer.pagesCount) {
      const position = this.#position
      this.#applyLayout()
      if (position) void this.goTo({ anchor: position.anchor })
    }
  }

  #applyLayout() {
    const scrolled = this.#appearance?.layout === 'scrolled'
    this.#scale = scrolled ? 'auto' : 'page-fit'
    this.#viewer.scrollMode = scrolled ? ScrollMode.VERTICAL : ScrollMode.PAGE
    this.#fit()
  }

  /** Re-fits named zoom levels and picks one or two pages per screen for the current window shape. */
  #fit() {
    if (!this.#viewer.pagesCount) return
    const { clientWidth, clientHeight } = this.#container
    const wide = !this.#scrolled && clientWidth > clientHeight * WIDE_SPREAD_RATIO && this.#doc.numPages > 1
    const spread = wide ? SpreadMode.ODD : SpreadMode.NONE
    if (this.#viewer.spreadMode !== spread) this.#viewer.spreadMode = spread
    this.#viewer.currentScaleValue = this.#scale
  }

  zoom(command: ZoomCommand) {
    if (command === 'in' || command === 'out') {
      this.#viewer.updateScale({ steps: command === 'in' ? 1 : -1 })
      this.#scale = String(this.#viewer.currentScale)
    } else {
      this.#scale = command === 'fit-width' ? 'page-width' : 'page-fit'
      this.#viewer.currentScaleValue = this.#scale
    }
  }

  #onWheel(event: WheelEvent) {
    if (event.ctrlKey) {
      event.preventDefault()
      this.#viewer.updateScale({ scaleFactor: Math.exp(-event.deltaY / 400), origin: [event.clientX, event.clientY] })
      this.#scale = String(this.#viewer.currentScale)
      return
    }
    if (this.#scrolled) return
    // One page per screen: once the page is scrolled to its edge, keep wheeling to turn the page.
    const { scrollTop, scrollHeight, clientHeight } = this.#container
    const forward = event.deltaY > 0
    const atEdge = forward ? scrollTop + clientHeight >= scrollHeight - 1 : scrollTop <= 0
    if (!atEdge) {
      this.#wheel.reset()
      return
    }
    this.#wheel.handle(event)
  }

  // ---- text -----------------------------------------------------------------------------------

  #pageText(page: number): Promise<PageText> {
    let text = this.#texts.get(page)
    if (!text) {
      text = this.#doc
        .getPage(page)
        .then((p) => p.getTextContent({ includeMarkedContent: true, disableNormalization: true }))
        .then((content) => new PageText(content.items.filter((item): item is TextItem => 'str' in item)))
      this.#texts.set(page, text)
    }
    return text
  }

  async visibleText() {
    const pages = this.#visiblePages().map((v) => v.id).sort((a, b) => a - b)
    const texts = await Promise.all(pages.map((p) => this.#pageText(p)))
    return texts.map((t) => t.text.trim()).join('\n\n')
  }

  /** Text spans of a rendered page, index-aligned with the page's text items. */
  #textSpans(page: number): HTMLElement[] | undefined {
    const layer = this.#pageView(page).textLayer?.div
    if (!layer?.childElementCount) return undefined
    return [...layer.querySelectorAll<HTMLElement>('span:not(.markedContent)')]
  }

  // ---- selection ------------------------------------------------------------------------------

  #onPointerUp(event: PointerEvent) {
    const selection = document.getSelection()
    if (selection && !selection.isCollapsed) {
      this.#reportSelection(true)
      return
    }
    if (this.#selectionShown) this.#reportSelection(false)
    const hit = this.#highlightAt(event.clientX, event.clientY)
    if (hit) this.emit('highlight-click', hit)
  }

  /** `byPointer`: a mouse selection snaps to whole words; keyboard selection stays exact. */
  #reportSelection(byPointer: boolean) {
    // Let the browser settle the selection (a click inside a selection collapses it after pointerup).
    setTimeout(() => {
      if (byPointer) snapSelectionToWords(document.getSelection())
      void this.#readSelection().then((selection) => {
        if (!selection && !this.#selectionShown) return
        this.#selectionShown = !!selection
        this.emit('selection', selection)
      })
    })
  }

  async #readSelection(): Promise<TextSelection | null> {
    const selection = document.getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null
    const range = selection.getRangeAt(0)
    if (!this.#container.contains(range.commonAncestorContainer)) return null

    const segs: PdfSegment[] = []
    const parts: { page: number; start: number; end: number }[] = []
    for (const page of this.#pagesInRange(range)) {
      const spans = this.#textSpans(page)
      if (!spans) continue
      const view = this.#pageView(page)
      const origin = view.div.getBoundingClientRect()
      const rects: Rect[] = []
      let start = Infinity
      let end = -1
      const text = await this.#pageText(page)
      spans.forEach((span, item) => {
        const node = span.firstChild
        if (!node || node.nodeType !== Node.TEXT_NODE || !range.intersectsNode(node)) return
        const from = node === range.startContainer ? range.startOffset : 0
        const to = node === range.endContainer ? range.endOffset : (node.textContent ?? '').length
        if (to <= from) return
        const piece = document.createRange()
        piece.setStart(node, from)
        piece.setEnd(node, to)
        for (const r of piece.getClientRects()) rects.push(toPdfRect(view.viewport, origin, r))
        start = Math.min(start, text.offsetOf(item, from))
        end = Math.max(end, text.offsetOf(item, to))
      })
      if (!rects.length) continue
      segs.push({ p: page, r: mergeLineRects(rects).map(roundRect) })
      parts.push({ page, start, end })
    }
    if (!parts.length) return null

    const firstPart = parts[0]
    const lastPart = parts.at(-1)!
    const pieces = await Promise.all(parts.map(async (part) => (await this.#pageText(part.page)).text.slice(part.start, part.end)))
    const firstText = (await this.#pageText(firstPart.page)).text
    const lastText = (await this.#pageText(lastPart.page)).text
    const top = topOf(segs[0].r)
    const within = this.#withinPage(firstPart.page, top)
    return {
      locator: this.#locatorFor(firstPart.page, within, encodeAnchor({ p: firstPart.page, segs })),
      quote: {
        text: pieces.join(' ').replace(/\s+/g, ' ').trim(),
        before: firstText.slice(Math.max(0, firstPart.start - QUOTE_CONTEXT_CHARS), firstPart.start),
        after: lastText.slice(lastPart.end, lastPart.end + QUOTE_CONTEXT_CHARS),
      },
      rect: range.getBoundingClientRect(),
    }
  }

  #pagesInRange(range: Range): number[] {
    const pages: number[] = []
    for (const div of this.#container.querySelectorAll<HTMLElement>('.page[data-page-number]')) {
      if (range.intersectsNode(div)) pages.push(Number(div.dataset.pageNumber))
    }
    return pages
  }

  /** Fraction of page `page` above PDF y `top`. */
  #withinPage(page: number, top: number) {
    const box = this.#pageView(page).pdfPage?.view
    return box ? fractionAbove(box, top) : 0
  }

  clearSelection() {
    // The window has one selection; a PDF beside this one may own it.
    const selection = document.getSelection()
    if (selection?.rangeCount && this.#container.contains(selection.getRangeAt(0).commonAncestorContainer)) selection.removeAllRanges()
    if (this.#selectionShown) {
      this.#selectionShown = false
      this.emit('selection', null)
    }
  }

  // ---- highlights and search marks ------------------------------------------------------------

  setHighlights(marks: HighlightMark[]) {
    const byPage = new Map<number, { id: string; color: HighlightColor; rects: Rect[] }[]>()
    for (const mark of marks) {
      for (const seg of decodeAnchor(mark.anchor)?.segs ?? []) {
        const list = byPage.get(seg.p) ?? []
        list.push({ id: mark.id, color: mark.color, rects: seg.r })
        byPage.set(seg.p, list)
      }
    }
    const changed = new Set([...this.#highlights.keys(), ...byPage.keys()])
    this.#highlights = byPage
    for (const page of changed) this.#drawPage(page)
  }

  #highlightAt(x: number, y: number) {
    const element = this.#container.querySelectorAll<HTMLElement>('.lumen-mark[data-id]')
    for (const el of element) {
      const r = el.getBoundingClientRect()
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue
      const id = el.dataset.id!
      const parts = [...el.parentElement!.querySelectorAll<HTMLElement>(`.lumen-mark[data-id="${CSS.escape(id)}"]`)]
      const boxes = parts.map((p) => p.getBoundingClientRect())
      const left = Math.min(...boxes.map((b) => b.left))
      const top = Math.min(...boxes.map((b) => b.top))
      const right = Math.max(...boxes.map((b) => b.right))
      const bottom = Math.max(...boxes.map((b) => b.bottom))
      return { id, rect: new DOMRect(left, top, right - left, bottom - top) }
    }
    return undefined
  }

  async *search(query: string, options: SearchOptions, signal: AbortSignal): AsyncIterable<SearchProgress> {
    this.clearSearch()
    const total = this.#doc.numPages
    for (let page = 1; page <= total; page++) {
      const text = await this.#pageText(page)
      if (signal.aborted) return
      const matches = findMatches(text.text, query, { matchCase: options.matchCase, wholeWords: options.wholeWords })
      const hits: SearchHit[] = matches.map((match) => ({
        locator: this.#locatorFor(page, this.#withinPage(page, text.topOf(match.start)), encodeAnchor({ p: page, t: [match.start, match.end] })),
        excerpt: excerptOf(text.text, match),
      }))
      if (matches.length) {
        this.#search.set(page, matches.map((match) => ({ match })))
        this.#drawPage(page)
      }
      if (hits.length || page % 20 === 0 || page === total) yield { hits, progress: page / total }
    }
  }

  async showSearchHit(hit: SearchHit) {
    const anchor = decodeAnchor(hit.locator.anchor)
    if (!anchor?.t) return
    const previous = this.#currentHit
    this.#currentHit = { page: anchor.p, start: anchor.t[0] }
    if (previous) this.#drawPage(previous.page)
    this.#drawPage(anchor.p)
    await this.#navigate(() => this.goTo({ anchor: hit.locator.anchor }))
  }

  clearSearch() {
    const pages = [...this.#search.keys()]
    this.#search.clear()
    this.#currentHit = undefined
    for (const page of pages) this.#drawPage(page)
  }

  /** Redraws highlight and search marks of one page if it is rendered. */
  #drawPage(page: number) {
    const view = this.#viewer.getPageView(page - 1) as PageView | undefined
    if (!view?.div.querySelector('.canvasWrapper')) return
    let layer = view.div.querySelector<HTMLElement>(':scope > .lumen-marks')
    if (!layer) {
      layer = document.createElement('div')
      layer.className = 'lumen-marks'
      view.div.querySelector('.canvasWrapper')!.after(layer)
    }
    layer.replaceChildren()
    const { width, height } = view.viewport
    const place = (rect: Rect, className: string, mark?: { id: string; color: HighlightColor }) => {
      const [ax, ay] = view.viewport.convertToViewportPoint(rect[0], rect[1])
      const [bx, by] = view.viewport.convertToViewportPoint(rect[2], rect[3])
      const [x1, y1, x2, y2] = normalizeRect(ax, ay, bx, by)
      const el = document.createElement('div')
      el.className = className
      if (mark) {
        el.dataset.id = mark.id
        el.style.background = HIGHLIGHT_FILL[mark.color]
      }
      el.style.left = `${(x1 / width) * 100}%`
      el.style.top = `${(y1 / height) * 100}%`
      el.style.width = `${((x2 - x1) / width) * 100}%`
      el.style.height = `${((y2 - y1) / height) * 100}%`
      layer.append(el)
    }
    for (const mark of this.#highlights.get(page) ?? []) {
      for (const rect of mark.rects) place(rect, 'lumen-mark', mark)
    }
    const searchMarks = this.#search.get(page)
    if (!searchMarks) return
    const spans = this.#textSpans(page)
    if (!spans) return
    const text = this.#texts.get(page)
    void text?.then((pageText) => {
      // The search may have been replaced or cleared while the page text loaded.
      if (layer.isConnected && this.#search.get(page) === searchMarks) {
        this.#drawSearchMarks(view, layer, spans, pageText, searchMarks, place)
      }
    })
  }

  #drawSearchMarks(
    view: PageView,
    layer: HTMLElement,
    spans: HTMLElement[],
    text: PageText,
    marks: SearchMark[],
    place: (rect: Rect, className: string) => void,
  ) {
    layer.querySelectorAll('.lumen-search').forEach((el) => el.remove())
    const origin = view.div.getBoundingClientRect()
    for (const mark of marks) {
      mark.rects ??= rectsOfText(view.viewport, origin, spans, text, mark.match)
      const current = this.#currentHit?.page === view.id && this.#currentHit.start === mark.match.start
      for (const rect of mark.rects) place(rect, current ? 'lumen-search current' : 'lumen-search')
    }
  }

  // ---- text units ---------------------------------------------------------------------------------

  textUnits(): TextUnits {
    return {
      count: this.#doc.numPages,
      text: async (unit) => (await this.#pageText(unit + 1)).text,
      unitOf: (locator) => {
        const anchor = decodeAnchor(locator.anchor)
        return anchor && anchor.p - 1
      },
      locate: (from, to) => this.#locateText(from, to),
      positionAt: async (fraction) => {
        const { page, within } = this.#pageAt(fraction)
        return this.#locatorFor(page, within, encodeAnchor({ p: page }))
      },
    }
  }

  /** A highlight anchor for text that may be on a page never drawn, laid out in an invisible text layer of its own. */
  async #locateText(from: TextPoint, to: TextPoint): Promise<Locator | undefined> {
    const segs: PdfSegment[] = []
    let box: number[] | undefined
    for (let page = from.unit + 1; page <= to.unit + 1; page++) {
      const text = await this.#pageText(page)
      const match = { start: page === from.unit + 1 ? from.offset : 0, end: page === to.unit + 1 ? to.offset : text.text.length }
      const pdfPage = await this.#doc.getPage(page)
      box ??= pdfPage.view
      const viewport = pdfPage.getViewport({ scale: 1, rotation: 0 })
      const container = document.createElement('div')
      container.className = 'textLayer lumen-offscreen-text'
      document.body.append(container)
      try {
        const layer = new TextLayer({
          textContentSource: await pdfPage.getTextContent({ includeMarkedContent: true, disableNormalization: true }),
          container,
          viewport,
        })
        await layer.render()
        const spans = layer.textDivs.filter((div) => div.isConnected)
        const rects = rectsOfText(viewport, container.getBoundingClientRect(), spans, text, match)
        if (rects.length) segs.push({ p: page, r: rects.map(roundRect) })
      } finally {
        container.remove()
      }
    }
    if (!segs.length || !box) return undefined
    const first = segs[0].p
    return this.#locatorFor(first, fractionAbove(box, topOf(segs[0].r)), encodeAnchor({ p: first, segs }))
  }

  // ---- misc -----------------------------------------------------------------------------------

  async cover() {
    const page = await this.#doc.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: 360 / base.width })
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(viewport.width)
    canvas.height = Math.round(viewport.height)
    await page.render({ canvas, viewport }).promise
    return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  }

  destroy() {
    this.#abort.abort()
    this.#resize.disconnect()
    this.removeAllListeners()
    this.#viewer.cleanup()
    void this.#task.destroy()
    this.#container.remove()
  }
}
