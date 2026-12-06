import { Check, ChevronDown, FolderOpen } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DocumentRecord } from '@shared/model'
import { filterBooks, openBook, pickFiles, useApp } from '../app/store'
import { BookCover } from '../ui/BookCover'
import { MenuPanel } from '../ui/controls'
import { useReader } from './session'

/** A filter field appears once the list is longer than this. */
const FILTER_FROM = 7

/** Section names often repeat the title with typographic quotes; compare them as text. */
const comparable = (text: string) => text.normalize('NFKC').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').toLocaleLowerCase()

/** The pane's title; it opens a list of the library's books to read in this pane instead. */
export function BookSwitcher({ paneId, book }: { paneId: number; book: DocumentRecord }) {
  const view = useReader((s) => s.view)
  const section = useReader((s) => s.position?.locator.section)
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const title = view?.metadata.title ?? book.title
  const showSection = section && comparable(section) !== comparable(title)

  return (
    <div className="top-bar-title">
      <button ref={buttonRef} type="button" className={`book-switcher${open ? ' open' : ''}`} title={title} onClick={() => setOpen(!open)}>
        <span className="title">{title}</span>
        {showSection && <span className="section">{section}</span>}
        <ChevronDown size={14} className="chevron" />
      </button>
      {open && (
        <MenuPanel anchor={buttonRef} label="Books" className="switcher" onClose={() => setOpen(false)}>
          <BookList
            current={book.id}
            onPick={(id) => {
              setOpen(false)
              if (id !== book.id) void openBook(id, { pane: paneId })
            }}
            onOpenFile={() => {
              setOpen(false)
              void pickFiles(paneId)
            }}
          />
        </MenuPanel>
      )}
    </div>
  )
}

function BookList(props: { current?: string; onPick: (id: string) => void; onOpenFile: () => void }) {
  const docs = useApp((s) => s.docs)
  const [filter, setFilter] = useState('')

  useEffect(() => {
    // Most recently opened first, which changes as books open.
    void window.lumen.library.list().then((docs) => useApp.setState({ docs }))
  }, [])

  const shown = useMemo(() => filterBooks(docs, filter), [docs, filter])

  return (
    <>
      {docs.length >= FILTER_FROM && (
        <input
          className="switcher-filter"
          value={filter}
          placeholder="Filter"
          spellCheck={false}
          autoFocus
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && shown[0]) props.onPick(shown[0].id)
          }}
        />
      )}
      <div className="switcher-list">
        {shown.map((doc) => (
          <BookRow key={doc.id} doc={doc} current={doc.id === props.current} onPick={() => props.onPick(doc.id)} />
        ))}
      </div>
      <button type="button" className="switcher-row open-file" onClick={props.onOpenFile}>
        <FolderOpen size={16} />
        <span>Open file…</span>
      </button>
    </>
  )
}

function BookRow({ doc, current, onPick }: { doc: DocumentRecord; current: boolean; onPick: () => void }) {
  const missing = useApp((s) => s.missing.includes(doc.id))
  const progress = doc.location?.fraction
  return (
    <button
      type="button"
      className={`switcher-row${current ? ' current' : ''}`}
      title={`${doc.fileName}${missing ? '\nFile not found' : ''}`}
      onClick={onPick}
    >
      <span className="mini-cover">
        <BookCover doc={doc} missing={missing} />
      </span>
      <span className="switcher-text">
        <span className="switcher-title">{doc.title}</span>
        <span className="switcher-meta">
          {doc.author && <span className="switcher-author">{doc.author}</span>}
          {progress !== undefined && <span>{Math.round(progress * 100)}%</span>}
        </span>
      </span>
      {current && <Check size={16} className="switcher-check" />}
    </button>
  )
}
