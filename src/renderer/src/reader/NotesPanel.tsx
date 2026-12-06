import { Bookmark, Check, ClipboardCopy, Highlighter, MapPin, MapPinOff, Pencil, Search, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Annotation, Highlight } from '@shared/model'
import { firstWords } from '../formats/words'
import { HIGHLIGHT_FILL } from '../palette'
import { IconButton } from '../ui/controls'
import { placement, placingTarget, useReader, useSession } from './session'

export function NotesPanel() {
  const annotations = useReader((s) => s.annotations)
  const doc = useReader((s) => s.doc)
  const [copied, setCopied] = useState(false)

  const copyAll = () => {
    void navigator.clipboard.writeText(toMarkdown(doc?.title ?? '', annotations))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <aside className="side-panel right notes" aria-label="Highlights and notes">
      <div className="panel-head">
        <span className="panel-title">Highlights &amp; notes</span>
        <span className="panel-count">{annotations.length || ''}</span>
        <IconButton label="Copy all as Markdown" disabled={!annotations.length} onClick={copyAll}>
          {copied ? <Check size={16} /> : <ClipboardCopy size={16} />}
        </IconButton>
      </div>
      {annotations.length === 0 ? (
        <div className="notes-empty">
          <Highlighter size={28} />
          <span>Select text to highlight</span>
        </div>
      ) : (
        <div className="note-list">
          {annotations.map((a) => (a.kind === 'highlight' ? <HighlightCard key={a.id} highlight={a} /> : <BookmarkCard key={a.id} annotation={a} />))}
        </div>
      )}
    </aside>
  )
}

function where(annotation: Annotation) {
  const { page, section } = annotation.locator
  return [section, page && `p. ${page}`].filter(Boolean).join(' · ')
}

/** A highlight in reading order: placed ones go to their spot; one not found in this version is armed for placing. */
function HighlightCard({ highlight }: { highlight: Highlight }) {
  const session = useSession()
  const state = useReader((s) => (s.doc ? placement(highlight, s.doc) : 'placed'))
  const armed = useReader((s) => placingTarget(s)?.id === highlight.id)
  const [editing, setEditing] = useState(false)
  const ref = useFocusedCard(highlight.id)
  const unplaced = state === 'unplaced'
  const lost = unplaced ? `Not found in this version · was ${where(highlight) || `${Math.round(highlight.locator.fraction * 100)}%`}` : undefined

  const onClick = () => {
    if (armed) return session.stopPlacing()
    session.revealAnnotation(highlight.id)
    if (unplaced) session.startPlacing(highlight.id)
  }

  return (
    <div ref={ref} className={`note-card ${state}${armed ? ' armed' : ''}`} title={lost} onClick={onClick}>
      <div className="note-quote" style={{ borderColor: HIGHLIGHT_FILL[highlight.color] }}>
        {highlight.quote.text}
      </div>
      {editing ? (
        <NoteEditor highlight={highlight} onDone={() => setEditing(false)} />
      ) : (
        highlight.note && <div className="note-text">{highlight.note}</div>
      )}
      <div className="note-meta">
        <span className="note-where">
          {unplaced ? (
            <span className="note-lost" title={lost}>
              {armed ? <MapPin size={12} /> : <MapPinOff size={12} />}
            </span>
          ) : (
            state === 'placed' && where(highlight)
          )}
        </span>
        <span className="note-actions" onClick={(e) => e.stopPropagation()}>
          {unplaced && (
            <IconButton label="Find text" onClick={() => session.openSearch(firstWords(highlight.quote.text, 6).text)}>
              <Search size={14} />
            </IconButton>
          )}
          <IconButton label="Edit note" onClick={() => setEditing(true)}>
            <Pencil size={14} />
          </IconButton>
          <IconButton label="Delete" onClick={() => void session.removeAnnotation(highlight.id)}>
            <Trash2 size={14} />
          </IconButton>
        </span>
      </div>
    </div>
  )
}

function BookmarkCard({ annotation }: { annotation: Annotation }) {
  const session = useSession()
  const ref = useFocusedCard(annotation.id)
  return (
    <div ref={ref} className="note-card bookmark" onClick={() => session.revealAnnotation(annotation.id)}>
      <div className="note-meta">
        <Bookmark size={14} fill="currentColor" className="bookmark-icon" />
        <span className="note-where">{where(annotation) || `${Math.round(annotation.locator.fraction * 100)}%`}</span>
        <span className="note-actions" onClick={(e) => e.stopPropagation()}>
          <IconButton label="Delete" onClick={() => void session.removeAnnotation(annotation.id)}>
            <Trash2 size={14} />
          </IconButton>
        </span>
      </div>
    </div>
  )
}

/** Brings the card into view, with a brief flash, when the session asks for it. */
function useFocusedCard(id: string) {
  const session = useSession()
  const focused = useReader((s) => s.noteFocus === id)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const card = ref.current
    if (!focused || !card) return
    card.scrollIntoView({ block: 'center', behavior: 'smooth' })
    card.animate([{ boxShadow: '0 0 0 2px var(--accent)' }, { boxShadow: '0 0 0 2px transparent' }], { duration: 1400, easing: 'ease-out' })
    session.noteShown()
  }, [focused, session])
  return ref
}

/** Saves as the user types; leaving the field (blur, Esc) ends editing. */
export function NoteEditor({ highlight, onDone, autoFocus = true }: { highlight: Highlight; onDone?: () => void; autoFocus?: boolean }) {
  const session = useSession()
  const [text, setText] = useState(highlight.note)
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!autoFocus) return
    const area = ref.current
    area?.focus()
    area?.setSelectionRange(area.value.length, area.value.length)
  }, [autoFocus])

  // Unmounting (popover closed, page turned) must not lose the last keystrokes.
  useEffect(() => () => void session.flushNote(), [session, highlight.id])

  const resize = () => {
    const area = ref.current
    if (!area) return
    area.style.height = 'auto'
    area.style.height = `${area.scrollHeight}px`
  }
  useEffect(resize, [text])

  return (
    <textarea
      ref={ref}
      className="note-editor"
      value={text}
      placeholder="Add a note…"
      rows={2}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        setText(e.target.value)
        session.draftNote(highlight.id, e.target.value)
      }}
      onBlur={() => onDone?.()}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && onDone) {
          e.preventDefault()
          e.stopPropagation()
          onDone()
        }
      }}
    />
  )
}

function toMarkdown(title: string, annotations: Annotation[]) {
  const lines = [`# ${title}`, '']
  for (const a of annotations) {
    if (a.kind === 'bookmark') {
      lines.push(`- Bookmark: ${where(a)}`, '')
      continue
    }
    lines.push(`> ${a.quote.text.replace(/\n+/g, ' ')}`, '')
    if (a.note) lines.push(a.note, '')
    const at = where(a)
    if (at) lines.push(`— ${at}`, '')
  }
  return lines.join('\n')
}
