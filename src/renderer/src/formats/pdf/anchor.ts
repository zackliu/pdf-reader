import type { Rect } from './geometry'

/**
 * PDF anchors. Every PDF locator anchor is `pdf:` + JSON of this shape:
 * - a reading position: page `p`, optionally `top` (PDF y of the top edge on screen);
 * - a highlight: page `p` of the first segment plus `segs`, rectangles in PDF user space per page;
 * - a search hit: page `p` plus `t`, the [start, end) range in the page's plain text.
 */
export interface PdfAnchor {
  p: number
  top?: number
  segs?: PdfSegment[]
  t?: [number, number]
}

export interface PdfSegment {
  p: number
  r: Rect[]
}

const PREFIX = 'pdf:'

export function encodeAnchor(anchor: PdfAnchor): string {
  return PREFIX + JSON.stringify(anchor)
}

export function decodeAnchor(anchor: string): PdfAnchor | undefined {
  if (!anchor.startsWith(PREFIX)) return undefined
  try {
    const value = JSON.parse(anchor.slice(PREFIX.length)) as PdfAnchor
    return Number.isInteger(value.p) ? value : undefined
  } catch {
    return undefined
  }
}

/** Rounds PDF coordinates to 0.01 pt to keep stored anchors compact. */
export function roundRect(rect: Rect): Rect {
  return rect.map((v) => Math.round(v * 100) / 100) as Rect
}
