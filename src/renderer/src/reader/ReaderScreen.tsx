import { Bookmark, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { bookUrl } from '@shared/api'
import { coverPng } from '../app/cover'
import { closeBook, updateSettings, useApp, type OpenBook } from '../app/store'
import { adapterFor } from '../formats/registry'
import type { DocumentView } from '../formats/types'
import { AnnotationPopover } from './AnnotationPopover'
import { NotesPanel } from './NotesPanel'
import { ProgressBar } from './ProgressBar'
import { SearchPanel } from './SearchPanel'
import { TocPanel } from './TocPanel'
import { FONT_SCALE, TopBar } from './TopBar'
import {
  attach,
  bookmarkAt,
  closePopover,
  dismissBack,
  goBack,
  openSearch,
  stepHit,
  togglePanel,
  toggleBookmark,
  useReader,
  wayBack,
} from './session'

const lumen = window.lumen

type Status = { kind: 'loading' } | { kind: 'ready' } | { kind: 'error'; message: string }

export function ReaderScreen({ book }: { book: OpenBook }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<Status>({ kind: 'loading' })
  const settings = useApp((s) => s.settings)
  const view = useReader((s) => s.view)
  const annotations = useReader((s) => s.annotations)
  const toc = useReader((s) => s.toc)
  const panel = useReader((s) => s.panel)

  useEffect(() => {
    const { doc, revealId } = book
    let disposed = false
    let opened: DocumentView | undefined
    let detach: (() => void) | undefined
    let stopProviding: (() => void) | undefined
    setStatus({ kind: 'loading' })
    document.title = doc.title

    const saveCover = async (view: DocumentView) => {
      const image = await view.cover()
      if (image && !disposed) await lumen.library.saveCover(doc.id, await coverPng(image))
    }

    const run = async () => {
      const annotations = await lumen.annotations.list(doc.id)
      const adapter = await adapterFor(doc.format)
      if (disposed) return
      const view = await adapter.open({ url: bookUrl(doc), fileName: doc.fileName }, hostRef.current!)
      if (disposed) return view.destroy()
      opened = view
      detach = attach(doc, view, annotations)
      view.setAppearance(useApp.getState().settings)
      const reveal = annotations.find((a) => a.id === revealId)
      await view.start(reveal?.locator ?? doc.location)
      if (disposed) return
      setStatus({ kind: 'ready' })
      stopProviding = lumen.reading.provideVisibleText(() => view.visibleText())

      const { title, author } = view.metadata
      document.title = title
      if (title !== doc.title || author !== doc.author) void lumen.library.updateInfo(doc.id, { title, author })
      // The library shows a placeholder until a cover exists; a book without a usable one still reads fine.
      if (!doc.hasCover) saveCover(view).catch((error: unknown) => console.warn('Cover not saved:', error))
    }
    run().catch((error: unknown) => {
      if (!disposed) setStatus({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
    })

    return () => {
      disposed = true
      stopProviding?.()
      detach?.()
      opened?.destroy()
      document.title = 'Lumen'
    }
  }, [book])

  useEffect(() => {
    view?.setAppearance(settings)
  }, [view, settings])

  useEffect(() => {
    view?.setHighlights(
      annotations.flatMap((a) => (a.kind === 'highlight' ? [{ id: a.id, anchor: a.locator.anchor, color: a.color }] : [])),
    )
  }, [view, annotations])

  useKeyboard()

  return (
    <div className="reader">
      <TopBar />
      <div className="reader-body">
        {toc && view && <TocPanel />}
        <main className="stage">
          <div className="book-host" ref={hostRef} />
          {status.kind === 'ready' && <StageOverlays />}
          {status.kind === 'loading' && <div className="stage-message loading" />}
          {status.kind === 'error' && (
            <div className="stage-message error">
              <div className="error-title">This book could not be opened</div>
              <div className="error-detail">{status.message}</div>
              <button type="button" className="button" onClick={() => void closeBook()}>
                Back to library
              </button>
            </div>
          )}
        </main>
        {panel === 'search' && <SearchPanel />}
        {panel === 'notes' && <NotesPanel />}
      </div>
      <ProgressBar />
      <AnnotationPopover />
    </div>
  )
}

function StageOverlays() {
  const view = useReader((s) => s.view)
  const bookmarked = useReader((s) => !!bookmarkAt(s.annotations, s.position))
  const layout = useApp((s) => s.settings.layout)
  if (!view) return null
  const rtl = view.direction === 'rtl'
  return (
    <>
      {layout === 'paginated' && (
        <>
          <button type="button" className="edge-nav left" aria-label="Previous page" onClick={() => void (rtl ? view.next() : view.prev())}>
            <ChevronLeft size={28} />
          </button>
          <button type="button" className="edge-nav right" aria-label="Next page" onClick={() => void (rtl ? view.prev() : view.next())}>
            <ChevronRight size={28} />
          </button>
        </>
      )}
      {bookmarked && (
        <button type="button" className="ribbon" title="Remove bookmark (Ctrl+D)" onClick={() => void toggleBookmark()}>
          <Bookmark size={22} fill="currentColor" />
        </button>
      )}
    </>
  )
}

function isTyping(target: EventTarget | null) {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)
}

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const state = useReader.getState()
      const { view, popover, panel, toc } = state
      if (!view) return
      const ctrl = e.ctrlKey || e.metaKey
      const key = e.key

      if (key === 'Escape') {
        if (popover) closePopover()
        else if (panel) togglePanel(panel)
        else if (toc) useReader.setState({ toc: false })
        else if (wayBack(state)) dismissBack()
        else return
        e.preventDefault()
        return
      }
      if (ctrl && key.toLowerCase() === 'f') {
        e.preventDefault()
        openSearch(popover?.kind === 'selection' ? popover.selection.quote.text.replace(/\s+/g, ' ').trim().slice(0, 200) : undefined)
        return
      }
      if (key === 'F3') {
        e.preventDefault()
        stepHit(e.shiftKey ? -1 : 1)
        return
      }
      if (isTyping(e.target)) return

      const forward = () => void view.next()
      const backward = () => void view.prev()
      const rtl = view.direction === 'rtl'
      const sizeStep = (direction: 1 | -1) => {
        if (view.capabilities.zoom) return view.zoom(direction > 0 ? 'in' : 'out')
        const { fontScale } = useApp.getState().settings
        const next = Math.min(FONT_SCALE.max, Math.max(FONT_SCALE.min, fontScale + direction * FONT_SCALE.step))
        void updateSettings({ fontScale: next })
      }

      let handled = true
      if (ctrl && (key === '=' || key === '+')) sizeStep(1)
      else if (ctrl && key === '-') sizeStep(-1)
      else if (ctrl && key === '0') {
        if (view.capabilities.zoom) view.zoom('fit-page')
        else void updateSettings({ fontScale: 100 })
      } else if (ctrl && key.toLowerCase() === 'd') void toggleBookmark()
      else if (e.altKey && key === 'ArrowLeft') void goBack()
      else if (ctrl || e.altKey) handled = false
      else if (key === 'ArrowRight') (rtl ? backward : forward)()
      else if (key === 'ArrowLeft') (rtl ? forward : backward)()
      else if (key === 'PageDown' || (key === ' ' && !e.shiftKey)) forward()
      else if (key === 'PageUp' || (key === ' ' && e.shiftKey)) backward()
      else handled = false
      if (handled) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
