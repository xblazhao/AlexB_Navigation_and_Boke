export class HttpError extends Error {
  constructor(status, message, data = null) {
    super(message || `HTTP ${status}`);
    this.name = 'HttpError';
    this.status = status;
    this.data = data;
  }
}

export function normalizeServerUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export function requireServerUrl(value) {
  const url = normalizeServerUrl(value);
  try {
    const parsed = new URL(url);
    if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password &&
        !parsed.search && !parsed.hash) return url;
  } catch { /* mapped below */ }
  throw Object.assign(new Error('请输入有效的 HTTP 或 HTTPS 博客地址'), { status: 400 });
}

export function initialApiBase(serverUrl) {
  const base = normalizeServerUrl(serverUrl);
  if (base.endsWith('/api/notebook-sync/v1') || base.endsWith('/notebook-sync/v1')) return base;
  if (base.endsWith('/api')) return `${base}/notebook-sync/v1`;
  return `${base}/api/notebook-sync/v1`;
}

export function isNetworkError(err) {
  if (!err) return false;
  if (err instanceof HttpError) return err.status >= 500 || err.status === 408 || err.status === 429;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  if (err.code && /^(ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)$/.test(err.code)) return true;
  if (err.cause && err.cause.code && /^(ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|EPIPE)/.test(err.cause.code)) return true;
  if (err instanceof TypeError && /fetch failed|socket|terminated|network|connect/i.test(String(err.message || ''))) return true;
  return false;
}

export class SyncHttpClient {
  constructor({ getConfig, getToken, fetchImpl } = {}) {
    this.getConfig = getConfig || (() => ({ serverUrl: 'http://wv3m3q.ccwu.cc:23232', deviceId: '' }));
    this.getToken = getToken || (() => '');
    this.fetchImpl = fetchImpl || ((...args) => fetch(...args));
    this._overrideBase = '';
    this._overrideForServer = '';
  }

  get serverUrl() {
    return normalizeServerUrl(this.getConfig().serverUrl || 'http://wv3m3q.ccwu.cc:23232');
  }

  get apiBase() {
    const server = this.serverUrl;
    if (this._overrideBase && this._overrideForServer === server) return this._overrideBase;
    return initialApiBase(server);
  }

  setApiBaseOverride(base) {
    this._overrideBase = base;
    this._overrideForServer = this.serverUrl;
  }

  buildUrl(path, baseOverride = null) {
    if (/^https?:\/\//i.test(path)) return path;
    if (path.startsWith('/notebook-sync/web/') || path.startsWith('/admin/') || path.startsWith('/account/')) {
      return `${this.serverUrl}${path}`;
    }
    const base = baseOverride || this.apiBase;
    const p = path.startsWith('/') ? path : `/${path}`;
    return `${base}${p}`;
  }

  async request(path, options = {}) {
    const {
      method = 'GET', body, formData, rawBody, headers = {}, timeoutMs = 20000, rawResponse = false, tokenOverride,
    } = options;
    const isV1Relative = !path.startsWith('/notebook-sync/web/') && !path.startsWith('/admin/') && !/^https?:\/\//i.test(path);

    const requestServer = this.serverUrl;
    const requestBase = this.apiBase;
    const requestUrl = this.buildUrl(path);
    const controller = new AbortController();
    const timer = timeoutMs > 0
      ? setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), timeoutMs)
      : null;
    timer?.unref?.();
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    try {
      const hdrs = new Headers(headers);
      const token = tokenOverride !== undefined ? tokenOverride : this.getToken();
      if (token) hdrs.set('Authorization', `Bearer ${token}`);
      const cfg = this.getConfig();
      if (cfg.deviceId) hdrs.set('X-Sync-Device', String(cfg.deviceId));
      let payload;
      if (formData) payload = formData;
      else if (rawBody !== undefined) payload = rawBody;
      else if (body !== undefined) {
        hdrs.set('Content-Type', 'application/json');
        payload = JSON.stringify(body);
      }
      if (!hdrs.has('Accept')) hdrs.set('Accept', 'application/json');
      const fetchOptions = { method, headers: hdrs, body: payload, signal, redirect: 'manual' };
      let res = await this.fetchImpl(requestUrl, fetchOptions);
      // 旧部署可能直接暴露 Java 路径。仅在网关路径缺失时回退，切换站点后丢弃旧结果。
      if (res.status === 404 && isV1Relative && !options.noFallback && requestBase.endsWith('/api/notebook-sync/v1')) {
        await res.body?.cancel();
        const fallbackBase = requestBase.replace(/\/api\/notebook-sync\/v1$/, '/notebook-sync/v1');
        res = await this.fetchImpl(fallbackBase + (path.startsWith('/') ? path : `/${path}`), fetchOptions);
        if (res.status !== 404 && this.serverUrl === requestServer) this.setApiBaseOverride(fallbackBase);
      }
      if (!res.ok) {
        let data = null;
        let message = `HTTP ${res.status}`;
        const text = await res.text();
        try { data = JSON.parse(text); } catch { data = null; }
        if (data && typeof data.message === 'string') message = data.message;
        else if (text && !text.trimStart().startsWith('<')) message = text.slice(0, 300);
        else if (res.status === 401) message = '同步令牌无效、已过期或被撤销';
        else if (res.status === 403) message = '没有执行该操作的权限';
        throw new HttpError(res.status, message, data);
      }
      if (path === '/session') {
        const hint=res.headers.get('x-alexnote-version');
        this.updateHint=/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(hint || '') ? hint : '';
      }
      if (rawResponse) return res;
      if (res.status === 204) return null;
      const text = await res.text();
      if (!text) return null;
      try { return JSON.parse(text); } catch { return text; }
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
