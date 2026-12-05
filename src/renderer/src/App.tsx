import { useEffect, useState } from 'react'
import { LibraryScreen } from './library/LibraryScreen'
import { ReaderScreen } from './reader/ReaderScreen'
import { revealAnnotation } from './reader/session'
import { importFiles, openBook, showToast, useApp } from './app/store'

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
      {book ? <ReaderScreen key={book.doc.id} book={book} /> : <LibraryScreen />}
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
