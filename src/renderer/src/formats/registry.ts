import { familyOf, type FormatFamily } from '@shared/formats'
import type { FormatAdapter } from './types'

/** One adapter per format family, loaded on first use. Adding a format = adding an entry. */
const adapters: Record<FormatFamily, () => Promise<FormatAdapter>> = {
  pdf: () => import('./pdf/PdfAdapter').then((m) => m.pdfAdapter),
  ebook: () => import('./foliate/FoliateAdapter').then((m) => m.foliateAdapter),
}

export function adapterFor(format: string): Promise<FormatAdapter> {
  const family = familyOf(format)
  if (!family) return Promise.reject(new Error(`Unsupported format: ${format}`))
  return adapters[family]()
}
