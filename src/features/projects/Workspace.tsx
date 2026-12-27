import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import Brand from '../../components/Brand'
import Canvas from '../canvas/Canvas'
import type { CanvasStatus } from '../canvas/types'
import { supabase } from '../../lib/supabase'
import { useProjectStore, type Project } from './store'

function SortProjects(projects: Project[]) {
  return [...projects].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
}

function ProjectRow({ project, selected, busy, menuOpen, onSelect, onMenu }: {
  project: Project
  selected: boolean
  busy: boolean
  menuOpen: boolean
  onSelect: () => void
  onMenu: (rect: DOMRect) => void
}) {
  return <div className={`project-row ${selected ? 'selected' : ''}`} data-menu-root>
    <button className="project-select" type="button" onClick={onSelect} title={project.title}>
      <span className="project-title-text">{project.title}</span>
    </button>
    <button className="project-more" type="button" onClick={(event) => onMenu(event.currentTarget.getBoundingClientRect())} disabled={busy} aria-label={`Actions for ${project.title}`} aria-expanded={menuOpen}>···</button>
  </div>
}

export default function Workspace({ session }: { session: Session }) {
  const { projects, selectedId, view, query, collapsed, loading, loadError, busyId,
    startUser, reset, load, refreshProject, setView, setQuery, toggleCollapsed, select, createProject,
    renameProject, togglePin, duplicateProject, trashProject, restoreProject } = useProjectStore()
  const [menuId, setMenuId] = useState<string | null>(null)
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 })
  const [renameId, setRenameId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameError, setRenameError] = useState('')
  const [actionError, setActionError] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [signingOut, setSigningOut] = useState(false)
  const [canvasStatus, setCanvasStatus] = useState<CanvasStatus>('loading')

  useEffect(() => {
    startUser(session.user.id)
    return () => reset()
  }, [session.user.id, startUser, reset])

  useEffect(() => {
    const closeMenu = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-menu-root]')) setMenuId(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setMenuId(null)
      if (renameId && busyId === null) setRenameId(null)
    }
    document.addEventListener('pointerdown', closeMenu)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', closeMenu)
      document.removeEventListener('keydown', onKey)
    }
  }, [renameId, busyId])

  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  const active = useMemo(() => SortProjects(projects.filter((project) => !project.deleted_at)), [projects])
  const trashed = useMemo(() => [...projects.filter((project) => project.deleted_at)]
    .sort((a, b) => Date.parse(b.deleted_at!) - Date.parse(a.deleted_at!)), [projects])
  const selected = active.find((project) => project.id === selectedId) ?? null
  const selectedProjectId = selected?.id ?? null
  const onCanvasSaved = useCallback(() => { if (selectedProjectId) void refreshProject(selectedProjectId) }, [refreshProject, selectedProjectId])
  const menuProject = active.find((project) => project.id === menuId) ?? null
  const match = (project: Project) => project.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  const visible = active.filter(match)
  const pinned = visible.filter((project) => project.pinned)
  const recent = visible.filter((project) => !project.pinned)
  const visibleTrash = trashed.filter(match)

  async function run(action: () => Promise<unknown>) {
    setActionError('')
    setMenuId(null)
    try { await action() }
    catch (cause) { setActionError(cause instanceof Error ? cause.message : 'The change could not be saved. Please try again.') }
  }

  function openRename(project: Project) {
    setMenuId(null)
    setRenameId(project.id)
    setRenameDraft(project.title)
    setRenameError('')
  }

  async function saveRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!renameId) return
    setRenameError('')
    try {
      await renameProject(renameId, renameDraft)
      setRenameId(null)
    } catch (cause) {
      setRenameError(cause instanceof Error ? cause.message : 'Could not save this title. Please try again.')
    }
  }

  async function signOut() {
    setSigningOut(true)
    setActionError('')
    const { error } = await supabase.auth.signOut()
    setSigningOut(false)
    if (error) setActionError(error.message)
  }

  const row = (project: Project) => <ProjectRow key={project.id} project={project}
    selected={project.id === selectedId} busy={busyId !== null}
    menuOpen={menuId === project.id} onSelect={() => { select(project.id); setMenuId(null) }}
    onMenu={(rect) => {
      setMenuPosition({ top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 174)), left: Math.max(8, Math.min(rect.right - 152, window.innerWidth - 160)) })
      setMenuId(menuId === project.id ? null : project.id)
    }} />

  return <div className={`app-shell ${collapsed ? 'sidebar-is-collapsed' : ''}`}>
    <aside className="sidebar" aria-label="Project sidebar">
      <div className="sidebar-header">
        {!collapsed && <Brand />}
        <button className="icon-button collapse-button" type="button" onClick={toggleCollapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
          <span className="panel-icon" aria-hidden="true" />
        </button>
      </div>
      <div className="sidebar-controls">
        <button className="new-project-button" type="button" onClick={() => void run(createProject)} disabled={busyId !== null || loading} title="New project">
          <span className="plus-icon" aria-hidden="true">+</span>{!collapsed && <span>New project</span>}
        </button>
        {!collapsed && <label className="search-field">
          <span className="search-icon" aria-hidden="true">⌕</span>
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search projects" aria-label="Search projects" />
        </label>}
      </div>
      <nav className="sidebar-nav" aria-label="Project views">
        <button className={`nav-button ${view === 'projects' ? 'active' : ''}`} type="button" onClick={() => setView('projects')} title="Projects" aria-label="Projects">
          <span className="nav-icon" aria-hidden="true">▦</span>{!collapsed && <span>Projects</span>}
        </button>
        <button className={`nav-button ${view === 'trash' ? 'active' : ''}`} type="button" onClick={() => setView('trash')} title="Trash" aria-label="Trash">
          <span className="nav-icon trash-icon" aria-hidden="true">⌑</span>{!collapsed && <><span>Trash</span><span className="nav-count">{trashed.length}</span></>}
        </button>
      </nav>

      {!collapsed && view === 'projects' && <div className="project-list" aria-label="Projects" onScroll={() => setMenuId(null)}>
        {loading && <p className="sidebar-hint">Loading projects…</p>}
        {!loading && loadError && <div className="sidebar-hint" role="alert">Could not load projects.<button type="button" onClick={() => void load()}>Retry</button></div>}
        {!loading && !loadError && <>
          {pinned.length > 0 && <section aria-label="Pinned projects"><p className="list-heading">Pinned</p>{pinned.map(row)}</section>}
          {recent.length > 0 && <section aria-label="Recent projects"><p className="list-heading">Recent</p>{recent.map(row)}</section>}
          {active.length === 0 && <p className="sidebar-hint">No projects yet. Make one to begin.</p>}
          {active.length > 0 && visible.length === 0 && <p className="sidebar-hint">No projects match your search.</p>}
        </>}
      </div>}

      <div className="sidebar-footer">
        {!collapsed && <span className="sidebar-email" title={session.user.email}>{session.user.email}</span>}
        <button type="button" className="sign-out-button" onClick={() => void signOut()} disabled={signingOut} title="Sign out" aria-label="Sign out">{collapsed ? '↗' : signingOut ? 'Signing out…' : 'Sign out'}</button>
      </div>
    </aside>

    <main className="canvas-area">
      <header className="canvas-topbar">
        <div className="canvas-title-group">
          <p className="canvas-breadcrumb">{view === 'trash' ? 'Trash' : 'Projects'}</p>
          {view === 'projects' && selected ? <button type="button" className="canvas-title-button" onClick={() => openRename(selected)} title="Rename project">{selected.title}<span aria-hidden="true">✎</span></button>
            : <h1 className="canvas-title">{view === 'trash' ? 'Trash' : 'Your projects'}</h1>}
        </div>
        {view === 'projects' && selected && <span className="save-status"><span className="status-dot" />{!online ? 'Offline' : loadError ? 'Unavailable' : busyId === selected.id || canvasStatus === 'saving' ? 'Saving…' : canvasStatus === 'conflict' ? 'Conflict' : canvasStatus === 'error' ? 'Needs attention' : canvasStatus === 'loading' ? 'Loading…' : 'Saved'}</span>}
      </header>
      {actionError && <div className="workspace-alert" role="alert"><span>{actionError}</span><button type="button" onClick={() => setActionError('')} aria-label="Dismiss error">×</button></div>}

      {view === 'trash' ? <section className="trash-content">
        <p className="eyebrow">Recover projects</p>
        <h2>Trash</h2>
        <p className="muted">Projects here can be restored at any time.</p>
        {loading && <p className="muted">Loading…</p>}
        {!loading && loadError && <div className="trash-empty" role="alert">Could not load Trash. <button className="subtle-button" type="button" onClick={() => void load()}>Retry</button></div>}
        {!loading && !loadError && visibleTrash.length === 0 && <div className="trash-empty">{query ? 'No deleted projects match your search.' : 'Trash is empty.'}</div>}
        {!loading && !loadError && visibleTrash.map((project) => <div className="trash-row" key={project.id}>
          <div><strong>{project.title}</strong><span>Deleted {new Date(project.deleted_at!).toLocaleDateString()}</span></div>
          <button className="subtle-button" type="button" disabled={busyId !== null} onClick={() => void run(() => restoreProject(project.id))}>Restore</button>
        </div>)}
      </section> : loading ? <div className="canvas-placeholder"><p className="muted">Opening your projects…</p></div>
        : loadError ? <div className="canvas-placeholder"><div><h2>Projects could not load</h2><p className="muted">{loadError}</p><button className="subtle-button" type="button" onClick={() => void load()}>Try again</button></div></div>
          : selected ? <Canvas key={selected.id} userId={session.user.id} projectId={selected.id} onStatusChange={setCanvasStatus} onSaved={onCanvasSaved} />
            : <div className="canvas-placeholder"><div className="canvas-empty"><div className="empty-icon" aria-hidden="true"><span /></div><p className="eyebrow">Welcome to Nodule</p><h2>Start with a project.</h2><p className="muted">Make a space for an idea, then collect everything around it.</p><button className="primary-button" type="button" onClick={() => void run(createProject)} disabled={busyId !== null}>New project</button></div></div>}
    </main>

    {menuProject && <div className="project-menu" data-menu-root style={menuPosition}>
      <button type="button" onClick={() => openRename(menuProject)}>Rename</button>
      <button type="button" onClick={() => void run(() => togglePin(menuProject.id))}>{menuProject.pinned ? 'Unpin' : 'Pin'}</button>
      <button type="button" onClick={() => {
        if (menuProject.id === selectedId && canvasStatus !== 'saved') {
          setMenuId(null)
          setActionError('Wait for the canvas to say Saved before duplicating this project.')
        } else void run(() => duplicateProject(menuProject.id))
      }}>Duplicate</button>
      <span className="menu-divider" />
      <button type="button" onClick={() => void run(() => trashProject(menuProject.id))}>Move to Trash</button>
    </div>}

    {renameId && <div className="dialog-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget && busyId === null) setRenameId(null) }}>
      <section className="rename-dialog" role="dialog" aria-modal="true" aria-labelledby="rename-heading">
        <p className="eyebrow">Project name</p>
        <h2 id="rename-heading">Rename project</h2>
        <form onSubmit={(event) => void saveRename(event)}>
          <label htmlFor="project-name">Name</label>
          <input id="project-name" autoFocus maxLength={200} required value={renameDraft} onChange={(event) => setRenameDraft(event.target.value)} />
          {renameError && <p className="dialog-error" role="alert">{renameError}</p>}
          <div className="dialog-actions">
            <button className="subtle-button" type="button" onClick={() => setRenameId(null)}>Cancel</button>
            <button className="primary-button" type="submit" disabled={busyId !== null}>Save name</button>
          </div>
        </form>
      </section>
    </div>}
  </div>
}
