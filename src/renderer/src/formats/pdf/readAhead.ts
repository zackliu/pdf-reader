/**
 * Pages drawn beyond the screen while the reader is idle: further pages in the reading direction, then the
 * pages just behind. pdf.js keeps a bounded set of drawn pages and evicts the one whose drawing started
 * earliest; a page is drawn ahead only when that eviction falls outside the read-ahead window, so reading
 * ahead never pushes out a neighbour it would draw again.
 */
const AHEAD = 4
const BEHIND = 2

export interface VisibleRange {
  views: unknown[]
  first?: { id: number }
  last?: { id: number }
}

/** pdf.js's drawn pages in eviction order, and how many it keeps. */
export interface DrawnCache<V> {
  views: V[]
  size: number
}

/** The nearest page around `visible` that is not drawn yet; pages are 1-based ids, `views` is 0-based. */
export function nextToDrawAhead<V extends { id: number }>(
  visible: VisibleRange,
  views: V[],
  forward: boolean,
  drawn: (view: V) => boolean,
  cache: DrawnCache<V>,
): V | null {
  if (!visible.views.length || !visible.first || !visible.last) return null
  const first = visible.first.id
  const last = visible.last.id
  const pick = (id: number) => {
    const view = views[id - 1]
    return view && !drawn(view) ? view : null
  }
  const candidate = () => {
    for (let i = 1; i <= AHEAD; i++) {
      const view = pick(forward ? last + i : first - i)
      if (view) return view
    }
    for (let i = 1; i <= BEHIND; i++) {
      const view = pick(forward ? first - i : last + i)
      if (view) return view
    }
    return null
  }
  const view = candidate()
  if (!view || cache.views.includes(view) || cache.views.length < cache.size) return view
  const evicted = cache.views[0].id
  const from = first - (forward ? BEHIND : AHEAD)
  const to = last + (forward ? AHEAD : BEHIND)
  return evicted >= from && evicted <= to ? null : view
}
