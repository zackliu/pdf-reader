import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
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

/** While `active`, calls `onDismiss` on Escape or a pointer press outside `ref` (and outside `ignore`). */
export function useDismiss(
  ref: RefObject<HTMLElement | null>,
  onDismiss: () => void,
  ignore?: RefObject<HTMLElement | null>,
  active = true,
) {
  const callback = useRef(onDismiss)
  callback.current = onDismiss
  useEffect(() => {
    if (!active) return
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
  }, [ref, ignore, active])
}

/** A toolbar button that opens a small panel below it. */
export function MenuButton(props: { label: string; icon: ReactNode; badge?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' })
  useDismiss(panelRef, () => setOpen(false), buttonRef, open)

  useLayoutEffect(() => {
    if (!open || !buttonRef.current || !panelRef.current) return
    const button = buttonRef.current.getBoundingClientRect()
    const width = panelRef.current.offsetWidth
    const left = Math.min(Math.max(8, button.left + button.width / 2 - width / 2), window.innerWidth - width - 8)
    setStyle({ top: button.bottom + 6, left })
  }, [open])

  return (
    <>
      <IconButton ref={buttonRef} label={props.label} active={open} onClick={() => setOpen(!open)}>
        {props.icon}
        {props.badge}
      </IconButton>
      {open && (
        <div ref={panelRef} className="menu-panel" style={style} role="dialog" aria-label={props.label}>
          {props.children}
        </div>
      )}
    </>
  )
}
