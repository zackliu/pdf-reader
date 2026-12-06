import { Bot, Check, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { McpStatus } from '@shared/model'
import { IconButton, MenuButton } from '../ui/controls'

const ICON = 18

/** How each agent is told about the server; every one points at the same local URL. */
const CLIENTS: { name: string; file: string; config: (url: string) => string }[] = [
  { name: 'VS Code', file: '.vscode/mcp.json', config: (url) => json({ servers: { lumen: { type: 'http', url } } }) },
  { name: 'Copilot CLI', file: '~/.copilot/mcp-config.json', config: (url) => json({ mcpServers: { lumen: { type: 'http', url, tools: ['*'] } } }) },
  { name: 'Claude Code', file: 'Terminal', config: (url) => `claude mcp add --transport http lumen ${url}` },
  { name: 'Cursor', file: '~/.cursor/mcp.json', config: (url) => json({ mcpServers: { lumen: { url } } }) },
]

const json = (value: unknown) => JSON.stringify(value, null, 2)

/** The AI-agent entry point, shown wherever the user is: its dot tells whether agents can connect. */
export function McpButton() {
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
  const [client, setClient] = useState(0)
  const chosen = CLIENTS[client]
  return (
    <div className="mcp">
      <div className="menu-head">
        <Bot size={20} />
        <div>
          <div className="menu-title">AI agents</div>
          <div className={`menu-subtitle ${status.running ? 'on' : 'off'}`}>
            {status.running ? 'Agents can read your highlights and notes' : status.error}
          </div>
        </div>
      </div>
      {status.running && (
        <>
          <div className="segmented mcp-clients" role="tablist">
            {CLIENTS.map((c, i) => (
              <button key={c.name} type="button" role="tab" aria-selected={i === client} className={i === client ? 'selected' : ''} onClick={() => setClient(i)}>
                {c.name}
              </button>
            ))}
          </div>
          <div className="copy-label">{chosen.file}</div>
          <CopyBlock value={chosen.config(status.url)} />
        </>
      )}
    </div>
  )
}

function CopyBlock({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard.writeText(value)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="copy-block">
      <code>{value}</code>
      <IconButton label="Copy" onClick={copy}>
        {copied ? <Check size={15} /> : <Copy size={15} />}
      </IconButton>
    </div>
  )
}
