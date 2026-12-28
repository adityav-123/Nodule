import { useState, type ClipboardEvent } from 'react'
import type { CanvasDocument } from './CanvasDocument'
import type { CanvasItem } from './types'

const maxRows = 50
const maxColumns = 12

export default function StructuredCard({ item, documentModel, onFocus }: {
  item: CanvasItem
  documentModel: CanvasDocument
  onFocus: () => void
}) {
  const [copyMessage, setCopyMessage] = useState('')
  const update = (changes: Partial<CanvasItem['content']>, key: string | null = null) => {
    documentModel.change({ ...item, content: { ...item.content, ...changes } }, key)
  }
  const title = <input className="structured-title" aria-label={`${item.type} title`} maxLength={100}
    value={item.content.title ?? ''} onFocus={onFocus}
    onChange={(event) => update({ title: event.target.value }, `title:${item.id}`)} />

  if (item.type === 'table') {
    const source = item.content.cells?.length ? item.content.cells : [['']]
    const columns = Math.max(1, ...source.map((row) => row.length))
    const cells = source.map((row) => Array.from({ length: columns }, (_, index) => row[index] ?? ''))
    const changeCell = (rowIndex: number, columnIndex: number, value: string) => {
      const next = cells.map((row) => [...row])
      next[rowIndex][columnIndex] = value
      update({ cells: next }, `cell:${item.id}:${rowIndex}:${columnIndex}`)
    }
    const pasteCells = (event: ClipboardEvent<HTMLInputElement>, rowIndex: number, columnIndex: number) => {
      const plain = event.clipboardData.getData('text/plain')
      if (!plain.includes('\t') && !plain.includes('\n')) return
      event.preventDefault()
      const pasted = plain.replace(/\r/g, '').replace(/\n$/, '').split('\n').slice(0, maxRows - rowIndex)
        .map((row) => row.split('\t').slice(0, maxColumns - columnIndex))
      const next = cells.map((row) => [...row])
      const neededColumns = Math.min(maxColumns, Math.max(columns, columnIndex + Math.max(...pasted.map((row) => row.length))))
      for (const row of next) while (row.length < neededColumns) row.push('')
      while (next.length < Math.min(maxRows, rowIndex + pasted.length)) next.push(Array(neededColumns).fill(''))
      pasted.forEach((row, offsetY) => row.forEach((value, offsetX) => {
        if (rowIndex + offsetY < maxRows && columnIndex + offsetX < maxColumns) next[rowIndex + offsetY][columnIndex + offsetX] = value.slice(0, 200)
      }))
      update({ cells: next })
    }
    return <div className="structured-card">
      <div className="structured-heading">{title}<span>{cells.length} × {columns}</span></div>
      <div className="table-scroll"><table className="canvas-table"><tbody>{cells.map((row, rowIndex) => <tr key={rowIndex}>{row.map((value, columnIndex) =>
        <td key={columnIndex}><input aria-label={`Row ${rowIndex + 1}, column ${columnIndex + 1}`} value={value} maxLength={200}
          onFocus={onFocus} onChange={(event) => changeCell(rowIndex, columnIndex, event.target.value)}
          onPaste={(event) => pasteCells(event, rowIndex, columnIndex)} /></td>)}</tr>)}</tbody></table></div>
      <div className="structured-actions">
        <button type="button" onClick={() => update({ cells: [...cells, Array(columns).fill('')] })} disabled={cells.length >= maxRows}>+ Row</button>
        <button type="button" onClick={() => update({ cells: cells.map((row) => [...row, '']) })} disabled={columns >= maxColumns}>+ Column</button>
        <button type="button" onClick={() => update({ cells: cells.slice(0, -1) })} disabled={cells.length <= 1} aria-label="Remove last row">− Row</button>
        <button type="button" onClick={() => update({ cells: cells.map((row) => row.slice(0, -1)) })} disabled={columns <= 1} aria-label="Remove last column">− Column</button>
      </div>
    </div>
  }

  if (item.type === 'todo' || item.type === 'checklist') {
    const tasks = item.content.tasks ?? []
    const addTask = () => {
      if (tasks.length < maxRows) update({ tasks: [...tasks, { id: crypto.randomUUID(), text: '', done: false }] })
    }
    return <div className="structured-card">
      <div className="structured-heading">{title}<span>{tasks.filter((task) => task.done).length}/{tasks.length} done</span></div>
      <div className="task-list">{tasks.map((task) => <div className={`task-row ${task.done ? 'is-done' : ''}`} key={task.id}>
        <input type="checkbox" checked={task.done} aria-label={`Complete ${task.text || 'task'}`} onFocus={onFocus}
          onChange={(event) => update({ tasks: tasks.map((entry) => entry.id === task.id ? { ...entry, done: event.target.checked } : entry) })} />
        <input type="text" value={task.text} placeholder={item.type === 'todo' ? 'Add a task' : 'Add a checklist item'} maxLength={250}
          aria-label="Task text" onFocus={onFocus} onChange={(event) => update({ tasks: tasks.map((entry) => entry.id === task.id ? { ...entry, text: event.target.value } : entry) }, `task:${item.id}:${task.id}`)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addTask() } }} />
        <button type="button" aria-label="Remove task" onClick={() => update({ tasks: tasks.filter((entry) => entry.id !== task.id) })}>×</button>
      </div>)}</div>
      <div className="structured-actions"><button type="button" onClick={addTask} disabled={tasks.length >= maxRows}>+ Item</button></div>
    </div>
  }

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(item.content.code ?? '')
      setCopyMessage('Copied')
    } catch { setCopyMessage('Select the code to copy') }
  }
  return <div className="structured-card code-card">
    <div className="structured-heading">{title}<input className="code-language" aria-label="Code language" placeholder="Language" maxLength={30}
      value={item.content.language ?? ''} onFocus={onFocus}
      onChange={(event) => update({ language: event.target.value }, `language:${item.id}`)} /></div>
    <textarea aria-label="Code snippet" className="code-editor" spellCheck={false} autoCapitalize="off" autoCorrect="off" maxLength={100000} placeholder="Paste or write code…"
      value={item.content.code ?? ''} onFocus={onFocus} onChange={(event) => update({ code: event.target.value }, `code:${item.id}`)}
      onKeyDown={(event) => {
        if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
        event.preventDefault()
        const input = event.currentTarget
        const start = input.selectionStart
        const code = item.content.code ?? ''
        update({ code: `${code.slice(0, start)}  ${code.slice(input.selectionEnd)}` }, `code:${item.id}`)
        requestAnimationFrame(() => input.setSelectionRange(start + 2, start + 2))
      }} />
    <div className="structured-actions"><span role="status">{copyMessage}</span><button type="button" onClick={() => void copyCode()}>Copy code</button></div>
  </div>
}
