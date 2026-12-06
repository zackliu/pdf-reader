import { Check, Copy, MapPin, MessageSquarePlus, Search, Trash2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { HIGHLIGHT_COLORS, type HighlightColor, type Highlight } from '@shared/model'
import { firstWords } from '../formats/words'
import { HIGHLIGHT_FILL } from '../palette'
import { IconButton, isTyping, useDismiss } from '../ui/controls'
import { NoteEditor } from './NotesPanel'
import { placingTarget, useReader, useSession, type Popover } from './session'

const GAP = 10
const TOP_LIMIT = 52

/** The one floating card for text: it highlights a selection and edits an existing highlight. */
export function AnnotationPopover() {
  const popover = useReader((s) => s.popover)
  const highlight = useReader((s) =>
    s.popover?.kind === 'highlight'
      ? s.annotations.find((a): a is Highlight => a.id === (s.popover as { id: string }).id && a.kind === 'highlight')
      : undefined,
  )
  if (!popover) return null
  if (popover.kind === 'highlight' && !highlight) return null
  return <Card key={popover.kind === 'highlight' ? popover.id : 'selection'} popover={popover} highlight={highlight} />
}

function Card({ popover, highlight }: { popover: Popover; highlight?: Highlight }) {
  const session = useSession()
  const placing = useReader((s) => (popover.kind === 'selection' ? placingTarget(s) : undefined))
  const ref = useRef<HTMLDivElement>(null)
  // Hidden until placed; opacity (not visibility) so the note field can take focus on mount.
  const [style, setStyle] = useState<CSSProperties>({ opacity: 0 })
  const [noteOpen, setNoteOpen] = useState(popover.kind === 'highlight' && (popover.editNote || !!highlight?.note))
  const [focusNote, setFocusNote] = useState(popover.kind === 'highlight' && popover.editNote)
  const [copied, setCopied] = useState(false)
  const rect = popover.kind === 'selection' ? popover.selection.rect : popover.rect

  useDismiss(ref, () => session.closePopover())
  usePlaceOnEnter(popover, placing)

  useLayoutEffect(() => {
    const card = ref.current
    if (!card) return
    const { offsetWidth: width, offsetHeight: height } = card
    const above = rect.top - GAP - height
    const top = above >= TOP_LIMIT ? above : Math.min(rect.bottom + GAP, window.innerHeight - height - 8)
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8)
    setStyle({ top, left })
  }, [rect, noteOpen])

  const quote = popover.kind === 'selection' ? popover.selection.quote.text : highlight!.quote.text
  const copy = () => {
    void navigator.clipboard.writeText(quote)
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }

  const pickColor = (color: HighlightColor) => {
    if (popover.kind === 'selection') void session.createHighlight(popover.selection, color, false)
    else void session.updateHighlight(highlight!.id, { color })
  }

  return (
    <div
      ref={ref}
      className="annotation-card"
      style={style}
      // Pressing a button must not drop the text selection it acts on.
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLTextAreaElement)) e.preventDefault()
      }}
    >
      <div className="annotation-row">
        {placing && popover.kind === 'selection' && (
          <>
            <IconButton className="place" label={`Place “${placeLabel(placing)}” here (Enter)`} onClick={() => void session.placeHighlight(popover.selection)}>
              <MapPin size={17} />
            </IconButton>
            <span className="divider" />
          </>
        )}
        <div className="swatches">
          {HIGHLIGHT_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              title={color[0].toUpperCase() + color.slice(1)}
              className={`swatch${highlight?.color === color ? ' selected' : ''}`}
              style={{ ['--swatch' as string]: HIGHLIGHT_FILL[color] }}
              onClick={() => pickColor(color)}
            />
          ))}
        </div>
        <span className="divider" />
        <IconButton
          label="Note"
          active={noteOpen}
          onClick={() => {
            if (popover.kind === 'selection') void session.createHighlight(popover.selection, 'yellow', true)
            else {
              setNoteOpen(!noteOpen)
              setFocusNote(true)
            }
          }}
        >
          <MessageSquarePlus size={17} />
        </IconButton>
        <IconButton label="Copy" onClick={copy}>
          {copied ? <Check size={17} /> : <Copy size={17} />}
        </IconButton>
        {popover.kind === 'selection' ? (
          <IconButton
            label="Search for this"
            onClick={() => {
              session.closePopover()
              session.openSearch(quote.replace(/\s+/g, ' ').trim().slice(0, 200))
            }}
          >
            <Search size={17} />
          </IconButton>
        ) : (
          <IconButton label="Delete highlight" onClick={() => void session.removeAnnotation(highlight!.id)}>
            <Trash2 size={17} />
          </IconButton>
        )}
      </div>
      {highlight && noteOpen && <NoteEditor highlight={highlight} autoFocus={focusNote} />}
    </div>
  )
}

function placeLabel(highlight: Highlight) {
  const start = firstWords(highlight.quote.text, 4)
  return start.cut ? `${start.text}…` : start.text
}

/** While a selection can take the highlight armed for placing, Enter places it there. */
function usePlaceOnEnter(popover: Popover, placing: Highlight | undefined) {
  const session = useSession()
  useEffect(() => {
    if (!placing || popover.kind !== 'selection') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || isTyping(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      void session.placeHighlight(popover.selection)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [session, popover, placing])
}
