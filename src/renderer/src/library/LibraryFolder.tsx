import { Check, Folder, FolderOpen, LoaderCircle, Settings, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { showToast } from '../app/store'
import { IconButton, MenuPanel } from '../ui/controls'

const SYNCED = /onedrive|dropbox|icloud|google drive/i

/** The last two segments, e.g. `OneDrive\Lumen`, enough to recognise a folder in a toast. */
function shortPath(path: string) {
  const separator = path.includes('\\') ? '\\' : '/'
  return path.split(/[\\/]/).filter(Boolean).slice(-2).join(separator)
}

/** The settings entry on the library screen: where the library keeps its highlights, notes and progress. */
export function LibraryFolderButton() {
  const [open, setOpen] = useState(false)
  const [path, setPath] = useState<string>()
  const [moving, setMoving] = useState(false)
  const [moved, setMoved] = useState(false)
  const [error, setError] = useState<string>()
  const buttonRef = useRef<HTMLButtonElement>(null)
  // The move goes on after the panel closes; its outcome is shown wherever the user is by then.
  const openRef = useRef(open)
  openRef.current = open

  useEffect(() => {
    void window.lumen.folder.get().then(setPath)
  }, [])

  const close = () => {
    setOpen(false)
    setError(undefined)
  }

  const report = (problem: string) => (openRef.current ? setError(problem) : showToast(problem))

  const change = async () => {
    setError(undefined)
    setMoving(true)
    const result = await window.lumen.folder.change().finally(() => setMoving(false))
    if (result.kind === 'moved' || result.kind === 'merged') {
      setPath(result.path)
      setMoved(true)
      showToast(result.kind === 'moved' ? `Library moved to ${shortPath(result.path)}` : `Merged with the library in ${shortPath(result.path)}`)
    } else if (result.kind === 'overlapping') {
      report('Choose a folder outside the current library folder')
    } else if (result.kind === 'failed') {
      report(`Can't use this folder · ${result.message}`)
    }
  }

  return (
    <>
      <IconButton ref={buttonRef} label="Settings" active={open} onClick={() => (open ? close() : setOpen(true))}>
        <Settings size={18} />
      </IconButton>
      {open && (
        <MenuPanel anchor={buttonRef} label="Library folder" onClose={close}>
          <div className="library-folder">
            <div className="menu-head">
              <Folder size={20} />
              <div>
                <div className="menu-title">Library folder</div>
                <div className="menu-subtitle">Highlights, notes and reading progress. Books stay where they are.</div>
              </div>
            </div>
            {path && <FolderPath path={path} moved={moved} onMovedShown={() => setMoved(false)} />}
            {error && <div className="folder-error">{error}</div>}
            <button type="button" className="secondary-button" disabled={moving} onClick={() => void change()}>
              {moving && <LoaderCircle size={14} className="spinning" />}
              {moving ? 'Moving…' : 'Change…'}
            </button>
          </div>
        </MenuPanel>
      )}
    </>
  )
}

/** The path cut in the middle: the folder's own name stays readable while the parents ellipsise. */
function FolderPath(props: { path: string; moved: boolean; onMovedShown: () => void }) {
  const { path } = props
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return (
    <div className="folder-path">
      <code title={path}>
        <span className="folder-parent">{path.slice(0, cut)}</span>
        <span className="folder-name">{path.slice(cut)}</span>
      </code>
      {props.moved && <Check size={15} className="folder-moved" onAnimationEnd={props.onMovedShown} />}
      {SYNCED.test(path) && (
        <span className="folder-synced" title="Close Lumen on other computers before opening it here">
          <TriangleAlert size={15} />
        </span>
      )}
      <IconButton label="Show in Explorer" onClick={() => window.lumen.folder.show()}>
        <FolderOpen size={15} />
      </IconButton>
    </div>
  )
}
