import { supabase } from '../../lib/supabase'
import { draftKey, projectKey, readDrafts, removeDraft, writeDraft } from './draftDb'
import type { CanvasItem, CanvasStatus, Draft } from './types'

type HistoryEntry = { before: CanvasItem[]; after: CanvasItem[]; key: string | null; time: number }

export type CanvasSnapshot = {
  items: CanvasItem[]
  ready: boolean
  status: CanvasStatus
  error: string | null
  backupError: string | null
  conflicts: { id: string; local: CanvasItem; remote: CanvasItem | null }[]
  canUndo: boolean
  canRedo: boolean
}

const itemColumns = 'id, project_id, user_id, type, x, y, width, height, z_index, content, storage_path, created_at, updated_at, deleted_at'
const retainedDocuments = new Map<string, CanvasDocument>()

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
  private snapshot: CanvasSnapshot = { items: [], ready: false, status: 'loading', error: null, backupError: null, conflicts: [], canUndo: false, canRedo: false }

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
    if (this.ready) { this.publish(); if (this.error) this.retry(); else void this.flush() }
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
    if (this.active || this.drafts.size || this.pendingLocalWrites || this.saving) return
    window.removeEventListener('online', this.handleOnline)
    window.removeEventListener('beforeunload', this.handleBeforeUnload)
    document.removeEventListener('visibilitychange', this.handleVisibility)
    const key = `${this.userId}:${this.projectId}`
    if (retainedDocuments.get(key) === this) retainedDocuments.delete(key)
  }

  private handleOnline = () => { this.publish(); if (this.error) this.retry(); else void this.flush() }
  private handleVisibility = () => { if (document.visibilityState === 'hidden') void this.flush() }
  private handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (this.pendingLocalWrites || this.backupError) { event.preventDefault(); event.returnValue = '' }
  }

  private status(): CanvasStatus {
    if (!this.ready) return 'loading'
    if (this.conflicts.size) return 'conflict'
    if (this.backupError || this.error) return 'error'
    if (!navigator.onLine) return 'offline'
    if (this.saving || this.drafts.size) return 'saving'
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
    const [localResult, remoteResult] = await Promise.allSettled([
      readDrafts(projectKey(this.userId, this.projectId)),
      supabase.from('items').select(itemColumns).eq('project_id', this.projectId).eq('user_id', this.userId),
    ])
    if (!this.active || revision !== this.loadRevision) return

    this.items.clear()
    this.drafts.clear()
    this.serverVersions.clear()
    this.conflicts.clear()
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

    this.ready = true
    this.publish()
    if (this.drafts.size && !this.error) this.scheduleSave()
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

  create(type: 'text' | 'note', x: number, y: number, content?: CanvasItem['content']) {
    const now = new Date().toISOString()
    const maxZ = Math.max(0, ...[...this.items.values()].map((item) => item.z_index))
    const item: CanvasItem = {
      id: crypto.randomUUID(), project_id: this.projectId, user_id: this.userId, type,
      x, y, width: type === 'note' ? 240 : 320, height: type === 'note' ? 190 : 220,
      z_index: maxZ + 1, content: content ?? (type === 'text' ? { html: '<p></p>' } : { text: '' }),
      storage_path: null, created_at: now, updated_at: null, deleted_at: null,
    }
    this.change(item)
    return item.id
  }

  duplicate(ids: string[]) {
    const maxZ = Math.max(0, ...[...this.items.values()].map((item) => item.z_index))
    const now = new Date().toISOString()
    const copies = ids.map((id) => this.items.get(id)).filter((item): item is CanvasItem => Boolean(item && !item.deleted_at))
      .map((item, index) => ({ ...item, id: crypto.randomUUID(), x: item.x + 24, y: item.y + 24, z_index: maxZ + index + 1, created_at: now, updated_at: null, content: { ...item.content } }))
    this.changeMany(copies)
    return copies.map((item) => item.id)
  }

  remove(ids: string[]) {
    const now = new Date().toISOString()
    this.changeMany(ids.map((id) => this.items.get(id)).filter((item): item is CanvasItem => Boolean(item && !item.deleted_at))
      .map((item) => ({ ...item, deleted_at: now })))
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
      try {
        const item = draft.item
        const values = { x: item.x, y: item.y, width: item.width, height: item.height, z_index: item.z_index, content: item.content, deleted_at: item.deleted_at }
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
        } else {
          const rebased = { ...current, baseUpdatedAt: saved.updated_at, item: { ...current.item, updated_at: saved.updated_at, created_at: saved.created_at } }
          this.drafts.set(id, rebased)
          await this.queueWrite(() => writeDraft(rebased))
        }
      } catch (cause) {
        this.error = cause instanceof Error ? cause.message : 'Cloud save failed.'
        break
      }
    }
    this.saving = false
    this.publish()
    if (this.drafts.size && !this.error && this.conflicts.size < this.drafts.size && this.active) this.scheduleSave()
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
    else { this.publish(); void this.flush() }
  }
}
