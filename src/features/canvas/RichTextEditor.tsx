import { useEffect, useRef } from 'react'
import { sanitizeHtml } from './richText'

export default function RichTextEditor({ html, onChange, onFinish }: { html: string; onChange: (html: string) => void; onFinish: () => void }) {
  const editor = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!editor.current) return
    editor.current.innerHTML = sanitizeHtml(html)
    editor.current.focus()
  }, []) // The editable DOM owns the caret after the first render.

  function notifyChange() {
    if (editor.current) onChange(sanitizeHtml(editor.current.innerHTML))
  }

  function command(name: string, value?: string) {
    editor.current?.focus()
    document.execCommand(name, false, value)
    notifyChange()
  }

  function highlight(tone: 'grey' | 'dark') {
    const selection = window.getSelection()
    if (!selection?.rangeCount || selection.isCollapsed || !editor.current) return
    const range = selection.getRangeAt(0)
    if (!editor.current.contains(range.commonAncestorContainer)) return
    const mark = document.createElement('mark')
    mark.dataset.tone = tone
    mark.append(range.extractContents())
    range.insertNode(mark)
    selection.removeAllRanges()
    const after = document.createRange()
    after.selectNodeContents(mark)
    after.collapse(false)
    selection.addRange(after)
    notifyChange()
  }

  function pastePlainText(event: React.ClipboardEvent<HTMLDivElement>) {
    event.preventDefault()
    const text = event.clipboardData.getData('text/plain')
    const selection = window.getSelection()
    if (!selection?.rangeCount) return
    const range = selection.getRangeAt(0)
    range.deleteContents()
    const lines = text.split(/\r?\n/)
    const fragment = document.createDocumentFragment()
    lines.forEach((line, index) => {
      if (index) fragment.append(document.createElement('br'))
      fragment.append(document.createTextNode(line))
    })
    const last = fragment.lastChild
    range.insertNode(fragment)
    if (last) {
      range.setStartAfter(last)
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
    }
    notifyChange()
  }

  return <div className="rich-editor-shell" onPointerDown={(event) => event.stopPropagation()}>
    <div className="rich-toolbar" aria-label="Text formatting" onMouseDown={(event) => event.preventDefault()}>
      <button type="button" title="Bold" aria-label="Bold" onClick={() => command('bold')}><strong>B</strong></button>
      <button type="button" title="Italic" aria-label="Italic" onClick={() => command('italic')}><em>I</em></button>
      <button type="button" title="Heading" aria-label="Heading" onClick={() => command('formatBlock', 'h2')}>H</button>
      <button type="button" title="Paragraph" aria-label="Paragraph" onClick={() => command('formatBlock', 'p')}>¶</button>
      <span className="toolbar-divider" />
      <button type="button" title="Bulleted list" aria-label="Bulleted list" onClick={() => command('insertUnorderedList')}>•≡</button>
      <button type="button" title="Numbered list" aria-label="Numbered list" onClick={() => command('insertOrderedList')}>1≡</button>
      <span className="toolbar-divider" />
      <button type="button" title="Grey highlight" aria-label="Grey highlight" onClick={() => highlight('grey')}>▤</button>
      <button type="button" title="Inverted highlight" aria-label="Inverted highlight" onClick={() => highlight('dark')}>▣</button>
    </div>
    <div ref={editor} className="rich-editor" contentEditable role="textbox" aria-multiline="true" aria-label="Text box" spellCheck suppressContentEditableWarning
      onInput={notifyChange} onPaste={pastePlainText} onBlur={onFinish} />
  </div>
}
