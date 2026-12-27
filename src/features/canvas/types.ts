export type CanvasItem = {
  id: string
  project_id: string
  user_id: string
  type: 'text' | 'note'
  x: number
  y: number
  width: number
  height: number
  z_index: number
  content: { html?: string; text?: string }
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
