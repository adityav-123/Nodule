import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { canvasDocument } from './CanvasDocument'
import MediaCard from './MediaCard'
import { sanitizeHtml } from './richText'
import type { CanvasItem, CanvasStatus } from './types'

const RichTextEditor = lazy(() => import('./RichTextEditor'))
type View = { x: number; y: number; zoom: number }
type Drag =
  | { kind: 'pan'; startX: number; startY: number; view: View }
  | { kind: 'move'; startX: number; startY: number; items: CanvasItem[] }
  | { kind: 'resize'; startX: number; startY: number; item: CanvasItem }

const minZoom = 0.25
const maxZoom = 2.5
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function escapeText(text: string) {
  const div = document.createElement('div')
  div.textContent = text
  return `<p>${div.innerHTML.replace(/\r?\n/g, '<br>')}</p>`
}

function isEditingTarget(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest('input, textarea, [contenteditable="true"]'))
}

export default function Canvas({ userId, projectId, onStatusChange, onSaved }: {
  userId: string
  projectId: string
  onStatusChange: (status: CanvasStatus) => void
  onSaved: () => void
}) {
  const documentModel = useMemo(() => canvasDocument(userId, projectId), [userId, projectId])
  const snapshot = useSyncExternalStore(documentModel.subscribe, documentModel.getSnapshot)
  const viewportRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const viewRef = useRef<View>({ x: 0, y: 0, zoom: 1 })
  const dragRef = useRef<Drag | null>(null)
  const spaceHeld = useRef(false)
  const lastCursor = useRef<{ x: number; y: number } | null>(null)
  const previousStatus = useRef<CanvasStatus>('loading')
  const [view, setView] = useState<View>(viewRef.current)
  const [size, setSize] = useState({ width: 1, height: 1 })
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [dropActive, setDropActive] = useState(false)
  const [captureError, setCaptureError] = useState('')
  const [capturing, setCapturing] = useState(false)

  const setViewport = useCallback((next: View) => {
    viewRef.current = next
    setView(next)
  }, [])

  useEffect(() => {
    documentModel.start()
    return () => documentModel.stop()
  }, [documentModel])

  useEffect(() => {
    if (previousStatus.current !== snapshot.status && snapshot.status === 'saved' && previousStatus.current === 'saving') onSaved()
    previousStatus.current = snapshot.status
    onStatusChange(snapshot.status)
  }, [snapshot.status, onSaved, onStatusChange])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const observer = new ResizeObserver(() => setSize({ width: viewport.clientWidth, height: viewport.clientHeight }))
    observer.observe(viewport)
    setSize({ width: viewport.clientWidth, height: viewport.clientHeight })
    return () => observer.disconnect()
  }, [])

  const visibleItems = useMemo(() => {
    const left = (-view.x) / view.zoom - 300 / view.zoom
    const top = (-view.y) / view.zoom - 300 / view.zoom
    const right = (size.width - view.x) / view.zoom + 300 / view.zoom
    const bottom = (size.height - view.y) / view.zoom + 300 / view.zoom
    return snapshot.items.filter((item) => !item.deleted_at && item.x < right && item.x + item.width > left && item.y < bottom && item.y + item.height > top)
      .sort((a, b) => a.z_index - b.z_index)
  }, [snapshot.items, size, view])
  const liveItems = snapshot.items.filter((item) => !item.deleted_at)
  const selectedItems = liveItems.filter((item) => selectedIds.includes(item.id))
  const selectedMediaPending = selectedItems.some((item) => (item.type === 'image' || item.type === 'file') && !item.storage_path)
  const failedUploads = snapshot.uploads.filter((upload) => upload.state === 'failed')

  async function captureFiles(files: File[], point = creationPoint()) {
    if (!files.length) return
    setCaptureError('')
    setCapturing(true)
    try {
      const ids = await documentModel.addFiles(files, point.x, point.y)
      if (ids.length) setSelectedIds(ids)
      else setCaptureError('The canvas is still loading. Try adding the file again.')
    } catch (cause) {
      setCaptureError(cause instanceof Error ? cause.message : 'Could not add these files.')
    } finally {
      setCapturing(false)
    }
  }

  function worldPoint(clientX: number, clientY: number) {
    const rect = viewportRef.current!.getBoundingClientRect()
    const current = viewRef.current
    return { x: (clientX - rect.left - current.x) / current.zoom, y: (clientY - rect.top - current.y) / current.zoom }
  }

  function creationPoint(type: 'text' | 'note' = 'text') {
    const rect = viewportRef.current!.getBoundingClientRect()
    const point = lastCursor.current ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    const world = worldPoint(point.x, point.y)
    return { x: Math.round(world.x - (type === 'text' ? 160 : 120)), y: Math.round(world.y - (type === 'text' ? 110 : 95)) }
  }

  function addItem(type: 'text' | 'note', point = creationPoint(type), content?: CanvasItem['content']) {
    if (!snapshot.ready) return
    const id = documentModel.create(type, point.x, point.y, content)
    setSelectedIds([id])
    if (type === 'text' && !content) setEditingId(id)
  }

  function fitAll() {
    if (!liveItems.length) { setViewport({ x: 0, y: 0, zoom: 1 }); return }
    const left = Math.min(...liveItems.map((item) => item.x))
    const top = Math.min(...liveItems.map((item) => item.y))
    const right = Math.max(...liveItems.map((item) => item.x + item.width))
    const bottom = Math.max(...liveItems.map((item) => item.y + item.height))
    const zoom = clamp(Math.min((size.width - 100) / Math.max(1, right - left), (size.height - 100) / Math.max(1, bottom - top)), minZoom, maxZoom)
    setViewport({ x: size.width / 2 - (left + right) / 2 * zoom, y: size.height / 2 - (top + bottom) / 2 * zoom, zoom })
  }

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const current = viewRef.current
      if (event.ctrlKey || event.metaKey) {
        const rect = viewport.getBoundingClientRect()
        const px = event.clientX - rect.left
        const py = event.clientY - rect.top
        const zoom = clamp(current.zoom * Math.exp(-event.deltaY * 0.008), minZoom, maxZoom)
        const ratio = zoom / current.zoom
        setViewport({ x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio, zoom })
      } else {
        setViewport({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY })
      }
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', onWheel)
  }, [setViewport])

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code === 'Space' && !isEditingTarget(event.target)) { spaceHeld.current = true; event.preventDefault() }
      if (isEditingTarget(event.target)) return
      const modifier = event.metaKey || event.ctrlKey
      if (modifier && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? documentModel.redo() : documentModel.undo() }
      else if (modifier && event.key.toLowerCase() === 'y') { event.preventDefault(); documentModel.redo() }
      else if (modifier && event.key.toLowerCase() === 'd' && selectedIds.length) {
        event.preventDefault()
        if (!selectedIds.some((id) => { const item = snapshot.items.find((entry) => entry.id === id); return item && (item.type === 'image' || item.type === 'file') && !item.storage_path })) setSelectedIds(documentModel.duplicate(selectedIds))
      }
      else if ((event.key === 'Delete' || event.key === 'Backspace') && selectedIds.length) { event.preventDefault(); documentModel.remove(selectedIds); setSelectedIds([]); setEditingId(null) }
    }
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') spaceHeld.current = false }
    const blur = () => { spaceHeld.current = false }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur) }
  }, [documentModel, selectedIds, snapshot.items])

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (isEditingTarget(event.target) || !snapshot.ready) return
      const pastedFiles = [...(event.clipboardData?.files ?? [])]
      if (!pastedFiles.length) for (const entry of [...(event.clipboardData?.items ?? [])]) {
        if (entry.kind === 'file') { const file = entry.getAsFile(); if (file) pastedFiles.push(file) }
      }
      if (pastedFiles.length) {
        event.preventDefault()
        void captureFiles(pastedFiles)
        return
      }
      const text = event.clipboardData?.getData('text/plain')
      if (!text) return
      event.preventDefault()
      addItem('text', creationPoint('text'), { html: escapeText(text) })
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  }, [snapshot.ready, documentModel, view])

  function beginPan(event: ReactPointerEvent<HTMLElement>) {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { kind: 'pan', startX: event.clientX, startY: event.clientY, view: viewRef.current }
  }

  function beginMove(event: ReactPointerEvent<HTMLElement>, item: CanvasItem) {
    event.stopPropagation()
    if (spaceHeld.current || event.button === 1) { beginPan(event); return }
    if (event.button !== 0) return
    if (event.shiftKey) { setSelectedIds((ids) => ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id]); return }
    const ids = selectedIds.includes(item.id) ? selectedIds : [item.id]
    setSelectedIds(ids)
    setEditingId(null)
    const items = liveItems.filter((entry) => ids.includes(entry.id))
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { kind: 'move', startX: event.clientX, startY: event.clientY, items }
  }

  function beginResize(event: ReactPointerEvent<HTMLElement>, item: CanvasItem) {
    event.stopPropagation()
    if (event.button !== 0) return
    event.preventDefault()
    setSelectedIds([item.id])
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { kind: 'resize', startX: event.clientX, startY: event.clientY, item }
  }

  function itemElement(id: string) { return viewportRef.current?.querySelector<HTMLElement>(`[data-canvas-item="${id}"]`) }

  function pointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    lastCursor.current = { x: event.clientX, y: event.clientY }
    const drag = dragRef.current
    if (!drag) return
    if (drag.kind === 'pan') {
      const next = { ...drag.view, x: drag.view.x + event.clientX - drag.startX, y: drag.view.y + event.clientY - drag.startY }
      if (stageRef.current) stageRef.current.style.transform = `translate3d(${next.x}px, ${next.y}px, 0) scale(${next.zoom})`
    } else if (drag.kind === 'move') {
      const dx = (event.clientX - drag.startX) / viewRef.current.zoom
      const dy = (event.clientY - drag.startY) / viewRef.current.zoom
      for (const item of drag.items) {
        const element = itemElement(item.id)
        if (element) element.style.transform = `translate3d(${item.x + dx}px, ${item.y + dy}px, 0)`
      }
    } else {
      const width = Math.max(140, drag.item.width + (event.clientX - drag.startX) / viewRef.current.zoom)
      const height = Math.max(90, drag.item.height + (event.clientY - drag.startY) / viewRef.current.zoom)
      const element = itemElement(drag.item.id)
      if (element) { element.style.width = `${width}px`; element.style.height = `${height}px` }
    }
  }

  function pointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (drag.kind === 'pan') {
      setViewport({ ...drag.view, x: drag.view.x + event.clientX - drag.startX, y: drag.view.y + event.clientY - drag.startY })
    } else if (drag.kind === 'move') {
      const dx = (event.clientX - drag.startX) / viewRef.current.zoom
      const dy = (event.clientY - drag.startY) / viewRef.current.zoom
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) documentModel.changeMany(drag.items.map((item) => ({ ...item, x: Math.round(item.x + dx), y: Math.round(item.y + dy) })))
      else for (const item of drag.items) { const element = itemElement(item.id); if (element) element.style.transform = `translate3d(${item.x}px, ${item.y}px, 0)` }
    } else {
      const width = Math.round(Math.max(140, drag.item.width + (event.clientX - drag.startX) / viewRef.current.zoom))
      const height = Math.round(Math.max(90, drag.item.height + (event.clientY - drag.startY) / viewRef.current.zoom))
      if (width !== drag.item.width || height !== drag.item.height) documentModel.change({ ...drag.item, width, height })
      else { const element = itemElement(drag.item.id); if (element) { element.style.width = `${width}px`; element.style.height = `${height}px` } }
    }
  }

  function layer(direction: 'front' | 'back') {
    if (!selectedItems.length) return
    const z = liveItems.map((item) => item.z_index)
    const edge = direction === 'front' ? Math.max(0, ...z) + 1 : Math.min(0, ...z) - selectedItems.length
    documentModel.changeMany([...selectedItems].sort((a, b) => a.z_index - b.z_index)
      .map((item, index) => ({ ...item, z_index: edge + index })))
  }

  const conflict = snapshot.conflicts[0]
  return <div className={`canvas-viewport ${dropActive ? 'drop-active' : ''}`} ref={viewportRef} onDragOver={(event) => {
    if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDropActive(true) }
  }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropActive(false) }}
    onDrop={(event) => {
      event.preventDefault()
      setDropActive(false)
      const point = worldPoint(event.clientX, event.clientY)
      void captureFiles([...event.dataTransfer.files], { x: Math.round(point.x), y: Math.round(point.y) })
    }} onPointerDown={(event) => {
    if (event.target !== event.currentTarget && event.target !== stageRef.current) return
    if (spaceHeld.current || event.button === 1) beginPan(event)
    else if (event.button === 0) { setSelectedIds([]); setEditingId(null) }
  }} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}
    onDoubleClick={(event) => {
      if (event.target !== event.currentTarget && event.target !== stageRef.current) return
      const point = worldPoint(event.clientX, event.clientY)
      addItem('text', { x: Math.round(point.x), y: Math.round(point.y) })
    }}>
    <div className="canvas-grid" aria-hidden="true" />
    <div ref={stageRef} className="canvas-stage" style={{ transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})` }}>
      {visibleItems.map((item) => <div key={item.id} data-canvas-item={item.id} className={`canvas-item ${item.type === 'note' ? 'thought-note' : 'text-item'} ${selectedIds.includes(item.id) ? 'is-selected' : ''}`}
        style={{ width: item.width, height: item.height, zIndex: item.z_index, transform: `translate3d(${item.x}px, ${item.y}px, 0)` }}
        onPointerDown={(event) => { if (event.target === event.currentTarget) { event.stopPropagation(); setSelectedIds(event.shiftKey ? selectedIds.includes(item.id) ? selectedIds.filter((id) => id !== item.id) : [...selectedIds, item.id] : [item.id]) } }}>
        <div className="item-handle" onPointerDown={(event) => beginMove(event, item)} aria-label={`Move ${item.type} item`}>
          <span>{item.type === 'note' ? 'THOUGHT' : item.type.toUpperCase()}</span><span className="item-grip" aria-hidden="true">⋮⋮</span>
        </div>
        {item.type === 'image' || item.type === 'file' ? <div className="media-item-body" onPointerDown={(event) => { event.stopPropagation(); if (spaceHeld.current) beginPan(event); else setSelectedIds(event.shiftKey ? selectedIds.includes(item.id) ? selectedIds.filter((id) => id !== item.id) : [...selectedIds, item.id] : [item.id]) }}>
          <MediaCard item={item} documentModel={documentModel} upload={snapshot.uploads.find((upload) => upload.id === item.id)} onFocus={() => setSelectedIds([item.id])} />
        </div> : item.type === 'note' ? <textarea className="note-body" aria-label="Thought note" placeholder="What were you thinking?" value={item.content.text ?? ''} onPointerDown={(event) => { if (spaceHeld.current) { event.stopPropagation(); beginPan(event) } }}
          onFocus={() => setSelectedIds([item.id])} onChange={(event) => documentModel.change({ ...item, content: { ...item.content, text: event.target.value } }, `note:${item.id}`)} />
          : editingId === item.id ? <Suspense fallback={<div className="item-body">Opening editor…</div>}><RichTextEditor html={item.content.html ?? ''}
            onChange={(html) => documentModel.change({ ...item, content: { ...item.content, html } }, `text:${item.id}`)} onFinish={() => setEditingId(null)} /></Suspense>
            : <div className="item-body rich-content" onPointerDown={(event) => { event.stopPropagation(); if (spaceHeld.current) { beginPan(event); return } setSelectedIds(event.shiftKey ? selectedIds.includes(item.id) ? selectedIds.filter((id) => id !== item.id) : [...selectedIds, item.id] : [item.id]) }} onDoubleClick={(event) => { event.stopPropagation(); setEditingId(item.id); setSelectedIds([item.id]) }}
              dangerouslySetInnerHTML={{ __html: sanitizeHtml(item.content.html ?? '') }} />}
        <button type="button" className="resize-handle" aria-label="Resize item" onPointerDown={(event) => beginResize(event, item)} />
      </div>)}
    </div>

    <div className="canvas-tools" onPointerDown={(event) => event.stopPropagation()}>
      <button type="button" onClick={() => addItem('text')} disabled={!snapshot.ready}>+ Text</button>
      <button type="button" onClick={() => addItem('note')} disabled={!snapshot.ready}>+ Thought</button>
      <button type="button" onClick={() => fileInputRef.current?.click()} disabled={!snapshot.ready}>+ Image / File</button>
      <input ref={fileInputRef} className="visually-hidden" type="file" multiple onChange={(event) => { void captureFiles([...(event.target.files ?? [])]); event.target.value = '' }} />
      <span className="tool-separator" />
      <button type="button" onClick={() => { setEditingId(null); documentModel.undo() }} disabled={!snapshot.canUndo} title="Undo (Ctrl/⌘ Z)">↶</button>
      <button type="button" onClick={() => { setEditingId(null); documentModel.redo() }} disabled={!snapshot.canRedo} title="Redo (Ctrl/⌘ Shift Z)">↷</button>
      <span className="tool-separator" />
      <button type="button" onClick={fitAll} title="Fit all items">Fit all</button>
      <span className="zoom-label">{Math.round(view.zoom * 100)}%</span>
    </div>

    {selectedItems.length > 0 && <div className="selection-tools" onPointerDown={(event) => event.stopPropagation()}>
      <span>{selectedItems.length} selected</span>
      <button type="button" onClick={() => layer('front')}>To front</button>
      <button type="button" onClick={() => layer('back')}>To back</button>
      <button type="button" onClick={() => setSelectedIds(documentModel.duplicate(selectedIds))} disabled={selectedMediaPending} title={selectedMediaPending ? 'Wait for upload to finish' : undefined}>Duplicate</button>
      <button type="button" onClick={() => { documentModel.remove(selectedIds); setSelectedIds([]) }}>Delete</button>
    </div>}

    {snapshot.ready && liveItems.length === 0 && <div className="canvas-empty-state"><p className="eyebrow">A blank canvas</p><h2>Paste anything to start.</h2><p>Drop an image or file, double-click for text, or add a thought note above.</p></div>}
    {(capturing || snapshot.error || snapshot.backupError || captureError || failedUploads.length > 0) && <div className="canvas-messages">
      {capturing && <div className="canvas-notice" role="status">Adding files to local backup…</div>}
      {snapshot.error && <div className="canvas-notice" role="alert">Cloud sync needs attention: {snapshot.error}<button type="button" onClick={() => documentModel.retry()}>Retry</button></div>}
      {snapshot.backupError && <div className="canvas-notice" role="alert">Local backup needs attention: {snapshot.backupError}<button type="button" onClick={() => documentModel.retry()}>Retry</button></div>}
      {captureError && <div className="canvas-notice" role="alert">{captureError}<button type="button" onClick={() => setCaptureError('')}>Dismiss</button></div>}
      {failedUploads.length > 0 && <div className="canvas-notice" role="alert">{failedUploads.length} file upload{failedUploads.length === 1 ? '' : 's'} need attention.<button type="button" onClick={() => documentModel.retryAllUploads()}>Retry uploads</button></div>}
    </div>}
    {conflict && <div className="canvas-conflict" role="alert"><strong>Another tab changed this item.</strong><span>Your local version is still safe. {snapshot.conflicts.length > 1 ? `${snapshot.conflicts.length} items need review.` : ''}</span>
      <button type="button" onClick={() => void documentModel.keepMine(conflict.id)}>Keep mine</button><button type="button" onClick={() => void documentModel.useRemote(conflict.id)}>Use latest</button></div>}
  </div>
}
