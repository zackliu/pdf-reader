import type { Annotation, DocumentRecord, McpStatus, ReadingContext, Settings } from './model'

/** The API the preload script exposes to the renderer as `window.lumen`. */
export interface LumenApi {
  library: {
    list(): Promise<DocumentRecord[]>
    /** Shows the system file picker and imports the chosen files. */
    pick(): Promise<DocumentRecord[]>
    importFiles(files: File[]): Promise<DocumentRecord[]>
    remove(docId: string): Promise<void>
    /** Marks the document opened now and returns its record. */
    open(docId: string): Promise<DocumentRecord>
    updateInfo(docId: string, info: { title: string; author: string }): Promise<void>
    saveCover(docId: string, png: Uint8Array): Promise<void>
    saveLocation(docId: string, location: DocumentRecord['location']): void
    onChanged(listener: (docs: DocumentRecord[]) => void): () => void
  }
  annotations: {
    list(docId: string): Promise<Annotation[]>
    save(annotation: Annotation): Promise<Annotation>
    remove(docId: string, annotationId: string): Promise<void>
    /** Fires whenever the annotations of a document change. */
    onChanged(listener: (docId: string) => void): () => void
  }
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
  }
  reading: {
    /** The panes on screen, the focused pane first; empty in the library. */
    report(contexts: ReadingContext[]): void
    /** Registers the provider the main process calls when an agent asks for the visible text, one entry per reported pane; returns its removal. */
    provideVisibleText(provider: () => Promise<string[]>): () => void
    /** Requests from outside the reader (MCP, OS file open) to show a book, optionally at an annotation. */
    onReveal(listener: (target: { docId: string; annotationId?: string }) => void): () => void
  }
  mcp: {
    status(): Promise<McpStatus>
  }
  shell: {
    openExternal(url: string): void
  }
}

/** Book bytes are served by the `book:` protocol. */
export const bookUrl = (doc: Pick<DocumentRecord, 'id' | 'fileName'>) =>
  `book://doc/${doc.id}/${encodeURIComponent(doc.fileName)}`

export const coverUrl = (doc: Pick<DocumentRecord, 'id' | 'openedAt'>) =>
  `book://cover/${doc.id}?v=${encodeURIComponent(doc.openedAt)}`

export const IPC = {
  libraryList: 'library:list',
  libraryPick: 'library:pick',
  libraryImport: 'library:import',
  libraryRemove: 'library:remove',
  libraryOpen: 'library:open',
  libraryUpdateInfo: 'library:update-info',
  librarySaveCover: 'library:save-cover',
  librarySaveLocation: 'library:save-location',
  libraryChanged: 'library:changed',
  annotationsList: 'annotations:list',
  annotationsSave: 'annotations:save',
  annotationsRemove: 'annotations:remove',
  annotationsChanged: 'annotations:changed',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  readingReport: 'reading:report',
  readingVisibleTextRequest: 'reading:visible-text-request',
  readingVisibleTextReply: 'reading:visible-text-reply',
  readingReveal: 'reading:reveal',
  mcpStatus: 'mcp:status',
  shellOpenExternal: 'shell:open-external',
} as const
