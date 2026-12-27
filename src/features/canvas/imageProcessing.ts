export type PreparedImage = {
  original: Blob
  thumbnail: Blob | null
  width: number
  height: number
}

function encode(bitmap: ImageBitmap, maxSide: number, quality: number) {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { alpha: true })
  if (!context) throw new Error('Image processing is unavailable in this browser.')
  context.drawImage(bitmap, 0, 0, width, height)
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Image processing failed.')), 'image/webp', quality)
  })
}

export async function prepareImage(file: Blob): Promise<PreparedImage> {
  const bitmap = await createImageBitmap(file)
  try {
    const thumbnail = await encode(bitmap, 800, 0.78)
    let original: Blob = file
    if (file.type !== 'image/gif' && (file.size > 2 * 1024 * 1024 || Math.max(bitmap.width, bitmap.height) > 2600)) {
      const compressed = await encode(bitmap, 2200, 0.84)
      if (compressed.type === 'image/webp' && compressed.size < file.size) original = compressed
    }
    return { original, thumbnail, width: bitmap.width, height: bitmap.height }
  } finally {
    bitmap.close()
  }
}

export function fileExtension(name: string, mime: string) {
  if (mime === 'image/webp') return 'webp'
  if (mime === 'image/png') return 'png'
  if (mime === 'image/jpeg') return 'jpg'
  if (mime === 'image/gif') return 'gif'
  if (mime === 'application/pdf') return 'pdf'
  if (!name.includes('.')) return 'bin'
  const extension = name.split('.').at(-1)?.toLowerCase() ?? ''
  return /^[a-z0-9]{1,8}$/.test(extension) ? extension : 'bin'
}
