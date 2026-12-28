import { supabase } from '../../lib/supabase'
import type { CanvasDocument } from './CanvasDocument'
import type { CanvasItem } from './types'

export async function sampleImageColor(item: CanvasItem, element: HTMLImageElement, clientX: number, clientY: number, documentModel: CanvasDocument) {
  let blob: Blob
  if (item.storage_path) {
    const bucket = supabase.storage.from('project-files')
    const preferred = item.content.thumbPath ?? item.storage_path
    let result = await bucket.download(preferred)
    if (result.error && preferred !== item.storage_path) result = await bucket.download(item.storage_path)
    if (result.error || !result.data) throw result.error ?? new Error('Could not load this image for color picking.')
    blob = result.data
  } else {
    const localUrl = documentModel.getLocalUrl(item.id)
    if (!localUrl) throw new Error('This image is not available locally yet.')
    blob = await fetch(localUrl).then((response) => response.blob())
  }

  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('Could not decode this image.'))
      image.src = url
    })
    const rect = element.getBoundingClientRect()
    const scale = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight)
    const width = image.naturalWidth * scale
    const height = image.naturalHeight * scale
    const x = (clientX - rect.left - (rect.width - width) / 2) / scale
    const y = (clientY - rect.top - (rect.height - height) / 2) / scale
    if (x < 0 || y < 0 || x >= image.naturalWidth || y >= image.naturalHeight) throw new Error('Click on the image itself to pick a color.')
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('This browser cannot sample image colors.')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, 1, 1)
    context.imageSmoothingEnabled = false
    context.drawImage(image, Math.floor(x), Math.floor(y), 1, 1, 0, 0, 1, 1)
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
    return `#${[red, green, blue].map((value) => value.toString(16).padStart(2, '0')).join('')}`.toUpperCase()
  } finally {
    URL.revokeObjectURL(url)
  }
}
