import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES'])

/**
 * A JSON file with serialized, atomic writes: each write goes to a temp file that is
 * flushed and renamed over the target, so a crash never leaves a torn file.
 */
export class JsonFile<T> {
  #queue: Promise<void> = Promise.resolve()

  constructor(readonly path: string) {}

  async read(): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(this.path, 'utf8')) as T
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
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? ''
        if (!RETRYABLE.has(code) || attempt >= 5) throw error
        await new Promise((r) => setTimeout(r, 50 * 2 ** attempt))
      }
    }
  }
}
