import { BookPlus, Plus, Search, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { DocumentRecord } from '@shared/model'
import { McpButton } from '../app/McpMenu'
import { filterBooks, openBook, pickFiles, useApp } from '../app/store'
import { BookCover } from '../ui/BookCover'
import { IconButton } from '../ui/controls'
import { LibraryFolderButton } from './LibraryFolder'

const lumen = window.lumen
const CONFIRM_MS = 3000

export function LibraryScreen() {
  const docs = useApp((s) => s.docs)
  const [filter, setFilter] = useState('')
  const shown = useMemo(() => filterBooks(docs, filter), [docs, filter])

  useEffect(() => {
    document.title = 'Lumen'
  }, [])

  return (
    <div className="library">
      <header className="top-bar">
        <div className="brand">Lumen</div>
        {docs.length > 0 && (
          <label className="library-filter">
            <Search size={15} />
            <input value={filter} placeholder="Filter" spellCheck={false} onChange={(e) => setFilter(e.target.value)} />
            {filter && (
              <button type="button" aria-label="Clear" onClick={() => setFilter('')}>
                <X size={14} />
              </button>
            )}
          </label>
        )}
        <div className="top-bar-group">
          <IconButton label="Add books" onClick={() => void pickFiles()}>
            <Plus size={20} />
          </IconButton>
          <LibraryFolderButton />
          <McpButton />
        </div>
      </header>
      {docs.length === 0 ? (
        <div className="library-empty">
          <button type="button" className="drop-target" onClick={() => void pickFiles()}>
            <BookPlus size={44} strokeWidth={1.4} />
            <span className="drop-title">Drop PDF or EPUB files here</span>
            <span className="drop-hint">or click to choose</span>
          </button>
        </div>
      ) : (
        <div className="shelf">
          {shown.map((doc) => (
            <BookCard key={doc.id} doc={doc} />
          ))}
        </div>
      )}
    </div>
  )
}

function BookCard({ doc }: { doc: DocumentRecord }) {
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    if (!confirming) return
    const timer = setTimeout(() => setConfirming(false), CONFIRM_MS)
    return () => clearTimeout(timer)
  }, [confirming])

  const progress = doc.location?.fraction
  return (
    <div className="book-card">
      <button type="button" className="cover" onClick={() => void openBook(doc.id)} title={doc.title}>
        <BookCover doc={doc} />
        <span className="format">{doc.format.toUpperCase()}</span>
      </button>
      <button
        type="button"
        className={`remove${confirming ? ' confirming' : ''}`}
        title={confirming ? 'Click again to remove from library' : 'Remove from library'}
        onClick={() => (confirming ? void lumen.library.remove(doc.id) : setConfirming(true))}
      >
        {confirming ? 'Remove' : <X size={14} />}
      </button>
      <div className="book-title">{doc.title}</div>
      {doc.author && <div className="book-author">{doc.author}</div>}
      {progress !== undefined && (
        <div className="book-progress" title={`${Math.round(progress * 100)}%`}>
          <div style={{ width: `${Math.max(2, progress * 100)}%` }} />
        </div>
      )}
    </div>
  )
}
