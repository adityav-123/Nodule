import { create } from 'zustand'
import { projectKey, readDrafts, readUploads } from '../canvas/draftDb'
import { supabase } from '../../lib/supabase'

export type Project = {
  id: string
  user_id: string
  title: string
  pinned: boolean
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export type ProjectView = 'projects' | 'trash'

const columns = 'id, user_id, title, pinned, created_at, updated_at, deleted_at'

function storedSelection(userId: string) {
  try { return localStorage.getItem(`nodule:selected:${userId}`) } catch { return null }
}

function rememberSelection(userId: string, id: string | null) {
  try {
    const key = `nodule:selected:${userId}`
    if (id) localStorage.setItem(key, id)
    else localStorage.removeItem(key)
  } catch { /* Storage may be unavailable in private browsing. */ }
}

type ProjectState = {
  ownerId: string | null
  projects: Project[]
  selectedId: string | null
  view: ProjectView
  query: string
  collapsed: boolean
  loading: boolean
  loadError: string | null
  busyId: string | null
  loadRevision: number
  startUser: (userId: string) => void
  reset: () => void
  load: () => Promise<void>
  refreshProject: (id: string) => Promise<void>
  setView: (view: ProjectView) => void
  setQuery: (query: string) => void
  toggleCollapsed: () => void
  select: (id: string) => void
  createProject: () => Promise<Project>
  renameProject: (id: string, title: string) => Promise<void>
  togglePin: (id: string) => Promise<void>
  duplicateProject: (id: string) => Promise<Project>
  trashProject: (id: string) => Promise<void>
  restoreProject: (id: string) => Promise<void>
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  ownerId: null,
  projects: [],
  selectedId: null,
  view: 'projects',
  query: '',
  collapsed: false,
  loading: false,
  loadError: null,
  busyId: null,
  loadRevision: 0,

  startUser(userId) {
    if (get().ownerId === userId) return
    set((state) => ({ ownerId: userId, projects: [], selectedId: null, view: 'projects', query: '', loading: true, loadError: null, busyId: null, loadRevision: state.loadRevision + 1 }))
    void get().load()
  },

  reset() {
    set((state) => ({ ownerId: null, projects: [], selectedId: null, view: 'projects', query: '', loading: false, loadError: null, busyId: null, loadRevision: state.loadRevision + 1 }))
  },

  async load() {
    const ownerId = get().ownerId
    if (!ownerId) return
    const revision = get().loadRevision + 1
    set({ loading: true, loadError: null, loadRevision: revision })
    try {
      const { data, error } = await supabase.from('projects').select(columns)
        .eq('user_id', ownerId).order('updated_at', { ascending: false })
      if (get().ownerId !== ownerId || get().loadRevision !== revision) return
      if (error) throw error

      const projects = data as Project[]
      const active = projects.filter((project) => !project.deleted_at)
      const previous = get().selectedId
      const remembered = storedSelection(ownerId)
      const selectedId = active.find((project) => project.id === previous)?.id
        ?? active.find((project) => project.id === remembered)?.id
        ?? active[0]?.id ?? null
      rememberSelection(ownerId, selectedId)
      set({ projects, selectedId, loading: false, loadError: null })
    } catch (cause) {
      if (get().ownerId === ownerId && get().loadRevision === revision) {
        set({ loading: false, loadError: cause instanceof Error ? cause.message : 'Could not load projects.' })
      }
    }
  },

  async refreshProject(id) {
    const ownerId = get().ownerId
    if (!ownerId) return
    const { data, error } = await supabase.from('projects').select(columns).eq('id', id).eq('user_id', ownerId).maybeSingle()
    if (error || !data || get().ownerId !== ownerId) return
    set((state) => ({ projects: state.projects.map((project) => project.id === id ? data as Project : project) }))
  },

  setView(view) { set({ view, query: '' }) },
  setQuery(query) { set({ query }) },
  toggleCollapsed() { set((state) => ({ collapsed: !state.collapsed })) },
  select(id) {
    const { ownerId, projects } = get()
    if (!ownerId || !projects.some((project) => project.id === id && !project.deleted_at)) return
    rememberSelection(ownerId, id)
    set({ selectedId: id, view: 'projects' })
  },

  async createProject() {
    const ownerId = get().ownerId
    if (!ownerId) throw new Error('Sign in to create a project.')
    set({ busyId: 'create' })
    try {
      const { data, error } = await supabase.from('projects')
        .insert({ title: 'Untitled project' }).select(columns).single()
      if (error) throw error
      const project = data as Project
      if (get().ownerId === ownerId) {
        rememberSelection(ownerId, project.id)
        set((state) => ({ projects: [project, ...state.projects], selectedId: project.id, view: 'projects', query: '', loadRevision: state.loadRevision + 1 }))
      }
      return project
    } finally {
      if (get().ownerId === ownerId) set({ busyId: null })
    }
  },

  async renameProject(id, title) {
    const trimmed = title.trim()
    if (!trimmed || trimmed.length > 200) throw new Error('Project titles must be 1–200 characters.')
    await updateProject(get, set, id, { title: trimmed })
  },

  async togglePin(id) {
    const project = get().projects.find((entry) => entry.id === id)
    if (!project) throw new Error('Project no longer exists.')
    await updateProject(get, set, id, { pinned: !project.pinned })
  },

  async duplicateProject(id) {
    const ownerId = get().ownerId
    const source = get().projects.find((entry) => entry.id === id && !entry.deleted_at)
    if (!ownerId || !source) throw new Error('Project no longer exists.')
    set({ busyId: id })
    try {
      const localDrafts = await readDrafts(projectKey(ownerId, id))
      const localUploads = await readUploads(projectKey(ownerId, id))
      if (localDrafts.length || localUploads.length) throw new Error('This project still has local changes. Open it and wait for Saved before duplicating.')
      const { data: items, error: itemsError } = await supabase.from('items')
        .select('id, type, x, y, width, height, z_index, content, storage_path')
        .eq('project_id', id).is('deleted_at', null)
      if (itemsError) throw itemsError
      const project = await duplicateProjectContent(source, ownerId, items as CopyItem[])
      if (get().ownerId === ownerId) {
        rememberSelection(ownerId, project.id)
        set((state) => ({ projects: [project, ...state.projects], selectedId: project.id, view: 'projects', query: '', loadRevision: state.loadRevision + 1 }))
        void get().refreshProject(project.id)
      }
      return project
    } finally {
      if (get().ownerId === ownerId) set({ busyId: null })
    }
  },

  async trashProject(id) {
    const ownerId = get().ownerId
    await updateProject(get, set, id, { deleted_at: new Date().toISOString() })
    const { projects, selectedId } = get()
    if (ownerId && get().ownerId === ownerId && selectedId === id) {
      const next = projects.find((project) => !project.deleted_at)?.id ?? null
      rememberSelection(ownerId, next)
      set({ selectedId: next })
    }
  },

  async restoreProject(id) {
    await updateProject(get, set, id, { deleted_at: null })
    get().select(id)
  },
}))

type CopyItem = {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  z_index: number
  content: Record<string, unknown>
  storage_path: string | null
}

async function duplicateProjectContent(source: Project, ownerId: string, items: CopyItem[]): Promise<Project> {
  const { data: created, error: createError } = await supabase.from('projects')
    .insert({ title: `${source.title.slice(0, 195)} copy` }).select(columns).single()
  if (createError) throw createError
  const copiedPaths: string[] = []
  const bucket = supabase.storage.from('project-files')

  try {
    const rows = []
    const remap = new Map(items.map((item) => [item.id, crypto.randomUUID()]))
    for (const item of items) {
      const itemId = remap.get(item.id)!
      const content = { ...item.content }
      for (const key of ['frameId', 'fromId', 'toId'] as const) {
        const oldId = content[key]
        if (typeof oldId === 'string' && remap.has(oldId)) content[key] = remap.get(oldId)
      }
      let path = item.storage_path
      if (path) {
        const extension = path.split('.').at(-1)?.replace(/[^a-z0-9]/gi, '') || 'bin'
        const destination = `${ownerId}/${created.id}/${itemId}.${extension}`
        const { error } = await bucket.copy(path, destination)
        if (error) throw error
        copiedPaths.push(destination)
        path = destination

        if (typeof content.thumbPath === 'string') {
          const thumbExtension = content.thumbPath.split('.').at(-1)?.replace(/[^a-z0-9]/gi, '') || 'webp'
          const thumbDestination = `${ownerId}/${created.id}/${itemId}-thumb.${thumbExtension}`
          const result = await bucket.copy(content.thumbPath, thumbDestination)
          if (result.error) throw result.error
          copiedPaths.push(thumbDestination)
          content.thumbPath = thumbDestination
        }
      } else if (item.type === 'image' || item.type === 'file' || item.type === 'voice') {
        throw new Error('A media item is still uploading. Wait for Saved and try again.')
      }
      rows.push({ id: itemId, project_id: created.id, user_id: ownerId, type: item.type,
        x: item.x, y: item.y, width: item.width, height: item.height, z_index: item.z_index,
        content, storage_path: path })
    }

    if (rows.length) {
      const { error } = await supabase.from('items').insert(rows)
      if (error) throw error
    }
    const { data: updated, error: refreshError } = await supabase.from('projects').select(columns).eq('id', created.id).single()
    return refreshError ? created as Project : updated as Project
  } catch (cause) {
    const cleanup = copiedPaths.length ? await bucket.remove(copiedPaths) : null
    const trashed = await supabase.from('projects').update({ deleted_at: new Date().toISOString() }).eq('id', created.id)
    const reason = cause instanceof Error ? cause.message : 'The copy failed.'
    if (cleanup?.error || trashed.error) throw new Error(`${reason} The incomplete copy may need cleanup in Supabase.`)
    throw new Error(`${reason} The incomplete copy was moved to Trash.`)
  }
}

async function updateProject(
  get: () => ProjectState,
  set: (partial: Partial<ProjectState> | ((state: ProjectState) => Partial<ProjectState>)) => void,
  id: string,
  changes: Partial<Pick<Project, 'title' | 'pinned' | 'deleted_at'>>,
) {
  const { ownerId, projects } = get()
  const previous = projects.find((project) => project.id === id)
  if (!ownerId || !previous) throw new Error('Project no longer exists.')
  set({ busyId: id })
  try {
    const { data, error } = await supabase.from('projects').update(changes)
      .eq('id', id).eq('user_id', ownerId).eq('updated_at', previous.updated_at)
      .select(columns).maybeSingle()
    if (get().ownerId !== ownerId) return
    if (error) throw error
    if (!data) {
      await get().load()
      throw new Error(get().loadError ? 'This project changed elsewhere, but the latest version could not load. Please retry.' : 'This project changed in another tab or device. The latest version is loaded; review it and try again.')
    }
    set((state) => ({ projects: state.projects.map((project) => project.id === id ? data as Project : project), loadRevision: state.loadRevision + 1 }))
  } finally {
    if (get().ownerId === ownerId) set({ busyId: null })
  }
}
