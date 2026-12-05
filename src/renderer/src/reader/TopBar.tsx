import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  Bot,
  Check,
  Copy,
  Highlighter,
  List,
  Maximize,
  MoveHorizontal,
  ScrollText,
  Search,
  Type,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { McpStatus, Theme } from '@shared/model'
import { THEME_CHROME } from '@shared/theme'
import { closeBook, updateSettings, useApp } from '../app/store'
import { IconButton, MenuButton } from '../ui/controls'
import { bookmarkAt, toggleBookmark, togglePanel, useReader } from './session'

const ICON = 18
export const FONT_SCALE = { min: 70, max: 200, step: 10 }

export function TopBar() {
  const doc = useReader((s) => s.doc)
  const view = useReader((s) => s.view)
  const toc = useReader((s) => s.toc)
  const panel = useReader((s) => s.panel)
  const section = useReader((s) => s.position?.locator.section)
  const bookmarked = useReader((s) => !!bookmarkAt(s.annotations, s.position))
  const noteCount = useReader((s) => s.annotations.filter((a) => a.kind === 'highlight').length)

  return (
    <header className="top-bar">
      <div className="top-bar-group">
        <IconButton label="Library" onClick={() => void closeBook()}>
          <ArrowLeft size={ICON} />
        </IconButton>
        <IconButton
          label="Contents"
          active={toc}
          disabled={!view?.toc.length}
          onClick={() => useReader.setState({ toc: !toc })}
        >
          <List size={ICON} />
        </IconButton>
      </div>
      <div className="top-bar-title" title={doc?.title}>
        <span className="title">{view?.metadata.title ?? doc?.title}</span>
        {section && <span className="section">{section}</span>}
      </div>
      <div className="top-bar-group">
        <IconButton label="Bookmark this page (Ctrl+D)" active={bookmarked} disabled={!view} onClick={() => void toggleBookmark()}>
          <Bookmark size={ICON} fill={bookmarked ? 'currentColor' : 'none'} />
        </IconButton>
        <IconButton label="Search (Ctrl+F)" active={panel === 'search'} disabled={!view} onClick={() => togglePanel('search')}>
          <Search size={ICON} />
        </IconButton>
        <IconButton label="Highlights & notes" active={panel === 'notes'} disabled={!view} onClick={() => togglePanel('notes')}>
          <Highlighter size={ICON} />
          {noteCount > 0 && <span className="badge">{noteCount}</span>}
        </IconButton>
        <MenuButton label="Appearance" icon={<Type size={ICON} />}>
          <AppearanceMenu />
        </MenuButton>
        <McpButton />
      </div>
    </header>
  )
}

const THEMES: Theme[] = ['light', 'sepia', 'dark']

function AppearanceMenu() {
  const settings = useApp((s) => s.settings)
  const view = useReader((s) => s.view)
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
        <div className="stepper">
          <button type="button" title="Zoom out (Ctrl+−)" onClick={() => view.zoom('out')}>
            <ZoomOut size={ICON} />
          </button>
          <button type="button" title="Fit width" onClick={() => view.zoom('fit-width')}>
            <MoveHorizontal size={ICON} />
          </button>
          <button type="button" title="Fit page (Ctrl+0)" onClick={() => view.zoom('fit-page')}>
            <Maximize size={ICON} />
          </button>
          <button type="button" title="Zoom in (Ctrl+=)" onClick={() => view.zoom('in')}>
            <ZoomIn size={ICON} />
          </button>
        </div>
      )}
    </div>
  )
}

function McpButton() {
  const [status, setStatus] = useState<McpStatus | null>(null)
  useEffect(() => {
    void window.lumen.mcp.status().then(setStatus)
  }, [])
  const state = !status ? 'pending' : status.running ? 'on' : 'off'
  return (
    <MenuButton label="AI agents (MCP)" icon={<Bot size={ICON} />} badge={<span className={`status-dot ${state}`} />}>
      {status && <McpMenu status={status} />}
    </MenuButton>
  )
}

function McpMenu({ status }: { status: McpStatus }) {
  const config = JSON.stringify({ servers: { lumen: { type: 'http', url: status.url } } }, null, 2)
  return (
    <div className="mcp">
      <div className="mcp-head">
        <Bot size={20} />
        <div>
          <div className="mcp-title">AI agents</div>
          <div className={`mcp-state ${status.running ? 'on' : 'off'}`}>
            {status.running ? 'Agents can read your highlights and notes' : status.error}
          </div>
        </div>
      </div>
      {status.running && (
        <>
          <CopyRow label="Server" value={status.url} />
          <CopyRow label="VS Code mcp.json" value={config} block />
        </>
      )}
    </div>
  )
}

function CopyRow({ label, value, block }: { label: string; value: string; block?: boolean }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard.writeText(value)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="copy-row">
      <div className="copy-label">{label}</div>
      <div className={`copy-value${block ? ' block' : ''}`}>
        <code>{value}</code>
        <IconButton label="Copy" onClick={copy}>
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </IconButton>
      </div>
    </div>
  )
}
