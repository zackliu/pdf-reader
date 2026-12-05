import { Component, useEffect, useState, type ReactNode } from 'react'
import { LibraryScreen } from './library/LibraryScreen'
import { ReaderScreen } from './reader/ReaderScreen'
import { revealAnnotation } from './reader/session'
import { closeBook, importFiles, openBook, showToast, useApp } from './app/store'

const TOAST_MS = 4000

export function App() {
  const ready = useApp((s) => s.ready)
  const book = useApp((s) => s.book)
  const theme = useApp((s) => s.settings.theme)
  const dragging = useFileDrop()

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(
    () =>
      window.lumen.reading.onReveal(({ docId, annotationId }) => {
        const open = useApp.getState().book
        if (open?.doc.id === docId) {
          if (annotationId) revealAnnotation(annotationId)
        } else {
          openBook(docId, annotationId).catch((error: unknown) => showToast(String(error)))
        }
      }),
    [],
  )

  if (!ready) return null
  return (
    <>
      <ScreenErrorBoundary key={book?.doc.id ?? 'library'}>
        {book ? <ReaderScreen book={book} /> : <LibraryScreen />}
      </ScreenErrorBoundary>
      {dragging && <div className="drop-overlay" />}
      <Toast />
    </>
  )
}

/** Books can be dropped anywhere, on any screen. */
function useFileDrop() {
  const [dragging, setDragging] = useState(false)
  useEffect(() => {
    let depth = 0
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth++
      setDragging(true)
    }
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault()
    }
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      importFiles([...(e.dataTransfer?.files ?? [])]).catch((error: unknown) => showToast(String(error)))
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])
  return dragging
}

/** A screen that crashes shows what went wrong and a way back instead of going blank. */
class ScreenErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const inBook = !!useApp.getState().book
    return (
      <div className="stage-message error">
        <div className="error-title">Something went wrong</div>
        <div className="error-detail">{error.message}</div>
        <button type="button" className="button" onClick={() => (inBook ? void closeBook() : window.location.reload())}>
          {inBook ? 'Back to library' : 'Reload'}
        </button>
      </div>
    )
  }
}

function Toast() {
  const toast = useApp((s) => s.toast)
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => useApp.setState({ toast: null }), TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast])
  return toast ? (
    <div key={toast.id} className="toast" role="status">
      {toast.text}
    </div>
  ) : null
}
