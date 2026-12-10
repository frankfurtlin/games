/**
 * 极简 Markdown → HTML，只覆盖 `prompts.md` 里会用到的那一小撮语法：
 * 标题（#/##/###）、有序/无序列表、代码块与行内代码、粗体、链接、引用、分隔线、段落。
 *
 * 为什么自己写而不是引依赖：构建是零依赖的（`node scripts/build.mjs` 直接跑），
 * 引一个 markdown 库就要带 node_modules 进仓库，不值得。安全边界：**先转义再套标签**。
 */

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function inline(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>')
}

export function renderMarkdown(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n')
  const out = []
  let list = null
  let paragraph = []
  let code = null

  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${inline(paragraph.join(' '))}</p>`)
      paragraph = []
    }
  }
  const closeList = () => {
    if (list) {
      out.push(`</${list}>`)
      list = null
    }
  }
  const openList = (kind) => {
    if (list !== kind) {
      closeList()
      out.push(`<${kind}>`)
      list = kind
    }
  }

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '')
    const trimmed = line.trim()

    if (code) {
      if (trimmed === '```') {
        out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`)
        code = null
      } else {
        code.push(raw)
      }
      continue
    }
    if (/^```/.test(trimmed)) {
      flushParagraph()
      closeList()
      code = []
      continue
    }
    if (!trimmed) {
      flushParagraph()
      closeList()
      continue
    }
    if (/^###\s+/.test(trimmed)) {
      flushParagraph()
      closeList()
      out.push(`<h3>${inline(trimmed.slice(4))}</h3>`)
      continue
    }
    if (/^##\s+/.test(trimmed)) {
      flushParagraph()
      closeList()
      out.push(`<h2>${inline(trimmed.slice(3))}</h2>`)
      continue
    }
    if (/^#\s+/.test(trimmed)) {
      flushParagraph()
      closeList()
      out.push(`<h1>${inline(trimmed.slice(2))}</h1>`)
      continue
    }
    if (/^>\s?/.test(trimmed)) {
      flushParagraph()
      closeList()
      out.push(`<blockquote>${inline(trimmed.replace(/^>\s?/, ''))}</blockquote>`)
      continue
    }
    if (/^[-*]\s+/.test(trimmed)) {
      flushParagraph()
      openList('ul')
      out.push(`<li>${inline(trimmed.slice(2))}</li>`)
      continue
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      flushParagraph()
      openList('ol')
      out.push(`<li>${inline(trimmed.replace(/^\d+\.\s+/, ''))}</li>`)
      continue
    }
    if (/^-{3,}$/.test(trimmed)) {
      flushParagraph()
      closeList()
      out.push('<hr>')
      continue
    }
    paragraph.push(trimmed)
  }

  if (code) out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`)
  flushParagraph()
  closeList()
  return out.join('\n')
}
