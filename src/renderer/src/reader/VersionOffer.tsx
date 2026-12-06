import { Highlighter, LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import { updateToNewVersion } from '../app/store'
import { BookCover } from '../ui/BookCover'
import { useReader, useSession } from './session'

const TITLE_LENGTH = 48

/** Offers the book this file looks like a new version of to take it; stays until answered. */
export function VersionOffer({ paneId }: { paneId: number }) {
  const session = useSession()
  const offer = useReader((s) => s.earlierVersion)
  // The last offer stays on screen while it fades out.
  const [shown, setShown] = useState(offer)
  const [updating, setUpdating] = useState(false)
  if (offer && offer !== shown) setShown(offer)
  if (!shown) return null

  const { doc, highlights } = shown
  const title = doc.title.length > TITLE_LENGTH ? `${doc.title.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : doc.title
  const update = () => {
    setUpdating(true)
    void updateToNewVersion(paneId).finally(() => setUpdating(false))
  }

  return (
    <div
      className={`version-offer${offer ? '' : ' leaving'}`}
      onAnimationEnd={() => {
        if (!offer) setShown(null)
      }}
    >
      <span className="mini-cover">
        <BookCover doc={doc} />
      </span>
      <span className="version-offer-text">
        <span className="version-offer-title" title={doc.title}>
          New version of “{title}”?
        </span>
        <span className="version-offer-count">
          <Highlighter size={14} />
          {highlights} highlight{highlights === 1 ? '' : 's'}
        </span>
      </span>
      <div className="version-offer-actions">
        <button
          type="button"
          className="button"
          disabled={updating || !offer}
          title={`Use this file for “${doc.title}” — highlights, notes and reading place come along`}
          onClick={update}
        >
          {updating && <LoaderCircle size={14} className="spinning" />}
          Update
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={updating || !offer}
          title="This is a different book"
          onClick={() => void session.keepSeparate()}
        >
          Keep separate
        </button>
      </div>
    </div>
  )
}
