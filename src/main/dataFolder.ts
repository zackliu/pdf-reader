import { readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { FolderChange } from '@shared/api'
import { JsonFile } from './jsonFile'
import type { Library } from './library'

/** Records which folder holds the library; the library folder itself may be anywhere, such as in OneDrive. */
const pointerFile = (userData: string) => new JsonFile<{ path: string }>(join(userData, 'data-folder.json'))

export const defaultLibraryFolder = (userData: string) => join(userData, 'library')

/** The library folder the user chose; undefined while the default one is used. */
export const chosenLibraryFolder = async (userData: string) => (await pointerFile(userData).read())?.path

export const saveLibraryFolder = (userData: string, path: string) => pointerFile(userData).write({ path })

export const isFolder = (path: string) =>
  stat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  )

async function entries(dir: string) {
  try {
    return await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Where the library goes when the user picks `chosen`: the folder itself when it is empty or holds a library, else a Lumen folder in it. */
export async function libraryFolderIn(chosen: string) {
  const names = await entries(chosen)
  return names.length === 0 || names.includes('library.json') ? chosen : join(chosen, 'Lumen')
}

const within = (dir: string, parent: string) => {
  const path = relative(parent, dir)
  return path === '' || (!path.startsWith('..') && !isAbsolute(path))
}

/**
 * Moves the library into the folder the user picked, merging it with a library already there, and records the new
 * folder. The old folder stays as it was.
 */
export async function moveLibrary(library: Library, chosen: string, userData: string): Promise<FolderChange> {
  const target = await libraryFolderIn(chosen)
  if (relative(library.dir, target) === '') return { kind: 'unchanged' }
  if (within(target, library.dir) || within(library.dir, target)) return { kind: 'overlapping' }
  const merged = (await entries(target)).includes('library.json')
  await library.moveTo(target)
  await saveLibraryFolder(userData, target)
  return { kind: merged ? 'merged' : 'moved', path: target }
}
