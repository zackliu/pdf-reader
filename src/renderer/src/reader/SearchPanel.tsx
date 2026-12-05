import { CaseSensitive, ChevronDown, ChevronUp, Search, WholeWord, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { SearchHit } from '../formats/types'
import { IconButton } from '../ui/controls'
import { MAX_SEARCH_HITS, useReader, useSession } from './session'

const TYPING_DELAY_MS = 250

export function SearchPanel() {
  const session = useSession()
  const search = useReader((s) => s.search)
  const focusRequest = useReader((s) => s.searchFocus)
  const [text, setText] = useState(search.query)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusRequest])

  // A query set from outside (Ctrl+F on a selection) replaces what is typed.
  useEffect(() => setText(search.query), [search.query])

  useEffect(() => {
    if (text === search.query) return
    const timer = setTimeout(() => void session.runSearch(text, search.options), TYPING_DELAY_MS)
    return () => clearTimeout(timer)
  }, [text, search.query, search.options])

  useEffect(() => {
    listRef.current?.querySelector('.hit.current')?.scrollIntoView({ block: 'nearest' })
  }, [search.current])

  const setOption = (patch: Partial<typeof search.options>) => void session.runSearch(text, { ...search.options, ...patch })
  const running = search.progress < 1
  const count = search.hits.length

  return (
    <aside className="side-panel right search" aria-label="Search">
      <div className="search-box">
        <Search size={16} className="search-icon" />
        <input
          ref={inputRef}
          value={text}
          placeholder="Search in book"
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            if (text !== search.query) void session.runSearch(text, search.options)
            else session.stepHit(e.shiftKey ? -1 : 1)
          }}
        />
        <IconButton label="Match case" active={search.options.matchCase} onClick={() => setOption({ matchCase: !search.options.matchCase })}>
          <CaseSensitive size={18} />
        </IconButton>
        <IconButton label="Whole words" active={search.options.wholeWords} onClick={() => setOption({ wholeWords: !search.options.wholeWords })}>
          <WholeWord size={18} />
        </IconButton>
        <IconButton label="Close (Esc)" onClick={() => session.togglePanel('search')}>
          <X size={16} />
        </IconButton>
      </div>
      <div className={`search-progress${running ? ' running' : ''}`} style={{ ['--progress' as string]: search.progress }} />
      {search.query.trim() && (
        <div className="search-summary">
          <span>
            {count === 0
              ? running
                ? ' '
                : 'No results'
              : search.current >= 0
                ? `${search.current + 1} of ${count}${count >= MAX_SEARCH_HITS ? '+' : ''}`
                : `${count}${count >= MAX_SEARCH_HITS ? '+' : ''} results`}
          </span>
          {count > 0 && (
            <span className="search-step">
              <IconButton label="Previous (Shift+F3)" onClick={() => session.stepHit(-1)}>
                <ChevronUp size={16} />
              </IconButton>
              <IconButton label="Next (F3)" onClick={() => session.stepHit(1)}>
                <ChevronDown size={16} />
              </IconButton>
            </span>
          )}
        </div>
      )}
      <div className="hit-list" ref={listRef}>
        {groupBySection(search.hits).map((group) => (
          <section key={group.start}>
            {group.section && <div className="hit-section">{group.section}</div>}
            {group.hits.map((hit, i) => {
              const index = group.start + i
              return (
                <button
                  key={index}
                  type="button"
                  className={`hit${index === search.current ? ' current' : ''}`}
                  onClick={() => void session.showHit(index)}
                >
                  <span className="excerpt">
                    {hit.excerpt.before}
                    <mark>{hit.excerpt.match}</mark>
                    {hit.excerpt.after}
                  </span>
                  {hit.locator.page && <span className="hit-page">p. {hit.locator.page}</span>}
                </button>
              )
            })}
          </section>
        ))}
      </div>
    </aside>
  )
}

function groupBySection(hits: SearchHit[]) {
  const groups: { section?: string; start: number; hits: SearchHit[] }[] = []
  hits.forEach((hit, index) => {
    const last = groups.at(-1)
    if (last && last.section === hit.locator.section) last.hits.push(hit)
    else groups.push({ section: hit.locator.section, start: index, hits: [hit] })
  })
  return groups
}
