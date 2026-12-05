/**
 * Plain text of one PDF page, built from pdf.js text items. Item `i` here is the i-th item
 * with non-empty text, which is the i-th text span the pdf.js text layer renders (empty items
 * get no span), so a text offset maps to the rendered span and back.
 */
export class PageText {
  readonly text: string
  readonly #starts: number[]
  readonly #lengths: number[]
  readonly #tops: number[]

  constructor(items: readonly { str: string; hasEOL: boolean; transform: number[]; height: number }[]) {
    let text = ''
    const starts: number[] = []
    const lengths: number[] = []
    const tops: number[] = []
    for (const item of items) {
      if (item.str) {
        starts.push(text.length)
        lengths.push(item.str.length)
        tops.push(item.transform[5] + item.height)
        text += item.str
      }
      // Line ends become spaces so phrases that wrap across lines are still found.
      if (item.hasEOL && !text.endsWith(' ')) text += ' '
    }
    this.text = text
    this.#starts = starts
    this.#lengths = lengths
    this.#tops = tops
  }

  /** PDF y of the top of the line holding text offset `offset` (horizontal text). */
  topOf(offset: number): number {
    return this.#tops[this.positionOf(offset).item] ?? 0
  }

  get itemCount() {
    return this.#starts.length
  }

  /** Offset in `text` of a position inside item `item`. */
  offsetOf(item: number, offset: number): number {
    return (this.#starts[item] ?? this.text.length) + offset
  }

  /** The item and in-item offset holding text offset `offset`; separators map to the end of the preceding item. */
  positionOf(offset: number): { item: number; offset: number } {
    const starts = this.#starts
    if (!starts.length) return { item: 0, offset: 0 }
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return { item: lo, offset: Math.min(offset - starts[lo], this.#lengths[lo]) }
  }
}

export interface TextMatch {
  start: number
  end: number
}

const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}_]/u.test(ch)

/** All occurrences of `query` in `text`. */
export function findMatches(text: string, query: string, options: { matchCase: boolean; wholeWords: boolean }): TextMatch[] {
  if (!query) return []
  const haystack = options.matchCase ? text : text.toLocaleLowerCase()
  const needle = options.matchCase ? query : query.toLocaleLowerCase()
  const matches: TextMatch[] = []
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
    const end = at + needle.length
    if (options.wholeWords && (isWordChar(text[at - 1]) || isWordChar(text[end]))) continue
    matches.push({ start: at, end })
  }
  return matches
}

/** Text around a match for result lists, trimmed to whole words where possible. */
export function excerptOf(text: string, match: TextMatch, radius = 50) {
  const from = Math.max(0, match.start - radius)
  const to = Math.min(text.length, match.end + radius)
  let before = text.slice(from, match.start)
  let after = text.slice(match.end, to)
  const cutsWord = (at: number) => /\S/.test(text[at - 1] ?? ' ') && /\S/.test(text[at] ?? ' ')
  if (from > 0) before = '…' + (cutsWord(from) ? before.replace(/^\S*\s/, '') : before)
  if (to < text.length) after = (cutsWord(to) ? after.replace(/\s\S*$/, '') : after) + '…'
  return { before, match: text.slice(match.start, match.end), after }
}
