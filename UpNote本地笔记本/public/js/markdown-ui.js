import * as mdLib from '/local-api/markdown.js';
import { escapeHtml } from './utils.js';

export function renderMarkdownSafe(md) {
  try {
    if (typeof mdLib.renderMarkdown === 'function') return mdLib.renderMarkdown(md || '');
  } catch (_) { /* fallback */ }
  return fallbackMarkdown(md || '');
}

export function markdownToPlain(md) {
  try {
    if (typeof mdLib.markdownToPlainText === 'function') return mdLib.markdownToPlainText(md || '');
  } catch (_) { /* ignore */ }
  return String(md || '').replace(/[#>*_`~\[\]]/g, '').slice(0, 200);
}

function fallbackMarkdown(md) {
  const lines = String(md).split('\n');
  const html = [];
  const headings = [];
  let inCode = false; let codeBuf = []; let listOpen = false;
  const closeList = () => { if (listOpen) { html.push('</ul>'); listOpen = false; } };
  lines.forEach((line, idx) => {
    if (/^```/.test(line)) {
      if (inCode) { html.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`); codeBuf = []; inCode = false; }
      else { closeList(); inCode = true; }
      return;
    }
    if (inCode) { codeBuf.push(line); return; }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      closeList();
      const level = h[1].length; const text = h[2].trim(); const id = `heading-${headings.length}`;
      headings.push({ level, text, id });
      html.push(`<h${level} id="${id}">${inlineMd(text)}</h${level}>`);
      return;
    }
    const task = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (task) {
      if (!listOpen) { html.push('<ul class="task-list">'); listOpen = true; }
      const checked = task[1].toLowerCase() === 'x';
      html.push(`<li class="task-list-item"><input type="checkbox" data-task-line="${idx}" ${checked ? 'checked' : ''} disabled> ${inlineMd(task[2])}</li>`);
      return;
    }
    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    if (ul) {
      if (!listOpen) { html.push('<ul>'); listOpen = true; }
      html.push(`<li>${inlineMd(ul[1])}</li>`);
      return;
    }
    closeList();
    if (!line.trim()) return;
    html.push(`<p>${inlineMd(line)}</p>`);
  });
  if (inCode) html.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`);
  closeList();
  const plainText = String(md).replace(/[#*_`>[\]-]/g, ' ');
  return { html: html.join('\n'), headings, plainText };
}

function inlineMd(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

function pairedPageUrl(note, sourceUrl) {
  if (!note?.remoteType || !sourceUrl) return null;
  try {
    const server = new URL(sourceUrl);
    if (!['http:', 'https:'].includes(server.protocol) || server.username || server.password) return null;
    const scope = note.remoteType;
    if (scope === 'site') return new URL('/about/', server.origin);
    if (scope !== 'post' && scope !== 'page') return null;
    return new URL(`/${scope}/${encodeURIComponent(note.slug || '_')}/`, server.origin);
  } catch { return null; }
}

function sameSiteUrl(value, page) {
  if (!page || !value || value.startsWith('#')) return null;
  try {
    const target = new URL(value, page);
    return target.origin === page.origin && !target.username && !target.password ? target : null;
  } catch { return null; }
}

export function cleanAndPrepareHtml(rawHtml, headings = [], { note, sourceUrl } = {}) {
  const doc = new DOMParser().parseFromString(String(rawHtml || ''), 'text/html');
  const page = pairedPageUrl(note, sourceUrl);
  doc.querySelectorAll('script, style, iframe, object, embed, form, meta, link').forEach((el) => el.remove());
  const all = doc.querySelectorAll('*');
  all.forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value || '';
      if (name.startsWith('on') || name === 'srcdoc') el.removeAttribute(attr.name);
      else if ((name === 'href' || name === 'src' || name === 'xlink:href') && /^\s*(javascript|vbscript|data:text\/html)/i.test(val)) {
        el.setAttribute('href', '#');
        if (name !== 'href') el.removeAttribute(attr.name);
      }
    }
  });
  doc.querySelectorAll('img[src^="attachment://"]').forEach((img) => {
    const id = img.getAttribute('src').slice('attachment://'.length);
    img.setAttribute('src', `/local-api/attachments/${encodeURIComponent(id)}/raw`);
    img.dataset.attachmentImage = '1';
    img.style.cursor = 'zoom-in';
  });
  if (page) {
    for (const img of doc.querySelectorAll('img[src]')) {
      const media = sameSiteUrl(img.getAttribute('src'), page);
      if (media && /^\/media\/[0-9a-f-]{36}\/?$/i.test(media.pathname)) {
        img.setAttribute('src', media.href);
        img.setAttribute('referrerpolicy', 'no-referrer');
      }
    }
  }
  doc.querySelectorAll('a[href^="attachment://"]').forEach((a) => {
    const id = a.getAttribute('href').slice('attachment://'.length);
    a.setAttribute('href', `/local-api/attachments/${encodeURIComponent(id)}/raw`);
    a.setAttribute('download', '');
  });
  doc.querySelectorAll('a').forEach((a) => {
    const href = a.getAttribute('href') || '';
    const target = a.getAttribute('data-note-target');
    const noteId = a.getAttribute('data-note-id');
    const blogPath = a.getAttribute('data-blog-path');
    const siteLink = sameSiteUrl(href, page);
    if (href.startsWith('upnote://')) {
      a.setAttribute('data-internal-link', href);
      a.setAttribute('href', '#');
    } else if (noteId || target) {
      a.setAttribute('data-internal-link', target || `upnote://note/${noteId}`);
      a.setAttribute('href', '#');
    } else if (siteLink && /^\/(?:post|page)\/[^/]+\/?$/.test(siteLink.pathname)) {
      a.setAttribute('data-blog-link', siteLink.pathname + siteLink.search + siteLink.hash);
      a.setAttribute('href', '#');
    } else if (blogPath || href.startsWith('/post/') || href.startsWith('/page/')) {
      const path = blogPath || href;
      a.setAttribute('data-blog-link', path);
      a.setAttribute('href', '#');
    } else if (/^https?:\/\//i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  });
  doc.querySelectorAll('input[type="checkbox"][data-task-line]').forEach((cb) => {
    cb.removeAttribute('disabled');
    cb.removeAttribute('readonly');
  });
  const domHeadings = doc.querySelectorAll('h1, h2, h3, h4, h5, h6');
  domHeadings.forEach((h, i) => {
    if (!h.id) h.id = (headings[i] && headings[i].id) || `heading-${i}`;
  });
  return { html: doc.body.innerHTML, headings: headings.length ? headings : Array.from(domHeadings).map((h, i) => ({ level: Number(h.tagName[1]), text: h.textContent, id: h.id || `heading-${i}` })) };
}

export function enhancePreviewDom(container) {
  container.querySelectorAll('script, style, iframe, object, embed').forEach((el) => el.remove());
  container.querySelectorAll('[onload], [onerror], [onclick]').forEach((el) => {
    for (const attr of Array.from(el.attributes)) if (attr.name.startsWith('on')) el.removeAttribute(attr.name);
  });
  const katex = window.katex && (typeof window.katex.renderToString === 'function' ? window.katex : window.katex.default);
  container.querySelectorAll('.math[data-tex]').forEach((el) => {
    const tex = el.getAttribute('data-tex') || '';
    el.dataset.mathRendered = el.dataset.mathRendered || '';
    if (!katex) return;
    try {
      const displayMode = el.classList.contains('math-block');
      el.innerHTML = katex.renderToString(tex, { displayMode, output: 'mathml', throwOnError: false });
      el.dataset.mathRendered = '1';
    } catch (_) { /* keep raw tex */ }
  });
}

window.addEventListener('load', () => {
  document.querySelectorAll('#ed-preview .math[data-tex]:not([data-math-rendered="1"])').forEach((el) => {
    const katex = window.katex && (typeof window.katex.renderToString === 'function' ? window.katex : window.katex.default);
    if (!katex) return;
    try {
      el.innerHTML = katex.renderToString(el.getAttribute('data-tex') || '', {
        displayMode: el.classList.contains('math-block'), output: 'mathml', throwOnError: false,
      });
      el.dataset.mathRendered = '1';
    } catch (_) { /* ignore */ }
  });
});

export function discoverBodyTags(body, knownTags) {
  const text = String(body || '').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const matches = text.match(/#[\p{L}\p{N}_-]{1,40}/gu) || [];
  const seen = new Set(); const result = [];
  for (const m of matches) {
    const name = m.slice(1);
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const existing = (knownTags || []).find((t) => t.name.toLowerCase() === name.toLowerCase());
    result.push({ name, tag: existing || null });
    if (result.length >= 12) break;
  }
  return result;
}

// ---- Textarea formatting helpers ----

export function wrapSelection(ta, before, after = before, placeholder = '文本') {
  const start = ta.selectionStart; const end = ta.selectionEnd;
  const selected = ta.value.slice(start, end) || placeholder;
  const insert = `${before}${selected}${after}`;
  ta.setRangeText(insert, start, end, 'end');
  const selStart = start + before.length;
  ta.focus();
  ta.setSelectionRange(selStart, selStart + selected.length);
  return insert.length;
}

export function prefixLines(ta, prefix, ordered = false) {
  const start = ta.selectionStart; const end = ta.selectionEnd;
  const value = ta.value;
  const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  let lineEnd = value.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = value.length;
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const numbered = ordered || prefix.startsWith('1.');
  const transformed = lines.map((line, i) => {
    const p = numbered ? `${i + 1}. ` : prefix;
    const re = numbered ? /^\s*\d+\.\s+/ : new RegExp(`^\\s*${escapeRegExp(prefix.trim())}\\s+`);
    if (re.test(line) && prefix !== '- [ ] ') return line.replace(re, p.trim() ? p : '');
    if (line.trim() === '' && lines.length > 1) return line;
    return `${p}${line}`;
  }).join('\n');
  ta.setRangeText(transformed, lineStart, lineEnd, 'end');
  ta.focus();
  ta.setSelectionRange(lineStart, lineStart + transformed.length);
  return transformed.length;
}

function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

export function insertBlock(ta, snippet, cursorOffset) {
  const start = ta.selectionStart; const end = ta.selectionEnd;
  const before = start > 0 && ta.value[start - 1] !== '\n' ? '\n\n' : '';
  const text = `${before}${snippet}`;
  ta.setRangeText(text, start, end, 'end');
  ta.focus();
  const pos = start + (cursorOffset !== undefined ? before.length + cursorOffset : text.length);
  ta.setSelectionRange(pos, pos);
  return text.length;
}

export function handleEditorEnter(ta, e) {
  const pos = ta.selectionStart;
  if (pos !== ta.selectionEnd) return false;
  const value = ta.value;
  const lineStart = value.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
  const currentLine = value.slice(lineStart, pos);
  const m = currentLine.match(/^(\s*)([-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/);
  if (!m) return false;
  const rest = currentLine.slice(m[0].length);
  e.preventDefault();
  if (!rest.trim()) {
    // Empty list item: strip prefix to exit list.
    ta.setRangeText('', lineStart, pos, 'end');
    const p = lineStart;
    ta.setSelectionRange(p, p);
    return true;
  }
  let prefix = `${m[1]}${m[2]} `;
  if (m[3]) prefix += '[ ] ';
  const insert = `\n${prefix}`;
  ta.setRangeText(insert, pos, pos, 'end');
  ta.setSelectionRange(pos + insert.length, pos + insert.length);
  return true;
}
