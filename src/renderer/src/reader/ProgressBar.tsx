import { CornerUpLeft, MapPinOff, X } from 'lucide-react'
import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Annotation } from '@shared/model'
import { HIGHLIGHT_FILL } from '../palette'
import { placement, useReader, useSession, wayBack } from './session'

/** A pointer this close (px) to a note's mark on the line means that note. */
const MARK_REACH = 5

/** A preview over the line at `fraction`, slid sideways in step with it so it stays above the line at either end. */
function previewAt(fraction: number, side: 'left' | 'right') {
  return { [side]: `${fraction * 100}%`, transform: `translateX(${side === 'left' ? -fraction * 100 : fraction * 100}%)` }
}

/** The book as a line: where you are, where chapters start, where your notes are. Drag or click to go. */
export function ProgressBar() {
  const session = useSession()
  const view = useReader((s) => s.view)
  const doc = useReader((s) => s.doc)
  const position = useReader((s) => s.position)
  const annotations = useReader((s) => s.annotations)
  const back = useReader(wayBack)
  const trackRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const ticks = useMemo(() => view?.sectionFractions() ?? [], [view])

  const fractionAt = (e: ReactPointerEvent) => {
    const rect = trackRef.current!.getBoundingClientRect()
    const x = view?.direction === 'rtl' ? rect.right - e.clientX : e.clientX - rect.left
    return Math.min(1, Math.max(0, x / rect.width))
  }

  const markAt = (fraction: number): Annotation | undefined => {
    const width = trackRef.current?.getBoundingClientRect().width ?? 1
    let best: Annotation | undefined
    let distance = MARK_REACH
    for (const a of annotations) {
      const d = Math.abs(a.locator.fraction - fraction) * width
      if (d <= distance) [best, distance] = [a, d]
    }
    return best
  }

  const current = position?.locator.fraction ?? 0
  const shown = dragging && hover !== null ? hover : current
  const mark = hover !== null && !dragging ? markAt(hover) : undefined
  const preview = hover !== null && view && !mark ? view.describe(hover) : null
  const side = view?.direction === 'rtl' ? 'right' : 'left'

  return (
    <footer className="progress">
      <div
        ref={trackRef}
        className={`progress-track${dragging ? ' dragging' : ''}`}
        onPointerMove={(e) => setHover(fractionAt(e))}
        onPointerLeave={() => !dragging && setHover(null)}
        onPointerDown={(e) => {
          if (!view || e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          setDragging(true)
          setHover(fractionAt(e))
        }}
        onPointerUp={(e) => {
          if (!dragging) return
          setDragging(false)
          const fraction = fractionAt(e)
          const target = markAt(fraction)
          if (target) session.revealAnnotation(target.id)
          else void session.navigate({ fraction })
        }}
        onLostPointerCapture={(e) => {
          // Ends every drag, including one cut short when another window takes the pointer.
          setDragging(false)
          if (!e.currentTarget.matches(':hover')) setHover(null)
        }}
      >
        <div className="progress-rail">
          <div className="progress-fill" style={{ [side === 'left' ? 'right' : 'left']: `${(1 - shown) * 100}%` }} />
          {ticks.map((f, i) => (
            <span key={i} className="progress-tick" style={{ [side]: `${f * 100}%` }} />
          ))}
          {annotations.map((a) => (
            <span
              key={a.id}
              className={`progress-mark ${a.kind}${doc ? ` ${placement(a, doc)}` : ''}`}
              style={{ [side]: `${a.locator.fraction * 100}%`, ['--mark' as string]: a.kind === 'highlight' ? HIGHLIGHT_FILL[a.color] : undefined }}
            />
          ))}
          <span className="progress-thumb" style={{ [side]: `${shown * 100}%` }} />
        </div>
        {mark && (
          <div className={`progress-preview mark${doc ? ` ${placement(mark, doc)}` : ''}`} style={previewAt(mark.locator.fraction, side)}>
            {mark.kind === 'highlight' ? (
              <span className="preview-quote" style={{ borderColor: HIGHLIGHT_FILL[mark.color] }}>
                {mark.quote.text}
              </span>
            ) : (
              <span className="preview-section">{mark.locator.section ?? 'Bookmark'}</span>
            )}
            {doc && placement(mark, doc) === 'unplaced' ? (
              <MapPinOff size={12} className="preview-page" />
            ) : (
              mark.locator.page && <span className="preview-page">p. {mark.locator.page}</span>
            )}
          </div>
        )}
        {preview && hover !== null && (
          <div className="progress-preview" style={previewAt(hover, side)}>
            {preview.section && <span className="preview-section">{preview.section}</span>}
            <span className="preview-page">{preview.page ?? `${Math.round(hover * 100)}%`}</span>
          </div>
        )}
      </div>
      <div className="progress-text">
        {back ? (
          <span className="back-pill">
            <button type="button" className="back-go" title="Go back (Alt+←)" onClick={() => void session.goBack()}>
              <CornerUpLeft size={14} />
              <span>{back.locator.page ? `p. ${back.locator.page}` : back.label}</span>
            </button>
            <button type="button" className="back-close" aria-label="Dismiss" onClick={() => session.dismissBack()}>
              <X size={12} />
            </button>
          </span>
        ) : (
          <span />
        )}
        <span className="progress-label">
          {position?.label}
          {position && <span className="progress-percent">{Math.round(current * 100)}%</span>}
        </span>
      </div>
    </footer>
  )
}
