const allowed = new Set(['P', 'DIV', 'BR', 'STRONG', 'B', 'EM', 'I', 'H2', 'H3', 'UL', 'OL', 'LI', 'MARK'])
const cache = new Map<string, string>()

export function sanitizeHtml(html: string) {
  const cached = cache.get(html)
  if (cached !== undefined) return cached
  const doc = new DOMParser().parseFromString(html, 'text/html')

  function clean(parent: Node) {
    for (const child of [...parent.childNodes]) {
      if (child.nodeType === Node.COMMENT_NODE) { child.remove(); continue }
      if (child.nodeType !== Node.ELEMENT_NODE) continue
      const element = child as HTMLElement
      if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG', 'MATH'].includes(element.tagName)) { element.remove(); continue }
      clean(element)
      if (!allowed.has(element.tagName)) {
        element.replaceWith(...[...element.childNodes])
        continue
      }
      const tone = element.tagName === 'MARK' && element.dataset.tone === 'dark' ? 'dark' : 'grey'
      for (const attribute of [...element.attributes]) element.removeAttribute(attribute.name)
      if (element.tagName === 'MARK') element.dataset.tone = tone
    }
  }

  clean(doc.body)
  const safe = doc.body.innerHTML
  cache.set(html, safe)
  if (cache.size > 500) cache.delete(cache.keys().next().value!)
  return safe
}
