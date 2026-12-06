import { ArrowLeftRight, Link2 } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { ReadingContext } from '@shared/model'
import { closePane, focusedSession, focusPane, swapPanes, toggleLinked, toggleSplit, updateSettings, useApp, type Pane } from '../app/store'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { ReaderPane } from './ReaderPane'
import { FONT_SCALE } from './TopBar'
import { selectedText, wayBack } from './session'

const lumen = window.lumen

/** Narrowest a pane can be dragged to: room for its top bar's buttons. */
const MIN_PANE_PX = 400
/** A divider dragged this close to the middle settles there. */
const SNAP = 0.02

/** The reading area: one pane, or two side by side with a divider between them. */
export function Workspace() {
  const panes = useApp((s) => s.panes)
  const focusedPane = useApp((s) => s.focusedPane)
  const linked = useApp((s) => s.linked)
  const [share, setShare] = useState(0.5)
  const ref = useRef<HTMLDivElement>(null)
  const split = panes.length > 1

  useKeyboard()
  useReadingReport(panes, focusedPane)
  useLinkedTurns(panes, linked)
  useFocusFollows(focusedPane)

  // Panes keep their DOM order (by id) and swap places with CSS order: moving a book's frame in the DOM would reload it.
  const byId = panes.toSorted((a, b) => a.id - b.id)
  return (
    <div ref={ref} className={`workspace${split ? ' split' : ''}${split && linked ? ' linked' : ''}`}>
      {byId.map((pane) => {
        const index = panes.indexOf(pane)
        return (
          <div
            key={pane.id}
            className="pane-slot"
            data-side={index === 0 ? 'left' : 'right'}
            style={{ order: index * 2, flexGrow: split ? (index === 0 ? share : 1 - share) : 1 }}
          >
            <ErrorBoundary exitLabel={split ? 'Close' : 'Back to library'} onExit={() => closePane(pane.id)}>
              <ReaderPane pane={pane} focused={split && pane.id === focusedPane} />
            </ErrorBoundary>
          </div>
        )
      })}
      {split && <Divider workspace={ref} linked={linked} onResize={setShare} />}
    </div>
  )
}

function Divider(props: { workspace: React.RefObject<HTMLDivElement | null>; linked: boolean; onResize: (share: number) => void }) {
  const [dragging, setDragging] = useState(false)
  const shareAt = (e: ReactPointerEvent) => {
    const rect = props.workspace.current!.getBoundingClientRect()
    const min = Math.min(0.5, MIN_PANE_PX / rect.width)
    const share = Math.min(1 - min, Math.max(min, (e.clientX - rect.left) / rect.width))
    return Math.abs(share - 0.5) < SNAP ? 0.5 : share
  }
  return (
    <div
      className={`split-divider${dragging ? ' dragging' : ''}`}
      style={{ order: 1 }}
      title="Drag to resize · double-click to make equal"
      onPointerDown={(e) => {
        if (e.button !== 0 || e.target !== e.currentTarget) return
        e.currentTarget.setPointerCapture(e.pointerId)
        setDragging(true)
      }}
      onPointerMove={(e) => dragging && props.onResize(shareAt(e))}
      onLostPointerCapture={() => setDragging(false)}
      onDoubleClick={(e) => e.target === e.currentTarget && props.onResize(0.5)}
    >
      <div className="split-tools">
        <button
          type="button"
          className={props.linked ? 'active' : ''}
          aria-pressed={props.linked}
          title={props.linked ? 'Pages turn together · click to turn each side on its own' : 'Turn pages on both sides together'}
          onClick={toggleLinked}
        >
          <Link2 size={15} />
        </button>
        <button type="button" title="Swap sides" onClick={swapPanes}>
          <ArrowLeftRight size={15} />
        </button>
      </div>
    </div>
  )
}

/** With linked panes, a page turn on one side turns the other side the same way. */
function useLinkedTurns(panes: Pane[], linked: boolean) {
  useEffect(() => {
    if (!linked || panes.length < 2) return
    const [a, b] = panes
    const offs = [a.session.onTurn((direction) => b.session.follow(direction)), b.session.onTurn((direction) => a.session.follow(direction))]
    return () => offs.forEach((off) => off())
  }, [panes, linked])
}

/** Typing and keys follow the focused pane: focus left inside the other pane (a search field, a note, a book frame) is let go. */
function useFocusFollows(focusedPane: number | null) {
  useEffect(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement && !active.closest(`[data-pane="${focusedPane}"]`)) active.blur()
  }, [focusedPane])
}

/** Tells AI agents what is on screen, the focused pane first, and names the focused book in the window title. */
function useReadingReport(panes: Pane[], focusedPane: number | null) {
  useEffect(() => () => lumen.reading.report([]), [])

  useEffect(() => {
    const ordered = panes.toSorted((a, b) => Number(b.id === focusedPane) - Number(a.id === focusedPane))
    const reading = () => ordered.filter(({ session }) => session.state.doc && session.state.position)
    let sent = ''
    const report = () => {
      const contexts = reading().map(({ session: { state } }): ReadingContext => {
        const selection = selectedText(state)
        return { docId: state.doc!.id, locator: state.position!.locator, ...(selection && { selection }) }
      })
      const text = JSON.stringify(contexts)
      if (text !== sent) lumen.reading.report(contexts)
      sent = text
      const { session, book } = ordered[0]
      document.title = session.state.view?.metadata.title ?? book.doc.title
    }
    report()
    const offs = ordered.map(({ session }) => session.store.subscribe(report))
    const stopProviding = lumen.reading.provideVisibleText(() =>
      Promise.all(reading().map(({ session }) => session.state.view!.visibleText())),
    )
    return () => {
      offs.forEach((off) => off())
      stopProviding()
    }
  }, [panes, focusedPane])
}

function isTyping(target: EventTarget | null) {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)
}

/** One set of reading shortcuts for the window; they act on the focused pane. */
function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey
      const key = e.key
      if (ctrl && e.code === 'Backslash') {
        e.preventDefault()
        void toggleSplit()
        return
      }
      if (ctrl && (key === '1' || key === '2')) {
        const pane = useApp.getState().panes[Number(key) - 1]
        if (pane) focusPane(pane.id)
        e.preventDefault()
        return
      }

      const session = focusedSession()
      const state = session?.state
      if (!session || !state?.view) return
      const { view, popover, panel, toc } = state

      if (key === 'Escape') {
        if (popover) session.closePopover()
        else if (panel) session.togglePanel(panel)
        else if (toc) session.toggleToc(false)
        else if (wayBack(state)) session.dismissBack()
        else return
        e.preventDefault()
        return
      }
      if (ctrl && key.toLowerCase() === 'f') {
        e.preventDefault()
        session.openSearch(selectedText(state)?.replace(/\s+/g, ' ').trim().slice(0, 200))
        return
      }
      if (key === 'F3') {
        e.preventDefault()
        session.stepHit(e.shiftKey ? -1 : 1)
        return
      }
      if (isTyping(e.target)) return

      const rtl = view.direction === 'rtl'
      const sizeStep = (direction: 1 | -1) => {
        if (view.capabilities.zoom) return view.zoom(direction > 0 ? 'in' : 'out')
        const { fontScale } = useApp.getState().settings
        const next = Math.min(FONT_SCALE.max, Math.max(FONT_SCALE.min, fontScale + direction * FONT_SCALE.step))
        void updateSettings({ fontScale: next })
      }

      let handled = true
      if (ctrl && (key === '=' || key === '+')) sizeStep(1)
      else if (ctrl && key === '-') sizeStep(-1)
      else if (ctrl && key === '0') {
        if (view.capabilities.zoom) view.zoom('fit-page')
        else void updateSettings({ fontScale: 100 })
      } else if (ctrl && key.toLowerCase() === 'd') void session.toggleBookmark()
      else if (e.altKey && key === 'ArrowLeft') void session.goBack()
      else if (ctrl || e.altKey) handled = false
      else if (key === 'ArrowRight') session.turn(rtl ? -1 : 1)
      else if (key === 'ArrowLeft') session.turn(rtl ? 1 : -1)
      else if (key === 'PageDown' || (key === ' ' && !e.shiftKey)) session.turn(1)
      else if (key === 'PageUp' || (key === ' ' && e.shiftKey)) session.turn(-1)
      else handled = false
      if (handled) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
