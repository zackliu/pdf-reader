const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

/** Scripts read character by character, where a selection edge is already where the reader meant. */
const CHARACTER_SCRIPTS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

/**
 * Widens a drag selection whose ends fall inside words to those whole words, so highlights and the
 * quotes agents read never start or stop mid-word.
 */
export function snapSelectionToWords(selection: Selection | null) {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return
  const range = selection.getRangeAt(0)
  const start = wordAround(range.startContainer, range.startOffset)
  const end = wordAround(range.endContainer, range.endOffset)
  if (!start && !end) return
  const snapped = range.cloneRange()
  if (start) snapped.setStart(range.startContainer, start.start)
  if (end) snapped.setEnd(range.endContainer, end.end)
  selection.removeAllRanges()
  selection.addRange(snapped)
}

/** The text up to the end of its `count`-th word, whitespace collapsed; `cut` tells whether text follows. */
export function firstWords(text: string, count: number) {
  const flat = text.replace(/\s+/g, ' ').trim()
  let seen = 0
  for (const { segment, index, isWordLike } of segmenter.segment(flat)) {
    if (isWordLike && ++seen === count) {
      const end = index + segment.length
      return { text: flat.slice(0, end), cut: end < flat.length }
    }
  }
  return { text: flat, cut: false }
}

/** The word that `offset` falls strictly inside, in a text node. */
function wordAround(node: Node, offset: number) {
  if (node.nodeType !== Node.TEXT_NODE) return undefined
  for (const { segment, index, isWordLike } of segmenter.segment(node.textContent ?? '')) {
    if (index >= offset) break
    const end = index + segment.length
    if (offset < end && isWordLike && !CHARACTER_SCRIPTS.test(segment)) return { start: index, end }
  }
  return undefined
}
