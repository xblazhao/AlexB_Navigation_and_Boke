import crypto from 'node:crypto';

export function uuid() {
  return crypto.randomUUID();
}

export function nowIso() {
  return new Date().toISOString();
}

export function deepClone(value) {
  if (value === undefined || value === null) return value;
  return JSON.parse(JSON.stringify(value));
}

export function stableNormalize(value) {
  if (Array.isArray(value)) return value.map(stableNormalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = stableNormalize(value[key]);
    }
    return out;
  }
  return value;
}

export function deepEqual(a, b) {
  return JSON.stringify(stableNormalize(a)) === JSON.stringify(stableNormalize(b));
}

export function slugify(text) {
  const s = String(text || '').trim().toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return s.slice(0, 70) || `item-${crypto.randomBytes(3).toString('hex')}`;
}

export function countWords(text) {
  const s = String(text || '');
  const cjk = (s.match(/[㐀-鿿豈-﫿]/g) || []).length;
  const latin = (s.replace(/[㐀-鿿豈-﫿]/g, ' ').match(/[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*/g) || []).length;
  return cjk + latin;
}

export function safeFilename(name, fallback = 'file') {
  let clean = String(name || '').replace(/[\\/]/g, '_').replace(/[\x00-\x1f<>:"|?*]/g, '_').trim();
  clean = pathBasename(clean);
  if (clean === '.' || clean === '..') clean = '';
  return clean.slice(0, 180) || fallback;
}

function pathBasename(s) {
  const idx = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return idx >= 0 ? s.slice(idx + 1) : s;
}

export function parseJson(text, fallback) {
  if (text === null || text === undefined) return fallback;
  try {
    const v = JSON.parse(text);
    return v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

export function lcsLines(aLines, bLines) {
  const n = aLines.length;
  const m = bLines.length;
  if (n * m > 4_000_000) {
    // Prefix/suffix trim fallback for very large files
    let start = 0;
    while (start < n && start < m && aLines[start] === bLines[start]) start++;
    let endA = n;
    let endB = m;
    while (endA > start && endB > start && aLines[endA - 1] === bLines[endB - 1]) {
      endA--;
      endB--;
    }
    const midA = aLines.slice(start, endA);
    const midB = bLines.slice(start, endB);
    const pairs = lcsPairsSmall(midA, midB);
    const all = [];
    for (let i = 0; i < start; i++) all.push([i, i]);
    for (const [x, y] of pairs) all.push([start + x, start + y]);
    for (let i = 0; i < n - endA; i++) all.push([endA + i, endB + i]);
    return all;
  }
  return lcsPairsSmall(aLines, bLines);
}

function lcsPairsSmall(a, b) {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return [];
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const idx = i * width + j;
      dp[idx] = a[i] === b[j]
        ? dp[(i + 1) * width + (j + 1)] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

export function diffLineList(oldText, newText, maxLines = 1000) {
  const a = String(oldText || '').split('\n').slice(0, maxLines * 2);
  const b = String(newText || '').split('\n').slice(0, maxLines * 2);
  const pairs = lcsLines(a, b);
  const out = [];
  let ai = 0;
  let bi = 0;
  for (const [x, y] of pairs) {
    while (ai < x) { out.push({ type: 'del', text: a[ai++] }); }
    while (bi < y) { out.push({ type: 'add', text: b[bi++] }); }
    out.push({ type: 'same', text: a[ai] });
    ai++; bi++;
  }
  while (ai < a.length) out.push({ type: 'del', text: a[ai++] });
  while (bi < b.length) out.push({ type: 'add', text: b[bi++] });
  return out.slice(0, maxLines);
}
