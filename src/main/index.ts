import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import { IPC } from '@shared/api'
import type { McpStatus } from '@shared/model'
import { THEME_CHROME, TITLE_BAR_HEIGHT } from '@shared/theme'
import { chosenLibraryFolder, defaultLibraryFolder, isFolder, libraryFolderIn, saveLibraryFolder } from './dataFolder'
import { registerIpc } from './ipc'
import { JsonFile } from './jsonFile'
import { Library } from './library'
import { startMcpHttpServer, type McpHttpServer } from './mcp'
import { handleAppProtocol, handleBookProtocol, registerSchemes } from './protocols'

const MCP_PORT = Number(process.env.LUMEN_MCP_PORT) || 47615
const devServerUrl = process.env.ELECTRON_RENDERER_URL

interface WindowState {
  width: number
  height: number
  x?: number
  y?: number
  maximized: boolean
}

if (process.env.LUMEN_USER_DATA) app.setPath('userData', process.env.LUMEN_USER_DATA)
registerSchemes()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void main()
}

async function main() {
  await app.whenReady()
  // The reader owns every shortcut (Ctrl+F, Ctrl+=, …); the default menu would claim some of them.
  Menu.setApplicationMenu(null)
  const folder = await libraryFolder(app.getPath('userData'))
  if (!folder) return app.quit()
  const library = await Library.load(folder)
  await library.watch()
  handleBookProtocol(library)
  if (!devServerUrl) handleAppProtocol(join(import.meta.dirname, '../renderer'))

  let window: BrowserWindow | undefined
  const { bridge, openPaths } = registerIpc(library, () => window)

  let mcp: McpHttpServer | undefined
  let mcpStatus: McpStatus = { url: `http://127.0.0.1:${MCP_PORT}/mcp`, running: false }
  try {
    mcp = await startMcpHttpServer(library, bridge, MCP_PORT)
    mcpStatus = { url: mcp.url, running: true }
  } catch (error) {
    mcpStatus.error = (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
      ? `Port ${MCP_PORT} is used by another program.`
      : String(error)
  }
  ipcMain.handle(IPC.mcpStatus, () => mcpStatus)

  const windowFile = new JsonFile<WindowState>(join(app.getPath('userData'), 'window.json'))
  const windowState: WindowState = (await windowFile.read()) ?? { width: 1280, height: 860, maximized: false }

  const createWindow = () => {
    const chrome = THEME_CHROME[library.settings().theme]
    window = new BrowserWindow({
      width: windowState.width,
      height: windowState.height,
      x: windowState.x,
      y: windowState.y,
      minWidth: 560,
      minHeight: 420,
      icon: join(import.meta.dirname, '../../resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
      show: false,
      backgroundColor: chrome.background,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: chrome.background, symbolColor: chrome.foreground, height: TITLE_BAR_HEIGHT },
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    if (windowState.maximized) window.maximize()
    window.once('ready-to-show', () => window?.show())

    const saveBounds = () => {
      if (!window || window.isMinimized()) return
      windowState.maximized = window.isMaximized()
      if (!windowState.maximized) Object.assign(windowState, window.getBounds())
      void windowFile.write(windowState)
    }
    window.on('resized', saveBounds)
    window.on('moved', saveBounds)
    window.on('maximize', saveBounds)
    window.on('unmaximize', saveBounds)
    window.on('closed', () => (window = undefined))

    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    if (devServerUrl) {
      window.webContents.on('before-input-event', (_event, input) => {
        if (input.type === 'keyDown' && input.key === 'F12') window?.webContents.toggleDevTools()
      })
    }

    void (devServerUrl ? window.loadURL(devServerUrl) : window.loadURL('app://reader/index.html'))
    window.webContents.once('did-finish-load', () => void openPaths(process.argv.slice(1)))
  }

  library.on('settings', (settings) => {
    const chrome = THEME_CHROME[settings.theme]
    window?.setBackgroundColor(chrome.background)
    window?.setTitleBarOverlay({ color: chrome.background, symbolColor: chrome.foreground, height: TITLE_BAR_HEIGHT })
  })

  app.on('second-instance', (_event, argv) => {
    if (!window) createWindow()
    else void openPaths(argv.slice(1))
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    event.preventDefault()
    app.removeAllListeners('before-quit')
    void Promise.all([library.flush(), mcp?.close()]).finally(() => app.quit())
  })

  createWindow()
}

/** The library folder; a chosen folder that is missing, such as on a drive not connected yet, is reported. Undefined: quit. */
async function libraryFolder(userData: string): Promise<string | undefined> {
  for (;;) {
    const chosen = await chosenLibraryFolder(userData)
    if (!chosen) return defaultLibraryFolder(userData)
    if (await isFolder(chosen)) return chosen
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'Lumen',
      message: "Lumen can't find its library folder",
      detail: `${chosen}\n\nIf it's on OneDrive or a drive that isn't connected, make it available and try again.`,
      buttons: ['Try again', 'Choose folder…', 'Quit'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    })
    if (response === 2) return undefined
    if (response === 1) {
      const result = await dialog.showOpenDialog({ title: 'Choose library folder', properties: ['openDirectory', 'createDirectory'] })
      if (!result.canceled) await saveLibraryFolder(userData, await libraryFolderIn(result.filePaths[0]))
    }
  }
}
