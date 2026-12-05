import { ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { TocItem } from '../formats/types'
import { useReader, useSession } from './session'

/** Ids of the items from the root down to `id`. */
function pathTo(items: TocItem[], id: string): string[] | undefined {
  for (const item of items) {
    if (item.id === id) return [item.id]
    const below = pathTo(item.children, id)
    if (below) return [item.id, ...below]
  }
  return undefined
}

const NO_ITEMS: TocItem[] = []

export function TocPanel() {
  const session = useSession()
  const toc = useReader((s) => s.view?.toc ?? NO_ITEMS)
  const current = useReader((s) => s.position?.tocId)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const currentPath = useMemo(() => (current ? (pathTo(toc, current) ?? []) : []), [toc, current])
  const listRef = useRef<HTMLDivElement>(null)

  // The chapter being read is always visible: its ancestors open as the reader moves.
  useEffect(() => {
    if (currentPath.length < 2) return
    setExpanded((prev) => {
      const missing = currentPath.slice(0, -1).filter((id) => !prev.has(id))
      return missing.length ? new Set([...prev, ...missing]) : prev
    })
  }, [currentPath])

  useEffect(() => {
    listRef.current?.querySelector('.toc-item.current')?.scrollIntoView({ block: 'nearest' })
  }, [current, expanded])

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const render = (items: TocItem[], depth: number) =>
    items.map((item) => {
      const open = expanded.has(item.id)
      const inPath = currentPath.includes(item.id)
      return (
        <div key={item.id} role="treeitem" aria-expanded={item.children.length ? open : undefined}>
          <div
            className={`toc-item${item.id === current ? ' current' : inPath && !open ? ' contains-current' : ''}`}
            style={{ paddingLeft: 10 + depth * 14 }}
          >
            {item.children.length > 0 ? (
              <button type="button" className={`toc-twisty${open ? ' open' : ''}`} onClick={() => toggle(item.id)} tabIndex={-1}>
                <ChevronRight size={14} />
              </button>
            ) : (
              <span className="toc-twisty" />
            )}
            <button type="button" className="toc-label" onClick={() => void session.navigate({ tocId: item.id })}>
              <span className="toc-text">{item.label}</span>
              {item.page && <span className="toc-page">{item.page}</span>}
            </button>
          </div>
          {open && render(item.children, depth + 1)}
        </div>
      )
    })

  return (
    <aside className="side-panel left toc" aria-label="Contents">
      <div className="toc-list" role="tree" ref={listRef}>
        {render(toc, 0)}
      </div>
    </aside>
  )
}
