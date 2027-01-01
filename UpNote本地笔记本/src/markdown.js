// 纯 Web ESM Markdown 工具：严禁 import 任何 node:* 模块（浏览器与 Node 共用）。

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  copy: '©', reg: '®', hellip: '…', mdash: '—', ndash: '–', middot: '·',
};

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function decodeHtmlEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, ent) => {
    if (ent[0] === '#') {
      const hex = ent[1] === 'x' || ent[1] === 'X';
      const num = Number.parseInt(ent.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(num) || num <= 0 || num > 0x10ffff || (num >= 0xd800 && num <= 0xdfff)) return m;
      try { return String.fromCodePoint(num); } catch { return m; }
    }
    const lower = ent.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)) return NAMED_ENTITIES[lower];
    return m;
  });
}

function slugifyHeading(text, usedSlugs) {
  const base = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '') || 'heading';
  let slug = base;
  let n = 2;
  while (usedSlugs.has(slug)) {
    slug = `${base}-${n++}`;
  }
  usedSlugs.add(slug);
  return slug;
}

function isSafeImageUrl(url) {
  const u = String(url || '').trim();
  if (!u) return false;
  if (/^(javascript|vbscript):/i.test(u)) return false;
  if (/^data:/i.test(u)) return /^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon)[;,]/i.test(u);
  if (/^https?:\/\//i.test(u) || /^attachment:\/\//i.test(u)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return false;
  return true;
}

function isSafeLinkUrl(url) {
  const u = String(url || '').trim();
  if (!u) return false;
  if (/^(javascript|vbscript|data):/i.test(u)) return false;
  if (/^upnote:\/\//i.test(u)) return true;
  if (/^(https?|mailto|tel):/i.test(u)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return false;
  return true;
}

function splitUrlAndTitle(inner) {
  const s = String(inner || '').trim();
  if (!s) return { url: '', title: '' };
  if (s[0] === '<') {
    const end = s.indexOf('>');
    if (end !== -1) {
      return { url: s.slice(1, end), title: parseTitlePart(s.slice(end + 1)) };
    }
  }
  const m = s.match(/^(\S+)([\s\S]*)$/);
  if (!m) return { url: '', title: '' };
  return { url: m[1], title: parseTitlePart(m[2]) };
}

function parseTitlePart(rest) {
  const t = String(rest || '').trim();
  if (!t) return '';
  const m = t.match(/^"([\s\S]*)"$/u) || t.match(/^'([\s\S]*)'$/u) || t.match(/^\(([\s\S]*)\)$/u);
  return m ? m[1] : '';
}

function createInlineParser() {
  const tokenMap = new Map();
  let tokenSeq = 0;

  const stash = (html) => {
    const key = `\u0000IT${tokenSeq++}\u0000`;
    tokenMap.set(key, html);
    return key;
  };

  function parseInline(src) {
    let text = String(src ?? '');
    // 反斜杠转义字符先保护
    text = text.replace(/\\([\\`*{}[\]()#+\-.!_>~$|=:"])/g, (_, ch) => stash(escapeHtml(ch)));

    // 行内代码（支持多反引号）
    text = text.replace(/(`+)([\s\S]*?)\1/g, (m, ticks, code) => {
      const trimmed = code.replace(/^ (.*) $/s, '$1');
      return stash(`<code>${escapeHtml(trimmed)}</code>`);
    });

    // 行内数学 $...$（排除 $$ 与 \$，且内容非空、非纯空白）
    text = text.replace(/(^|[^$\\])\$([^$\n]+?)\$(?!\$)/g, (m, prefix, tex) => {
      if (!tex.trim()) return m;
      return prefix + stash(`<span class="math" data-tex="${escapeHtml(tex)}">${escapeHtml(tex)}</span>`);
    });

    // 图片 ![alt](url "title")
    text = text.replace(/!\[([^\]]*)\]\(([^()\s]+(?:\s+[^()]*)?)\)/g, (m, alt, rest) => {
      const { url, title } = splitUrlAndTitle(rest);
      if (!isSafeImageUrl(url)) return escapeHtml(decodeHtmlEntities(alt));
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return stash(`<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"${titleAttr}>`);
    });
    // 支持 url 中带一层括号（如维基图片）
    text = text.replace(/!\[([^\]]*)\]\((\([^()]*\)[^\s]*|[^\s()]+(?:\([^()]*\)[^\s]*)?)\)/g, (m, alt, rest) => {
      const { url, title } = splitUrlAndTitle(rest);
      if (!isSafeImageUrl(url)) return escapeHtml(decodeHtmlEntities(alt));
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return stash(`<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"${titleAttr}>`);
    });

    // 链接 [text](url "title")
    text = text.replace(/\[([^\]]+)\]\(([^()\s]+(?:\([^()]*\)[^\s]*)*(?:\s+[^()]*)?)\)/g, (m, label, rest) => {
      const innerHtml = parseInline(label);
      const { url, title } = splitUrlAndTitle(rest);
      if (url.startsWith('upnote://note/')) {
        const id = url.slice('upnote://note/'.length);
        return stash(`<a href="${escapeHtml(url)}" data-note-id="${escapeHtml(id)}">${innerHtml}</a>`);
      }
      if (url.startsWith('/post/') || url.startsWith('/page/')) {
        return stash(`<a href="${escapeHtml(url)}" data-blog-path="${escapeHtml(url)}">${innerHtml}</a>`);
      }
      if (!isSafeLinkUrl(url)) return innerHtml;
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return stash(`<a href="${escapeHtml(url)}"${titleAttr}>${innerHtml}</a>`);
    });

    // 内部笔记 [[标题或slug]] 或 [[target|显示名]]
    text = text.replace(/\[\[([^\[\]]+)\]\]/g, (m, raw) => {
      const parts = String(raw).split('|');
      const target = parts[0].trim();
      const label = (parts[1] !== undefined ? parts[1] : parts[0]).trim();
      if (!target) return escapeHtml(raw);
      return stash(`<a href="upnote://resolve?target=${encodeURIComponent(target)}" data-note-target="${escapeHtml(target)}">${escapeHtml(label)}</a>`);
    });

    // 其余文本 HTML 转义（token 不含 & < >，安全）
    text = escapeHtml(text);

    // 自动链接 http(s)://...
    text = text.replace(/(^|[\s(（>]|^)(https?:\/\/[^\s<>()（）"']+[^\s<>()（）"'.,;:!?，。；：！？])/g, (m, prefix, url) => {
      return `${prefix}<a href="${url}">${url}</a>`;
    });
    text = text.replace(/^(https?:\/\/[^\s<>()（）"']+[^\s<>()（）"'.,;:!?，。；：！？])/, (url) => `<a href="${url}">${url}</a>`);

    // 粗体 / 斜体 / 删除线 / 高亮（循环处理嵌套）
    for (let i = 0; i < 3; i++) {
      text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
      text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
      text = text.replace(/==([^=]+)==/g, '<mark>$1</mark>');
      text = text.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
      text = text.replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
    }

    // 还原 token
    let prev;
    do {
      prev = text;
      text = text.replace(/\u0000IT\d+\u0000/g, (k) => (tokenMap.has(k) ? tokenMap.get(k) : ''));
    } while (text !== prev);

    return text;
  }

  return parseInline;
}

const parseInlineShared = createInlineParser();

function inlinePlainText(src) {
  return String(src ?? '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/(`+)([\s\S]*?)\1/g, '$2')
    .replace(/\$\$([^$]+)\$\$/g, '$1')
    .replace(/\$([^$]+)\$/g, '$1')
    .replace(/(\*\*|__|~~|==)/g, '')
    .replace(/^\s*[*_](?=\S)([\s\S]*?\S)[*_]\s*$/g, '$1')
    .replace(/\\([\\`*{}[\]()#+\-.!_>~$|=:"])/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim();
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += s[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparator(line) {
  if (!line || !line.includes('-')) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c.trim()) || /^:?-+:?$/.test(c.trim()));
}

function isHrLine(line) {
  return /^\s{0,3}(?:-\s*){3,}$/.test(line) || /^\s{0,3}(?:\*\s*){3,}$/.test(line) || /^\s{0,3}(?:_\s*){3,}$/.test(line);
}

function isFenceStart(line) {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)?.*$/);
  if (!m) return null;
  if (m[1][0] === '`' && /`/.test(line.slice(m[0].indexOf(m[1]) + m[1].length))) return null;
  return { marker: m[1][0], length: m[1].length, lang: (m[2] || '').trim() };
}

function isFenceEnd(line, fence) {
  const re = fence.marker === '`' ? /^\s{0,3}(`+)\s*$/ : /^\s{0,3}(~+)\s*$/;
  const m = line.match(re);
  return !!(m && m[1].length >= fence.length);
}

// 解析列表块：从 lines[start] 开始，返回 {html, next}
function parseListBlock(lines, start, baseIndent) {
  const out = [];
  let i = start;
  let listType = null;

  const getItemMatch = (line) => line.match(/^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      // 空行后若下一行仍是同层列表则继续（松散列表）
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      const nextMatch = j < lines.length ? getItemMatch(lines[j]) : null;
      if (nextMatch && nextMatch[1].length >= baseIndent) {
        i = j;
        continue;
      }
      break;
    }
    const m = getItemMatch(line);
    if (!m) break;
    const indent = m[1].length;
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      // 嵌套列表：并入上一个 <li>
      const sub = parseListBlock(lines, i, indent);
      if (out.length > 0) {
        out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, `${sub.html}</li>`);
      }
      i = sub.next;
      continue;
    }

    const marker = m[2];
    const type = /^[-*+]$/.test(marker) ? 'ul' : 'ol';
    if (listType === null) listType = type;

    // 收集该项的后续续行（缩进大于当前层或属于子块）
    const itemLines = [{ text: m[3], lineNo: i }];
    let j = i + 1;
    while (j < lines.length) {
      const nl = lines[j];
      if (!nl.trim()) {
        let k = j + 1;
        while (k < lines.length && !lines[k].trim()) k++;
        if (k < lines.length) {
          const nm = getItemMatch(lines[k]);
          if (nm && nm[1].length >= baseIndent) break;
          const indentNext = lines[k].match(/^\s*/)[0].length;
          if (indentNext > baseIndent + 2 && k - j <= 1) {
            j = k;
            continue;
          }
        }
        break;
      }
      const nm = getItemMatch(nl);
      const lineIndent = nl.match(/^\s*/)[0].length;
      if (nm && lineIndent >= baseIndent) break; // 交给外层处理同级或嵌套列表
      if (!nm && lineIndent <= baseIndent) break;
      itemLines.push({ text: nl.slice(Math.min(nl.length, baseIndent + 4)), lineNo: j });
      j++;
    }

    // 任务项识别（以第一项首行）
    const taskMatch = itemLines[0].text.match(/^\[([ xX])\]\s+(.*)$/);
    let liClass = '';
    let inner;
    if (taskMatch) {
      liClass = ' class="task-item"';
      const checked = taskMatch[1].toLowerCase() === 'x';
      const checkbox = `<input type="checkbox" data-task-line="${itemLines[0].lineNo}"${checked ? ' checked' : ''}> `;
      const restFirst = checkbox + parseInlineShared(taskMatch[2]);
      const restLines = itemLines.slice(1).map((it) => parseInlineShared(it.text));
      inner = [restFirst, ...restLines].join('<br>\n');
    } else {
      const parts = itemLines.map((it) => parseInlineShared(it.text));
      inner = parts.join('<br>\n');
    }
    out.push(`<li${liClass}>${inner}</li>`);
    i = j;
  }

  if (listType === null) return { html: '', next: start };
  return { html: `<${listType}>\n${out.join('\n')}\n</${listType}>`, next: i };
}

function renderBlocks(lines, lineOffset, usedSlugs, headings) {
  const htmlParts = [];
  let i = 0;

  const pushParagraph = (start) => {
    const buf = [];
    let j = start;
    while (j < lines.length && lines[j].trim() !== '') {
      const l = lines[j];
      if (j > start) {
        const fence = isFenceStart(l);
        if (
          /^#{1,6}\s/.test(l) || fence || isHrLine(l) || /^\s{0,3}>/.test(l) ||
          /^\s*([-+*]|\d{1,9}[.)])\s+/.test(l) || /^\s{0,3}:::details\b/.test(l) || l.trim() === ':::'
        ) {
          break;
        }
      }
      buf.push(l);
      j++;
    }
    if (buf.length) {
      const rendered = buf.map((b, idx) => {
        const hardBreak = /(?: {2,}|\\)$/.test(b);
        const cleaned = b.replace(/(?: {2,}|\\)$/, '');
        return parseInlineShared(cleaned) + (idx < buf.length - 1 ? (hardBreak ? '<br>\n' : '\n') : '');
      }).join('');
      htmlParts.push(`<p>${rendered}</p>`);
    }
    return j;
  };

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // 围栏代码块
    const fence = isFenceStart(line);
    if (fence) {
      const codeLines = [];
      let j = i + 1;
      while (j < lines.length && !isFenceEnd(lines[j], fence)) {
        codeLines.push(lines[j]);
        j++;
      }
      const langClass = fence.lang && /^[\w+#.-]+$/.test(fence.lang) ? ` class="language-${escapeHtml(fence.lang)}"` : '';
      htmlParts.push(`<pre><code${langClass}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      i = j < lines.length ? j + 1 : j;
      continue;
    }

    // 块级数学 $$...$$
    const trimmed = line.trim();
    if (trimmed.startsWith('$$')) {
      const restAfterOpen = trimmed.slice(2);
      const closeIdx = restAfterOpen.indexOf('$$');
      if (closeIdx !== -1 && restAfterOpen.slice(closeIdx + 2).trim() === '') {
        const tex = restAfterOpen.slice(0, closeIdx).trim();
        htmlParts.push(`<div class="math math-block" data-tex="${escapeHtml(tex)}">${escapeHtml(tex)}</div>`);
        i++;
        continue;
      }
      const mathLines = [restAfterOpen];
      let j = i + 1;
      let foundClose = false;
      while (j < lines.length) {
        if (lines[j].includes('$$')) {
          const pos = lines[j].indexOf('$$');
          mathLines.push(lines[j].slice(0, pos));
          foundClose = true;
          j++;
          break;
        }
        mathLines.push(lines[j]);
        j++;
      }
      if (foundClose) {
        const tex = mathLines.join('\n').trim();
        htmlParts.push(`<div class="math math-block" data-tex="${escapeHtml(tex)}">${escapeHtml(tex)}</div>`);
        i = j;
        continue;
      }
    }

    // ATX 标题
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) {
      const level = h[1].length;
      const plain = inlinePlainText(h[2]);
      const id = slugifyHeading(plain, usedSlugs);
      headings.push({ level, text: plain, id });
      htmlParts.push(`<h${level} id="${escapeHtml(id)}">${parseInlineShared(h[2])}</h${level}>`);
      i++;
      continue;
    }

    // Setext 标题（单行下划线）
    if (i + 1 < lines.length && /^ {0,3}(=+|-+)\s*$/.test(lines[i + 1]) && !isHrLine(line) && !/^\s*[-*+]\s/.test(line)) {
      const level = lines[i + 1].trim()[0] === '=' ? 1 : 2;
      const plain = inlinePlainText(line);
      const id = slugifyHeading(plain, usedSlugs);
      headings.push({ level, text: plain, id });
      htmlParts.push(`<h${level} id="${escapeHtml(id)}">${parseInlineShared(line)}</h${level}>`);
      i += 2;
      continue;
    }

    // 分割线
    if (isHrLine(line)) {
      htmlParts.push('<hr>');
      i++;
      continue;
    }

    // 自定义折叠块
    const detailsMatch = line.match(/^\s{0,3}:::details\s*(.*)$/);
    if (detailsMatch) {
      let j = i + 1;
      const innerLines = [];
      let depth = 1;
      while (j < lines.length) {
        if (/^\s{0,3}:::details\b/.test(lines[j])) depth++;
        if (/^\s{0,3}:::\s*$/.test(lines[j])) {
          depth--;
          if (depth === 0) break;
        }
        innerLines.push(lines[j]);
        j++;
      }
      const summary = detailsMatch[1].trim() || '详情';
      const innerRes = renderBlocks(innerLines, lineOffset + i + 1, usedSlugs, headings);
      htmlParts.push(`<details><summary>${parseInlineShared(summary)}</summary><div class="details-body">${innerRes.html}</div></details>`);
      i = j < lines.length ? j + 1 : j;
      continue;
    }

    // 引用块 / callout
    if (/^\s{0,3}>/.test(line)) {
      const quoteLines = [];
      let j = i;
      while (j < lines.length) {
        const qm = lines[j].match(/^\s{0,3}>\s?(.*)$/);
        if (qm) {
          quoteLines.push({ text: qm[1], lineNo: lineOffset + j });
          j++;
        } else if (lines[j].trim() && !isFenceStart(lines[j]) && quoteLines.length && quoteLines[quoteLines.length - 1].text.trim()) {
          // 引用懒续行（简单支持普通文本续行）
          quoteLines.push({ text: lines[j], lineNo: lineOffset + j });
          j++;
        } else break;
      }
      const rawInner = quoteLines.map((q) => q.text);
      const first = rawInner[0] || '';
      const callout = first.match(/^\[!([A-Za-z]+)\]\s*(.*)$/);
      if (callout) {
        const kind = callout[1].toLowerCase();
        const allowed = ['note', 'tip', 'warning', 'important', 'caution', 'info'];
        const cls = allowed.includes(kind) ? kind : 'note';
        const label = callout[2].trim() || callout[1].toUpperCase();
        const bodyRes = renderBlocks(rawInner.slice(1), lineOffset + i + 1, usedSlugs, headings);
        htmlParts.push(`<blockquote class="callout callout-${cls}"><p class="callout-title">${escapeHtml(label)}</p>${bodyRes.html}</blockquote>`);
      } else {
        const innerRes = renderBlocks(rawInner, lineOffset + i, usedSlugs, headings);
        htmlParts.push(`<blockquote>${innerRes.html}</blockquote>`);
      }
      i = j;
      continue;
    }

    // GFM 表格
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerCells = splitTableRow(line);
      const aligns = splitTableRow(lines[i + 1]).map((c) => {
        const s = c.trim();
        if (s.startsWith(':') && s.endsWith(':')) return 'center';
        if (s.endsWith(':')) return 'right';
        if (s.startsWith(':')) return 'left';
        return '';
      });
      let j = i + 2;
      const rows = [];
      while (j < lines.length && lines[j].trim() && lines[j].includes('|')) {
        rows.push(splitTableRow(lines[j]));
        j++;
      }
      const alignAttr = (idx) => (aligns[idx] ? ` style="text-align:${aligns[idx]}"` : '');
      const thead = `<thead><tr>${headerCells.map((c, idx) => `<th${alignAttr(idx)}>${parseInlineShared(c)}</th>`).join('')}</tr></thead>`;
      const tbody = rows.length
        ? `<tbody>${rows.map((r) => `<tr>${headerCells.map((_, idx) => `<td${alignAttr(idx)}>${parseInlineShared(r[idx] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>`
        : '';
      htmlParts.push(`<table>${thead}${tbody}</table>`);
      i = j;
      continue;
    }

    // 列表
    if (/^\s*([-+*]|\d{1,9}[.)])\s+/.test(line)) {
      const baseIndent = line.match(/^\s*/)[0].length;
      const listRes = parseListBlock(lines, i, baseIndent);
      if (listRes.html) {
        // 修正任务列表行号偏移（parseListBlock 内部使用的是相对 lines 索引，需要加 lineOffset）
        const fixedHtml = listRes.html.replace(/data-task-line="(\d+)"/g, (_, ln) => `data-task-line="${Number(ln) + lineOffset}"`);
        htmlParts.push(fixedHtml);
        i = listRes.next;
        continue;
      }
    }

    i = pushParagraph(i);
  }

  return { html: htmlParts.join('\n') };
}

export function renderMarkdown(source) {
  const normalized = String(source ?? '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const headings = [];
  const usedSlugs = new Set();
  const { html } = renderBlocks(lines, 0, usedSlugs, headings);
  return { html, headings, plainText: markdownToPlainText(normalized) };
}

export function markdownToPlainText(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let fence = null;
  let inMath = false;

  for (const line of lines) {
    if (fence) {
      if (isFenceEnd(line, fence)) {
        fence = null;
      } else {
        out.push(line);
      }
      continue;
    }
    const f = isFenceStart(line);
    if (f) {
      fence = f;
      continue;
    }
    const t = line.trim();
    if (t === '$$') { inMath = !inMath; continue; }
    if (inMath) {
      if (t.includes('$$')) inMath = false;
      out.push(line);
      continue;
    }
    if (/^\s{0,3}:::\s*$/.test(line)) continue;
    if (isHrLine(line)) continue;
    if (line.includes('|') && isTableSeparator(line)) continue;

    let s = line
      .replace(/^\s{0,3}:::details\s*/, '')
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s{0,3}>\s?/, '')
      .replace(/^\s*([-+*]|\d{1,9}[.)])\s+/, '');

    s = s
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/(`+)([\s\S]*?)\1/g, '$2')
      .replace(/\$\$([^$]+)\$\$/g, '$1')
      .replace(/(^|[^$\\])\$([^$\n]+)\$/g, '$1$2')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/==([^=]+)==/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/_([^_]+)_/g, '$1')
      .replace(/\\([\\`*{}[\]()#+\-.!_>~$|=:"])/g, '$1')
      .replace(/<[^>]+>/g, '');

    if (s.includes('|')) {
      s = splitTableRow(s).filter(Boolean).join('  ');
    }
    out.push(s.replace(/\s+$/, ''));
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function extractTasks(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const tasks = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    if (fence) {
      if (isFenceEnd(lines[i], fence)) fence = null;
      continue;
    }
    const f = isFenceStart(lines[i]);
    if (f) { fence = f; continue; }
    const m = lines[i].match(/^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s*(.*)$/);
    if (m) {
      tasks.push({ line: i, text: m[2].trim(), checked: m[1].toLowerCase() === 'x' });
    }
  }
  return tasks;
}

export function extractLinks(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const kept = [];
  let fence = null;
  for (const line of lines) {
    if (fence) {
      if (isFenceEnd(line, fence)) fence = null;
      continue;
    }
    const f = isFenceStart(line);
    if (f) { fence = f; continue; }
    kept.push(line);
  }
  const withoutCode = kept.join('\n')
    .replace(/(`+)([\s\S]*?)\1/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '');

  const links = [];
  const re = /\[\[([^\]]+)\]\]|\[([^\]]+)\]\(([^)\s]+(?:\([^()]*\))?)(?:\s+["'][^"']*["'])?\s*\)/g;
  let m;
  while ((m = re.exec(withoutCode)) !== null) {
    if (m[1] !== undefined) {
      links.push({ target: m[1].trim(), text: m[1].trim() });
    } else {
      links.push({ target: m[3].replace(/^<|>$/g, ''), text: m[2] });
    }
  }
  return links;
}

/* ---------------- HTML -> Markdown（纯字符串解析，无 DOM） ---------------- */

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const BLOCK_CLOSE_P = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'table', 'blockquote', 'pre', 'hr', 'section', 'article', 'details', 'main', 'header', 'footer', 'nav', 'aside', 'figure']);

function parseTagToken(rawTag) {
  const close = /^<\s*\//.test(rawTag);
  const inner = rawTag.replace(/^<\s*\/?\s*/, '').replace(/\s*\/?>\s*$/, '');
  const nameMatch = inner.match(/^([a-zA-Z][a-zA-Z0-9:-]*)/);
  if (!nameMatch) return null;
  const name = nameMatch[1].toLowerCase();
  const selfClose = /\/\s*>$/.test(rawTag) || VOID_TAGS.has(name);
  const attrs = {};
  const rest = inner.slice(nameMatch[0].length);
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9:._-]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = attrRe.exec(rest)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[5] !== undefined ? m[5] : '';
    if (!(key in attrs)) attrs[key] = decodeHtmlEntities(val);
  }
  return { close, name, selfClose, attrs };
}

function parseHtmlTree(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const s = String(html || '');
  let pos = 0;

  const addText = (txt) => {
    if (!txt) return;
    stack[stack.length - 1].children.push({ tag: '#text', text: decodeHtmlEntities(txt) });
  };

  while (pos < s.length) {
    const lt = s.indexOf('<', pos);
    if (lt === -1) { addText(s.slice(pos)); break; }
    if (lt > pos) addText(s.slice(pos, lt));
    // 非标签起始的 <（如代码中的 "1 < 2"）按普通文本处理
    const nextCh = s[lt + 1] || '';
    if (!/[a-zA-Z/!?]/.test(nextCh)) {
      addText('<');
      pos = lt + 1;
      continue;
    }

    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      pos = end === -1 ? s.length : end + 3;
      continue;
    }
    if (/^<!(?:DOCTYPE|\[)/i.test(s.slice(lt, lt + 12)) || s.startsWith('<?', lt)) {
      const end = s.indexOf('>', lt + 2);
      pos = end === -1 ? s.length : end + 1;
      continue;
    }

    // 找到引号外的 '>'
    let j = lt + 1;
    let quote = '';
    while (j < s.length) {
      const ch = s[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    if (j >= s.length) { addText(s.slice(lt)); break; }
    const rawTag = s.slice(lt, j + 1);
    pos = j + 1;

    const tok = parseTagToken(rawTag);
    if (!tok) continue;
    const top = stack[stack.length - 1];

    if (tok.close) {
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].tag === tok.name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }

    // 隐式闭合常见标签
    if (top.tag === 'p' && BLOCK_CLOSE_P.has(tok.name)) stack.pop();
    if (tok.name === 'li') {
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].tag === 'li') { stack.length = k; break; }
        if (stack[k].tag === 'ul' || stack[k].tag === 'ol') break;
      }
    }
    if (tok.name === 'tr') {
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].tag === 'tr') { stack.length = k; break; }
        if (stack[k].tag === 'table' || stack[k].tag === 'tbody') break;
      }
    }
    if (tok.name === 'td' || tok.name === 'th') {
      const topNow = stack[stack.length - 1];
      if (topNow.tag === 'td' || topNow.tag === 'th') stack.pop();
    }

    const node = { tag: tok.name, attrs: tok.attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!tok.selfClose) stack.push(node);
  }
  return root;
}

function textContent(node, inPre = false) {
  if (node.tag === '#text') return inPre ? node.text : node.text.replace(/\s+/g, ' ');
  if (node.tag === 'br') return inPre ? '\n' : ' ';
  return (node.children || []).map((c) => textContent(c, inPre)).join('');
}

function cleanInlineMd(s) {
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
}

function convertInlineChildren(node, inPre = false) {
  return (node.children || []).map((c) => htmlNodeToMd(c, inPre)).join('');
}

function findDescendants(node, tag, out = []) {
  for (const c of node.children || []) {
    if (c.tag === tag) out.push(c);
    else if (c.tag !== '#text') findDescendants(c, tag, out);
  }
  return out;
}

function hasCheckbox(node) {
  for (const c of node.children || []) {
    if (c.tag === 'input' && (c.attrs.type || '').toLowerCase() === 'checkbox') return c;
    if (c.tag !== '#text' && c.tag !== 'ul' && c.tag !== 'ol') {
      const found = hasCheckbox(c);
      if (found) return found;
    }
  }
  return null;
}

function isCheckboxChecked(input) {
  const v = input.attrs.checked;
  return v !== undefined || input.attrs['data-checked'] === 'true';
}

function liMainContent(li, inPre) {
  const out = [];
  for (const c of li.children || []) {
    if (c.tag === 'ul' || c.tag === 'ol') continue;
    if (c.tag === 'input' && (c.attrs.type || '').toLowerCase() === 'checkbox') continue;
    out.push(htmlNodeToMd(c, inPre));
  }
  return out.join('').trim();
}

function htmlNodeToMd(node, inPre = false, context = {}) {
  if (node.tag === '#text') {
    return inPre ? node.text : node.text.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ');
  }
  const tag = node.tag;
  if (tag === 'pre') {
    const codeNode = (node.children || []).find((c) => c.tag === 'code');
    let lang = '';
    const cls = (codeNode?.attrs.class || node.attrs.class || '');
    const m = cls.match(/language-([\w+#.-]+)/);
    if (m) lang = m[1];
    const rawCode = textContent(node, true).replace(/\n$/, '');
    const fence = rawCode.includes('```') ? '````' : '```';
    return `\n\n${fence}${lang}\n${rawCode}\n${fence}\n\n`;
  }
  if (tag === 'code') {
    const code = textContent(node, true).replace(/\n/g, ' ');
    if (!code) return '';
    if (code.includes('`')) return `\`\` ${code} \`\``;
    return `\`${code}\``;
  }

  const inner = convertInlineChildren(node, inPre);

  switch (tag) {
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
      const level = Number(tag[1]);
      const text = inner.trim();
      return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '';
    }
    case 'p': case 'div': case 'section': case 'article': case 'main': case 'header': case 'footer':
    case 'figure': case 'figcaption': case 'address': {
      const text = inner.trim();
      return text ? `\n\n${text}\n\n` : '';
    }
    case 'br':
      return context.inTableCell ? ' ' : '  \n';
    case 'strong': case 'b':
      return inner.trim() ? `**${inner.trim()}**` : inner;
    case 'em': case 'i':
      return inner.trim() ? `*${inner.trim()}*` : inner;
    case 's': case 'del': case 'strike':
      return inner.trim() ? `~~${inner.trim()}~~` : inner;
    case 'mark':
      return inner.trim() ? `==${inner.trim()}==` : inner;
    case 'blockquote': {
      const text = inner.trim();
      if (!text) return '';
      return `\n\n${text.split('\n').map((l) => (l.trim() ? `> ${l}` : '>')).join('\n')}\n\n`;
    }
    case 'hr':
      return '\n\n---\n\n';
    case 'img': {
      const src = node.attrs.src || '';
      const alt = (node.attrs.alt || '').replace(/\]/g, '');
      return src ? `![${alt}](${src})` : alt;
    }
    case 'a': {
      const href = node.attrs.href || '';
      const text = inner.trim() || href;
      if (!href) return text;
      return `[${text}](${href})`;
    }
    case 'input': {
      if ((node.attrs.type || '').toLowerCase() === 'checkbox') {
        return isCheckboxChecked(node) ? '[x] ' : '[ ] ';
      }
      return '';
    }
    case 'ul': case 'ol': {
      const items = (node.children || []).filter((c) => c.tag === 'li');
      if (!items.length) return '';
      const lines = items.map((li, idx) => {
        const marker = tag === 'ol' ? `${idx + 1}. ` : '- ';
        let content = liMainContent(li, false);
        // 任务列表识别
        const cb = hasCheckbox(li);
        if (cb) {
          const checked = isCheckboxChecked(cb);
          content = `[${checked ? 'x' : ' '}] ${content}`;
        } else if (/^\[[ xX]\]\s*/.test(content) && context.taskFromText) {
          // 已包含
        }
        // 嵌套列表
        const nested = (li.children || []).filter((c) => c.tag === 'ul' || c.tag === 'ol')
          .map((sub) => htmlNodeToMd(sub, false).trim()).filter(Boolean).join('\n');
        if (nested) {
          const indent = ' '.repeat(marker.length);
          content = content.replace(/\n/g, `\n${indent}`) + `\n${nested.split('\n').map((l) => indent + l).join('\n')}`;
        }
        return `${marker}${content}`.replace(/[ \t]+$/gm, '');
      });
      return `\n\n${lines.join('\n')}\n\n`;
    }
    case 'table': {
      const rows = findDescendants(node, 'tr').filter((tr) => {
        // 排除嵌套表格的行
        return true;
      });
      if (!rows.length) return '';
      const matrix = rows.map((tr) => {
        const cells = (tr.children || []).filter((c) => c.tag === 'td' || c.tag === 'th');
        return cells.map((c) => htmlNodeToMd(c, false, { inTableCell: true }).replace(/\s*\n\s*/g, ' ').trim().replace(/\|/g, '\\|'));
      });
      const colCount = Math.max(...matrix.map((r) => r.length), 1);
      const padRow = (r) => Array.from({ length: colCount }, (_, i) => r[i] ?? '');
      const header = padRow(matrix[0]);
      const sep = Array.from({ length: colCount }, () => '---');
      const bodyRows = matrix.slice(1).map(padRow);
      const all = [header, sep, ...bodyRows];
      const tableMd = all.map((r) => `| ${r.join(' | ')} |`).join('\n');
      return `\n\n${tableMd}\n\n`;
    }
    case 'details': {
      const summaryNode = (node.children || []).find((c) => c.tag === 'summary');
      const summary = summaryNode ? textContent(summaryNode).trim() : '详情';
      const bodyParts = (node.children || []).filter((c) => c !== summaryNode).map((c) => htmlNodeToMd(c, false)).join('');
      const body = cleanInlineMd(bodyParts).trim();
      return `\n\n:::details ${summary}\n${body}\n:::\n\n`;
    }
    case 'summary':
      return inner;
    default:
      return inner;
  }
}

export function htmlToMarkdown(html) {
  const cleaned = String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|style|noscript|template)\b[^>]*\/?>/gi, '');
  const tree = parseHtmlTree(cleaned);
  let md = htmlNodeToMd(tree, false);

  // 保护代码围栏块，压缩其余多余空行
  const blocks = [];
  md = md.replace(/(`{3,}|`{4})[^\n]*\n[\s\S]*?\n\1/g, (m) => {
    blocks.push(m);
    return `\u0000HCB${blocks.length - 1}\u0000`;
  });
  md = md.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  md = md.replace(/\u0000HCB(\d+)\u0000/g, (_, i) => blocks[Number(i)]);
  return md.trim();
}

export function exportHtmlDocument(title, bodyHtml, options = {}) {
  const safeTitle = escapeHtml(title || '未命名笔记');
  const subtitle = options.subtitle ? `<p class="document-subtitle">${escapeHtml(options.subtitle)}</p>` : '';
  const extraCss = String(options.css || '').replace(/<\/style/gi, '<\\/style');
  const baseCss = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", system-ui, -apple-system, sans-serif; color: #1f2937; background: #ffffff; margin: 0 auto; padding: 32px 28px; max-width: 840px; line-height: 1.75; font-size: 15px; }
h1, h2, h3, h4, h5, h6 { line-height: 1.35; margin: 1.4em 0 0.6em; font-weight: 600; color: #111827; break-after: avoid; page-break-after: avoid; }
h1 { font-size: 1.85em; } h2 { font-size: 1.45em; border-bottom: 1px solid #e5e7eb; padding-bottom: .25em; } h3 { font-size: 1.2em; }
.document-title { margin-top: 0; border-bottom: none; }
.document-subtitle { color: #6b7280; margin-top: -0.6em; margin-bottom: 1.5em; }
p { margin: 0.7em 0; }
a { color: #1d4ed8; text-decoration: underline; }
img { max-width: 100%; height: auto; }
table { border-collapse: collapse; width: 100%; margin: 1em 0; font-size: 0.95em; }
th, td { border: 1px solid #d1d5db; padding: 6px 10px; text-align: left; vertical-align: top; }
th { background: #f3f4f6; font-weight: 600; }
pre { background: #f6f8fa; border: 1px solid #e5e7eb; border-radius: 6px; padding: 12px 14px; overflow-x: auto; font-family: Consolas, "Courier New", monospace; font-size: 0.9em; line-height: 1.55; white-space: pre-wrap; break-inside: avoid; }
code { font-family: Consolas, "Courier New", monospace; background: #f3f4f6; padding: 0.15em 0.35em; border-radius: 4px; font-size: 0.92em; }
pre code { background: transparent; padding: 0; font-size: inherit; }
blockquote { margin: 1em 0; padding: 4px 16px; border-left: 4px solid #9ca3af; background: #f9fafb; color: #4b5563; }
blockquote.callout { border-left-color: #2563eb; background: #eff6ff; }
blockquote.callout-warning, blockquote.callout-caution { border-left-color: #d97706; background: #fffbeb; }
blockquote.callout-tip { border-left-color: #059669; background: #ecfdf5; }
.callout-title { font-weight: 700; margin: 0.3em 0; color: #111827; }
ul, ol { padding-left: 1.6em; margin: 0.6em 0; }
li.task-item { list-style: none; margin-left: -1.2em; }
li.task-item input[type="checkbox"] { margin-right: 0.5em; }
details { border: 1px solid #e5e7eb; border-radius: 6px; padding: 8px 12px; margin: 1em 0; }
summary { font-weight: 600; cursor: pointer; }
.details-body { margin-top: 8px; }
hr { border: none; border-top: 1px solid #d1d5db; margin: 1.8em 0; }
mark { background: #fef08a; padding: 0 2px; }
.math { font-family: "Cambria Math", "Times New Roman", serif; }
.math-block { text-align: center; margin: 1em 0; overflow-x: auto; }
.export-note { margin-bottom: 2em; }
.export-note + .export-note { border-top: 2px solid #e5e7eb; padding-top: 1.5em; }
@page { size: A4; margin: 16mm; }
@media print { body { max-width: none; padding: 0; } pre, table, blockquote { break-inside: avoid; } a { color: inherit; } }
`;
  const headerBlock = options.combined
    ? subtitle
    : `<header class="export-header"><h1 class="document-title">${safeTitle}</h1>${subtitle}</header>`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safeTitle}</title><style>${baseCss}</style>${extraCss ? `<style>${extraCss}</style>` : ''}</head><body>${headerBlock}${bodyHtml || ''}</body></html>`;
}
