import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** Tooltip; include the shortcut, e.g. "Search (Ctrl+F)". */
  label: string
  active?: boolean
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, active, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`icon-button${active ? ' active' : ''}${className ? ` ${className}` : ''}`}
      {...rest}
    >
      {children}
    </button>
  )
})

/** Whether a key press goes into a text field rather than to shortcuts. */
export function isTyping(target: EventTarget | null) {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)
}

/** Calls `onDismiss` on Escape or a pointer press outside `ref` (and outside `ignore`). */
export function useDismiss(ref: RefObject<HTMLElement | null>, onDismiss: () => void, ignore?: RefObject<HTMLElement | null>) {
  const callback = useRef(onDismiss)
  callback.current = onDismiss
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node
      if (ref.current?.contains(target) || ignore?.current?.contains(target)) return
      callback.current()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      callback.current()
    }
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [ref, ignore])
}

/** A toolbar button that opens a small panel below it. */
export function MenuButton(props: { label: string; icon: ReactNode; badge?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  return (
    <>
      <IconButton ref={buttonRef} label={props.label} active={open} onClick={() => setOpen(!open)}>
        {props.icon}
        {props.badge}
      </IconButton>
      {open && (
        <MenuPanel anchor={buttonRef} label={props.label} onClose={() => setOpen(false)}>
          {props.children}
        </MenuPanel>
      )}
    </>
  )
}

/** A panel below `anchor`, kept inside the window; a press outside it or Escape closes it. */
export function MenuPanel(props: {
  anchor: RefObject<HTMLElement | null>
  label: string
  className?: string
  onClose: () => void
  children: ReactNode
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  // Transparent rather than hidden while it is measured, so a field inside can take focus at once.
  const [style, setStyle] = useState<CSSProperties>({ opacity: 0 })
  useDismiss(panelRef, props.onClose, props.anchor)

  useLayoutEffect(() => {
    if (!props.anchor.current || !panelRef.current) return
    const anchor = props.anchor.current.getBoundingClientRect()
    const width = panelRef.current.offsetWidth
    const left = Math.min(Math.max(8, anchor.left + anchor.width / 2 - width / 2), window.innerWidth - width - 8)
    setStyle({ top: anchor.bottom + 6, left })
  }, [props.anchor])

  return (
    <div ref={panelRef} className={`menu-panel${props.className ? ` ${props.className}` : ''}`} style={style} role="dialog" aria-label={props.label}>
      {props.children}
    </div>
  )
}

/** How long a destructive button waits for its second press. */
const CONFIRM_MS = 3000

/** A destructive button acts on a second press: the first arms it (`confirming`) for a few seconds. */
export function useConfirming(): [confirming: boolean, arm: () => void] {
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    if (!confirming) return
    const timer = setTimeout(() => setConfirming(false), CONFIRM_MS)
    return () => clearTimeout(timer)
  }, [confirming])
  return [confirming, () => setConfirming(true)]
}

/**
 * A menu at a point, such as where the reader right-clicked, kept inside the window. It takes the keyboard: arrow keys
 * move between its items, and focus goes back where it was when it closes.
 */
export function ContextMenu(props: { at: { x: number; y: number }; label: string; onClose: () => void; children: ReactNode }) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<CSSProperties>({ opacity: 0 })
  useDismiss(menuRef, props.onClose)

  useLayoutEffect(() => {
    const menu = menuRef.current!
    setStyle({
      left: Math.min(props.at.x, window.innerWidth - menu.offsetWidth - 8),
      top: Math.min(props.at.y, window.innerHeight - menu.offsetHeight - 8),
    })
  }, [props.at])

  useEffect(() => {
    const before = document.activeElement
    menuRef.current!.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    return () => {
      if (before instanceof HTMLElement && (document.activeElement === document.body || document.activeElement === null)) before.focus()
    }
  }, [])

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...menuRef.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    items.at((index + (e.key === 'ArrowDown' ? 1 : -1)) % items.length)?.focus()
  }

  return (
    <div ref={menuRef} className="menu-panel context-menu" style={style} role="menu" aria-label={props.label} onKeyDown={onKeyDown}>
      {props.children}
    </div>
  )
}

export function MenuItem(props: { icon: ReactNode; danger?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" className={`menu-item${props.danger ? ' danger' : ''}`} disabled={props.disabled} onClick={props.onClick}>
      {props.icon}
      <span>{props.children}</span>
    </button>
  )
}
