import { Bookmark, ChevronLeft, ChevronRight, FileX } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { bookUrl } from '@shared/api'
import type { DocumentRecord } from '@shared/model'
import { coverPng } from '../app/cover'
import { closePane, focusPane, locateFile, removeBook, showToast, useApp, type Pane } from '../app/store'
import { adapterFor } from '../formats/registry'
import type { DocumentView } from '../formats/types'
import { useConfirming } from '../ui/controls'
import { AnnotationPopover } from './AnnotationPopover'
import { NotesPanel } from './NotesPanel'
import { ProgressBar } from './ProgressBar'
import { SearchPanel } from './SearchPanel'
import { TocPanel } from './TocPanel'
import { TopBar } from './TopBar'
import { VersionOffer } from './VersionOffer'
import { bookmarkAt, isPlaced, SessionContext, useReader, useSession } from './session'

const lumen = window.lumen

type Status = { kind: 'loading' } | { kind: 'ready' } | { kind: 'missing' } | { kind: 'error'; message: string }

/** One book with everything around it: its bar, panels, page and progress line. */
export function ReaderPane({ pane, focused }: { pane: Pane; focused: boolean }) {
  const { session, book } = pane
  const hostRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<Status>({ kind: 'loading' })

  useEffect(() => {
    const { doc, revealId, start, missing } = book
    let disposed = false
    let opened: DocumentView | undefined
    let detach: (() => void) | undefined
    setStatus({ kind: 'loading' })

    const saveCover = async (view: DocumentView) => {
      const image = await view.cover()
      if (image && !disposed) await lumen.library.saveCover(doc.id, await coverPng(image))
    }

    const run = async () => {
      if (missing) return setStatus({ kind: 'missing' })
      const annotations = await lumen.annotations.list(doc.id)
      const adapter = await adapterFor(doc.format)
      if (disposed) return
      const view = await adapter.open({ url: bookUrl(doc), fileName: doc.fileName }, hostRef.current!)
      if (disposed) return view.destroy()
      opened = view
      // Before attaching: a book's own title helps tell which earlier book a new file is a version of.
      const { title, author } = view.metadata
      if (title !== doc.title || author !== doc.author) await lumen.library.updateInfo(doc.id, { title, author })
      if (disposed) return
      detach = session.attach(doc, view, annotations)
      view.setAppearance(useApp.getState().settings)
      const reveal = annotations.find((a) => a.id === revealId)
      const revealAt = reveal && (isPlaced(reveal, doc) ? reveal.locator : { anchor: '', fraction: reveal.locator.fraction })
      await view.start(revealAt ?? start ?? doc.location)
      if (disposed) return
      if (reveal) session.offerPlacing(reveal.id)
      setStatus({ kind: 'ready' })

      // The library shows a placeholder until a cover exists; a book without a usable one still reads fine.
      if (!doc.hasCover) saveCover(view).catch((error: unknown) => console.warn('Cover not saved:', error))
    }
    run().catch((error: unknown) => {
      if (!disposed) setStatus({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
    })

    return () => {
      disposed = true
      detach?.()
      opened?.destroy()
    }
  }, [session, book])

  return (
    <SessionContext.Provider value={session}>
      <div className={`reader${focused ? ' focused' : ''}`} data-pane={pane.id} onPointerDownCapture={() => focusPane(pane.id)}>
        <TopBar />
        <ReaderBody hostRef={hostRef} status={status} paneId={pane.id} book={book.doc} onClose={() => closePane(pane.id)} />
        <ProgressBar />
        <AnnotationPopover />
      </div>
    </SessionContext.Provider>
  )
}

function ReaderBody(props: {
  hostRef: React.RefObject<HTMLDivElement | null>
  status: Status
  paneId: number
  book: DocumentRecord
  onClose: () => void
}) {
  const { hostRef, status, onClose } = props
  const settings = useApp((s) => s.settings)
  const split = useApp((s) => s.panes.length > 1)
  const view = useReader((s) => s.view)
  const doc = useReader((s) => s.doc)
  const annotations = useReader((s) => s.annotations)
  const toc = useReader((s) => s.toc)
  const panel = useReader((s) => s.panel)

  useEffect(() => {
    view?.setAppearance(settings)
  }, [view, settings])

  useEffect(() => {
    view?.setHighlights(
      annotations.flatMap((a) => (a.kind === 'highlight' && doc && isPlaced(a, doc) ? [{ id: a.id, anchor: a.locator.anchor, color: a.color }] : [])),
    )
  }, [view, doc, annotations])

  return (
    <div className="reader-body">
      {toc && view && <TocPanel />}
      <main className="stage">
        <div className="book-host" ref={hostRef} />
        {status.kind === 'ready' && <StageOverlays />}
        {status.kind === 'ready' && <VersionOffer paneId={props.paneId} />}
        {status.kind === 'loading' && <div className="stage-message loading" />}
        {status.kind === 'missing' && <MissingFile doc={props.book} />}
        {status.kind === 'error' && (
          <div className="stage-message error">
            <div className="error-title">This book could not be opened</div>
            <div className="error-detail">{status.message}</div>
            <button type="button" className="button" onClick={onClose}>
              {split ? 'Close' : 'Back to library'}
            </button>
          </div>
        )}
      </main>
      {panel === 'search' && <SearchPanel />}
      {panel === 'notes' && <NotesPanel />}
    </div>
  )
}

/** The book's file is not where it was: find it, or let the book go. */
function MissingFile({ doc }: { doc: DocumentRecord }) {
  const [confirming, confirm] = useConfirming()
  const folder = doc.filePath.slice(0, doc.filePath.length - doc.fileName.length - 1)
  return (
    <div className="stage-message">
      <FileX size={40} strokeWidth={1.4} className="missing-icon" />
      <div className="error-title">{doc.fileName}</div>
      <div className="error-detail">{folder}</div>
      <div className="stage-actions">
        <button type="button" className="button" autoFocus onClick={() => locateFile(doc.id).catch((error: unknown) => showToast(String(error)))}>
          Locate…
        </button>
        <button
          type="button"
          className={`secondary-button${confirming ? ' confirming' : ''}`}
          onClick={() => (confirming ? removeBook(doc.id).catch((error: unknown) => showToast(String(error))) : confirm())}
        >
          {confirming ? 'Click again to remove' : 'Remove from library'}
        </button>
      </div>
    </div>
  )
}

function StageOverlays() {
  const session = useSession()
  const view = useReader((s) => s.view)
  const bookmarked = useReader((s) => !!bookmarkAt(s.annotations, s.position))
  const layout = useApp((s) => s.settings.layout)
  if (!view) return null
  const rtl = view.direction === 'rtl'
  return (
    <>
      {layout === 'paginated' && (
        <>
          <button type="button" className="edge-nav left" aria-label="Previous page" onClick={() => session.turn(rtl ? 1 : -1)}>
            <ChevronLeft size={28} />
          </button>
          <button type="button" className="edge-nav right" aria-label="Next page" onClick={() => session.turn(rtl ? -1 : 1)}>
            <ChevronRight size={28} />
          </button>
        </>
      )}
      {bookmarked && (
        <button type="button" className="ribbon" title="Remove bookmark (Ctrl+D)" onClick={() => void session.toggleBookmark()}>
          <Bookmark size={22} fill="currentColor" />
        </button>
      )}
    </>
  )
}
