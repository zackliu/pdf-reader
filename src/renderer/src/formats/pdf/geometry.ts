/** Axis-aligned rectangle [x1, y1, x2, y2] with x1 < x2 and y1 < y2. */
export type Rect = [number, number, number, number]

/**
 * Joins the per-span rectangles of a selection into one rectangle per line fragment:
 * rectangles that share most of their height and touch horizontally become one.
 */
export function mergeLineRects(rects: Rect[]): Rect[] {
  const sorted = rects
    .filter(([x1, y1, x2, y2]) => x2 - x1 > 0.5 && y2 - y1 > 0.5)
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
  const merged: Rect[] = []
  for (const rect of sorted) {
    const last = merged.at(-1)
    if (last && sameLine(last, rect) && rect[0] <= last[2] + (rect[3] - rect[1]) * 0.6) {
      last[0] = Math.min(last[0], rect[0])
      last[1] = Math.min(last[1], rect[1])
      last[2] = Math.max(last[2], rect[2])
      last[3] = Math.max(last[3], rect[3])
    } else {
      merged.push([...rect])
    }
  }
  return merged
}

function sameLine(a: Rect, b: Rect) {
  const overlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
  return overlap > 0.6 * Math.min(a[3] - a[1], b[3] - b[1])
}

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]
}

/** Highest edge of `rects` in PDF space, where y grows upward: the top of the first line. */
export function topOf(rects: Rect[]): number {
  return Math.max(...rects.map((r) => r[3]))
}
