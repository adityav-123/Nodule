import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { canvasDocument } from './CanvasDocument'
import MediaCard from './MediaCard'
import StructuredCard from './StructuredCard'
import { sanitizeHtml } from './richText'
import type { CanvasItem, CanvasStatus } from './types'

const RichTextEditor = lazy(() => import('./RichTextEditor'))
type View = { x: number; y: number; zoom: number }
type Drag =
  | { kind: 'pan'; startX: number; startY: number; view: View }
  | { kind: 'move'; startX: number; startY: number; items: CanvasItem[] }
  | { kind: 'resize'; startX: number; startY: number; item: CanvasItem }
  | { kind: 'draw'; points: [number, number][]; path: string }
  | { kind: 'erase'; ids: Set<string> }
  | { kind: 'marquee'; startX: number; startY: number; previousIds: string[] }

const minZoom = 0.25
const maxZoom = 2.5
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const displayHeight = (item: CanvasItem) => item.type === 'frame' && item.content.collapsed ? 38 : item.height
const pathFor = (points: [number, number][]) => points.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')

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
  const drawingPathRef = useRef<SVGPathElement>(null)
  const marqueeRef = useRef<HTMLDivElement>(null)
  const initialFitRef = useRef(false)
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
  const [tool, setTool] = useState<'select' | 'pen' | 'eraser' | 'eyedropper'>('select')
  const [penWidth, setPenWidth] = useState(3)
  const [viewReady, setViewReady] = useState(false)
  const [pickedColor, setPickedColor] = useState('')
  const [copyMessage, setCopyMessage] = useState('')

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
    const collapsed = new Set(snapshot.items.filter((item) => item.type === 'frame' && item.content.collapsed && !item.deleted_at).map((item) => item.id))
    return snapshot.items.filter((item) => !item.deleted_at && item.type !== 'arrow' && !collapsed.has(item.content.frameId ?? '') &&
      item.x < right && item.x + item.width > left && item.y < bottom && item.y + displayHeight(item) > top)
      .sort((a, b) => a.z_index - b.z_index)
  }, [snapshot.items, size, view])
  const liveItems = snapshot.items.filter((item) => !item.deleted_at)
  const itemMap = new Map(liveItems.map((item) => [item.id, item]))
  const displayedItems = liveItems.filter((item) => item.type !== 'arrow' && !itemMap.get(item.content.frameId ?? '')?.content.collapsed)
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

  function creationPoint(type: 'text' | 'note' | 'frame' | 'table' | 'todo' | 'checklist' | 'code' = 'text') {
    const rect = viewportRef.current!.getBoundingClientRect()
    const point = lastCursor.current ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    const world = worldPoint(point.x, point.y)
    const dimensions = { text: [320, 220], note: [240, 190], frame: [520, 360], table: [420, 240], todo: [300, 240], checklist: [300, 240], code: [420, 260] }[type]
    return { x: Math.round(world.x - dimensions[0] / 2), y: Math.round(world.y - dimensions[1] / 2) }
  }

  function addItem(type: 'text' | 'note' | 'frame' | 'table' | 'todo' | 'checklist' | 'code', point = creationPoint(type), content?: CanvasItem['content']) {
    if (!snapshot.ready) return
    const id = documentModel.create(type, point.x, point.y, content)
    setSelectedIds([id])
    if (type === 'text' && !content) setEditingId(id)
  }

  function fitAll(maximum = maxZoom) {
    if (!displayedItems.length) { setViewport({ x: size.width / 2, y: size.height / 2, zoom: 1 }); return }
    const left = Math.min(...displayedItems.map((item) => item.x))
    const top = Math.min(...displayedItems.map((item) => item.y))
    const right = Math.max(...displayedItems.map((item) => item.x + item.width))
    const bottom = Math.max(...displayedItems.map((item) => item.y + displayHeight(item)))
    const zoom = clamp(Math.min((size.width - 100) / Math.max(1, right - left), (size.height - 100) / Math.max(1, bottom - top)), minZoom, maximum)
    setViewport({ x: size.width / 2 - (left + right) / 2 * zoom, y: size.height / 2 - (top + bottom) / 2 * zoom, zoom })
  }

  useEffect(() => {
    if (!snapshot.ready || size.width <= 1 || size.height <= 1 || initialFitRef.current) return
    initialFitRef.current = true
    fitAll(1)
    setViewReady(true)
  }, [snapshot.ready, size.width, size.height])

  function zoomTo(nextZoom: number) {
    const current = viewRef.current
    const zoom = clamp(nextZoom, minZoom, maxZoom)
    const ratio = zoom / current.zoom
    setViewport({ x: size.width / 2 - (size.width / 2 - current.x) * ratio,
      y: size.height / 2 - (size.height / 2 - current.y) * ratio, zoom })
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
      if (event.key === 'Escape') { setTool('select'); setSelectedIds([]); return }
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

  function beginPan(event: ReactPointerEvent<Element>) {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { kind: 'pan', startX: event.clientX, startY: event.clientY, view: viewRef.current }
  }

  function updateMarquee(startX: number, startY: number, endX: number, endY: number) {
    const rect = viewportRef.current!.getBoundingClientRect()
    const left = clamp(Math.min(startX, endX) - rect.left, 0, rect.width)
    const top = clamp(Math.min(startY, endY) - rect.top, 0, rect.height)
    const right = clamp(Math.max(startX, endX) - rect.left, 0, rect.width)
    const bottom = clamp(Math.max(startY, endY) - rect.top, 0, rect.height)
    const element = marqueeRef.current
    if (element) {
      element.style.display = 'block'
      element.style.left = `${left}px`
      element.style.top = `${top}px`
      element.style.width = `${right - left}px`
      element.style.height = `${bottom - top}px`
    }
  }

  function beginMarquee(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { kind: 'marquee', startX: event.clientX, startY: event.clientY, previousIds: event.shiftKey ? selectedIds : [] }
    updateMarquee(event.clientX, event.clientY, event.clientX, event.clientY)
    if (!event.shiftKey) setSelectedIds([])
    setEditingId(null)
  }

  function beginMove(event: ReactPointerEvent<Element>, item: CanvasItem) {
    event.stopPropagation()
    if (spaceHeld.current || event.button === 1) { beginPan(event); return }
    if (event.button !== 0) return
    if (event.shiftKey) { setSelectedIds((ids) => ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id]); return }
    const ids = selectedIds.includes(item.id) ? selectedIds : [item.id]
    setSelectedIds(ids)
    setEditingId(null)
    const frames = new Set(ids.filter((id) => itemMap.get(id)?.type === 'frame'))
    const items = liveItems.filter((entry) => ids.includes(entry.id) || frames.has(entry.content.frameId ?? ''))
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
    if (drag.kind === 'marquee') { updateMarquee(drag.startX, drag.startY, event.clientX, event.clientY); return }
    if (drag.kind === 'erase') { eraseAt(event.clientX, event.clientY, drag.ids); return }
    if (drag.kind === 'draw') {
      const point = worldPoint(event.clientX, event.clientY)
      const last = drag.points.at(-1)!
      if (drag.points.length < 3000 && Math.hypot(point.x - last[0], point.y - last[1]) >= 1.5) {
        drag.points.push([point.x, point.y])
        drag.path += ` L${point.x.toFixed(1)} ${point.y.toFixed(1)}`
        drawingPathRef.current?.setAttribute('d', drag.path)
      }
      return
    }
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
    if (drag.kind === 'marquee') {
      if (marqueeRef.current) marqueeRef.current.style.display = 'none'
      if (event.type === 'pointercancel' || Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) {
        setSelectedIds(drag.previousIds)
        return
      }
      const start = worldPoint(drag.startX, drag.startY)
      const end = worldPoint(event.clientX, event.clientY)
      const left = Math.min(start.x, end.x)
      const top = Math.min(start.y, end.y)
      const right = Math.max(start.x, end.x)
      const bottom = Math.max(start.y, end.y)
      const hits = displayedItems.filter((item) => item.x < right && item.x + item.width > left && item.y < bottom && item.y + displayHeight(item) > top)
        .map((item) => item.id)
      setSelectedIds([...new Set([...drag.previousIds, ...hits])])
      return
    }
    if (drag.kind === 'erase') { if (drag.ids.size) documentModel.remove([...drag.ids]); return }
    if (drag.kind === 'draw') {
      const point = worldPoint(event.clientX, event.clientY)
      drag.points.push([point.x, point.y])
      drawingPathRef.current?.setAttribute('d', '')
      documentModel.createStroke(drag.points, penWidth)
      return
    }
    if (drag.kind === 'pan') {
      setViewport({ ...drag.view, x: drag.view.x + event.clientX - drag.startX, y: drag.view.y + event.clientY - drag.startY })
    } else if (drag.kind === 'move') {
      const dx = (event.clientX - drag.startX) / viewRef.current.zoom
      const dy = (event.clientY - drag.startY) / viewRef.current.zoom
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) documentModel.changeMany(drag.items.map((item) => {
        const moved = { ...item, x: Math.round(item.x + dx), y: Math.round(item.y + dy) }
        return item.content.frameId && drag.items.some((entry) => entry.id === item.content.frameId) ? moved : documentModel.attachToFrame(moved)
      }))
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

  function eraseAt(clientX: number, clientY: number, ids: Set<string>) {
    const target = window.document.elementFromPoint(clientX, clientY)?.closest<SVGElement>('.canvas-stroke')
    const id = target?.getAttribute('data-canvas-item')
    if (id) { ids.add(id); target!.style.opacity = '.25' }
  }

  async function startEyedropper() {
    setCaptureError('')
    const NativeEyeDropper = (window as typeof window & { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper
    if (!NativeEyeDropper) { setTool('eyedropper'); return }
    try {
      const result = await new NativeEyeDropper().open()
      setPickedColor(result.sRGBHex.toUpperCase())
      setCopyMessage('')
      setTool('select')
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') { setTool('select'); return }
      setCaptureError('Screen color picking failed. Try clicking an image on the canvas instead.')
      setTool('eyedropper')
    }
  }

  async function sampleFromImage(image: HTMLImageElement, clientX: number, clientY: number) {
    const id = image.closest('[data-canvas-item]')?.getAttribute('data-canvas-item')
    const item = id ? itemMap.get(id) : null
    if (!item || item.type !== 'image') return
    try {
      const { sampleImageColor } = await import('./sampleImageColor')
      const hex = await sampleImageColor(item, image, clientX, clientY, documentModel)
      setPickedColor(hex)
      setCopyMessage('')
      setCaptureError('')
      setTool('select')
    } catch (cause) {
      setCaptureError(cause instanceof Error ? cause.message : 'Could not pick a color from this image.')
    }
  }

  async function copyPickedColor() {
    try {
      await navigator.clipboard.writeText(pickedColor)
      setCopyMessage('Copied')
    } catch { setCopyMessage('Select the hex value to copy') }
  }

  const conflict = snapshot.conflicts[0]
  return <div className={`canvas-viewport ${dropActive ? 'drop-active' : ''} ${tool === 'pen' ? 'pen-active' : ''} ${tool === 'eraser' ? 'eraser-active' : ''} ${tool === 'eyedropper' ? 'eyedropper-active' : ''}`} ref={viewportRef} onDragOver={(event) => {
    if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDropActive(true) }
  }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropActive(false) }}
    onDrop={(event) => {
      event.preventDefault()
      setDropActive(false)
      const point = worldPoint(event.clientX, event.clientY)
      void captureFiles([...event.dataTransfer.files], { x: Math.round(point.x), y: Math.round(point.y) })
    }} onPointerDownCapture={(event) => {
      if (tool === 'select' || !snapshot.ready || event.button !== 0 || spaceHeld.current ||
        (event.target instanceof Element && event.target.closest('.canvas-tools, .selection-tools, .zoom-control, .canvas-messages, .canvas-conflict, .eyedropper-result'))) return
      event.preventDefault()
      event.stopPropagation()
      if (tool === 'eyedropper') {
        const image = event.target instanceof Element ? event.target.closest<HTMLImageElement>('.image-preview img') : null
        if (image) void sampleFromImage(image, event.clientX, event.clientY)
        else setCaptureError('Click on an image to pick a color.')
        return
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      if (tool === 'eraser') {
        const ids = new Set<string>()
        eraseAt(event.clientX, event.clientY, ids)
        dragRef.current = { kind: 'erase', ids }
      } else {
        const point = worldPoint(event.clientX, event.clientY)
        dragRef.current = { kind: 'draw', points: [[point.x, point.y]], path: pathFor([[point.x, point.y]]) }
        drawingPathRef.current?.setAttribute('d', pathFor([[point.x, point.y]]))
      }
      setSelectedIds([])
      setEditingId(null)
    }} onPointerDown={(event) => {
    if (tool !== 'select') return
    if (event.target !== event.currentTarget && event.target !== stageRef.current) return
    if (spaceHeld.current || event.button === 1) beginPan(event)
    else if (event.button === 0) beginMarquee(event)
  }} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}
    onDoubleClick={(event) => {
      if (tool !== 'select' || (event.target !== event.currentTarget && event.target !== stageRef.current)) return
      const point = worldPoint(event.clientX, event.clientY)
      addItem('text', { x: Math.round(point.x), y: Math.round(point.y) })
    }}>
    <div className="canvas-grid" aria-hidden="true" />
    <div ref={stageRef} className={`canvas-stage ${viewReady ? 'is-ready' : ''}`} style={{ transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})` }}>
      {liveItems.filter((item) => item.type === 'arrow').map((item) => {
        const from = itemMap.get(item.content.fromId ?? '')
        const to = itemMap.get(item.content.toId ?? '')
        if (!from || !to || itemMap.get(from.content.frameId ?? '')?.content.collapsed || itemMap.get(to.content.frameId ?? '')?.content.collapsed) return null
        const centerDx = to.x + to.width / 2 - from.x - from.width / 2
        const centerDy = to.y + displayHeight(to) / 2 - from.y - displayHeight(from) / 2
        const horizontal = Math.abs(centerDx) >= Math.abs(centerDy)
        const x1 = horizontal ? from.x + (centerDx >= 0 ? from.width : 0) : from.x + from.width / 2
        const y1 = horizontal ? from.y + displayHeight(from) / 2 : from.y + (centerDy >= 0 ? displayHeight(from) : 0)
        const x2 = horizontal ? to.x + (centerDx >= 0 ? 0 : to.width) : to.x + to.width / 2
        const y2 = horizontal ? to.y + displayHeight(to) / 2 : to.y + (centerDy >= 0 ? 0 : displayHeight(to))
        const dx = x2 - x1
        const dy = y2 - y1
        const path = horizontal ? `M ${x1} ${y1} C ${x1 + dx * .5} ${y1}, ${x2 - dx * .5} ${y2}, ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1} ${y1 + dy * .5}, ${x2} ${y2 - dy * .5}, ${x2} ${y2}`
        const left = Math.min(x1, x2) - 24
        const top = Math.min(y1, y2) - 24
        const width = Math.max(48, Math.abs(dx) + 48)
        const height = Math.max(48, Math.abs(dy) + 48)
        const visibleLeft = -view.x / view.zoom - 300 / view.zoom
        const visibleTop = -view.y / view.zoom - 300 / view.zoom
        const visibleRight = (size.width - view.x) / view.zoom + 300 / view.zoom
        const visibleBottom = (size.height - view.y) / view.zoom + 300 / view.zoom
        if (left > visibleRight || left + width < visibleLeft || top > visibleBottom || top + height < visibleTop) return null
        return <svg key={item.id} data-canvas-item={item.id} className={`canvas-connector ${selectedIds.includes(item.id) ? 'is-selected' : ''}`}
          style={{ left, top, width, height, zIndex: item.z_index }} viewBox={`${left} ${top} ${width} ${height}`} aria-label="Connection arrow">
          <defs><marker id={`arrow-${item.id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" /></marker></defs>
          <path d={path} fill="none" stroke="currentColor" strokeWidth="2" markerEnd={`url(#arrow-${item.id})`} />
          <path className="connector-hit" d={path} fill="none" stroke="transparent" strokeWidth="16" onPointerDown={(event) => {
            event.stopPropagation(); setSelectedIds(event.shiftKey ? [...selectedIds, item.id] : [item.id])
          }} />
        </svg>
      })}
      {visibleItems.map((item) => item.type === 'stroke' ? <svg key={item.id} data-canvas-item={item.id} className={`canvas-stroke ${selectedIds.includes(item.id) ? 'is-selected' : ''}`}
        style={{ width: item.width, height: item.height, transform: `translate3d(${item.x}px, ${item.y}px, 0)`, zIndex: item.z_index }} viewBox={`0 0 ${item.width} ${item.height}`}>
        <path d={pathFor(item.content.points ?? [])} fill="none" stroke="currentColor" strokeWidth={item.content.strokeWidth ?? 3} strokeLinecap="round" strokeLinejoin="round" />
        <path className="stroke-hit" d={pathFor(item.content.points ?? [])} fill="none" stroke="transparent" strokeWidth={Math.max(14, (item.content.strokeWidth ?? 3) + 10)} onPointerDown={(event) => beginMove(event, item)} />
      </svg> : item.type === 'frame' ? <div key={item.id} data-canvas-item={item.id} className={`canvas-item canvas-frame ${item.content.collapsed ? 'is-collapsed' : ''} ${selectedIds.includes(item.id) ? 'is-selected' : ''}`}
        style={{ width: item.width, height: displayHeight(item), zIndex: item.z_index, transform: `translate3d(${item.x}px, ${item.y}px, 0)` }}
        onPointerDown={(event) => { if (event.target === event.currentTarget) setSelectedIds([item.id]) }}>
        <div className="frame-header" onPointerDown={(event) => { if (event.target === event.currentTarget) beginMove(event, item) }}>
          <button type="button" aria-label={item.content.collapsed ? 'Expand category' : 'Collapse category'} title={item.content.collapsed ? 'Expand category' : 'Collapse category'}
            onPointerDown={(event) => event.stopPropagation()} onClick={() => { documentModel.change({ ...item, content: { ...item.content, collapsed: !item.content.collapsed } }); setSelectedIds([item.id]) }}>{item.content.collapsed ? '▸' : '▾'}</button>
          <input aria-label="Category name" maxLength={100} value={item.content.title ?? ''} placeholder="Category name"
            onPointerDown={(event) => event.stopPropagation()} onChange={(event) => documentModel.change({ ...item, content: { ...item.content, title: event.target.value } }, `frame:${item.id}`)} />
          <span className="frame-count">{liveItems.filter((entry) => entry.content.frameId === item.id).length} items</span>
          <span className="frame-grip" onPointerDown={(event) => beginMove(event, item)} title="Drag category">⋮⋮</span>
        </div>
        {!item.content.collapsed && <div className="frame-placeholder">Paste or drop things here</div>}
        {!item.content.collapsed && <button type="button" className="resize-handle" aria-label="Resize category" onPointerDown={(event) => beginResize(event, item)} />}
      </div> : <div key={item.id} data-canvas-item={item.id} className={`canvas-item ${item.type === 'note' ? 'thought-note' : ['table', 'todo', 'checklist', 'code'].includes(item.type) ? 'structured-item' : 'text-item'} ${selectedIds.includes(item.id) ? 'is-selected' : ''}`}
        style={{ width: item.width, height: item.height, zIndex: item.z_index, transform: `translate3d(${item.x}px, ${item.y}px, 0)` }}
        onPointerDown={(event) => { if (event.target === event.currentTarget) { event.stopPropagation(); setSelectedIds(event.shiftKey ? selectedIds.includes(item.id) ? selectedIds.filter((id) => id !== item.id) : [...selectedIds, item.id] : [item.id]) } }}>
        <div className="item-handle" onPointerDown={(event) => beginMove(event, item)} aria-label={`Move ${item.type} item`}>
          <span>{item.type === 'note' ? 'THOUGHT' : item.type.toUpperCase()}</span><span className="item-grip" aria-hidden="true">⋮⋮</span>
        </div>
        {item.type === 'image' || item.type === 'file' ? <div className="media-item-body" onPointerDown={(event) => { event.stopPropagation(); if (spaceHeld.current) beginPan(event); else setSelectedIds(event.shiftKey ? selectedIds.includes(item.id) ? selectedIds.filter((id) => id !== item.id) : [...selectedIds, item.id] : [item.id]) }}>
          <MediaCard item={item} documentModel={documentModel} upload={snapshot.uploads.find((upload) => upload.id === item.id)} onFocus={() => setSelectedIds([item.id])} />
        </div> : item.type === 'table' || item.type === 'todo' || item.type === 'checklist' || item.type === 'code' ?
          <StructuredCard item={item} documentModel={documentModel} onFocus={() => setSelectedIds([item.id])} />
          : item.type === 'note' ? <textarea className="note-body" aria-label="Thought note" placeholder="What were you thinking?" value={item.content.text ?? ''} onPointerDown={(event) => { if (spaceHeld.current) { event.stopPropagation(); beginPan(event) } }}
          onFocus={() => setSelectedIds([item.id])} onChange={(event) => documentModel.change({ ...item, content: { ...item.content, text: event.target.value } }, `note:${item.id}`)} />
          : editingId === item.id ? <Suspense fallback={<div className="item-body">Opening editor…</div>}><RichTextEditor html={item.content.html ?? ''}
            onChange={(html) => documentModel.change({ ...item, content: { ...item.content, html } }, `text:${item.id}`)} onFinish={() => setEditingId(null)} /></Suspense>
            : <div className="item-body rich-content" onPointerDown={(event) => { event.stopPropagation(); if (spaceHeld.current) { beginPan(event); return } setSelectedIds(event.shiftKey ? selectedIds.includes(item.id) ? selectedIds.filter((id) => id !== item.id) : [...selectedIds, item.id] : [item.id]) }} onDoubleClick={(event) => { event.stopPropagation(); setEditingId(item.id); setSelectedIds([item.id]) }}
              dangerouslySetInnerHTML={{ __html: sanitizeHtml(item.content.html ?? '') }} />}
        <button type="button" className="resize-handle" aria-label="Resize item" onPointerDown={(event) => beginResize(event, item)} />
      </div>)}
      <svg className="canvas-drawing" aria-hidden="true"><path ref={drawingPathRef} fill="none" stroke="currentColor" strokeWidth={penWidth} strokeLinecap="round" strokeLinejoin="round" /></svg>
    </div>

    <div ref={marqueeRef} className="selection-marquee" aria-hidden="true" />

    <div className="canvas-tools" onPointerDown={(event) => event.stopPropagation()}>
      <button type="button" onClick={() => addItem('text')} disabled={!snapshot.ready}>+ Text</button>
      <button type="button" onClick={() => addItem('note')} disabled={!snapshot.ready}>+ Thought</button>
      <button type="button" onClick={() => addItem('frame')} disabled={!snapshot.ready}>+ Category</button>
      <button type="button" onClick={() => fileInputRef.current?.click()} disabled={!snapshot.ready}>+ Image / File</button>
      <details className="canvas-add-menu"><summary>+ More</summary><div>
        <button type="button" onClick={(event) => { addItem('table'); event.currentTarget.closest('details')?.removeAttribute('open') }} disabled={!snapshot.ready}>Table</button>
        <button type="button" onClick={(event) => { addItem('todo'); event.currentTarget.closest('details')?.removeAttribute('open') }} disabled={!snapshot.ready}>To-do list</button>
        <button type="button" onClick={(event) => { addItem('checklist'); event.currentTarget.closest('details')?.removeAttribute('open') }} disabled={!snapshot.ready}>Checklist</button>
        <button type="button" onClick={(event) => { addItem('code'); event.currentTarget.closest('details')?.removeAttribute('open') }} disabled={!snapshot.ready}>Code snippet</button>
      </div></details>
      <span className="tool-separator" />
      <button type="button" className={tool === 'select' ? 'is-active' : ''} aria-pressed={tool === 'select'} title="Drag empty space to select multiple items" onClick={() => setTool('select')}>Select</button>
      <button type="button" className={tool === 'pen' ? 'is-active' : ''} aria-pressed={tool === 'pen'} onClick={() => setTool('pen')}>Pen</button>
      <button type="button" className={tool === 'eraser' ? 'is-active' : ''} aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')}>Eraser</button>
      <button type="button" className={tool === 'eyedropper' ? 'is-active' : ''} aria-pressed={tool === 'eyedropper'} onClick={() => void startEyedropper()}>Eyedropper</button>
      {tool === 'pen' && <select aria-label="Pen width" value={penWidth} onChange={(event) => setPenWidth(Number(event.target.value))}><option value={2}>Fine</option><option value={3}>Medium</option><option value={6}>Bold</option></select>}
      <input ref={fileInputRef} className="visually-hidden" type="file" multiple onChange={(event) => { void captureFiles([...(event.target.files ?? [])]); event.target.value = '' }} />
      <span className="tool-separator" />
      <button type="button" onClick={() => { setEditingId(null); documentModel.undo() }} disabled={!snapshot.canUndo} title="Undo (Ctrl/⌘ Z)">↶</button>
      <button type="button" onClick={() => { setEditingId(null); documentModel.redo() }} disabled={!snapshot.canRedo} title="Redo (Ctrl/⌘ Shift Z)">↷</button>
      <span className="tool-separator" />
      <button type="button" onClick={() => fitAll()} title="Fit all items">Fit all</button>
    </div>

    {(tool === 'eyedropper' || pickedColor) && <div className="eyedropper-result" onPointerDown={(event) => event.stopPropagation()}>
      {tool === 'eyedropper' && <span>Click an image to sample a color · Esc to cancel</span>}
      {pickedColor && <><span className="picked-swatch" style={{ backgroundColor: pickedColor }} aria-hidden="true" />
        <input aria-label="Picked color hex value" readOnly value={pickedColor} onFocus={(event) => event.target.select()} />
        <button type="button" onClick={() => void copyPickedColor()}>Copy hex</button>
        <button type="button" aria-label="Dismiss picked color" onClick={() => setPickedColor('')}>×</button>
        <span role="status">{copyMessage}</span></>}
    </div>}

    <div className="zoom-control" onPointerDown={(event) => event.stopPropagation()}>
      <button type="button" aria-label="Zoom in" onClick={() => zoomTo(view.zoom + .1)}>+</button>
      <input type="range" aria-label="Canvas zoom" min={25} max={250} step={1} value={Math.round(view.zoom * 100)} onChange={(event) => zoomTo(Number(event.target.value) / 100)} />
      <button type="button" aria-label="Zoom out" onClick={() => zoomTo(view.zoom - .1)}>-</button>
      <span>{Math.round(view.zoom * 100)}%</span>
    </div>

    {selectedItems.length > 0 && <div className="selection-tools" onPointerDown={(event) => event.stopPropagation()}>
      <span>{selectedItems.length} selected</span>
      <button type="button" onClick={() => layer('front')}>To front</button>
      <button type="button" onClick={() => layer('back')}>To back</button>
      {selectedItems.length === 2 && selectedItems.every((item) => item.type !== 'arrow' && item.type !== 'stroke') &&
        <button type="button" onClick={() => { const id = documentModel.createArrow(selectedItems[0].id, selectedItems[1].id); if (id) setSelectedIds([id]) }}>Connect →</button>}
      <button type="button" onClick={() => setSelectedIds(documentModel.duplicate(selectedIds))} disabled={selectedMediaPending} title={selectedMediaPending ? 'Wait for upload to finish' : undefined}>Duplicate</button>
      <button type="button" onClick={() => { documentModel.remove(selectedIds); setSelectedIds([]) }}>Delete</button>
    </div>}

    {snapshot.ready && liveItems.length === 0 && <div className="canvas-empty-state"><p className="eyebrow">A blank canvas</p><h2>Paste anything to start.</h2><p>Drop a file, double-click for text, or use More for tables, lists, and code.</p></div>}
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
