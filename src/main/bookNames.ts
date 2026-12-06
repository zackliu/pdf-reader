import type { DocumentRecord } from '@shared/model'

/** Names at least this alike (character-pair Dice, 0..1) make a book worth checking as an earlier version. */
export const ALIKE_NAMES = 0.6

/** Titles shorter than this say too little to compare. */
const MIN_TITLE = 4

// Marks that versions and copies of one book add to its file name: "(1)", "copy", "v2", "final", "第二版", dates.
const VERSION_MARKS = [
  /\(\d+\)/g,
  /\b(copy|final|draft|rev(ised|ision)?\d*|v\d+(\.\d+)*|ed(ition)?\d*)\b/g,
  /\d{4}[-. ]?\d{2}[-. ]?\d{2}/g,
  /副本|终稿|定稿|修订版?|精校版?|第.{1,3}版/g,
]

function core(name: string) {
  // "_" joins words in file names; as a word character it would hide marks like "_final" from \b.
  let text = name.normalize('NFKC').toLowerCase().replace(/_/g, ' ')
  for (const mark of VERSION_MARKS) text = text.replace(mark, ' ')
  return text.replace(/[^\p{L}\p{N}]/gu, '')
}

/** Dice coefficient over character pairs; works for names in any script, with or without spaces. */
function dice(a: string, b: string) {
  if (a.length < 2 || b.length < 2) return a === b && a.length > 0 ? 1 : 0
  const pairs = new Map<string, number>()
  for (let i = 0; i < a.length - 1; i++) pairs.set(a.slice(i, i + 2), (pairs.get(a.slice(i, i + 2)) ?? 0) + 1)
  let shared = 0
  for (let i = 0; i < b.length - 1; i++) {
    const pair = b.slice(i, i + 2)
    const left = pairs.get(pair) ?? 0
    if (left > 0) {
      shared++
      pairs.set(pair, left - 1)
    }
  }
  return (2 * shared) / (a.length - 1 + b.length - 1)
}

const stem = (doc: DocumentRecord) => core(doc.fileName.slice(0, doc.fileName.length - doc.format.length - 1))

/** How alike the names of two books are, by file name or by title, 0..1. */
export function nameLikeness(a: DocumentRecord, b: DocumentRecord) {
  const titles = [core(a.title), core(b.title)]
  const byTitle = titles.every((title) => title.length >= MIN_TITLE) ? dice(titles[0], titles[1]) : 0
  return Math.max(dice(stem(a), stem(b)), byTitle)
}
