import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'

const SAMPLE = 1024 * 1024

/**
 * Identity of a book file: its size plus the first and last MiB. Stable when the file is
 * moved or renamed, cheap even for very large scans.
 */
export async function fingerprint(path: string): Promise<{ id: string; size: number }> {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    const hash = createHash('sha256').update(String(size))
    const head = Buffer.alloc(Math.min(SAMPLE, size))
    await handle.read(head, 0, head.length, 0)
    hash.update(head)
    if (size > SAMPLE) {
      const tail = Buffer.alloc(Math.min(SAMPLE, size - SAMPLE))
      await handle.read(tail, 0, tail.length, size - tail.length)
      hash.update(tail)
    }
    return { id: hash.digest('hex').slice(0, 32), size }
  } finally {
    await handle.close()
  }
}
