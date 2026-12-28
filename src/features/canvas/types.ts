export type CanvasItem = {
  id: string
  project_id: string
  user_id: string
  type: 'text' | 'note' | 'image' | 'file' | 'frame' | 'stroke' | 'arrow' | 'table' | 'todo' | 'checklist' | 'code'
  x: number
  y: number
  width: number
  height: number
  z_index: number
  content: {
    html?: string
    text?: string
    name?: string
    caption?: string
    mime?: string
    bytes?: number
    imageWidth?: number
    imageHeight?: number
    thumbPath?: string
    title?: string
    collapsed?: boolean
    frameId?: string
    points?: [number, number][]
    strokeWidth?: number
    fromId?: string
    toId?: string
    cells?: string[][]
    tasks?: { id: string; text: string; done: boolean }[]
    code?: string
    language?: string
  }
  storage_path: string | null
  created_at: string
  updated_at: string | null
  deleted_at: string | null
}

export type Draft = {
  key: string
  projectKey: string
  item: CanvasItem
  baseUpdatedAt: string | null
  revision: number
}

export type CanvasStatus = 'loading' | 'saving' | 'saved' | 'offline' | 'conflict' | 'error'

export type UploadRecord = {
  key: string
  projectKey: string
  item: CanvasItem
  original: Blob
  thumbnail: Blob | null
  originalPath: string
  thumbnailPath: string | null
}

export type UploadState = { id: string; state: 'pending' | 'uploading' | 'syncing' | 'failed'; error: string | null }
