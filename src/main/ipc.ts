import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { dirname, relative } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell, webContents } from 'electron'
import { IPC, type FolderChange } from '@shared/api'
import { BOOK_EXTENSIONS } from '@shared/formats'
import type { Locator, ReadingContext, Settings } from '@shared/model'
import { defaultLibraryFolder, moveLibrary } from './dataFolder'
import type { Library } from './library'
import type { ReaderBridge } from './mcp'

const VISIBLE_TEXT_TIMEOUT_MS = 3000

/** The folder itself, or its closest parent that still exists (a disconnected drive leaves the dialog's default). */
async function nearestFolder(folder: string): Promise<string | undefined> {
  for (let dir = folder; ; dir = dirname(dir)) {
    if (await access(dir).then(() => true, () => false)) return dir
    if (dirname(dir) === dir) return undefined
  }
}

/** Connects the library to the renderer and implements the reader side of the MCP bridge. */
export function registerIpc(library: Library, getWindow: () => BrowserWindow | undefined) {
  const broadcast = (channel: string, ...args: unknown[]) => {
    for (const contents of webContents.getAllWebContents()) contents.send(channel, ...args)
  }
  library.on('documents', () => broadcast(IPC.libraryChanged, library.documents()))
  library.on('annotations', (docId) => broadcast(IPC.annotationsChanged, docId))

  const importPaths = async (paths: string[]) => {
    const docs = []
    for (const path of paths) docs.push(await library.importFile(path))
    return docs
  }

  ipcMain.handle(IPC.libraryList, () => library.documents())
  ipcMain.handle(IPC.libraryPick, async () => {
    const window = getWindow()
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Books', extensions: [...BOOK_EXTENSIONS] }],
    }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    return result.canceled ? [] : importPaths(result.filePaths)
  })
  ipcMain.handle(IPC.libraryImport, (_e, paths: string[]) => importPaths(paths))
  ipcMain.handle(IPC.libraryRemove, (_e, docId: string) => library.remove(docId))
  ipcMain.handle(IPC.libraryOpen, (_e, docId: string) => library.open(docId))
  ipcMain.handle(IPC.libraryUpdateInfo, (_e, docId: string, info: { title: string; author: string }) =>
    library.updateInfo(docId, info),
  )
  ipcMain.handle(IPC.libraryVersionCandidates, (_e, docId: string) => library.versionCandidates(docId))
  ipcMain.handle(IPC.libraryKeepSeparate, (_e, docId: string) => library.keepSeparate(docId))
  ipcMain.handle(IPC.libraryTakeFile, (_e, bookId: string, versionId: string) => library.takeFile(bookId, versionId))
  ipcMain.handle(IPC.libraryLocate, async (_e, bookId: string) => {
    const book = library.require(bookId)
    const window = getWindow()
    const options: Electron.OpenDialogOptions = {
      defaultPath: await nearestFolder(dirname(book.filePath)),
      properties: ['openFile'],
      filters: [{ name: book.format.toUpperCase(), extensions: [book.format] }],
    }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    if (result.canceled) return null
    const oldFolder = dirname(book.filePath)
    const doc = await library.setFile(bookId, result.filePaths[0])
    return { doc, relinked: await library.relinkFrom(oldFolder, dirname(doc.filePath)) }
  })
  ipcMain.handle(IPC.libraryReplaceFile, (_e, bookId: string, path: string) => library.setFile(bookId, path))
  ipcMain.handle(IPC.libraryMissing, () => library.missing())
  ipcMain.on(IPC.libraryReveal, (_e, docId: string) => shell.showItemInFolder(library.require(docId).filePath))
  ipcMain.handle(IPC.librarySaveCover, (_e, docId: string, png: Uint8Array) => library.saveCover(docId, png))
  ipcMain.on(IPC.librarySaveLocation, (_e, docId: string, print: string, location: Locator | undefined) =>
    library.setLocation(docId, print, location),
  )

  ipcMain.handle(IPC.annotationsList, (_e, docId: string) => library.annotations(docId))
  ipcMain.handle(IPC.annotationsAdd, (_e, annotation: unknown) => library.addAnnotation(annotation))
  ipcMain.handle(IPC.annotationsUpdate, (_e, docId: string, annotationId: string, patch: unknown) =>
    library.updateAnnotation(docId, annotationId, patch),
  )
  ipcMain.handle(IPC.annotationsRemove, (_e, docId: string, annotationId: string) =>
    library.removeAnnotation(docId, annotationId),
  )
  ipcMain.handle(IPC.annotationsRelocate, (_e, docId: string, print: string, results: unknown) =>
    library.relocate(docId, print, results),
  )

  ipcMain.handle(IPC.settingsGet, () => library.settings())
  ipcMain.handle(IPC.settingsSet, (_e, patch: Partial<Settings>) => library.updateSettings(patch))

  ipcMain.handle(IPC.folderGet, () => library.dir)
  ipcMain.on(IPC.folderShow, () => void shell.openPath(library.dir))
  ipcMain.handle(IPC.folderChange, async (): Promise<FolderChange> => {
    const window = getWindow()
    const options: Electron.OpenDialogOptions = {
      title: 'Choose library folder',
      defaultPath: process.env.OneDrive ?? app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    if (result.canceled) return { kind: 'canceled' }
    const userData = app.getPath('userData')
    const old = library.dir
    let change: FolderChange
    try {
      change = await moveLibrary(library, result.filePaths[0], userData)
    } catch (error) {
      return { kind: 'failed', message: (error as Error).message }
    }
    // The default folder is the app's own; a folder the user chose is theirs to clear away.
    const moved = change.kind === 'moved' || change.kind === 'merged'
    if (moved && relative(old, defaultLibraryFolder(userData)) === '') {
      await shell.trashItem(old).catch((error) => console.error('Moving the old library folder to the Recycle Bin failed', error))
    }
    return change
  })

  ipcMain.on(IPC.shellOpenExternal, (_e, url: string) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
  })

  // ------------------------------------------------------------ reader bridge

  let contexts: ReadingContext[] = []
  ipcMain.on(IPC.readingReport, (_e, next: ReadingContext[]) => {
    contexts = next
  })

  const pending = new Map<string, (text: string[]) => void>()
  ipcMain.on(IPC.readingVisibleTextReply, (_e, requestId: string, text: string[]) => {
    pending.get(requestId)?.(text)
    pending.delete(requestId)
  })

  const bridge: ReaderBridge = {
    context: () => contexts,
    visibleText: () => {
      const window = getWindow()
      if (!window) return Promise.resolve([])
      const requestId = randomUUID()
      return new Promise<string[]>((resolve) => {
        pending.set(requestId, resolve)
        window.webContents.send(IPC.readingVisibleTextRequest, requestId)
        setTimeout(() => {
          if (pending.delete(requestId)) resolve([])
        }, VISIBLE_TEXT_TIMEOUT_MS)
      })
    },
    reveal: async (docId, annotationId) => reveal({ docId, annotationId }),
  }

  const reveal = (target: { docId: string; annotationId?: string }) => {
    const window = getWindow()
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    window.webContents.send(IPC.readingReveal, target)
  }

  /** Opens files passed on the command line or by the OS. */
  const openPaths = async (paths: string[]) => {
    const books = paths.filter((path) => BOOK_EXTENSIONS.some((ext) => path.toLowerCase().endsWith(`.${ext}`)))
    const docs = await importPaths(books)
    const last = docs.at(-1)
    if (last) reveal({ docId: last.id })
  }

  return { bridge, openPaths }
}
