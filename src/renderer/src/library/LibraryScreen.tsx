import { BookPlus, FileInput, FolderOpen, Plus, Search, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DocumentRecord } from '@shared/model'
import { McpButton } from '../app/McpMenu'
import { filterBooks, locateFile, openBook, pickFiles, removeBook, showToast, useApp } from '../app/store'
import { BookCover } from '../ui/BookCover'
import { ContextMenu, IconButton, MenuItem, useConfirming } from '../ui/controls'
import { LibraryFolderButton } from './LibraryFolder'

const lumen = window.lumen

interface CardMenu {
  doc: DocumentRecord
  at: { x: number; y: number }
}

export function LibraryScreen() {
  const docs = useApp((s) => s.docs)
  const [filter, setFilter] = useState('')
  const [menu, setMenu] = useState<CardMenu | null>(null)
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
            <BookCard key={doc.id} doc={doc} onMenu={(at) => setMenu({ doc, at })} />
          ))}
        </div>
      )}
      {menu && <BookMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  )
}

function BookCard({ doc, onMenu }: { doc: DocumentRecord; onMenu: (at: { x: number; y: number }) => void }) {
  const missing = useApp((s) => s.missing.includes(doc.id))
  const [confirming, confirm] = useConfirming()
  const pulse = usePulseOnNewFile(doc)

  const progress = doc.location?.fraction
  return (
    <div className="book-card" data-book={doc.id}>
      <button
        type="button"
        className={`cover${pulse.on ? ' pulse' : ''}`}
        title={`${doc.title}\n${doc.fileName}${missing ? '\nFile not found' : ''}`}
        onClick={() => void openBook(doc.id)}
        onAnimationEnd={pulse.end}
        onContextMenu={(e) => {
          e.preventDefault()
          onMenu({ x: e.clientX, y: e.clientY })
        }}
        onKeyDown={(e) => {
          if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect()
          onMenu({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
        }}
      >
        <BookCover doc={doc} missing={missing} />
        <span className="format">{doc.format.toUpperCase()}</span>
      </button>
      <button
        type="button"
        className={`remove${confirming ? ' confirming' : ''}`}
        title={confirming ? 'Click again to remove from library' : 'Remove from library'}
        onClick={() => (confirming ? void removeBook(doc.id) : confirm())}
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

/** The cover pulses once when the book takes another file while the library is on screen. */
function usePulseOnNewFile(doc: DocumentRecord) {
  const file = `${doc.filePath}\n${doc.fingerprint}`
  const seen = useRef(file)
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (seen.current === file) return
    seen.current = file
    setOn(true)
  }, [file])
  return { on, end: () => setOn(false) }
}

function BookMenu({ doc, at, onClose }: CardMenu & { onClose: () => void }) {
  const missing = useApp((s) => s.missing.includes(doc.id))
  const run = (action: () => Promise<void> | void) => () => {
    onClose()
    Promise.resolve(action()).catch((error: unknown) => showToast(String(error)))
  }
  return (
    <ContextMenu at={at} label={doc.title} onClose={onClose}>
      <MenuItem icon={<FileInput size={16} />} onClick={run(() => locateFile(doc.id))}>
        Replace file…
      </MenuItem>
      <MenuItem icon={<FolderOpen size={16} />} disabled={missing} onClick={run(() => lumen.library.reveal(doc.id))}>
        Show in Explorer
      </MenuItem>
      <MenuItem icon={<Trash2 size={16} />} danger onClick={run(() => removeBook(doc.id))}>
        Remove from library
      </MenuItem>
    </ContextMenu>
  )
}