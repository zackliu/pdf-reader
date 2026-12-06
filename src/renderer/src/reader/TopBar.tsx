import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  Columns2,
  Highlighter,
  List,
  MoveHorizontal,
  RectangleVertical,
  ScrollText,
  Search,
  Type,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { Theme } from '@shared/model'
import { THEME_CHROME } from '@shared/theme'
import { McpButton } from '../app/McpMenu'
import { closeBook, closePane, toggleSplit, updateSettings, useApp } from '../app/store'
import { IconButton, MenuButton } from '../ui/controls'
import { BookSwitcher } from './BookSwitcher'
import { bookmarkAt, useReader, useSession } from './session'

const ICON = 18
export const FONT_SCALE = { min: 70, max: 200, step: 10 }

export function TopBar() {
  const session = useSession()
  const panes = useApp((s) => s.panes)
  const view = useReader((s) => s.view)
  const toc = useReader((s) => s.toc)
  const panel = useReader((s) => s.panel)
  const bookmarked = useReader((s) => !!bookmarkAt(s.annotations, s.position))
  const annotationCount = useReader((s) => s.annotations.length)
  const index = panes.findIndex((pane) => pane.session === session)
  const split = panes.length > 1

  return (
    // Only the bar at the window's right edge sits under the native window buttons.
    <header className={index === panes.length - 1 ? 'top-bar' : 'top-bar inner'}>
      <div className="top-bar-group">
        {index === 0 && (
          <IconButton label="Library" onClick={() => void closeBook()}>
            <ArrowLeft size={ICON} />
          </IconButton>
        )}
        <IconButton label="Contents" active={toc} disabled={!view?.toc.length} onClick={() => session.toggleToc()}>
          <List size={ICON} />
        </IconButton>
      </div>
      <BookSwitcher paneId={panes[index].id} book={panes[index].book.doc} />
      <div className="top-bar-group">
        <IconButton label="Bookmark this page (Ctrl+D)" active={bookmarked} disabled={!view} onClick={() => void session.toggleBookmark()}>
          <Bookmark size={ICON} fill={bookmarked ? 'currentColor' : 'none'} />
        </IconButton>
        <IconButton label="Search (Ctrl+F)" active={panel === 'search'} disabled={!view} onClick={() => session.togglePanel('search')}>
          <Search size={ICON} />
        </IconButton>
        <IconButton label="Highlights & notes" active={panel === 'notes'} disabled={!view} onClick={() => session.togglePanel('notes')}>
          <Highlighter size={ICON} />
          {annotationCount > 0 && <span className="badge">{annotationCount}</span>}
        </IconButton>
        <MenuButton label="Appearance" icon={<Type size={ICON} />}>
          <AppearanceMenu />
        </MenuButton>
        {/* Pressed while split: pressing it again keeps this side, as Ctrl+\ keeps the focused one. */}
        <IconButton
          label={split ? 'Single view (Ctrl+\\)' : 'Split view (Ctrl+\\)'}
          active={split}
          onClick={() => (split ? closePane(panes[1 - index].id) : void toggleSplit())}
        >
          <Columns2 size={ICON} />
        </IconButton>
        {index === panes.length - 1 && <McpButton />}
      </div>
    </header>
  )
}

const THEMES: Theme[] = ['light', 'sepia', 'dark']

function AppearanceMenu() {
  const settings = useApp((s) => s.settings)
  const view = useReader((s) => s.view)
  const zoom = useReader((s) => s.zoom)
  const fontScale = (delta: number) =>
    updateSettings({ fontScale: Math.min(FONT_SCALE.max, Math.max(FONT_SCALE.min, settings.fontScale + delta)) })

  return (
    <div className="appearance">
      <div className="segmented themes">
        {THEMES.map((theme) => (
          <button
            key={theme}
            type="button"
            title={theme[0].toUpperCase() + theme.slice(1)}
            className={settings.theme === theme ? 'selected' : ''}
            style={{ background: THEME_CHROME[theme].background, color: THEME_CHROME[theme].foreground }}
            onClick={() => void updateSettings({ theme })}
          >
            Aa
          </button>
        ))}
      </div>
      <div className="segmented">
        <button
          type="button"
          title="Pages"
          className={settings.layout === 'paginated' ? 'selected' : ''}
          onClick={() => void updateSettings({ layout: 'paginated' })}
        >
          <BookOpen size={ICON} />
        </button>
        <button
          type="button"
          title="Continuous scroll"
          className={settings.layout === 'scrolled' ? 'selected' : ''}
          onClick={() => void updateSettings({ layout: 'scrolled' })}
        >
          <ScrollText size={ICON} />
        </button>
      </div>
      {view?.capabilities.fontScale && (
        <div className="stepper">
          <button type="button" title="Smaller text (Ctrl+−)" disabled={settings.fontScale <= FONT_SCALE.min} onClick={() => void fontScale(-FONT_SCALE.step)}>
            <span style={{ fontSize: 12 }}>A</span>
          </button>
          <button type="button" className="value" title="Reset text size (Ctrl+0)" onClick={() => void updateSettings({ fontScale: 100 })}>
            {settings.fontScale}%
          </button>
          <button type="button" title="Larger text (Ctrl+=)" disabled={settings.fontScale >= FONT_SCALE.max} onClick={() => void fontScale(FONT_SCALE.step)}>
            <span style={{ fontSize: 18 }}>A</span>
          </button>
        </div>
      )}
      {view?.capabilities.zoom && (
        <>
          <div className="stepper">
            <button type="button" title="Zoom out (Ctrl+−)" onClick={() => view.zoom('out')}>
              <ZoomOut size={ICON} />
            </button>
            <button type="button" className="value" title="Fit page (Ctrl+0)" onClick={() => view.zoom('fit-page')}>
              {zoom ?? 100}%
            </button>
            <button type="button" title="Zoom in (Ctrl+=)" onClick={() => view.zoom('in')}>
              <ZoomIn size={ICON} />
            </button>
          </div>
          <div className="segmented">
            <button type="button" title="Fit width" onClick={() => view.zoom('fit-width')}>
              <MoveHorizontal size={ICON} />
            </button>
            <button type="button" title="Fit page (Ctrl+0)" onClick={() => view.zoom('fit-page')}>
              <RectangleVertical size={ICON} />
            </button>
          </div>
        </>
      )}
    </div>
  )
}
