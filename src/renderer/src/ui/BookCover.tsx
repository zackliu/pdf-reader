import { FileX } from 'lucide-react'
import { coverUrl } from '@shared/api'
import type { DocumentRecord } from '@shared/model'

/**
 * The book's own cover, or a stable one made from a color picked by the book id and its title. A book whose file is
 * missing shows it faded, with a badge.
 */
export function BookCover({ doc, missing = false }: { doc: DocumentRecord; missing?: boolean }) {
  const hue = parseInt(doc.id.slice(0, 6), 16) % 360
  return (
    <>
      {doc.hasCover ? (
        <img src={coverUrl(doc)} alt="" draggable={false} className={missing ? 'missing' : undefined} />
      ) : (
        <div className={`generated-cover${missing ? ' missing' : ''}`} style={{ ['--hue' as string]: hue }}>
          <span className="generated-title">{doc.title}</span>
          {doc.author && <span className="generated-author">{doc.author}</span>}
        </div>
      )}
      {missing && (
        <span className="missing-badge">
          <FileX size={12} strokeWidth={2.25} />
        </span>
      )}
    </>
  )
}