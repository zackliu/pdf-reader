import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { HIGHLIGHT_FILL } from '../palette'
import { navigate, useReader } from './session'

/** The book as a line: where you are, where chapters start, where your notes are. Drag or click to go. */
export function ProgressBar() {
  const view = useReader((s) => s.view)
  const position = useReader((s) => s.position)
  const annotations = useReader((s) => s.annotations)
  const trackRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const ticks = useMemo(() => view?.sectionFractions() ?? [], [view])

  const fractionAt = (e: ReactPointerEvent) => {
    const rect = trackRef.current!.getBoundingClientRect()
    const x = view?.direction === 'rtl' ? rect.right - e.clientX : e.clientX - rect.left
    return Math.min(1, Math.max(0, x / rect.width))
  }

  const current = position?.locator.fraction ?? 0
  const shown = dragging && hover !== null ? hover : current
  const preview = hover !== null && view ? view.describe(hover) : null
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
          void navigate({ fraction: fractionAt(e) })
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
              className={`progress-mark ${a.kind}`}
              style={{ [side]: `${a.locator.fraction * 100}%`, background: a.kind === 'highlight' ? HIGHLIGHT_FILL[a.color] : undefined }}
            />
          ))}
          <span className="progress-thumb" style={{ [side]: `${shown * 100}%` }} />
        </div>
        {preview && hover !== null && (
          <div className="progress-preview" style={{ [side]: `${hover * 100}%` }}>
            {preview.section && <span className="preview-section">{preview.section}</span>}
            <span className="preview-page">{preview.page ?? `${Math.round(hover * 100)}%`}</span>
          </div>
        )}
      </div>
      <div className="progress-text">
        <span className="progress-section">{position?.locator.section}</span>
        <span className="progress-label">
          {position?.label}
          {position && <span className="progress-percent">{Math.round(current * 100)}%</span>}
        </span>
      </div>
    </footer>
  )
}
