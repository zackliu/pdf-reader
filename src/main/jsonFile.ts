import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES'])

/**
 * A JSON file with serialized, atomic writes: each write goes to a temp file that is
 * flushed and renamed over the target, so a crash never leaves a torn file.
 */
export class JsonFile<T> {
  #queue: Promise<void> = Promise.resolve()
  /** The text last read or written here; other text on disk was written by someone else. */
  #known: string | undefined

  constructor(readonly path: string) {}

  async read(): Promise<T | undefined> {
    const text = await this.#readText()
    this.#known = text
    return text === undefined ? undefined : (JSON.parse(text) as T)
  }

  /** The value written by someone else since this file was last read or written; undefined when there is none. */
  readIfChanged(): Promise<T | undefined> {
    let value: T | undefined
    const check = async () => {
      const text = await this.#readText()
      if (text === undefined || text === this.#known) return
      value = JSON.parse(text) as T
      this.#known = text
    }
    return this.#enqueue(check).then(() => value)
  }

  async #readText() {
    try {
      return await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  write(value: T): Promise<void> {
    const text = JSON.stringify(value, null, 2)
    return this.#enqueue(() => this.#writeNow(text))
  }

  remove(): Promise<void> {
    return this.#enqueue(() => rm(this.path, { force: true }))
  }

  /** Runs after every earlier operation; a failure is reported to its own caller only. */
  #enqueue(operation: () => Promise<void>) {
    const run = this.#queue.then(operation)
    this.#queue = run.catch(() => undefined)
    return run
  }

  async #writeNow(text: string) {
    await mkdir(dirname(this.path), { recursive: true })
    const temp = `${this.path}.tmp`
    const handle = await open(temp, 'w')
    try {
      await handle.writeFile(text, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    // Windows briefly locks files that antivirus or indexers are scanning.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, this.path)
        this.#known = text
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? ''
        if (!RETRYABLE.has(code) || attempt >= 5) throw error
        await new Promise((r) => setTimeout(r, 50 * 2 ** attempt))
      }
    }
  }
}
