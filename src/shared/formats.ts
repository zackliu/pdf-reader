/**
 * File extensions per format family. The renderer maps each family to its format adapter;
 * the main process uses the same list to filter what can be imported.
 */
export const FORMAT_FAMILIES = {
  pdf: ['pdf'],
  ebook: ['epub', 'mobi', 'azw3', 'azw', 'fb2', 'fbz', 'cbz'],
} as const

export type FormatFamily = keyof typeof FORMAT_FAMILIES

export const BOOK_EXTENSIONS: readonly string[] = Object.values(FORMAT_FAMILIES).flat()

export function familyOf(format: string): FormatFamily | undefined {
  for (const [family, extensions] of Object.entries(FORMAT_FAMILIES)) {
    if ((extensions as readonly string[]).includes(format)) return family as FormatFamily
  }
  return undefined
}

export function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot < 0 ? '' : fileName.slice(dot + 1).toLowerCase()
}
