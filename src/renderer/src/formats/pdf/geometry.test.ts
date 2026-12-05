import { describe, expect, it } from 'vitest'
import { mergeLineRects, type Rect } from './geometry'

describe('mergeLineRects', () => {
  it('joins touching spans on one line and keeps separate lines apart', () => {
    const rects: Rect[] = [
      [10, 100, 50, 112],
      [52, 101, 90, 112],
      [10, 114, 70, 126],
    ]
    expect(mergeLineRects(rects)).toEqual([
      [10, 100, 90, 112],
      [10, 114, 70, 126],
    ])
  })

  it('keeps distant fragments of one line separate (two columns)', () => {
    expect(mergeLineRects([[10, 100, 50, 112], [300, 100, 340, 112]])).toHaveLength(2)
  })

  it('drops degenerate rectangles', () => {
    expect(mergeLineRects([[10, 100, 10.2, 112]])).toEqual([])
  })
})
