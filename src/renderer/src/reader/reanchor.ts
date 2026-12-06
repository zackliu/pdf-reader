import { QUOTE_CONTEXT_CHARS, type Annotation, type Highlight, type Locator, type Quote, type Relocation } from '@shared/model'
import { closestSubstring, effectiveLength, normalize, similarity, type NormalizedText } from './textMatch'

/**
 * Finds annotations again in a changed version of their book. A highlight is searched by its quote near where it
 * used to be; it is placed only when the text and its surroundings agree well enough, because a highlight on the
 * wrong passage is worse than a highlight left unplaced. Bookmarks follow the shift of the nearest placed highlight.
 */

/** A raw text offset inside one text unit (a PDF page, an EPUB section). */
export interface TextPoint {
  unit: number
  offset: number
}

/** The open document as consecutive units of plain text, as a format provides it. */
export interface TextUnits {
  readonly count: number
  text(unit: number): Promise<string>
  /** Unit an anchor of an earlier version of this book points into, when the anchor tells. */
  unitOf(locator: Locator): number | undefined
  /** Highlight locator of the text from `from` to `to`; undefined when the format cannot mark it. */
  locate(from: TextPoint, to: TextPoint): Promise<Locator | undefined>
  /** Position locator at a fraction of the document. */
  positionAt(fraction: number): Promise<Locator>
}

/** Normalized characters of surrounding text compared on each side. */
const CONTEXT = 40
const MIN_CONTEXT = 10
/** Effective length from which a quote identifies its place without strong context. */
const DISTINCTIVE = 25
const FUZZY_MIN = 20
const MAX_EXACT_CANDIDATES = 50
const FUZZY_RADIUS = 3
/** Normalized characters searched approximately around the expected place. */
const FUZZY_CHARS = 60_000
/** Quotes longer than this are located by their head and tail. */
const LONG_QUOTE = 200
const QUOTE_END = 80
/** Longest quote whose edit distance is computed in full. */
const LONGEST_COMPARED = 1000

interface Unit {
  raw: string
  norm: NormalizedText
}

/** Normalized text of units `from..to` joined end to end. */
interface Joined {
  text: string
  from: number
  /** Offset in `text` where each unit starts. */
  starts: number[]
  units: Unit[]
}

interface Placement {
  from: TextPoint
  to: TextPoint
  /** Context agreement; undefined when the quote was saved without surrounding text. */
  context?: number
  /** Found by the whole-document pass, away from where the book's other changes suggested. */
  far?: true
}

class Corpus {
  readonly #units: TextUnits
  readonly #cache = new Map<number, Promise<Unit>>()
  #all?: Promise<Joined>

  constructor(units: TextUnits) {
    this.#units = units
  }

  get count() {
    return this.#units.count
  }

  unit(index: number): Promise<Unit> {
    let unit = this.#cache.get(index)
    if (!unit) {
      unit = this.#units.text(index).then((raw) => ({ raw, norm: normalize(raw) }))
      this.#cache.set(index, unit)
    }
    return unit
  }

  async join(from: number, to: number): Promise<Joined> {
    from = Math.max(0, from)
    to = Math.min(this.count - 1, to)
    const units: Unit[] = []
    for (let i = from; i <= to; i++) units.push(await this.unit(i))
    const starts: number[] = []
    let text = ''
    for (const unit of units) {
      starts.push(text.length)
      text += unit.norm.text
    }
    return { text, from, starts, units }
  }

  all(): Promise<Joined> {
    this.#all ??= this.join(0, this.count - 1)
    return this.#all
  }
}

/** Unit index (within the joined range) holding joined offset `at`. */
function slotOf(joined: Joined, at: number) {
  let slot = 0
  while (slot + 1 < joined.starts.length && joined.starts[slot + 1] <= at) slot++
  return slot
}

/** Raw point where joined normalized character `at` starts, or (`edge` end) where it ends. */
function pointAt(joined: Joined, at: number, edge: 'start' | 'end'): TextPoint {
  const slot = slotOf(joined, at)
  const norm = joined.units[slot].norm
  const local = at - joined.starts[slot]
  return { unit: joined.from + slot, offset: edge === 'start' ? norm.start[local] : norm.end[local] }
}

interface Pattern {
  quote: string
  before: string
  after: string
  effective: number
}

function patternOf(quote: Quote): Pattern {
  const text = normalize(quote.text).text
  return {
    quote: text,
    before: normalize(quote.before).text.slice(-CONTEXT),
    after: normalize(quote.after).text.slice(0, CONTEXT),
    effective: effectiveLength(text),
  }
}

/** Mean similarity of the text around `start..end` to the quote's saved surroundings, over sides long enough on both. */
function contextAgreement(pattern: Pattern, text: string, start: number, end: number): number | undefined {
  const sides: number[] = []
  const before = Math.min(pattern.before.length, start)
  if (before >= MIN_CONTEXT) sides.push(similarity(pattern.before.slice(-before), text.slice(start - before, start)))
  const after = Math.min(pattern.after.length, text.length - end)
  if (after >= MIN_CONTEXT) sides.push(similarity(pattern.after.slice(0, after), text.slice(end, end + after)))
  return sides.length ? sides.reduce((a, b) => a + b) / sides.length : undefined
}

interface Candidate {
  start: number
  end: number
  context?: number
  score: number
}

class Matcher {
  readonly #corpus: Corpus

  constructor(corpus: Corpus) {
    this.#corpus = corpus
  }

  get #radius() {
    return Math.min(25, Math.max(10, Math.ceil(this.#corpus.count * 0.05)))
  }

  /** Where the quote is now, searched around unit `expected`; `local` skips the whole-document pass. */
  async place(quote: Quote, expected: number, local = false): Promise<Placement | undefined> {
    const pattern = patternOf(quote)
    if (!pattern.quote) return undefined
    const window = await this.#corpus.join(expected - this.#radius, expected + this.#radius)
    const nearby = this.#exact(pattern, window, expected) ?? (await this.#approximate(pattern, expected))
    if (nearby || local || pattern.effective < DISTINCTIVE) return nearby
    const anywhere = this.#exact(pattern, await this.#corpus.all(), expected)
    return anywhere && { ...anywhere, far: true }
  }

  #proximity(joined: Joined, at: number, expected: number) {
    const unit = joined.from + slotOf(joined, at)
    return 1 - Math.min(1, Math.abs(unit - expected) / Math.max(10, 0.2 * this.#corpus.count))
  }

  #exact(pattern: Pattern, joined: Joined, expected: number): Placement | undefined {
    const hits: number[] = []
    for (let at = joined.text.indexOf(pattern.quote); at >= 0; at = joined.text.indexOf(pattern.quote, at + 1)) hits.push(at)
    if (!hits.length) return undefined
    const nearest = hits
      .map((at) => ({ at, proximity: this.#proximity(joined, at, expected) }))
      .sort((a, b) => b.proximity - a.proximity)
      .slice(0, MAX_EXACT_CANDIDATES)
    const candidates: Candidate[] = nearest
      .map(({ at, proximity }) => {
        const end = at + pattern.quote.length
        const context = contextAgreement(pattern, joined.text, at, end)
        return { start: at, end, context, score: 0.65 + 0.3 * (context ?? 0) + 0.05 * proximity }
      })
      .sort((a, b) => b.score - a.score)
    const [best, second] = candidates
    const accepted =
      pattern.effective >= DISTINCTIVE
        ? second
          ? best.context !== undefined && best.context >= 0.45 && best.score - second.score >= 0.08
          : best.context === undefined || best.context >= 0.3
        : best.context !== undefined && best.context >= 0.65 && (!second || best.score - second.score >= 0.1)
    return accepted ? this.#placement(joined, best) : undefined
  }

  async #approximate(pattern: Pattern, expected: number): Promise<Placement | undefined> {
    if (pattern.effective < FUZZY_MIN) return undefined
    const units = await this.#corpus.join(expected - FUZZY_RADIUS, expected + FUZZY_RADIUS)
    // Approximate search costs quote × text; long units (whole EPUB chapters) are searched around where `expected` starts.
    const center = units.starts[Math.min(expected - units.from, units.starts.length - 1)] ?? 0
    const offset = Math.max(0, center - FUZZY_CHARS / 2)
    const text = units.text.slice(offset, offset + FUZZY_CHARS)
    const near = center - offset
    const { quote } = pattern
    let start: number
    let end: number
    let textSimilarity: number
    if (quote.length <= LONG_QUOTE) {
      const match = closestSubstring(quote, text, near)
      if (!match || match.runnerUp <= match.errors) return undefined
      ;({ start, end } = match)
      textSimilarity = similarity(quote, text.slice(start, end))
    } else {
      const head = closestSubstring(quote.slice(0, QUOTE_END), text, near)
      if (!head || head.runnerUp <= head.errors) return undefined
      const region = text.slice(head.start, head.start + Math.ceil(quote.length * 1.45))
      const tail = closestSubstring(quote.slice(-QUOTE_END), region, quote.length)
      if (!tail) return undefined
      start = head.start
      end = head.start + tail.end
      if (end - start < quote.length * 0.65) return undefined
      // Edit distance over a very long quote is too slow to compute while reading; its ends and span stand in for it.
      textSimilarity =
        quote.length > LONGEST_COMPARED
          ? (1 - (head.errors + tail.errors) / (2 * QUOTE_END)) * Math.min(1, (end - start) / quote.length, quote.length / (end - start))
          : similarity(quote, text.slice(start, end))
    }
    const context = contextAgreement(pattern, text, start, end)
    const accepted =
      (textSimilarity >= 0.8 && (context === undefined ? textSimilarity >= 0.9 : context >= 0.5)) ||
      (textSimilarity >= 0.75 && context !== undefined && context >= 0.7)
    return accepted ? this.#placement(units, { start: start + offset, end: end + offset, context, score: 0 }) : undefined
  }

  #placement(joined: Joined, candidate: Candidate): Placement {
    return {
      from: pointAt(joined, candidate.start, 'start'),
      to: pointAt(joined, candidate.end - 1, 'end'),
      context: candidate.context,
    }
  }

  async quoteOf(from: TextPoint, to: TextPoint): Promise<Quote> {
    const pieces: string[] = []
    for (let unit = from.unit; unit <= to.unit; unit++) {
      const raw = (await this.#corpus.unit(unit)).raw
      pieces.push(raw.slice(unit === from.unit ? from.offset : 0, unit === to.unit ? to.offset : raw.length))
    }
    const first = (await this.#corpus.unit(from.unit)).raw
    const last = (await this.#corpus.unit(to.unit)).raw
    const collapse = (text: string) => text.replace(/\s+/g, ' ')
    return {
      text: collapse(pieces.join(' ')).trim(),
      before: collapse(first.slice(Math.max(0, from.offset - QUOTE_CONTEXT_CHARS), from.offset)),
      after: collapse(last.slice(to.offset, to.offset + QUOTE_CONTEXT_CHARS)),
    }
  }
}

function expectedUnit(units: TextUnits, locator: Locator) {
  return units.unitOf(locator) ?? Math.round(locator.fraction * (units.count - 1))
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high)

/** New places for `annotations` in the document `units` describes, in one pass over the book. */
export async function reanchor(annotations: readonly Annotation[], units: TextUnits, signal: AbortSignal): Promise<Relocation[]> {
  const matcher = new Matcher(new Corpus(units))
  const byOrder = [...annotations].sort((a, b) => a.locator.fraction - b.locator.fraction)
  const relocations: Relocation[] = []
  const shifts: { at: number; shift: number }[] = []
  let drift = 0
  for (const highlight of byOrder.filter((a): a is Highlight => a.kind === 'highlight')) {
    // Matching is synchronous work; giving the event loop a turn per highlight keeps the page responsive.
    await new Promise((resolve) => setTimeout(resolve))
    if (signal.aborted) return relocations
    const hinted = expectedUnit(units, highlight.locator)
    const placement = await matcher.place(highlight.quote, clamp(hinted + drift, 0, units.count - 1))
    const locator = placement && (await units.locate(placement.from, placement.to))
    if (!placement || !locator) {
      relocations.push({ id: highlight.id, unplaced: true })
      continue
    }
    // A passage moved far away says nothing about how the text around the next highlight moved.
    if (!placement.far) drift = placement.from.unit - hinted
    shifts.push({ at: highlight.locator.fraction, shift: locator.fraction - highlight.locator.fraction })
    relocations.push({ id: highlight.id, locator, quote: await matcher.quoteOf(placement.from, placement.to) })
  }
  for (const bookmark of byOrder.filter((a) => a.kind === 'bookmark')) {
    if (signal.aborted) return relocations
    const at = bookmark.locator.fraction
    const nearest = shifts.reduce<{ at: number; shift: number } | undefined>(
      (best, s) => (!best || Math.abs(s.at - at) < Math.abs(best.at - at) ? s : best),
      undefined,
    )
    relocations.push({ id: bookmark.id, locator: await units.positionAt(clamp(at + (nearest?.shift ?? 0), 0, 1)) })
  }
  return relocations
}

/** Up to this many highlights of a candidate book are looked for when telling whether a file is a version of it. */
const PROBES = 8

/**
 * Whether the open document holds the text that `highlights` (of another book record) were made on: at least half of
 * a spread-out sample, and at least two (one for a book with a single highlight), are found in place with their
 * surrounding text.
 */
export async function holdsHighlights(highlights: readonly Highlight[], units: TextUnits, signal: AbortSignal): Promise<boolean> {
  const placed = highlights.filter((h) => !h.unplaced).sort((a, b) => a.locator.fraction - b.locator.fraction)
  const step = Math.max(1, placed.length / PROBES)
  const sample = Array.from({ length: Math.min(PROBES, placed.length) }, (_, i) => placed[Math.floor(i * step)])
  if (!sample.length) return false
  const matcher = new Matcher(new Corpus(units))
  let found = 0
  for (const highlight of sample) {
    if (signal.aborted) return false
    const placement = await matcher.place(highlight.quote, expectedUnit(units, highlight.locator), true)
    if (placement?.context !== undefined && placement.context >= 0.5) found++
  }
  return found >= Math.min(2, sample.length) && found * 2 >= sample.length
}
