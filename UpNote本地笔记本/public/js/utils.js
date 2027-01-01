export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeAttr(value) {
  return escapeHtml(value);
}

const dateTimeFmt = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
const timeFmt = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const shortTimeFmt = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

export function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return dateTimeFmt.format(d).replace(/\//g, '-');
}

export function formatTime(value, withSeconds = false) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return (withSeconds ? timeFmt : shortTimeFmt).format(d);
}

export function toLocalDatetimeInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalDatetimeInput(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function formatSize(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function debounce(fn, wait = 300) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; fn(...args); }, wait);
  };
  wrapped.cancel = () => { clearTimeout(timer); timer = null; };
  wrapped.flush = (...args) => { clearTimeout(timer); timer = null; fn(...args); };
  return wrapped;
}

export function uid() {
  return globalThis.crypto?.randomUUID?.() || `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function countWords(text) {
  const s = String(text || '');
  const cjk = (s.match(/[一-鿿぀-ヿ가-힯]/g) || []).length;
  const words = (s.replace(/[一-鿿぀-ヿ가-힯]/g, ' ').match(/[A-Za-z0-9_'-]+/g) || []).length;
  return cjk + words;
}

export function readingMinutes(words) {
  return Math.max(1, Math.ceil((Number(words) || 0) / 400));
}

export async function copyText(text) {
  const value = String(text ?? '');
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch (_) { /* fallback below */ }
  const ta = document.createElement('textarea');
  ta.value = value;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
  ta.remove();
  return ok;
}

export function parseDownloadFilename(disposition, fallback = 'export') {
  const cd = String(disposition || '');
  const utf8 = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8) {
    try { return decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, '')); } catch (_) { /* ignore */ }
  }
  const plain = cd.match(/filename\s*=\s*"([^"]+)"/i) || cd.match(/filename\s*=\s*([^;]+)/i);
  if (plain) return plain[1].trim().replace(/^"|"$/g, '');
  return fallback;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'download';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
}

export function isSafeHttpUrl(url) {
  return /^https?:\/\//i.test(String(url || '').trim());
}

export function preserveFocus(container, mutate) {
  const active = document.activeElement;
  const inside = active && container.contains(active);
  const key = inside ? (active.dataset.preserve || active.getAttribute('name') || active.dataset.role || '') : '';
  const start = inside && typeof active.selectionStart === 'number' ? active.selectionStart : null;
  const end = inside && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
  mutate();
  if (inside && key) {
    const candidates = container.querySelectorAll('[data-preserve], [name], [data-role]');
    for (const el of candidates) {
      const k = el.dataset.preserve || el.getAttribute('name') || el.dataset.role || '';
      if (k === key) {
        try {
          el.focus({ preventScroll: true });
          if (start !== null && typeof el.setSelectionRange === 'function') el.setSelectionRange(start, end);
        } catch (_) { /* ignore */ }
        break;
      }
    }
  }
}

export function setPath(obj, path, value) {
  const parts = Array.isArray(path) ? path : String(path).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (cur[key] == null || typeof cur[key] !== 'object') cur[key] = /^\d+$/.test(parts[i + 1]) ? [] : {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
}

export function lineDiff(oldText, newText, maxLines = 1200) {
  // Lightweight LCS line diff (bounded to keep UI responsive on huge notes).
  const a = String(oldText || '').split('\n').slice(0, maxLines);
  const b = String(newText || '').split('\n').slice(0, maxLines);
  const n = a.length; const m = b.length;
  if (n * m > 900000) {
    return [
      ...a.map((text) => ({ type: 'del', text })),
      ...b.map((text) => ({ type: 'add', text })),
    ];
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ type: 'same', text: a[i] }); i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: a[i] }); i += 1; }
    else { out.push({ type: 'add', text: b[j] }); j += 1; }
  }
  while (i < n) { out.push({ type: 'del', text: a[i] }); i += 1; }
  while (j < m) { out.push({ type: 'add', text: b[j] }); j += 1; }
  return out;
}

export function normalizeUploadErrorCode(code, status, fallbackCode = '') {
  if (code) return String(code);
  if (status === 503) return 'OFFLINE';
  if (status === 422) return 'VALIDATION_ERROR';
  if (status === 403) return 'FORBIDDEN';
  if (status === 409) return 'VERSION_CONFLICT';
  return fallbackCode || '';
}

export function uploadErrorCodeMeta(code, { context = 'modal' } = {}) {
  switch (code) {
    case 'VERSION_CONFLICT':
      return { label: context === 'panel' ? '版本不一致' : '版本与博客不一致', cls: 'err-badge-version' };
    case 'VALIDATION_ERROR':
      return { label: '不符合博客规则', cls: 'err-badge-validation' };
    case 'FORBIDDEN':
      return { label: '权限不足', cls: 'err-badge-forbidden' };
    case 'NOT_FOUND':
      return { label: context === 'panel' ? '博客已删除' : '博客端已删除', cls: 'err-badge-notfound' };
    case 'OFFLINE':
      return { label: '博客暂时不可达', cls: 'err-badge-offline' };
    default:
      return { label: code ? `上传错误（${code}）` : '上传未成功', cls: 'err-badge-generic' };
  }
}
