import { useEffect, useState } from 'react'
import { LibraryScreen } from './library/LibraryScreen'
import { Workspace } from './reader/Workspace'
import { closeBook, dropOnBook, focusPane, importFiles, openBook, showToast, useApp } from './app/store'
import { ErrorBoundary } from './ui/ErrorBoundary'

const TOAST_MS = 4000
const ACTION_TOAST_MS = 8000

export function App() {
  const ready = useApp((s) => s.ready)
  const reading = useApp((s) => s.panes.length > 0)
  const theme = useApp((s) => s.settings.theme)
  const drop = useFileDrop()

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(
    () =>
      window.lumen.reading.onReveal(({ docId, annotationId }) => {
        const { panes, focusedPane } = useApp.getState()
        // A book already on screen is shown where it is, in the focused pane when both sides show it.
        const showing = panes.filter((pane) => pane.book.doc.id === docId)
        const pane = showing.find((p) => p.id === focusedPane) ?? showing[0]
        if (pane?.session.state.view) {
          focusPane(pane.id)
          if (annotationId) {
            pane.session.revealAnnotation(annotationId)
            pane.session.offerPlacing(annotationId)
          }
        } else {
          // A pane still opening the book (or unable to) opens it afresh with the annotation to show.
          openBook(docId, { revealId: annotationId, pane: pane?.id }).catch((error: unknown) => showToast(String(error)))
        }
      }),
    [],
  )

  if (!ready) return null
  return (
    <>
      <ErrorBoundary
        key={reading ? 'reader' : 'library'}
        exitLabel={reading ? 'Back to library' : 'Reload'}
        onExit={() => (reading ? void closeBook() : window.location.reload())}
      >
        {reading ? <Workspace /> : <LibraryScreen />}
      </ErrorBoundary>
      {drop && (
        // Covering the window, the layer receives the whole drag; it ends when the drag leaves it.
        <div className="drop-overlay" onDragLeave={(e) => e.target === e.currentTarget && drop.end()}>
          <div className="drop-box" style={{ left: drop.rect.left + 8, top: drop.rect.top + 8, width: drop.rect.width - 16, height: drop.rect.height - 16 }} />
        </div>
      )}
      <Toast />
    </>
  )
}

/** Where dropped files go: the pane under the pointer, a library book (its new file), or the library. */
interface DropTarget {
  pane?: number
  book?: string
  rect: DOMRect
}

/** The drop box surrounds a book's card, while it lines the inside of a pane or the window. */
const CARD_MARGIN = 14

function dropTargetAt(x: number, y: number): DropTarget {
  const under = document.elementsFromPoint(x, y)
  const closest = (selector: string) => under.map((element) => element.closest<HTMLElement>(selector)).find((element) => element !== null)
  const pane = closest('[data-pane]')
  if (pane) return { pane: Number(pane.dataset.pane), rect: pane.getBoundingClientRect() }
  const book = closest('[data-book]')
  if (!book) return { rect: document.documentElement.getBoundingClientRect() }
  const { left, top, width, height } = book.getBoundingClientRect()
  return { book: book.dataset.book, rect: new DOMRect(left - CARD_MARGIN, top - CARD_MARGIN, width + 2 * CARD_MARGIN, height + 2 * CARD_MARGIN) }
}

/** Books can be dropped anywhere, on any screen; on a reading pane they open in that pane, on a book they become its file. */
function useFileDrop() {
  const [target, setTarget] = useState<DropTarget | null>(null)
  useEffect(() => {
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false
    const aim = (e: DragEvent) => {
      const next = dropTargetAt(e.clientX, e.clientY)
      setTarget((current) => (current && current.pane === next.pane && current.book === next.book ? current : next))
    }
    const onEnter = (e: DragEvent) => {
      if (hasFiles(e)) aim(e)
    }
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      aim(e)
    }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setTarget(null)
      const { pane, book } = dropTargetAt(e.clientX, e.clientY)
      const files = [...(e.dataTransfer?.files ?? [])]
      const dropped = book ? dropOnBook(book, files) : importFiles(files, pane)
      dropped.catch((error: unknown) => showToast(String(error)))
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])
  return target && { ...target, end: () => setTarget(null) }
}

/** A toast with a button stays longer and waits while the pointer is on it. */
function Toast() {
  const toast = useApp((s) => s.toast)
  const [hovered, setHovered] = useState(false)
  useEffect(() => setHovered(false), [toast])
  useEffect(() => {
    if (!toast || hovered) return
    const timer = setTimeout(() => useApp.setState({ toast: null }), toast.action ? ACTION_TOAST_MS : TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast, hovered])
  if (!toast) return null
  const { action } = toast
  return (
    <div key={toast.id} className="toast" role="status" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <span>{toast.text}</span>
      {action && (
        <button
          className="toast-action"
          onClick={() => {
            useApp.setState({ toast: null })
            action.run()
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  )
}
