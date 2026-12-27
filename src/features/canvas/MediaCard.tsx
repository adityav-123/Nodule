import { useEffect, useState } from 'react'
import type { CanvasDocument } from './CanvasDocument'
import { signedMediaUrl } from './mediaUrl'
import type { CanvasItem, UploadState } from './types'

function formatBytes(bytes?: number) {
  if (!bytes) return 'File'
  return bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function downloadName(item: CanvasItem) {
  const name = item.content.name || 'download'
  if (item.content.mime === 'image/webp' && !name.toLowerCase().endsWith('.webp')) return `${name.replace(/\.[^.]+$/, '')}.webp`
  return name
}

export default function MediaCard({ item, documentModel, upload, onFocus }: {
  item: CanvasItem
  documentModel: CanvasDocument
  upload?: UploadState
  onFocus: () => void
}) {
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [mediaError, setMediaError] = useState('')
  const [downloading, setDownloading] = useState(false)

  useEffect(() => {
    if (item.type !== 'image') return
    let canceled = false
    const local = documentModel.getLocalUrl(item.id)
    if (local) { setImageUrl(local); return }
    const path = item.content.thumbPath || item.storage_path
    if (!path) { setImageUrl(null); return }
    void signedMediaUrl(path).then((url) => {
      if (!canceled) { setImageUrl(url); setMediaError('') }
    }).catch(async (cause) => {
      if (path !== item.storage_path && item.storage_path) {
        try {
          const url = await signedMediaUrl(item.storage_path)
          if (!canceled) { setImageUrl(url); setMediaError('') }
          return
        } catch { /* Show the original error below. */ }
      }
      if (!canceled) setMediaError(cause instanceof Error ? cause.message : 'Image could not load.')
    })
    return () => { canceled = true }
  }, [item.type, item.id, item.content.thumbPath, item.storage_path, documentModel, upload?.state])

  async function download() {
    setDownloading(true)
    setMediaError('')
    try {
      const name = downloadName(item)
      const url = documentModel.getLocalUrl(item.id) ?? (item.storage_path ? await signedMediaUrl(item.storage_path, name) : null)
      if (!url) throw new Error('This file is still uploading.')
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = name
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
    } catch (cause) {
      setMediaError(cause instanceof Error ? cause.message : 'Could not download this file.')
    } finally {
      setDownloading(false)
    }
  }

  const failed = upload?.state === 'failed'
  const progress = upload?.state === 'uploading' ? 'Uploading…' : upload?.state === 'syncing' ? 'Uploaded; saving card…' : upload?.state === 'pending' ? 'Waiting to upload…' : null
  return <div className={`media-card ${item.type === 'image' ? 'image-card' : 'file-card'}`}>
    {item.type === 'image' ? <div className="image-preview">
      {imageUrl ? <img src={imageUrl} alt={item.content.caption || item.content.name || 'Project image'} loading="lazy" onError={() => setMediaError('Image preview could not load.')} />
        : <span>{progress || 'Image preview unavailable'}</span>}
    </div> : <div className="file-preview"><div className="file-type">{item.content.mime === 'application/pdf' ? 'PDF' : 'FILE'}</div><div className="file-details"><strong title={item.content.name}>{item.content.name || 'Untitled file'}</strong><span>{formatBytes(item.content.bytes)}</span></div></div>}
    {item.type === 'image' && <input className="image-caption" value={item.content.caption ?? ''} placeholder="Add a caption" aria-label="Image caption"
      onFocus={onFocus} onPointerDown={(event) => event.stopPropagation()}
      onChange={(event) => documentModel.change({ ...item, content: { ...item.content, caption: event.target.value } }, `caption:${item.id}`)} />}
    <div className="media-footer">
      <span title={failed ? upload.error ?? '' : undefined}>{failed ? 'Upload failed' : progress ?? (item.type === 'image' ? item.content.name : '')}</span>
      {failed && documentModel.hasPendingUpload(item.id) && <button type="button" onClick={() => documentModel.retryUpload(item.id)}>Retry</button>}
      <button type="button" onClick={() => void download()} disabled={downloading}>{downloading ? 'Opening…' : 'Download'}</button>
    </div>
    {failed && <p className="media-error" role="alert">{upload.error}</p>}
    {mediaError && <p className="media-error" role="alert">{mediaError}</p>}
  </div>
}
