import type { HighlightColor } from '@shared/model'

/** Highlight fill colors; every format draws highlights with these. */
export const HIGHLIGHT_FILL: Record<HighlightColor, string> = {
  yellow: '#ffd43b',
  green: '#8ce99a',
  blue: '#74c0fc',
  pink: '#faa2c1',
  purple: '#c0a6fd',
}

/** Fill of the search hit the reader is looking at. */
export const CURRENT_HIT_FILL = '#ff922b'
