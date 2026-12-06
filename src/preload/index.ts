import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC, type LumenApi } from '@shared/api'

function subscribe<Args extends unknown[]>(channel: string, listener: (...args: Args) => void) {
  const handler = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => listener(...(args as Args))
  ipcRenderer.on(channel, handler)
  return () => void ipcRenderer.off(channel, handler)
}

const api: LumenApi = {
  library: {
    list: () => ipcRenderer.invoke(IPC.libraryList),
    pick: () => ipcRenderer.invoke(IPC.libraryPick),
    importFiles: (files) => ipcRenderer.invoke(IPC.libraryImport, files.map((file) => webUtils.getPathForFile(file))),
    remove: (docId) => ipcRenderer.invoke(IPC.libraryRemove, docId),
    open: (docId) => ipcRenderer.invoke(IPC.libraryOpen, docId),
    updateInfo: (docId, info) => ipcRenderer.invoke(IPC.libraryUpdateInfo, docId, info),
    versionCandidates: (docId) => ipcRenderer.invoke(IPC.libraryVersionCandidates, docId),
    keepSeparate: (docId) => ipcRenderer.invoke(IPC.libraryKeepSeparate, docId),
    takeFile: (bookId, versionId) => ipcRenderer.invoke(IPC.libraryTakeFile, bookId, versionId),
    locate: (bookId) => ipcRenderer.invoke(IPC.libraryLocate, bookId),
    replaceFile: (bookId, file) => ipcRenderer.invoke(IPC.libraryReplaceFile, bookId, webUtils.getPathForFile(file)),
    missing: () => ipcRenderer.invoke(IPC.libraryMissing),
    reveal: (docId) => ipcRenderer.send(IPC.libraryReveal, docId),
    saveCover: (docId, png) => ipcRenderer.invoke(IPC.librarySaveCover, docId, png),
    saveLocation: (docId, print, location) => ipcRenderer.send(IPC.librarySaveLocation, docId, print, location),
    onChanged: (listener) => subscribe(IPC.libraryChanged, listener),
  },
  annotations: {
    list: (docId) => ipcRenderer.invoke(IPC.annotationsList, docId),
    add: (annotation) => ipcRenderer.invoke(IPC.annotationsAdd, annotation),
    update: (docId, annotationId, patch) => ipcRenderer.invoke(IPC.annotationsUpdate, docId, annotationId, patch),
    remove: (docId, annotationId) => ipcRenderer.invoke(IPC.annotationsRemove, docId, annotationId),
    relocate: (docId, print, results) => ipcRenderer.invoke(IPC.annotationsRelocate, docId, print, results),
    onChanged: (listener) => subscribe(IPC.annotationsChanged, listener),
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    set: (patch) => ipcRenderer.invoke(IPC.settingsSet, patch),
  },
  folder: {
    get: () => ipcRenderer.invoke(IPC.folderGet),
    change: () => ipcRenderer.invoke(IPC.folderChange),
    show: () => ipcRenderer.send(IPC.folderShow),
  },
  reading: {
    report: (context) => ipcRenderer.send(IPC.readingReport, context),
    provideVisibleText: (provider) =>
      subscribe(IPC.readingVisibleTextRequest, async (requestId: string) => {
        const text = await provider().catch(() => [])
        ipcRenderer.send(IPC.readingVisibleTextReply, requestId, text)
      }),
    onReveal: (listener) => subscribe(IPC.readingReveal, listener),
  },
  mcp: {
    status: () => ipcRenderer.invoke(IPC.mcpStatus),
  },
  shell: {
    openExternal: (url) => ipcRenderer.send(IPC.shellOpenExternal, url),
  },
}

contextBridge.exposeInMainWorld('lumen', api)
