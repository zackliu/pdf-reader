const COVER_WIDTH = 360

/** Library covers are stored as PNG thumbnails of one width, whatever image the book provides. */
export async function coverPng(image: Blob): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(image)
  const scale = Math.min(1, COVER_WIDTH / bitmap.width)
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale))
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const png = await canvas.convertToBlob({ type: 'image/png' })
  return new Uint8Array(await png.arrayBuffer())
}
