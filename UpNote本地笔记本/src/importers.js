import path from 'node:path';
import { unzipSync } from './zip.js';
import { docxToMarkdown } from './docx.js';
import { htmlToMarkdown, decodeHtmlEntities } from './markdown.js';

const MAX_TEXT_CHARS = 2_000_000;

function stripBom(str) {
  return str.charCodeAt(0) === 0xfeff ? str.slice(1) : str;
}

function baseNameNoExt(filename) {
  const base = path.basename(String(filename || '').replace(/\\/g, '/'));
  const idx = base.lastIndexOf('.');
  return (idx > 0 ? base.slice(0, idx) : base).trim() || '未命名笔记';
}

function extOf(filename) {
  const base = String(filename || '').toLowerCase();
  const m = base.match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

function detectFormat(filename, format) {
  const f = String(format || 'auto').toLowerCase().replace(/^\./, '');
  if (f !== 'auto' && f !== '') {
    if (f === 'markdown') return 'md';
    if (f === 'htm') return 'html';
    return f;
  }
  const ext = extOf(filename);
  const map = { md: 'md', markdown: 'md', txt: 'txt', html: 'html', htm: 'html', doc: 'doc', docx: 'docx', zip: 'zip', enex: 'enex', json: 'json' };
  return map[ext] || '';
}

function normalizeTags(raw) {
  if (Array.isArray(raw)) {
    return raw.map((t) => (typeof t === 'string' ? t.trim() : String(t?.name ?? '').trim())).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function parseScalar(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1);
    const items = [];
    let cur = '';
    let quote = '';
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (quote) {
        cur += ch;
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
      } else if (ch === ',') {
        if (cur.trim()) items.push(parseScalar(cur));
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) items.push(parseScalar(cur));
    return items;
  }
  if (s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  return s;
}

function parseYamlFrontmatter(block) {
  const result = {};
  const lines = String(block || '').replace(/\r\n?/g, '\n').split('\n');
  let currentKey = null;
  for (const line of lines) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const listMatch = line.match(/^\s+-\s+(.*)$/);
    if (listMatch && currentKey && Array.isArray(result[currentKey])) {
      result[currentKey].push(parseScalar(listMatch[1]));
      continue;
    }
    const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (kv) {
      const key = kv[1];
      const val = kv[2];
      if (val === '' || val === '|' || val === '>') {
        if (val === '|' || val === '>') {
          result[key] = '';
        } else {
          result[key] = [];
          currentKey = key;
        }
      } else {
        result[key] = parseScalar(val);
        currentKey = null;
      }
      continue;
    }
    if (currentKey && Array.isArray(result[currentKey])) {
      // 忽略非列表续行
      continue;
    }
  }
  // 清理空数组形式的空值（如空 excerpt: 被当成 []）
  for (const k of Object.keys(result)) {
    if (Array.isArray(result[k]) && result[k].length === 0) result[k] = [];
  }
  return result;
}

function parseFrontmatterDocument(rawText, fallbackTitle) {
  let text = stripBom(String(rawText || '')).replace(/\r\n?/g, '\n');
  let meta = {};
  const fm = text.match(/^﻿?---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/);
  if (fm && !text.startsWith('---\n---')) {
    const block = fm[1];
    let parsed = null;
    try {
      const p = JSON.parse(block);
      if (p && typeof p === 'object' && !Array.isArray(p)) parsed = p;
    } catch {
      parsed = parseYamlFrontmatter(block);
    }
    if (parsed && typeof parsed === 'object') meta = parsed;
    text = text.slice(fm[0].length).replace(/^\n+/, '');
  }
  const title = (typeof meta.title === 'string' && meta.title.trim()) ? meta.title.trim() : fallbackTitle;
  const tags = normalizeTags(meta.tags ?? meta.tagNames ?? meta.tag);
  const excerpt = typeof meta.excerpt === 'string' ? meta.excerpt : (meta.description ? String(meta.description) : '');
  return {
    title,
    markdown: text.slice(0, MAX_TEXT_CHARS),
    tags,
    excerpt,
    metadata: meta,
  };
}

function buildMetaFromItem(item) {
  const pick = {};
  const keys = ['kind', 'status', 'slug', 'category', 'categoryName', 'notebookId', 'createdAt', 'updatedAt', 'publishAt', 'pinned', 'type', 'icon', 'color'];
  for (const k of keys) {
    if (item && item[k] !== undefined && item[k] !== null && typeof item[k] !== 'object') pick[k] = item[k];
  }
  if (item?.data && typeof item.data === 'object') {
    for (const k of ['kind', 'category', 'excerpt']) {
      if (item.data[k] !== undefined && pick[k] === undefined && typeof item.data[k] !== 'object') pick[k] = item.data[k];
    }
  }
  return pick;
}

async function parseByFormat(format, filename, buffer) {
  const fallbackTitle = baseNameNoExt(filename);

  switch (format) {
    case 'md': {
      const text = stripBom(buffer.toString('utf8'));
      const item = parseFrontmatterDocument(text, fallbackTitle);
      return { items: [item], skipped: [] };
    }
    case 'txt': {
      const text = stripBom(buffer.toString('utf8'));
      const firstLine = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
      const title = firstLine && Array.from(firstLine).length <= 80 ? firstLine : fallbackTitle;
      return { items: [{ title, markdown: text.slice(0, MAX_TEXT_CHARS), tags: [], excerpt: '', metadata: {} }], skipped: [] };
    }
    case 'html': {
      const html = stripBom(buffer.toString('utf8'));
      let title = '';
      const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
      if (titleMatch) title = decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, '')).trim();
      if (!title) {
        const h1Match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i);
        if (h1Match) title = decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, '')).trim();
      }
      if (!title) title = fallbackTitle;
      const markdown = htmlToMarkdown(html).slice(0, MAX_TEXT_CHARS);
      return { items: [{ title, markdown, tags: [], excerpt: '', metadata: {} }], skipped: [] };
    }
    case 'doc': {
      const { default: WordExtractor } = await import('word-extractor');
      const doc = await new WordExtractor().extract(buffer);
      const markdown = doc.getBody().replace(/\r\n?/g, '\n').trim();
      if (!markdown) throw new Error('没有可提取的 Word 正文');
      if (markdown.length > MAX_TEXT_CHARS) throw new Error('Word 正文过长，请分段导入');
      return { items: [{ title: fallbackTitle, markdown, tags: [], metadata: {} }], skipped: [] };
    }
    case 'docx': {
      const { title, markdown } = await docxToMarkdown(buffer);
      return {
        items: [{ title: title || fallbackTitle, markdown: markdown.slice(0, MAX_TEXT_CHARS), tags: [], excerpt: '', metadata: {} }],
        skipped: [],
      };
    }
    case 'enex': {
      const raw = stripBom(buffer.toString('utf8'));
      if (/<!\s*DOCTYPE|<!\s*ENTITY/i.test(raw)) {
        throw new Error('ENEX 文件包含不允许的 DOCTYPE 或 ENTITY 声明');
      }
      const noteRe = /<note\b[^>]*>([\s\S]*?)<\/note\s*>/gi;
      const items = [];
      let m;
      const readTag = (block, tag) => {
        const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'i');
        const mm = block.match(re);
        return mm ? mm[1] : '';
      };
      const decodeCdata = (rawInner) => {
        if (rawInner.includes('<![CDATA[')) {
          let out = '';
          const re = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
          let cm;
          let lastIdx = 0;
          while ((cm = re.exec(rawInner)) !== null) {
            out += decodeXmlEntities(rawInner.slice(lastIdx, cm.index));
            out += cm[1];
            lastIdx = re.lastIndex;
          }
          out += decodeXmlEntities(rawInner.slice(lastIdx));
          return out;
        }
        return decodeXmlEntities(rawInner);
      };

      while ((m = noteRe.exec(raw)) !== null) {
        const block = m[1];
        const title = decodeXmlEntities(readTag(block, 'title')).trim() || fallbackTitle;
        const tags = [];
        const tagRe = /<tag\b[^>]*>([\s\S]*?)<\/tag\s*>/gi;
        let tm;
        while ((tm = tagRe.exec(block)) !== null) {
          const t = decodeXmlEntities(tm[1]).trim();
          if (t) tags.push(t);
        }
        let content = decodeCdata(readTag(block, 'content'));
        // 处理 Evernote XML 声明与 en-note 外层包装
        content = content.replace(/<\?xml[\s\S]*?\?>/g, '').trim();
        const enNote = content.match(/<en-note\b[^>]*>([\s\S]*?)<\/en-note\s*>/i);
        if (enNote) content = enNote[1];
        content = content
          .replace(/<en-todo\b([^>]*)\/?>/gi, (_, attrs) => (/checked\s*=\s*["']true["']/i.test(attrs) ? '<input type="checkbox" checked>' : '<input type="checkbox">'))
          .replace(/<\/?en-(?:todo|note|media)\b[^>]*>/gi, '');
        const markdown = htmlToMarkdown(content).slice(0, MAX_TEXT_CHARS);
        const metadata = {};
        const created = decodeXmlEntities(readTag(block, 'created')).trim();
        const updated = decodeXmlEntities(readTag(block, 'updated')).trim();
        if (created) metadata.created = created;
        if (updated) metadata.updated = updated;
        items.push({ title, markdown, tags, excerpt: '', metadata });
      }
      if (!items.length) throw new Error('ENEX 文件中未解析到任何笔记');
      return { items, skipped: [] };
    }
    case 'json': {
      const text = stripBom(buffer.toString('utf8'));
      let json;
      try { json = JSON.parse(text); } catch (err) { throw new Error(`JSON 解析失败：${err.message}`); }
      const arr = Array.isArray(json)
        ? json
        : Array.isArray(json?.notes) ? json.notes
          : Array.isArray(json?.library?.notes) ? json.library.notes
            : null;
      if (!arr) throw new Error('无法识别的 JSON 备份格式：未找到 notes 数组或笔记列表');
      const items = [];
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        const rawBody = item.body ?? item.markdown ?? item.data?.body ?? '';
        const title = String(item.title ?? item.name ?? '未命名笔记');
        const tags = Array.isArray(item.tags)
          ? item.tags.map((t) => (typeof t === 'string' ? t : String(t?.name || ''))).filter(Boolean)
          : Array.isArray(item.tagNames) ? item.tagNames.map(String).filter(Boolean)
            : normalizeTags(item.tags);
        items.push({
          title: title || '未命名笔记',
          markdown: String(rawBody || '').slice(0, MAX_TEXT_CHARS),
          tags,
          excerpt: typeof item.excerpt === 'string' ? item.excerpt : '',
          metadata: buildMetaFromItem(item),
        });
      }
      return { items, skipped: [] };
    }
    case 'zip': {
      const files = unzipSync(buffer);
      const items = [];
      const skipped = [];
      const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of sorted) {
        const normName = entry.name.replace(/\\/g, '/');
        if (!normName || normName.endsWith('/')) continue;
        const segments = normName.split('/');
        if (segments[0] === '__MACOSX' || segments.some((s) => s.startsWith('.'))) continue;
        const base = segments[segments.length - 1];
        if (base.toLowerCase() === 'manifest.json') continue;
        if (segments[0] === 'Files') continue; // Files 下为附件目录

        const ext = extOf(base);
        const map = { md: 'md', markdown: 'md', txt: 'txt', html: 'html', htm: 'html', doc: 'doc', docx: 'docx' };
        const subFormat = map[ext];
        if (!subFormat) continue; // 其它非文档附件忽略

        try {
          const sub = await parseByFormat(subFormat, base, entry.data);
          // 若子路径有干净的单层目录，可附加目录标签（排除根目录）
          items.push(...sub.items);
          if (sub.skipped.length) {
            for (const s of sub.skipped) skipped.push({ name: normName, reason: s.reason });
          }
        } catch (err) {
          skipped.push({ name: normName, reason: err?.message || String(err) });
        }
      }
      return { items, skipped };
    }
    default:
      throw new Error(`不支持的导入格式：${format || '(未知)'}（文件：${filename}）`);
  }
}

function decodeXmlEntities(str) {
  return String(str ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, ent) => {
    if (ent[0] === '#') {
      const hex = ent[1] === 'x' || ent[1] === 'X';
      const code = Number.parseInt(ent.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return m;
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[ent] ?? m;
  });
}

export async function parseImport({ filename = '', buffer, format = 'auto' } = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? '', 'utf8');
  const fmt = detectFormat(filename, format);
  if (!fmt) {
    return { items: [], skipped: [{ name: filename || '导入文件', reason: `无法识别的文件扩展名：${filename}` }] };
  }
  try {
    return await parseByFormat(fmt, filename, buf);
  } catch (err) {
    return { items: [], skipped: [{ name: filename || fmt, reason: err?.message || String(err) }] };
  }
}

function extractMetaContent(html) {
  const metas = String(html || '').match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metas) {
    const attrs = {};
    const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let m;
    while ((m = re.exec(tag)) !== null) {
      const key = m[1].toLowerCase();
      attrs[key] = decodeHtmlEntities(m[3] ?? m[4] ?? m[5] ?? '');
    }
    const prop = (attrs.property || attrs.name || '').toLowerCase();
    if (prop === 'og:title' && attrs.content) return attrs.content.trim();
  }
  return '';
}

function longestTagInner(html, tagName) {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}\\s*>`, 'gi');
  let best = '';
  let m;
  while ((m = re.exec(html)) !== null) {
    if (m[1].length > best.length) best = m[1];
  }
  return best;
}

function approxTextLen(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;
}

export function clipHtmlToMarkdown(html, sourceUrl = '') {
  const raw = String(html || '');
  const bodyMatch = raw.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i);
  const bodyHtml = bodyMatch ? bodyMatch[1] : raw;
  const bodyTextLen = approxTextLen(bodyHtml);

  const articleHtml = longestTagInner(bodyHtml, 'article');
  const mainHtml = longestTagInner(bodyHtml, 'main');
  let candidate = articleHtml.length >= mainHtml.length ? articleHtml : mainHtml;
  if (!candidate) candidate = '';
  const candTextLen = approxTextLen(candidate);

  let contentHtml = candTextLen > 0 && (bodyTextLen === 0 || candTextLen >= bodyTextLen * 0.2)
    ? candidate
    : bodyHtml;

  for (let pass = 0; pass < 2; pass++) {
    contentHtml = contentHtml.replace(/<(script|style|noscript|nav|footer|header|aside)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  }
  contentHtml = contentHtml.replace(/<!--[\s\S]*?-->/g, '');

  let title = extractMetaContent(raw);
  if (!title) {
    const tm = raw.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
    if (tm) title = decodeHtmlEntities(tm[1].replace(/<[^>]+>/g, '')).trim();
  }
  if (!title) {
    const h1 = raw.match(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/i);
    if (h1) title = decodeHtmlEntities(h1[1].replace(/<[^>]+>/g, '')).trim();
  }
  title = title.replace(/\s+/g, ' ').trim();

  const markdown = htmlToMarkdown(contentHtml).trim();
  let cleanUrl = '';
  try {
    const u = new URL(String(sourceUrl || '').trim());
    if (u.protocol === 'http:' || u.protocol === 'https:') cleanUrl = u.href;
  } catch {
    cleanUrl = '';
  }

  let finalMarkdown = markdown;
  if (cleanUrl) {
    finalMarkdown = `${markdown ? markdown + '\n\n' : ''}---\n> 来源：[${cleanUrl}](${cleanUrl}) · 剪藏于 ${new Date().toISOString()}`;
  }
  return { title: title || '网页剪藏', markdown: finalMarkdown };
}
