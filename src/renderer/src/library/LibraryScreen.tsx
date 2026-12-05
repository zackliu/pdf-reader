import { BookPlus, Plus, Search, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { coverUrl } from '@shared/api'
import type { DocumentRecord } from '@shared/model'
import { McpButton } from '../app/McpMenu'
import { openBook, pickFiles, useApp } from '../app/store'
import { IconButton } from '../ui/controls'

const lumen = window.lumen
const CONFIRM_MS = 3000

export function LibraryScreen() {
  const docs = useApp((s) => s.docs)
  const [filter, setFilter] = useState('')
  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
    return docs.filter((doc) => words.every((w) => `${doc.title} ${doc.author} ${doc.fileName}`.toLowerCase().includes(w)))
  }, [docs, filter])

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
        {doc.hasCover ? <img src={coverUrl(doc)} alt="" draggable={false} /> : <GeneratedCover doc={doc} />}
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

/** A stable cover for books without one: a color from the book id and its title. */
function GeneratedCover({ doc }: { doc: DocumentRecord }) {
  const hue = parseInt(doc.id.slice(0, 6), 16) % 360
  return (
    <div className="generated-cover" style={{ ['--hue' as string]: hue }}>
      <span className="generated-title">{doc.title}</span>
      {doc.author && <span className="generated-author">{doc.author}</span>}
    </div>
  )
}
