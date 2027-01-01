import { parseDownloadFilename } from './utils.js';

export class ApiError extends Error {
  constructor(status, message, data) {
    super(message || `请求失败 (${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

// 普通请求遇到 423 时通知界面上锁，锁定与解锁请求自行处理错误，避免重复弹窗。
let lockHandler = null;
export function setAppLockHandler(fn) { lockHandler = fn; }

function buildUrl(path, query) {
  // 这是笔记本本机服务的地址。排查读写先查 src/server.js 的对应路由，涉及博客同步时再追到远端。
  const full = path.startsWith('/local-api') ? path : `/local-api${path.startsWith('/') ? '' : '/'}${path}`;
  if (!query) return full;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `${full}?${s}` : full;
}

export async function api(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { ...(options.headers || {}) };
  headers['X-Requested-With'] = 'XMLHttpRequest';
  let body;
  // 上传附件时要保留原始文件字节。普通表单数据才进入下面的 JSON 编码分支。
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    if (!headers['Content-Type'] && options.contentType) headers['Content-Type'] = options.contentType;
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(buildUrl(path, options.query), {
      method,
      credentials: 'same-origin',
      headers,
      body,
      signal: options.signal,
    });
  } catch (err) {
    throw new ApiError(0, `无法连接本地服务：${err.message || err}`, null);
  }
  const contentType = res.headers.get('content-type') || '';
  if (options.rawResponse) {
    if (!res.ok) {
      let data = null;
      try { data = contentType.includes('json') ? await res.json() : { message: await res.text() }; } catch (_) { data = null; }
      if (res.status === 423 && data && data.locked && lockHandler && !path.includes('/lock/')) lockHandler(data);
      throw new ApiError(res.status, (data && data.message) || `请求失败 (${res.status})`, data);
    }
    return res;
  }
  let data = null;
  if (res.status !== 204) {
    if (contentType.includes('json')) {
      try { data = await res.json(); } catch (_) { data = null; }
    } else {
      const text = await res.text();
      try { data = JSON.parse(text); } catch (_) { data = text ? { message: text.slice(0, 500) } : null; }
    }
  }
  if (!res.ok) {
    if (res.status === 423 && data && data.locked !== false && lockHandler && !path.includes('/lock/')) {
      lockHandler(data);
    }
    throw new ApiError(res.status, (data && (data.message || data.error)) || `请求失败 (${res.status})`, data);
  }
  return data;
}

export async function downloadExport(payload, fallbackName = 'upnote-export') {
  const res = await api('/export', { method: 'POST', body: { ...payload, saveToFolder: false }, rawResponse: true });
  const filename = parseDownloadFilename(res.headers.get('content-disposition'), fallbackName);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
  return filename;
}

export function rawFileRequest(path, file) {
  return api(path, {
    method: 'POST',
    rawBody: file,
    contentType: file.type || 'application/octet-stream',
  });
}
