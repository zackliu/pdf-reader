import { describe, expect, it } from 'vitest'
import { PageText, excerptOf, findMatches } from './pageText'

const item = (str: string, hasEOL = false, top = 700) => ({ str, hasEOL, transform: [1, 0, 0, 1, 0, top], height: 10 })

describe('PageText', () => {
  it('indexes only items that render a text span', () => {
    const page = new PageText([item('Attention'), item(''), item(' is all'), item('', true), item('you need')])
    expect(page.text).toBe('Attention is all you need')
    expect(page.itemCount).toBe(3)
    // "you" sits in the third rendered span, not the fifth pdf.js item.
    expect(page.positionOf(page.text.indexOf('you'))).toEqual({ item: 2, offset: 0 })
    expect(page.offsetOf(2, 4)).toBe(page.text.indexOf('need'))
  })

  it('joins wrapped lines with one space so phrases across lines are found', () => {
    const page = new PageText([item('multi-', false), item('head', true, 700), item('attention', true, 688)])
    expect(page.text).toBe('multi-head attention ')
    expect(page.topOf(page.text.indexOf('attention'))).toBe(698)
  })

  it('maps a line-end separator to the end of the preceding item', () => {
    const page = new PageText([item('end', true), item('next')])
    expect(page.positionOf(3)).toEqual({ item: 0, offset: 3 })
  })
})

describe('findMatches', () => {
  const text = 'The head and the multi-head heads'

  it('ignores case unless asked', () => {
    expect(findMatches(text, 'the', { matchCase: false, wholeWords: false })).toHaveLength(2)
    expect(findMatches(text, 'the', { matchCase: true, wholeWords: false })).toEqual([{ start: 13, end: 16 }])
  })

  it('treats punctuation as a word boundary and letters as part of the word', () => {
    const hits = findMatches(text, 'head', { matchCase: false, wholeWords: true })
    expect(hits.map((hit) => hit.start)).toEqual([4, 23])
  })
})

describe('excerptOf', () => {
  it('trims to whole words and marks cut ends', () => {
    const text = 'alpha beta gamma delta epsilon zeta'
    const start = text.indexOf('delta')
    expect(excerptOf(text, { start, end: start + 5 }, 8)).toEqual({ before: '…gamma ', match: 'delta', after: ' epsilon…' })
  })
})
