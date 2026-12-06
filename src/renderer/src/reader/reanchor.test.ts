import { describe, expect, it } from 'vitest'
import type { Annotation, Bookmark, Highlight, Locator, Relocation } from '@shared/model'
import type { TextPoint, TextUnits } from '../formats/types'
import { holdsHighlights, reanchor } from './reanchor'

/** Deterministic filler prose: every page different, no phrase repeated by accident. */
function prose(seed: number, words: number) {
  const vocabulary = ['market', 'trend', 'bar', 'range', 'breakout', 'pullback', 'traders', 'signal', 'channel', 'wedge',
    'reversal', 'buyers', 'sellers', 'stop', 'entry', 'target', 'swing', 'leg', 'test', 'gap', 'climax', 'flag']
  let state = seed * 7919 + 17
  const out: string[] = []
  for (let i = 0; i < words; i++) {
    state = (state * 1103515245 + 12345) % 2147483648
    out.push(vocabulary[state % vocabulary.length] + (state % 5 === 0 ? `${state % 97}` : ''))
  }
  return out.join(' ')
}

function book(pages: string[]): TextUnits & { pages: string[] } {
  return {
    pages,
    count: pages.length,
    text: async (unit) => pages[unit],
    unitOf: (locator) => (locator.anchor.startsWith('u:') ? Number(locator.anchor.slice(2)) : undefined),
    locate: async (from: TextPoint, to: TextPoint): Promise<Locator> => ({
      anchor: `u:${from.unit}`,
      fraction: (from.unit + from.offset / Math.max(1, pages[from.unit].length)) / pages.length,
      page: `${from.unit}:${from.offset}-${to.unit}:${to.offset}`,
    }),
    positionAt: async (fraction) => ({ anchor: `at:${fraction.toFixed(3)}`, fraction }),
  }
}

/** A highlight made on `pages` over `text`, which must occur on page `unit`. */
function highlightOn(pages: string[], unit: number, text: string, id = 'h1'): Highlight {
  const start = pages[unit].indexOf(text)
  if (start < 0) throw new Error(`"${text}" is not on page ${unit}`)
  const end = start + text.length
  return {
    kind: 'highlight',
    id,
    docId: 'd',
    anchoredTo: 'old',
    locator: { anchor: `u:${unit}`, fraction: (unit + start / pages[unit].length) / pages.length },
    quote: { text, before: pages[unit].slice(Math.max(0, start - 200), start), after: pages[unit].slice(end, end + 200) },
    color: 'yellow',
    note: '',
    createdAt: '',
    updatedAt: '',
  }
}

const run = (annotations: Annotation[], units: TextUnits) => reanchor(annotations, units, new AbortController().signal)
const placed = (r: Relocation) => ('locator' in r ? r : undefined)

describe('reanchor', () => {
  const pages = Array.from({ length: 30 }, (_, i) => prose(i + 1, 220))

  it('finds a highlight after pages were inserted before it', async () => {
    const sentence = pages[12].split(' ').slice(40, 52).join(' ')
    const changed = [prose(900, 220), prose(901, 220), prose(902, 220), ...pages]
    const [result] = await run([highlightOn(pages, 12, sentence)], book(changed))
    const moved = placed(result)
    expect(moved?.locator.anchor).toBe('u:15')
    expect(moved?.quote?.text).toBe(sentence)
  })

  it('ignores spacing and line-break hyphens that differ between renderings', async () => {
    const cjk = ['在趋势中，价格行为交易者会寻找回调后的入场点，而不是追逐突破', prose(3, 200)]
    const cjkSpaced = ['在趋势中， 价格行为 交易者会寻找回调后的 入场点，而不是追逐 突破', prose(3, 200)]
    const [first] = await run([highlightOn(cjk, 0, '价格行为交易者会寻找回调后的入场点')], book(cjkSpaced))
    expect(placed(first)?.quote?.text).toBe('价格行为 交易者会寻找回调后的 入场点')

    const latin = ['The first representation of the market cycle shows a trend. ' + prose(4, 120)]
    const wrapped = ['The first repre- sentation of the market cycle shows a trend. ' + prose(4, 120)]
    const [second] = await run([highlightOn(latin, 0, 'representation of the market cycle')], book(wrapped))
    expect(placed(second)?.quote?.text).toBe('repre- sentation of the market cycle')
  })

  it('places an edited passage and takes its new wording', async () => {
    const original = 'Most breakouts fail, so experienced traders often fade the first attempt to leave a trading range.'
    const edited = 'Most breakouts fail, so experienced traders usually fade the first attempt to leave a trading range.'
    const before = [prose(5, 100) + ' ' + original + ' ' + prose(6, 100)]
    const after = [prose(5, 100) + ' ' + edited + ' ' + prose(6, 100)]
    const [result] = await run([highlightOn(before, 0, original)], book(after))
    expect(placed(result)?.quote?.text).toBe(edited)
  })

  it('leaves a highlight unplaced when its passage is gone', async () => {
    const passage = 'A wedge top after a buy climax is often followed by a two legged correction lasting about ten bars.'
    const before = [prose(7, 150) + ' ' + passage + ' ' + prose(8, 150)]
    const after = [prose(7, 150) + ' ' + prose(8, 150)]
    expect(await run([highlightOn(before, 0, passage)], book(after))).toEqual([{ id: 'h1', unplaced: true }])
  })

  it('tells repeated phrases apart by the text around them', async () => {
    const phrase = 'the market is always right'
    const page = `${prose(9, 60)} ${phrase} ${prose(10, 60)} ${phrase} ${prose(11, 60)}`
    const second = page.lastIndexOf(phrase)
    const highlight = highlightOn([page], 0, phrase)
    highlight.quote.before = page.slice(second - 200, second)
    highlight.quote.after = page.slice(second + phrase.length, second + phrase.length + 200)
    const changed = ['Preface. ' + page]
    const [result] = await run([highlight], book(changed))
    expect(placed(result)?.locator.page).toBe(`0:${second + 9}-0:${second + 9 + phrase.length}`)
  })

  it('does not guess between identical short phrases in identical surroundings', async () => {
    const block = `${prose(12, 40)} buy the close ${prose(13, 40)}`
    const page = `${block} ${block}`
    const highlight = highlightOn([page], 0, 'buy the close')
    expect(await run([highlight], book([page]))).toEqual([{ id: 'h1', unplaced: true }])
  })

  it('places a highlight that now runs across a page break', async () => {
    const sentence = 'Traders who wait for a second entry avoid many losing trades in tight trading ranges'
    const before = [`${prose(14, 80)} ${sentence} ${prose(15, 80)}`]
    const cut = before[0].indexOf('avoid')
    const after = [before[0].slice(0, cut), before[0].slice(cut)]
    const moved = placed((await run([highlightOn(before, 0, sentence)], book(after)))[0])
    expect(moved?.locator.page).toMatch(/^0:\d+-1:\d+$/)
    expect(moved?.quote?.text).toBe(sentence.replace('avoid', ' avoid').replace(/\s+/g, ' '))
  })

  it('moves bookmarks with the nearest placed highlight', async () => {
    const sentence = pages[20].split(' ').slice(10, 22).join(' ')
    const bookmark: Bookmark = {
      kind: 'bookmark', id: 'b1', docId: 'd', anchoredTo: 'old',
      locator: { anchor: 'u:21', fraction: 21 / 30 }, createdAt: '', updatedAt: '',
    }
    const changed = [...pages.slice(0, 5), prose(903, 220), prose(904, 220), prose(905, 220), ...pages.slice(5)]
    const results = await run([highlightOn(pages, 20, sentence), bookmark], book(changed))
    const moved = placed(results.find((r) => r.id === 'b1')!)
    expect(moved?.locator.fraction).toBeCloseTo(21 / 30 + (23 / 33 - 20 / 30), 1)
  })
})

describe('holdsHighlights', () => {
  const pages = Array.from({ length: 20 }, (_, i) => prose(i + 40, 200))
  const highlights = [3, 8, 14].map((unit, i) => highlightOn(pages, unit, pages[unit].split(' ').slice(30, 42).join(' '), `h${i}`))
  const signal = new AbortController().signal

  it('recognises a new version of the same book', async () => {
    const revised = pages.map((page, i) => (i === 8 ? page.replace(/market/g, 'markets') : page))
    expect(await holdsHighlights(highlights, book([prose(99, 200), ...revised]), signal)).toBe(true)
  })

  it('rejects a different book', async () => {
    const other = Array.from({ length: 20 }, (_, i) => prose(i + 500, 200))
    expect(await holdsHighlights(highlights, book(other), signal)).toBe(false)
  })

  it('looks by proportion for highlights in sections the new version no longer has', async () => {
    const long = Array.from({ length: 40 }, (_, i) => prose(i + 700, 200))
    const late = [25, 30, 35].map((unit, i) => highlightOn(long, unit, long[unit].split(' ').slice(30, 42).join(' '), `h${i}`))
    const renamed = { ...book(long), unitOf: () => -1 }
    expect(await holdsHighlights(late, renamed, signal)).toBe(true)
  })
})
