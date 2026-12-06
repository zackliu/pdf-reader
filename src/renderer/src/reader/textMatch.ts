/**
 * Text comparison primitives for finding a quoted passage again in a changed document.
 * Comparison happens on normalized text: compatibility forms folded, lower case, one form of quotes and dashes,
 * and no whitespace at all, so differences in line wrapping, kerning gaps and CJK spacing between two renderings
 * of the same text disappear. Each normalized character remembers the raw characters it came from.
 */
export interface NormalizedText {
  readonly text: string
  /** Raw index of the first raw character behind normalized character `i`. */
  readonly start: Int32Array
  /** Raw index just past the raw character behind normalized character `i`. */
  readonly end: Int32Array
}

const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/
const HYPHEN = /[-\u2010\u2011]/
const LATIN_LETTER = /\p{Script=Latin}/u
const SPACE = /\s/u
const FOLD: Record<string, string> = {
  '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u201b': "'", '\u2032': "'",
  '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u201f': '"', '\u2033': '"',
  '\u2012': '-', '\u2013': '-', '\u2014': '-', '\u2015': '-', '\u2212': '-', '\u2010': '-', '\u2011': '-',
}

export function normalize(raw: string): NormalizedText {
  let text = ''
  const start: number[] = []
  const end: number[] = []
  let previous = ''
  for (let i = 0; i < raw.length; ) {
    const code = raw.codePointAt(i)!
    const ch = String.fromCodePoint(code)
    const next = i + ch.length
    if (SPACE.test(ch) || INVISIBLE.test(ch)) {
      i = next
      continue
    }
    if (HYPHEN.test(ch) && LATIN_LETTER.test(previous) && isLineBreakHyphen(raw, next)) {
      // "repre-⏎sentation" is the word "representation" broken at a line end.
      i = next
      continue
    }
    const folded = (FOLD[ch] ?? ch).normalize('NFKC').toLowerCase()
    text += folded
    for (let k = 0; k < folded.length; k++) {
      start.push(i)
      end.push(next)
    }
    previous = ch
    i = next
  }
  return { text, start: Int32Array.from(start), end: Int32Array.from(end) }
}

function isLineBreakHyphen(raw: string, after: number) {
  let j = after
  while (j < raw.length && SPACE.test(raw[j])) j++
  return j > after && j < raw.length && LATIN_LETTER.test(raw[j])
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/** Length weighted by how much a character says: a CJK character counts as 2.5 Latin letters. */
export function effectiveLength(text: string) {
  let length = 0
  for (const ch of text) length += CJK.test(ch) ? 2.5 : 1
  return length
}

/** 1 for equal strings, 0 for nothing in common (1 − edit distance / longer length). */
export function similarity(a: string, b: string) {
  const longer = Math.max(a.length, b.length)
  return longer ? 1 - editDistance(a, b) / longer : 1
}

export function editDistance(a: string, b: string) {
  if (a === b) return 0
  let prev = new Int32Array(b.length + 1)
  let row = new Int32Array(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      row[j] = Math.min(prev[j - 1] + cost, prev[j] + 1, row[j - 1] + 1)
    }
    ;[prev, row] = [row, prev]
  }
  return prev[b.length]
}

export interface ApproximateMatch {
  start: number
  end: number
  errors: number
  /** Fewest errors of a match ending away from this one; Infinity when there is none. */
  runnerUp: number
}

/**
 * The substring of `text` closest to `pattern` by edit distance (Sellers' algorithm); among equally close ones
 * the one ending nearest `near`.
 */
export function closestSubstring(pattern: string, text: string, near = 0): ApproximateMatch | undefined {
  const m = pattern.length
  const n = text.length
  if (!m || !n) return undefined
  let prev = new Int32Array(n + 1)
  let row = new Int32Array(n + 1)
  let prevStart = new Int32Array(n + 1)
  let rowStart = new Int32Array(n + 1)
  for (let j = 0; j <= n; j++) prevStart[j] = j
  for (let i = 1; i <= m; i++) {
    row[0] = i
    rowStart[0] = 0
    const p = pattern.charCodeAt(i - 1)
    for (let j = 1; j <= n; j++) {
      const diagonal = prev[j - 1] + (p === text.charCodeAt(j - 1) ? 0 : 1)
      const up = prev[j] + 1
      const left = row[j - 1] + 1
      if (diagonal <= up && diagonal <= left) {
        row[j] = diagonal
        rowStart[j] = prevStart[j - 1]
      } else if (up <= left) {
        row[j] = up
        rowStart[j] = prevStart[j]
      } else {
        row[j] = left
        rowStart[j] = rowStart[j - 1]
      }
    }
    ;[prev, row] = [row, prev]
    ;[prevStart, rowStart] = [rowStart, prevStart]
  }
  let best = -1
  for (let j = 1; j <= n; j++) {
    if (best < 0 || prev[j] < prev[best] || (prev[j] === prev[best] && Math.abs(j - near) < Math.abs(best - near))) best = j
  }
  const start = prevStart[best]
  let runnerUp = Infinity
  for (let j = 1; j <= n; j++) {
    if (j - m >= best || j <= start) runnerUp = Math.min(runnerUp, prev[j])
  }
  return { start, end: best, errors: prev[best], runnerUp }
}
