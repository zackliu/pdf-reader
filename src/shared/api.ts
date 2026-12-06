import type { Annotation, DocumentRecord, Highlight, McpStatus, ReadingContext, Relocation, Settings } from './model'

/** The API the preload script exposes to the renderer as `window.lumen`. */
export interface LumenApi {
  library: {
    list(): Promise<DocumentRecord[]>
    /** Shows the system file picker and imports the chosen files. */
    pick(): Promise<DocumentRecord[]>
    importFiles(files: File[]): Promise<DocumentRecord[]>
    remove(docId: string): Promise<void>
    /** Marks the document opened now, after checking its file: `missing` when the file is gone. */
    open(docId: string): Promise<{ doc: DocumentRecord; missing: boolean }>
    updateInfo(docId: string, info: { title: string; author: string }): Promise<void>
    /** Books the file of `docId` may be a new version of, most alike first; empty once the reader has made it their own. */
    versionCandidates(docId: string): Promise<DocumentRecord[]>
    /** Remembers that the file of `docId` is a book of its own. */
    keepSeparate(docId: string): Promise<void>
    /** Book `bookId` takes the file and annotations of `versionId`, a newer version of it, which leaves the library. */
    takeFile(bookId: string, versionId: string): Promise<DocumentRecord>
    /**
     * Asks for the file of `bookId` in a file picker starting at its last folder; the book uses the chosen file, and
     * other books whose file is gone are found again in that folder by name. `null` when the reader cancels.
     */
    locate(bookId: string): Promise<{ doc: DocumentRecord; relinked: number } | null>
    /** The book uses this file from now on; a file that is another book merges that book into it. */
    replaceFile(bookId: string, file: File): Promise<DocumentRecord>
    /** Ids of books whose file is gone. */
    missing(): Promise<string[]>
    /** Shows the book's file in the system file manager. */
    reveal(docId: string): void
    saveCover(docId: string, png: Uint8Array): Promise<void>
    /** Saves the reading position in the version of the file with fingerprint print. */
    saveLocation(docId: string, print: string, location: DocumentRecord['location']): void
    onChanged(listener: (docs: DocumentRecord[]) => void): () => void
  }
  annotations: {
    list(docId: string): Promise<Annotation[]>
    add(annotation: Annotation): Promise<Annotation>
    /** Changes the colour or note of a highlight. */
    update(docId: string, annotationId: string, patch: Partial<Pick<Highlight, 'color' | 'note'>>): Promise<void>
    remove(docId: string, annotationId: string): Promise<void>
    /** Stores where annotations were found in the version of the book with fingerprint `print`. */
    relocate(docId: string, print: string, results: Relocation[]): Promise<void>
    /** Fires whenever the annotations of a document change. */
    onChanged(listener: (docId: string) => void): () => void
  }
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
  }
  folder: {
    /** The folder holding highlights, notes, reading progress and settings; books stay where they are. */
    get(): Promise<string>
    /** Asks the user for a folder and moves the library there, merging it with a library already in that folder. */
    change(): Promise<FolderChange>
    /** Opens the folder in the system file manager. */
    show(): void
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

/**
 * What picking a library folder did. `overlapping`: the folder is inside the current library folder or holds it.
 * `failed`: the folder could not be used, with the system's reason.
 */
export type FolderChange =
  | { kind: 'canceled' | 'unchanged' | 'overlapping' }
  | { kind: 'moved' | 'merged'; path: string }
  | { kind: 'failed'; message: string }

/** Book bytes are served by the `book:` protocol; the fingerprint tells versions of the file apart. */
export const bookUrl = (doc: Pick<DocumentRecord, 'id' | 'fileName' | 'fingerprint'>) =>
  `book://doc/${doc.id}/${encodeURIComponent(doc.fileName)}?v=${doc.fingerprint}`

export const coverUrl = (doc: Pick<DocumentRecord, 'id' | 'openedAt'>) =>
  `book://cover/${doc.id}?v=${encodeURIComponent(doc.openedAt)}`

export const IPC = {
  libraryList: 'library:list',
  libraryPick: 'library:pick',
  libraryImport: 'library:import',
  libraryRemove: 'library:remove',
  libraryOpen: 'library:open',
  libraryUpdateInfo: 'library:update-info',
  libraryVersionCandidates: 'library:version-candidates',
  libraryKeepSeparate: 'library:keep-separate',
  libraryTakeFile: 'library:take-file',
  libraryLocate: 'library:locate',
  libraryReplaceFile: 'library:replace-file',
  libraryMissing: 'library:missing',
  libraryReveal: 'library:reveal',
  librarySaveCover: 'library:save-cover',
  librarySaveLocation: 'library:save-location',
  libraryChanged: 'library:changed',
  annotationsList: 'annotations:list',
  annotationsAdd: 'annotations:add',
  annotationsUpdate: 'annotations:update',
  annotationsRemove: 'annotations:remove',
  annotationsRelocate: 'annotations:relocate',
  annotationsChanged: 'annotations:changed',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  folderGet: 'folder:get',
  folderChange: 'folder:change',
  folderShow: 'folder:show',
  readingReport: 'reading:report',
  readingVisibleTextRequest: 'reading:visible-text-request',
  readingVisibleTextReply: 'reading:visible-text-reply',
  readingReveal: 'reading:reveal',
  mcpStatus: 'mcp:status',
  shellOpenExternal: 'shell:open-external',
} as const
