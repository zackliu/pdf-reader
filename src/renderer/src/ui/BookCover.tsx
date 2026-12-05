import { coverUrl } from '@shared/api'
import type { DocumentRecord } from '@shared/model'

/** The book's own cover, or a stable one made from a color picked by the book id and its title. */
export function BookCover({ doc }: { doc: DocumentRecord }) {
  if (doc.hasCover) return <img src={coverUrl(doc)} alt="" draggable={false} />
  const hue = parseInt(doc.id.slice(0, 6), 16) % 360
  return (
    <div className="generated-cover" style={{ ['--hue' as string]: hue }}>
      <span className="generated-title">{doc.title}</span>
      {doc.author && <span className="generated-author">{doc.author}</span>}
    </div>
  )
}
