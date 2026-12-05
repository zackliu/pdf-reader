import { describe, expect, it } from 'vitest'
import { nextToDrawAhead, type DrawnCache } from './readAhead'

type Page = { id: number; drawn: boolean }
const book = (pages: number, drawn: number[]): Page[] =>
  Array.from({ length: pages }, (_, i) => ({ id: i + 1, drawn: drawn.includes(i + 1) }))
const visible = (...ids: number[]) => ({ views: ids, first: { id: ids[0] }, last: { id: ids.at(-1)! } })
const roomy: DrawnCache<Page> = { views: [], size: 10 }
const next = (views: Page[], shown: ReturnType<typeof visible>, forward: boolean, cache = roomy) =>
  nextToDrawAhead(shown, views, forward, (v) => v.drawn, cache)?.id

describe('nextToDrawAhead', () => {
  it('draws the next two spreads before the spread just behind', () => {
    const views = book(20, [10, 11])
    const order: number[] = []
    for (let id = next(views, visible(10, 11), true); id; id = next(views, visible(10, 11), true)) {
      order.push(id)
      views[id - 1].drawn = true
    }
    expect(order).toEqual([12, 13, 14, 15, 9, 8])
  })

  it('reads ahead backwards after turning back', () => {
    expect(next(book(20, [10, 9, 8, 7, 6]), visible(10), false)).toBe(11)
    expect(next(book(20, [10]), visible(10), false)).toBe(9)
  })

  it('stops at the ends of the book', () => {
    expect(next(book(3, [3, 2, 1]), visible(3), true)).toBeUndefined()
  })

  it('keeps the spread just turned back over instead of evicting it', () => {
    const drawn = [7, 8, 13, 14, 11, 12, 15, 16, 9, 10]
    const views = book(20, drawn)
    const full = (order: number[]) => ({ views: order.map((id) => views[id - 1]), size: 10 })
    expect(next(views, visible(9, 10), false, full(drawn))).toBeUndefined()
    expect(next(views, visible(9, 10), false, full([13, 14, 7, 8, 11, 12, 15, 16, 9, 10]))).toBe(6)
  })
})
