import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { zipSync } from './zip.js';
import { markdownToDocx } from './docx.js';
import { renderPdf } from './pdf.js';
import { renderMarkdown, markdownToPlainText, exportHtmlDocument, escapeHtml } from './markdown.js';

const MIME_MAP = {
  md: 'text/markdown;charset=utf-8',
  txt: 'text/plain;charset=utf-8',
  html: 'text/html;charset=utf-8',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  zip: 'application/zip',
};

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeAttrEntities(str) {
  return String(str ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => {
      try { return String.fromCodePoint(Number(n)); } catch { return _; }
    })
    .replace(/&amp;/g, '&');
}

function safeBaseName(rawTitle) {
  let s = String(rawTitle ?? '')
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  s = Array.from(s).slice(0, 80).join('');
  return s || '未命名笔记';
}

function safeFileNameWithExt(rawName, fallbackExt = '') {
  let s = safeBaseName(rawName || '');
  if (!s || s === '未命名笔记') s = `attachment${fallbackExt}`;
  return s;
}

function uniqueName(base, usedSet, ext = '') {
  let candidate = `${base}${ext}`;
  let n = 2;
  while (usedSet.has(candidate.toLowerCase())) {
    candidate = `${base}-${n++}${ext}`;
  }
  usedSet.add(candidate.toLowerCase());
  return candidate;
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return tags.map((t) => (typeof t === 'string' ? t : t?.name)).filter((t) => typeof t === 'string' && t.length > 0);
}

function noteFrontmatter(note, tags) {
  const meta = {
    title: note.title || '未命名笔记',
    slug: note.slug ?? undefined,
    kind: note.kind ?? undefined,
    status: note.status ?? undefined,
    tags,
    category: note.categoryName ?? note.category ?? undefined,
    excerpt: note.excerpt ?? undefined,
    updated: note.updatedAt ?? undefined,
    publish_at: note.publishAt ?? undefined,
    pinned: note.pinned ?? undefined,
  };
  return `---\n${JSON.stringify(meta)}\n---\n\n`;
}

function isImageAttachment(att) {
  if (!att) return false;
  if (typeof att.mime === 'string' && att.mime.toLowerCase().startsWith('image/')) return true;
  const name = String(att.name || '');
  return /\.(png|jpe?g|gif|webp|bmp|ico)$/i.test(name);
}

function toDataUri(att) {
  const ext = String(att.name || '').split('.').pop().toLowerCase();
  const fallbackMime = ext === 'png' ? 'image/png' : (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'application/octet-stream';
  const mime = att.mime || fallbackMime;
  const buf = Buffer.isBuffer(att.data) ? att.data : Buffer.from(att.data || '');
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function replaceAttachmentTokens(text, resolveId) {
  return String(text ?? '').replace(/attachment:\/\/([^\s)"'<>\]\[]+)/g, (full, id) => {
    const r = resolveId(id);
    return r !== undefined && r !== null ? r : full;
  });
}

function loadKatex(context) {
  const dir = import.meta.dirname || path.dirname(fileURLToPath(import.meta.url));
  const katexPath = context.katexPath || path.resolve(dir, '../vendor/katex/katex.min.js');
  try {
    if (!fs.existsSync(katexPath)) return null;
    const require = createRequire(import.meta.url);
    try {
      const loaded = require(katexPath);
      const katex = loaded?.default || loaded;
      if (katex && typeof katex.renderToString === 'function') return katex;
    } catch {
      // package.json 为 type:module 时 .js 的 UMD 会被当作 ESM，改用 CommonJS 沙箱加载
    }
    const code = fs.readFileSync(katexPath, 'utf8');
    const mod = { exports: {} };
    const runner = new Function('module', 'exports', `${code}\n;return module.exports;`);
    const loaded = runner(mod, mod.exports) || mod.exports;
    const katex = loaded?.default || loaded;
    if (katex && typeof katex.renderToString === 'function') return katex;
  } catch {
    // KaTeX 不可用时保留 TeX 文本
  }
  return null;
}

function renderMathInHtml(html, katex) {
  if (!katex) return html;
  return String(html || '').replace(/<(span|div)\s+([^>]*\bclass="[^"]*\bmath\b[^"]*"[^>]*)>([\s\S]*?)<\/\1>/g, (full, tag, attrs) => {
    const m = attrs.match(/\bdata-tex="([^"]*)"/);
    if (!m) return full;
    const tex = decodeAttrEntities(m[1]);
    const displayMode = tag.toLowerCase() === 'div';
    try {
      const rendered = katex.renderToString(tex, { displayMode, output: 'mathml', throwOnError: false });
      return displayMode ? rendered : rendered;
    } catch {
      return full;
    }
  });
}

function formatNoteMetaLine(note, tags) {
  const parts = [];
  if (tags.length) parts.push(`标签：${tags.map(escapeHtml).join('、')}`);
  if (note.categoryName) parts.push(`分类：${escapeHtml(note.categoryName)}`);
  if (note.updatedAt) parts.push(`更新：${escapeHtml(String(note.updatedAt))}`);
  return parts.length ? `<p class="export-meta" style="color:#6b7280;font-size:13px">${parts.join(' · ')}</p>` : '';
}

export async function buildExports(options = {}, context = {}) {
  const format = String(options.format || 'md').toLowerCase();
  const allowed = new Set(['md', 'pdf', 'docx', 'txt', 'html', 'zip']);
  if (!allowed.has(format)) throw new Error(`不支持的导出格式：${options.format}`);

  const combine = options.combine === true;
  const includeMetadata = options.includeMetadata !== false;
  const includeAttachments = options.includeAttachments !== false;
  const pageSize = options.pageSize || 'A4';
  const notes = Array.isArray(context.notes) ? context.notes : [];
  const getAttachment = typeof context.getAttachment === 'function' ? context.getAttachment : null;
  const mime = MIME_MAP[format];
  const katex = loadKatex(context);

  // 预取附件（带缓存）
  const attachmentCache = new Map();
  const fetchAttachment = async (id) => {
    const key = String(id);
    if (attachmentCache.has(key)) return attachmentCache.get(key);
    let att = null;
    if (getAttachment) {
      try { att = await getAttachment(key); } catch { att = null; }
    }
    if (att && att.data && !Buffer.isBuffer(att.data)) {
      att = { ...att, data: Buffer.from(att.data) };
    }
    attachmentCache.set(key, att || null);
    return att || null;
  };

  // 收集正文中引用的附件 ID
  const referencedIds = new Set();
  for (const note of notes) {
    const body = String(note?.body || '');
    const re = /attachment:\/\/([^\s)"'<>\]\[]+)/g;
    let m;
    while ((m = re.exec(body)) !== null) referencedIds.add(m[1]);
  }
  for (const id of referencedIds) await fetchAttachment(id);

  // 为附件生成去重后的 Files/<文件名> 相对路径
  const fileRelPathById = new Map();
  const filesEntries = [];
  const usedFileNames = new Set();
  for (const id of referencedIds) {
    const att = attachmentCache.get(id);
    if (!att) continue;
    const safeName = safeFileNameWithExt(att.name || `attachment-${id}`);
    const extMatch = safeName.match(/(\.[a-zA-Z0-9]{1,10})$/);
    const ext = extMatch ? extMatch[1] : '';
    const stem = ext ? safeName.slice(0, -ext.length) : safeName;
    const uniqueFile = uniqueName(stem, usedFileNames, ext);
    const relPath = `Files/${uniqueFile}`;
    fileRelPathById.set(id, relPath);
    filesEntries.push({
      path: relPath,
      name: uniqueFile,
      mime: att.mime || 'application/octet-stream',
      data: att.data,
    });
  }

  // 笔记基础文件名去重
  const usedNoteNames = new Set();
  const noteBaseNames = notes.map((n) => uniqueName(safeBaseName(n?.title), usedNoteNames, ''));

  const rewriteMarkdownAttachments = (md, mode) => replaceAttachmentTokens(md, (id) => {
    const att = attachmentCache.get(id);
    if (!att) return null;
    if (mode === 'files') {
      if (!includeAttachments) return null;
      const rel = fileRelPathById.get(id);
      return rel ? encodeURI(rel) : null;
    }
    if (mode === 'data') {
      return isImageAttachment(att) ? toDataUri(att) : null;
    }
    return null;
  });

  const renderNoteBodyHtml = (note, mode) => {
    const md = mode === 'files' ? rewriteMarkdownAttachments(note?.body || '', 'files') : (note?.body || '');
    const rendered = renderMarkdown(md);
    let html = rendered.html;
    html = renderMathInHtml(html, katex);
    if (mode === 'data') {
      html = html.replace(/(src|href)="attachment:\/\/([^"]+)"/g, (full, attr, rawId) => {
        const att = attachmentCache.get(rawId);
        if (!att) return full;
        if (isImageAttachment(att)) return `${attr}="${toDataUri(att)}"`;
        return full;
      });
    }
    return html;
  };

  const entries = [];
  const allFetchedAttachments = [...attachmentCache.entries()]
    .filter(([, att]) => att && Buffer.isBuffer(att.data))
    .map(([id, att]) => ({ id, name: att.name, mime: att.mime, data: att.data }));

  const pushNoteFile = (fileName, contentStrOrBuf) => {
    const data = Buffer.isBuffer(contentStrOrBuf) ? contentStrOrBuf : Buffer.from(contentStrOrBuf, 'utf8');
    entries.push({ path: fileName, name: fileName, mime, data });
    return { name: fileName, mime, data };
  };

  const makeZipDownload = () => ({
    name: 'UpNote导出.zip',
    mime: 'application/zip',
    data: zipSync(entries.map((e) => ({ name: e.path, data: e.data }))),
  });

  const docTitleForCombine = notes.length === 1 ? (notes[0]?.title || 'UpNote导出') : 'UpNote导出';
  const docBaseForCombine = notes.length === 1 ? noteBaseNames[0] : uniqueName('UpNote合并导出', usedNoteNames, '');

  if (format === 'zip') {
    const mdEntries = [];
    notes.forEach((n, i) => {
      const tags = normalizeTags(n?.tags);
      const body = rewriteMarkdownAttachments(n?.body || '', 'files');
      const fileName = `${noteBaseNames[i]}.md`;
      const content = (includeMetadata ? noteFrontmatter(n || {}, tags) : noteFrontmatter(n || {}, tags)) + body;
      mdEntries.push({ path: fileName, name: fileName, mime: MIME_MAP.md, data: Buffer.from(content, 'utf8') });
    });
    entries.push(...mdEntries);
    if (includeAttachments) entries.push(...filesEntries);
    const manifest = {
      version: 1,
      exportedAt: new Date().toISOString(),
      count: notes.length,
      notes: notes.map((n, i) => ({
        id: n?.id,
        title: n?.title || '未命名笔记',
        slug: n?.slug,
        kind: n?.kind,
        status: n?.status,
        tags: normalizeTags(n?.tags),
        category: n?.categoryName,
        file: `${noteBaseNames[i]}.md`,
      })),
    };
    entries.push({ path: 'manifest.json', name: 'manifest.json', mime: 'application/json;charset=utf-8', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') });
    return { entries, download: makeZipDownload(), count: notes.length };
  }

  if (format === 'md') {
    if (combine) {
      const parts = notes.map((n) => {
        const tags = normalizeTags(n?.tags);
        const body = rewriteMarkdownAttachments(n?.body || '', 'files');
        return (includeMetadata ? noteFrontmatter(n || {}, tags) : '') + body;
      });
      const single = pushNoteFile(`${docBaseForCombine}.md`, parts.join('\n\n---\n\n'));
      if (includeAttachments) entries.push(...filesEntries);
      return { entries, download: single, count: notes.length };
    }
    let singleDownload = null;
    notes.forEach((n, i) => {
      const tags = normalizeTags(n?.tags);
      const body = rewriteMarkdownAttachments(n?.body || '', 'files');
      const content = (includeMetadata ? noteFrontmatter(n || {}, tags) : '') + body;
      const f = pushNoteFile(`${noteBaseNames[i]}.md`, content);
      if (!singleDownload) singleDownload = f;
    });
    if (includeAttachments) entries.push(...filesEntries);
    const download = notes.length === 1 ? singleDownload : makeZipDownload();
    return { entries, download, count: notes.length };
  }

  if (format === 'txt') {
    let singleDownload = null;
    if (combine) {
      const text = notes.map((n) => markdownToPlainText(n?.body || '')).join('\n\n---\n\n');
      const f = pushNoteFile(`${docBaseForCombine}.txt`, text);
      return { entries, download: f, count: notes.length };
    }
    notes.forEach((n, i) => {
      const text = markdownToPlainText(n?.body || '');
      const f = pushNoteFile(`${noteBaseNames[i]}.txt`, text);
      if (!singleDownload) singleDownload = f;
    });
    const download = notes.length === 1 ? singleDownload : makeZipDownload();
    return { entries, download, count: notes.length };
  }

  if (format === 'html') {
    if (combine) {
      const articles = notes.map((n) => {
        const tags = normalizeTags(n?.tags);
        const titleHtml = includeMetadata || notes.length > 1 ? `<h1>${escapeHtml(n?.title || '未命名笔记')}</h1>` : '';
        const metaHtml = includeMetadata ? formatNoteMetaLine(n || {}, tags) : '';
        return `<article class="export-note">${titleHtml}${metaHtml}${renderNoteBodyHtml(n || {}, 'data')}</article>`;
      });
      const htmlDoc = exportHtmlDocument(docTitleForCombine, articles.join('\n'), { combined: true });
      const f = pushNoteFile(`${docBaseForCombine}.html`, htmlDoc);
      return { entries, download: f, count: notes.length };
    }
    let singleDownload = null;
    notes.forEach((n, i) => {
      const tags = normalizeTags(n?.tags);
      const metaHtml = includeMetadata ? formatNoteMetaLine(n || {}, tags) : '';
      const htmlBody = metaHtml + renderNoteBodyHtml(n || {}, 'files');
      const htmlDoc = exportHtmlDocument(n?.title || '未命名笔记', htmlBody, { combined: false });
      const f = pushNoteFile(`${noteBaseNames[i]}.html`, htmlDoc);
      if (!singleDownload) singleDownload = f;
    });
    if (includeAttachments) entries.push(...filesEntries);
    const download = notes.length === 1 ? singleDownload : makeZipDownload();
    return { entries, download, count: notes.length };
  }

  if (format === 'pdf') {
    const makeNoteHtml = (n, isPart) => {
      const tags = normalizeTags(n?.tags);
      const titleHtml = includeMetadata ? `<h1>${escapeHtml(n?.title || '未命名笔记')}</h1>` : '';
      const metaHtml = includeMetadata ? formatNoteMetaLine(n || {}, tags) : '';
      const bodyHtml = renderNoteBodyHtml(n || {}, 'data');
      if (isPart && notes.length > 1) {
        return `<article class="export-note" style="page-break-before: always; break-before: page;">${titleHtml}${metaHtml}${bodyHtml}</article>`;
      }
      return `${titleHtml}${metaHtml}${bodyHtml}`;
    };
    if (combine) {
      const articles = notes.map((n, i) => {
        const tags = normalizeTags(n?.tags);
        const titleHtml = includeMetadata || notes.length > 1 ? `<h1>${escapeHtml(n?.title || '未命名笔记')}</h1>` : '';
        const metaHtml = includeMetadata ? formatNoteMetaLine(n || {}, tags) : '';
        const style = i > 0 ? ' style="page-break-before: always; break-before: page;"' : '';
        return `<article class="export-note"${style}>${titleHtml}${metaHtml}${renderNoteBodyHtml(n || {}, 'data')}</article>`;
      });
      const htmlDoc = exportHtmlDocument(docTitleForCombine, articles.join('\n'), { combined: true });
      const pdfBuf = await renderPdf(htmlDoc, { workDir: context.workDir, pageSize });
      const f = pushNoteFile(`${docBaseForCombine}.pdf`, pdfBuf);
      return { entries, download: f, count: notes.length };
    }
    let singleDownload = null;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i] || {};
      const htmlDoc = exportHtmlDocument(n.title || '未命名笔记', makeNoteHtml(n, false), { combined: false });
      const pdfBuf = await renderPdf(htmlDoc, { workDir: context.workDir, pageSize });
      const f = pushNoteFile(`${noteBaseNames[i]}.pdf`, pdfBuf);
      if (!singleDownload) singleDownload = f;
    }
    const download = notes.length === 1 ? singleDownload : makeZipDownload();
    return { entries, download, count: notes.length };
  }

  if (format === 'docx') {
    let singleDownload = null;
    if (combine) {
      const docBuf = await markdownToDocx(includeMetadata ? docTitleForCombine : '', '', {
        combineItems: notes.map((n) => ({ title: n?.title || '未命名笔记', markdown: String(n?.body || '') })),
        attachments: includeAttachments ? allFetchedAttachments : [],
      });
      const f = pushNoteFile(`${docBaseForCombine}.docx`, docBuf);
      return { entries, download: f, count: notes.length };
    }
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i] || {};
      const docBuf = await markdownToDocx(includeMetadata ? (n.title || '未命名笔记') : '', String(n.body || ''), {
        attachments: includeAttachments ? allFetchedAttachments : [],
      });
      const f = pushNoteFile(`${noteBaseNames[i]}.docx`, docBuf);
      if (!singleDownload) singleDownload = f;
    }
    const download = notes.length === 1 ? singleDownload : makeZipDownload();
    return { entries, download, count: notes.length };
  }

  throw new Error(`未实现的导出格式：${format}`);
}
