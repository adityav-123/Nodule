import { supabase } from '../../lib/supabase'
import { draftKey, projectKey, readDrafts, readUploads, removeDraft, removeUpload, writeDraft, writeUpload } from './draftDb'
import { fileExtension, prepareImage } from './imageProcessing'
import type { CanvasItem, CanvasStatus, Draft, UploadRecord, UploadState } from './types'

type HistoryEntry = { before: CanvasItem[]; after: CanvasItem[]; key: string | null; time: number }

export type CanvasSnapshot = {
  items: CanvasItem[]
  ready: boolean
  status: CanvasStatus
  error: string | null
  backupError: string | null
  conflicts: { id: string; local: CanvasItem; remote: CanvasItem | null }[]
  uploads: UploadState[]
  canUndo: boolean
  canRedo: boolean
}

const itemColumns = 'id, project_id, user_id, type, x, y, width, height, z_index, content, storage_path, created_at, updated_at, deleted_at'
const retainedDocuments = new Map<string, CanvasDocument>()

function describeError(cause: unknown, fallback: string) {
  if (cause && typeof cause === 'object') {
    const error = cause as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown; status?: unknown }
    const message = typeof error.message === 'string' ? error.message : ''
    if (error.code === '23514' && message.includes('items_type_check')) {
      return 'This item type is not enabled in Supabase. Apply the latest canvas migration in README, then retry.'
    }
    if (cause instanceof Error && !error.details && !error.hint && !error.code) return cause.message
    const details = typeof error.details === 'string' && error.details !== message ? error.details : ''
    const hint = typeof error.hint === 'string' ? error.hint : ''
    const code = typeof error.code === 'string' ? `(${error.code})` : typeof error.status === 'number' ? `(HTTP ${error.status})` : ''
    const parts = [message, details, hint, code].filter(Boolean)
    if (parts.length) return parts.join(' ')
  }
  return fallback
}

export function canvasDocument(userId: string, projectId: string) {
  const key = `${userId}:${projectId}`
  const existing = retainedDocuments.get(key)
  if (existing) return existing
  const created = new CanvasDocument(userId, projectId)
  retainedDocuments.set(key, created)
  return created
}

export class CanvasDocument {
  private items = new Map<string, CanvasItem>()
  private drafts = new Map<string, Draft>()
  private serverVersions = new Map<string, string>()
  private conflicts = new Map<string, CanvasItem | null>()
  private uploads = new Map<string, UploadRecord>()
  private uploadStates = new Map<string, UploadState>()
  private missingSourceIds = new Set<string>()
  private localUrls = new Map<string, string>()
  private queuedUploadIds: string[] = []
  private activeUploadIds = new Set<string>()
  private listeners = new Set<() => void>()
  private undoStack: HistoryEntry[] = []
  private redoStack: HistoryEntry[] = []
  private writeQueue: Promise<void> = Promise.resolve()
  private pendingLocalWrites = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private active = false
  private loadRevision = 0
  private saving = false
  private ready = false
  private loadFailed = false
  private error: string | null = null
  private backupError: string | null = null
  private snapshot: CanvasSnapshot = { items: [], ready: false, status: 'loading', error: null, backupError: null, conflicts: [], uploads: [], canUndo: false, canRedo: false }

  constructor(readonly userId: string, readonly projectId: string) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot = () => this.snapshot

  start() {
    this.active = true
    retainedDocuments.set(`${this.userId}:${this.projectId}`, this)
    window.addEventListener('online', this.handleOnline)
    window.addEventListener('beforeunload', this.handleBeforeUnload)
    document.addEventListener('visibilitychange', this.handleVisibility)
    if (this.ready) {
      this.publish()
      if (this.error) this.retry()
      else void this.flush()
      for (const id of this.uploads.keys()) this.enqueueUpload(id)
    }
    else void this.load()
  }

  stop() {
    this.active = false
    this.loadRevision++
    if (this.timer) clearTimeout(this.timer)
    void this.flush()
    this.releaseIfClean()
  }

  private releaseIfClean() {
    if (this.active || this.drafts.size || this.uploads.size || this.pendingLocalWrites || this.saving) return
    window.removeEventListener('online', this.handleOnline)
    window.removeEventListener('beforeunload', this.handleBeforeUnload)
    document.removeEventListener('visibilitychange', this.handleVisibility)
    for (const url of this.localUrls.values()) URL.revokeObjectURL(url)
    this.localUrls.clear()
    const key = `${this.userId}:${this.projectId}`
    if (retainedDocuments.get(key) === this) retainedDocuments.delete(key)
  }

  private handleOnline = () => {
    this.publish()
    if (this.error) this.retry()
    else void this.flush()
    for (const id of this.uploads.keys()) this.enqueueUpload(id)
  }
  private handleVisibility = () => { if (document.visibilityState === 'hidden') void this.flush() }
  private handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (this.pendingLocalWrites || this.backupError) { event.preventDefault(); event.returnValue = '' }
  }

  private status(): CanvasStatus {
    if (!this.ready) return 'loading'
    if (this.conflicts.size) return 'conflict'
    if (this.backupError || this.error || this.missingSourceIds.size || [...this.uploadStates.values()].some((upload) => upload.state === 'failed')) return 'error'
    if (!navigator.onLine) return 'offline'
    if (this.saving || this.drafts.size || this.uploads.size) return 'saving'
    return 'saved'
  }

  private publish() {
    this.snapshot = {
      items: [...this.items.values()],
      ready: this.ready,
      status: this.status(),
      error: this.error,
      backupError: this.backupError,
      conflicts: [...this.conflicts.entries()].map(([id, remote]) => ({ id, local: this.items.get(id)!, remote })),
      uploads: [...this.uploadStates.values()],
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    }
    for (const listener of this.listeners) listener()
    this.releaseIfClean()
  }

  async load() {
    const revision = ++this.loadRevision
    this.ready = false
    this.publish()
    await this.writeQueue
    const memoryDrafts = new Map(this.drafts)
    const memoryUploads = new Map(this.uploads)
    const [localResult, remoteResult, uploadsResult] = await Promise.allSettled([
      readDrafts(projectKey(this.userId, this.projectId)),
      supabase.from('items').select(itemColumns).eq('project_id', this.projectId).eq('user_id', this.userId),
      readUploads(projectKey(this.userId, this.projectId)),
    ])
    if (!this.active || revision !== this.loadRevision) return

    this.items.clear()
    this.drafts.clear()
    this.serverVersions.clear()
    this.conflicts.clear()
    this.uploads.clear()
    this.uploadStates.clear()
    this.missingSourceIds.clear()
    this.error = null
    this.backupError = null
    this.loadFailed = false
    this.undoStack = []
    this.redoStack = []

    if (remoteResult.status === 'fulfilled' && !remoteResult.value.error) {
      for (const item of remoteResult.value.data as CanvasItem[]) {
        this.items.set(item.id, item)
        if (item.updated_at) this.serverVersions.set(item.id, item.updated_at)
      }
    } else {
      this.loadFailed = true
      this.error = remoteResult.status === 'rejected' ? String(remoteResult.reason) : remoteResult.value.error?.message ?? 'Cloud items could not load.'
    }

    if (localResult.status === 'fulfilled') {
      const available = new Map(localResult.value.map((draft) => [draft.item.id, draft]))
      for (const [id, draft] of memoryDrafts) {
        const stored = available.get(id)
        if (!stored || draft.revision > stored.revision) {
          available.set(id, draft)
          void this.queueWrite(() => writeDraft(draft))
        }
      }
      for (const draft of available.values()) {
        if (draft.item.user_id !== this.userId || draft.item.project_id !== this.projectId) continue
        const remote = this.items.get(draft.item.id) ?? null
        if (!this.error && ((remote?.updated_at ?? null) !== draft.baseUpdatedAt)) this.conflicts.set(draft.item.id, remote)
        this.drafts.set(draft.item.id, draft)
        this.items.set(draft.item.id, draft.item)
      }
    } else {
      this.backupError = 'Local drafts could not load. Changes made in this tab may be at risk until storage is available.'
      for (const draft of memoryDrafts.values()) {
        this.drafts.set(draft.item.id, draft)
        this.items.set(draft.item.id, draft.item)
      }
    }

    const availableUploads = new Map<string, UploadRecord>()
    if (uploadsResult.status === 'fulfilled') {
      for (const upload of uploadsResult.value) availableUploads.set(upload.item.id, upload)
    } else {
      this.backupError = 'Pending files could not load from local storage. Retry before closing this tab.'
    }
    for (const [id, upload] of memoryUploads) {
      if (!availableUploads.has(id)) {
        availableUploads.set(id, upload)
        void this.queueWrite(() => writeUpload(upload))
      }
    }
    for (const [id, upload] of availableUploads) {
      if (upload.item.user_id !== this.userId || upload.item.project_id !== this.projectId) continue
      this.uploads.set(id, upload)
      this.uploadStates.set(id, { id, state: 'pending', error: null })
      if (!this.items.has(id)) {
        this.items.set(id, upload.item)
        this.markDirty(upload.item)
      }
    }
    for (const item of this.items.values()) {
      if ((item.type === 'image' || item.type === 'file') && !item.storage_path && !item.deleted_at && !this.uploads.has(item.id)) {
        this.missingSourceIds.add(item.id)
        this.uploadStates.set(item.id, { id: item.id, state: 'failed', error: 'The local file source is missing. Add the file again, then delete this card.' })
      }
    }

    this.ready = true
    this.publish()
    if (this.drafts.size && !this.error) this.scheduleSave()
    for (const id of this.uploads.keys()) this.enqueueUpload(id)
  }

  private queueWrite(operation: () => Promise<void>): Promise<boolean> {
    this.pendingLocalWrites++
    const result = this.writeQueue.then(operation).then(() => true).catch((cause) => {
      this.backupError = cause instanceof Error ? cause.message : 'Local backup failed.'
      this.publish()
      return false
    }).finally(() => { this.pendingLocalWrites--; this.releaseIfClean() })
    this.writeQueue = result.then(() => {})
    return result
  }

  private markDirty(item: CanvasItem) {
    const previous = this.drafts.get(item.id)
    const draft: Draft = {
      key: draftKey(this.userId, this.projectId, item.id),
      projectKey: projectKey(this.userId, this.projectId),
      item,
      baseUpdatedAt: previous?.baseUpdatedAt ?? this.serverVersions.get(item.id) ?? null,
      revision: (previous?.revision ?? 0) + 1,
    }
    this.drafts.set(item.id, draft)
    void this.queueWrite(() => writeDraft(draft))
  }

  private apply(nextItems: CanvasItem[], record: boolean, key: string | null = null) {
    if (!this.ready || !nextItems.length) return
    const before: CanvasItem[] = []
    const after: CanvasItem[] = []
    const now = new Date().toISOString()
    for (const next of nextItems) {
      const current = this.items.get(next.id)
      before.push(current ?? { ...next, deleted_at: now })
      const updated = { ...next, updated_at: this.serverVersions.get(next.id) ?? null }
      after.push(updated)
      this.items.set(next.id, updated)
      this.markDirty(updated)
      if ((updated.type === 'image' || updated.type === 'file') && !updated.storage_path && !this.uploads.has(updated.id)) {
        if (updated.deleted_at) { this.missingSourceIds.delete(updated.id); this.uploadStates.delete(updated.id) }
        else { this.missingSourceIds.add(updated.id); this.uploadStates.set(updated.id, { id: updated.id, state: 'failed', error: 'The local file source is missing. Add the file again, then delete this card.' }) }
      }
    }
    if (record) {
      const last = this.undoStack.at(-1)
      const time = Date.now()
      if (key && last?.key === key && time - last.time < 700 && last.after.length === 1 && after.length === 1 && last.after[0].id === after[0].id) {
        last.after = after
        last.time = time
      } else {
        this.undoStack.push({ before, after, key, time })
        if (this.undoStack.length > 40) this.undoStack.shift()
      }
      this.redoStack = []
    }
    this.publish()
    this.scheduleSave()
  }

  change(item: CanvasItem, mergeKey: string | null = null) { this.apply([item], true, mergeKey) }
  changeMany(items: CanvasItem[]) { this.apply(items, true) }

  private frameAt(x: number, y: number) {
    return [...this.items.values()].filter((item) => item.type === 'frame' && !item.deleted_at && !item.content.collapsed &&
      x >= item.x && x <= item.x + item.width && y >= item.y + 32 && y <= item.y + item.height)
      .sort((a, b) => b.z_index - a.z_index)[0]
  }

  attachToFrame(item: CanvasItem) {
    if (item.type === 'frame' || item.type === 'arrow') return item
    const frame = this.frameAt(item.x + item.width / 2, item.y + item.height / 2)
    return { ...item, content: { ...item.content, frameId: frame?.id } }
  }

  create(type: 'text' | 'note' | 'frame' | 'table' | 'todo' | 'checklist' | 'code', x: number, y: number, content?: CanvasItem['content']) {
    const now = new Date().toISOString()
    const maxZ = Math.max(0, ...[...this.items.values()].map((item) => item.z_index))
    const dimensions = {
      text: [320, 220], note: [240, 190], frame: [520, 360],
      table: [420, 240], todo: [300, 240], checklist: [300, 240], code: [420, 260],
    }[type]
    const defaults: Record<typeof type, CanvasItem['content']> = {
      text: { html: '<p></p>' }, note: { text: '' }, frame: { title: 'New category', collapsed: false },
      table: { title: 'Table', cells: [['', '', ''], ['', '', ''], ['', '', '']] },
      todo: { title: 'To do', tasks: [{ id: crypto.randomUUID(), text: '', done: false }] },
      checklist: { title: 'Checklist', tasks: [{ id: crypto.randomUUID(), text: '', done: false }] },
      code: { title: 'Code snippet', language: '', code: '' },
    }
    const item: CanvasItem = {
      id: crypto.randomUUID(), project_id: this.projectId, user_id: this.userId, type,
      x, y, width: dimensions[0], height: dimensions[1],
      z_index: type === 'frame' ? Math.min(0, ...[...this.items.values()].map((entry) => entry.z_index)) - 1 : maxZ + 1,
      content: content ?? defaults[type],
      storage_path: null, created_at: now, updated_at: null, deleted_at: null,
    }
    this.change(type === 'frame' ? item : this.attachToFrame(item))
    return item.id
  }

  createStroke(points: [number, number][], strokeWidth: number) {
    if (!points.length) return null
    const padding = Math.max(8, strokeWidth * 2)
    const left = Math.min(...points.map(([x]) => x)) - padding
    const top = Math.min(...points.map(([, y]) => y)) - padding
    const right = Math.max(...points.map(([x]) => x)) + padding
    const bottom = Math.max(...points.map(([, y]) => y)) + padding
    const now = new Date().toISOString()
    const item: CanvasItem = {
      id: crypto.randomUUID(), project_id: this.projectId, user_id: this.userId, type: 'stroke',
      x: left, y: top, width: Math.max(2 * padding, right - left), height: Math.max(2 * padding, bottom - top),
      z_index: Math.max(0, ...[...this.items.values()].map((entry) => entry.z_index)) + 1,
      content: { points: points.map(([x, y]) => [Math.round((x - left) * 10) / 10, Math.round((y - top) * 10) / 10]), strokeWidth },
      storage_path: null, created_at: now, updated_at: null, deleted_at: null,
    }
    this.change(this.attachToFrame(item))
    return item.id
  }

  createArrow(fromId: string, toId: string) {
    if (fromId === toId || !this.items.get(fromId) || !this.items.get(toId)) return null
    const now = new Date().toISOString()
    const item: CanvasItem = {
      id: crypto.randomUUID(), project_id: this.projectId, user_id: this.userId, type: 'arrow',
      x: 0, y: 0, width: 1, height: 1, z_index: Math.max(0, ...[...this.items.values()].filter((entry) => entry.type === 'frame').map((entry) => entry.z_index)) + 1,
      content: { fromId, toId }, storage_path: null, created_at: now, updated_at: null, deleted_at: null,
    }
    this.change(item)
    return item.id
  }

  async addFiles(files: File[], x: number, y: number) {
    if (!this.ready) return []
    const ids: string[] = []
    for (const [index, file] of files.entries()) {
      const id = crypto.randomUUID()
      const isImage = file.type.startsWith('image/') && file.type !== 'image/svg+xml'
      const name = file.name || `Untitled file ${index + 1}`
      const now = new Date().toISOString()
      const item: CanvasItem = {
        id, project_id: this.projectId, user_id: this.userId, type: isImage ? 'image' : 'file',
        x: x + index * 28, y: y + index * 28, width: isImage ? 320 : 300, height: isImage ? 260 : 150,
        z_index: Math.max(0, ...[...this.items.values()].map((entry) => entry.z_index)) + 1,
        content: { name, caption: '', mime: file.type || 'application/octet-stream', bytes: file.size },
        storage_path: null, created_at: now, updated_at: null, deleted_at: null,
      }
      const attached = this.attachToFrame(item)
      const upload: UploadRecord = {
        key: draftKey(this.userId, this.projectId, id), projectKey: projectKey(this.userId, this.projectId), item: attached,
        original: file, thumbnail: null,
        originalPath: `${this.userId}/${this.projectId}/${id}.${fileExtension(name, file.type)}`,
        thumbnailPath: null,
      }
      this.uploads.set(id, upload)
      this.uploadStates.set(id, { id, state: 'pending', error: null })
      await this.queueWrite(() => writeUpload(upload))
      this.change(attached)
      ids.push(id)
      this.enqueueUpload(id)
    }
    this.publish()
    return ids
  }

  getLocalUrl(id: string) {
    const existing = this.localUrls.get(id)
    if (existing) return existing
    const upload = this.uploads.get(id)
    if (!upload) return null
    const url = URL.createObjectURL(upload.original)
    this.localUrls.set(id, url)
    return url
  }

  hasPendingUpload(id: string) { return this.uploads.has(id) }

  retryUpload(id: string) {
    if (!this.uploads.has(id)) return
    if (this.error) this.error = null
    this.uploadStates.set(id, { id, state: 'pending', error: null })
    this.publish()
    this.enqueueUpload(id)
  }

  retryAllUploads() {
    for (const id of this.uploads.keys()) this.retryUpload(id)
  }

  private enqueueUpload(id: string) {
    if (this.activeUploadIds.has(id) || this.queuedUploadIds.includes(id)) return
    this.queuedUploadIds.push(id)
    this.drainUploads()
  }

  private drainUploads() {
    while (this.activeUploadIds.size < 2 && this.queuedUploadIds.length) {
      const id = this.queuedUploadIds.shift()!
      this.activeUploadIds.add(id)
      void this.processUpload(id).catch((cause) => {
        this.uploadStates.set(id, { id, state: 'failed', error: describeError(cause, 'Upload failed.') })
        this.publish()
      }).finally(() => {
        this.activeUploadIds.delete(id)
        this.drainUploads()
      })
    }
  }

  private async processUpload(id: string) {
    const upload = this.uploads.get(id)
    if (!upload || !navigator.onLine) return
    const current = this.items.get(id)
    if (current?.storage_path) {
      this.uploadStates.set(id, { id, state: 'syncing', error: null })
      this.publish()
      // Older builds could save the row without storage_path. Keep the local
      // upload source until the path is confirmed by a successful row save.
      if (!this.drafts.has(id)) this.markDirty(current)
      void this.flush()
      return
    }

    if (upload.item.storage_path && current) {
      // The file reached Storage in an older build, but its item row did not
      // retain the path. Recover from the durable local upload record.
      this.uploadStates.set(id, { id, state: 'syncing', error: null })
      this.apply([{ ...current, storage_path: upload.item.storage_path, content: {
        ...current.content,
        mime: upload.item.content.mime, bytes: upload.item.content.bytes,
        imageWidth: upload.item.content.imageWidth, imageHeight: upload.item.content.imageHeight,
        thumbPath: upload.item.content.thumbPath,
      } }], false)
      void this.flush()
      return
    }

    this.uploadStates.set(id, { id, state: 'uploading', error: null })
    this.publish()
    try {
      let prepared = upload
      if (upload.item.type === 'image' && !upload.item.content.imageWidth) {
        try {
          const image = await prepareImage(upload.original)
          prepared = {
            ...upload,
            original: image.original,
            thumbnail: image.thumbnail,
            originalPath: `${this.userId}/${this.projectId}/${id}.${fileExtension(upload.item.content.name ?? '', image.original.type)}`,
            thumbnailPath: image.thumbnail ? `${this.userId}/${this.projectId}/${id}-thumb.${fileExtension('thumb', image.thumbnail.type)}` : null,
            item: { ...upload.item, content: { ...upload.item.content, imageWidth: image.width, imageHeight: image.height, mime: image.original.type || upload.item.content.mime, bytes: image.original.size } },
          }
        } catch { /* Keep the original file if this browser cannot decode it. */ }
        this.uploads.set(id, prepared)
        await this.queueWrite(() => writeUpload(prepared))
      }

      const bucket = supabase.storage.from('project-files')
      const originalResult = await bucket.upload(prepared.originalPath, prepared.original, {
        contentType: prepared.original.type || prepared.item.content.mime || 'application/octet-stream', upsert: true,
      })
      if (originalResult.error) throw originalResult.error
      if (prepared.thumbnail && prepared.thumbnailPath) {
        const thumbnailResult = await bucket.upload(prepared.thumbnailPath, prepared.thumbnail, { contentType: prepared.thumbnail.type, upsert: true })
        if (thumbnailResult.error) throw thumbnailResult.error
      }

      const latest = this.items.get(id) ?? prepared.item
      const readyItem: CanvasItem = {
        ...latest, storage_path: prepared.originalPath,
        content: { ...latest.content, mime: prepared.original.type || latest.content.mime, bytes: prepared.original.size,
          imageWidth: prepared.item.content.imageWidth, imageHeight: prepared.item.content.imageHeight,
          thumbPath: prepared.thumbnailPath ?? undefined },
      }
      prepared = { ...prepared, item: readyItem }
      this.uploads.set(id, prepared)
      await this.queueWrite(() => writeUpload(prepared))
      this.uploadStates.set(id, { id, state: 'syncing', error: null })
      this.apply([readyItem], false)
      void this.flush()
    } catch (cause) {
      this.uploadStates.set(id, { id, state: 'failed', error: describeError(cause, 'Upload failed.') })
      this.publish()
    }
  }

  private async clearUpload(id: string) {
    const upload = this.uploads.get(id)
    if (!upload) return
    const cleared = await this.queueWrite(() => removeUpload(upload.key))
    if (!cleared) return
    this.uploads.delete(id)
    this.uploadStates.delete(id)
    const url = this.localUrls.get(id)
    if (url) { URL.revokeObjectURL(url); this.localUrls.delete(id) }
    this.publish()
  }

  duplicate(ids: string[]) {
    const maxZ = Math.max(0, ...[...this.items.values()].map((item) => item.z_index))
    const now = new Date().toISOString()
    const requested = new Set(ids)
    const sources = [...this.items.values()].filter((item) => !item.deleted_at && (requested.has(item.id) || (item.content.frameId && requested.has(item.content.frameId))))
    const remap = new Map(sources.map((item) => [item.id, crypto.randomUUID()]))
    const copies = sources.map((item, index) => ({ ...item, id: remap.get(item.id)!, x: item.x + 24, y: item.y + 24,
      z_index: item.type === 'frame' || item.type === 'arrow' ? item.z_index - 1 : maxZ + index + 1,
      created_at: now, updated_at: null, content: { ...item.content,
        frameId: item.content.frameId ? remap.get(item.content.frameId) ?? item.content.frameId : undefined,
        fromId: item.content.fromId ? remap.get(item.content.fromId) ?? item.content.fromId : undefined,
        toId: item.content.toId ? remap.get(item.content.toId) ?? item.content.toId : undefined,
      } }))
    if (copies.some((item) => (item.type === 'image' || item.type === 'file') && !item.storage_path)) return []
    this.changeMany(copies)
    return ids.flatMap((id) => { const copy = remap.get(id); return copy ? [copy] : [] })
  }

  remove(ids: string[]) {
    const now = new Date().toISOString()
    const removed = new Set(ids)
    this.changeMany([...this.items.values()].filter((item) => !item.deleted_at && (removed.has(item.id) || (item.content.frameId && removed.has(item.content.frameId))))
      .map((item) => removed.has(item.id) ? { ...item, deleted_at: now } : { ...item, content: { ...item.content, frameId: undefined } }))
  }

  undo() {
    const entry = this.undoStack.pop()
    if (!entry) return
    this.redoStack.push(entry)
    this.apply(entry.before, false)
  }

  redo() {
    const entry = this.redoStack.pop()
    if (!entry) return
    this.undoStack.push(entry)
    this.apply(entry.after, false)
  }

  private scheduleSave() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = null; void this.flush() }, 800)
  }

  async flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (this.saving || !navigator.onLine || this.error) return
    await this.writeQueue
    if (!this.drafts.size || !navigator.onLine || this.error) return
    this.saving = true
    this.publish()

    for (const [id, draft] of [...this.drafts]) {
      if (this.conflicts.has(id)) continue
      if ((draft.item.type === 'image' || draft.item.type === 'file') && !draft.item.storage_path && !draft.item.deleted_at) continue
      try {
        const item = draft.item
        const values = { x: item.x, y: item.y, width: item.width, height: item.height, z_index: item.z_index,
          content: item.content, storage_path: item.storage_path, deleted_at: item.deleted_at }
        const result = draft.baseUpdatedAt
          ? await supabase.from('items').update(values).eq('id', id).eq('project_id', this.projectId).eq('user_id', this.userId).eq('updated_at', draft.baseUpdatedAt).select(itemColumns).maybeSingle()
          : await supabase.from('items').insert({ id, project_id: this.projectId, user_id: this.userId, type: item.type, ...values }).select(itemColumns).single()
        if (result.error) {
          if (!draft.baseUpdatedAt && result.error.code === '23505') { await this.recordConflict(id); continue }
          throw result.error
        }
        if (!result.data) {
          await this.recordConflict(id)
          continue
        }
        const saved = result.data as CanvasItem
        if (item.storage_path && saved.storage_path !== item.storage_path) {
          throw new Error('The file path was not saved with its card. The local file is still backed up; retry syncing.')
        }
        if (saved.updated_at) this.serverVersions.set(id, saved.updated_at)
        const current = this.drafts.get(id)
        if (!current) continue
        const currentItem = this.items.get(id)
        if (currentItem) this.items.set(id, { ...currentItem, updated_at: saved.updated_at, created_at: saved.created_at })
        if (current.revision === draft.revision) {
          const cleared = await this.queueWrite(() => removeDraft(draft.key))
          if (cleared) this.drafts.delete(id)
          else {
            this.drafts.set(id, { ...current, baseUpdatedAt: saved.updated_at, item: { ...current.item, updated_at: saved.updated_at } })
            this.error = 'Cloud save completed, but the local draft could not be cleared. Retry to finish syncing.'
            break
          }
          if (this.uploads.has(id) && saved.storage_path) await this.clearUpload(id)
        } else {
          const rebased = { ...current, baseUpdatedAt: saved.updated_at, item: { ...current.item, updated_at: saved.updated_at, created_at: saved.created_at } }
          this.drafts.set(id, rebased)
          await this.queueWrite(() => writeDraft(rebased))
        }
      } catch (cause) {
        this.error = describeError(cause, 'Cloud save failed. Check the failed items request in your browser Network panel.')
        if (this.uploads.has(id) && draft.item.storage_path) {
          this.uploadStates.set(id, { id, state: 'failed', error: `File uploaded, but its card could not save: ${this.error}` })
        }
        break
      }
    }
    this.saving = false
    this.publish()
    if (this.active && !this.error && [...this.drafts].some(([id, draft]) => !this.conflicts.has(id) && !((draft.item.type === 'image' || draft.item.type === 'file') && !draft.item.storage_path && !draft.item.deleted_at))) this.scheduleSave()
  }

  private async recordConflict(id: string) {
    const { data, error } = await supabase.from('items').select(itemColumns).eq('id', id).eq('project_id', this.projectId).maybeSingle()
    if (error) throw error
    this.conflicts.set(id, data as CanvasItem | null)
    this.publish()
  }

  async keepMine(id: string) {
    const draft = this.drafts.get(id)
    if (!draft || !this.conflicts.has(id)) return
    const remote = this.conflicts.get(id)
    const rebased = { ...draft, baseUpdatedAt: remote?.updated_at ?? null, revision: draft.revision + 1 }
    this.drafts.set(id, rebased)
    await this.queueWrite(() => writeDraft(rebased))
    this.conflicts.delete(id)
    this.undoStack = []
    this.redoStack = []
    this.error = null
    this.publish()
    this.scheduleSave()
  }

  async useRemote(id: string) {
    const draft = this.drafts.get(id)
    if (!draft || !this.conflicts.has(id)) return
    const cleared = await this.queueWrite(() => removeDraft(draft.key))
    if (!cleared) return
    const remote = this.conflicts.get(id)
    this.drafts.delete(id)
    this.conflicts.delete(id)
    this.undoStack = []
    this.redoStack = []
    if (remote) {
      this.items.set(id, remote)
      if (remote.updated_at) this.serverVersions.set(id, remote.updated_at)
    } else {
      this.items.delete(id)
      this.serverVersions.delete(id)
    }
    this.publish()
  }

  retry() {
    this.error = null
    this.backupError = null
    if (this.loadFailed || !this.ready) void this.load()
    else { this.publish(); void this.flush(); this.retryAllUploads() }
  }
}
