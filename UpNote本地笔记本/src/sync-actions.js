import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, normalizeServerUrl, initialApiBase, isNetworkError } from './sync-http.js';
import { uuid, nowIso, safeFilename } from './util.js';

function parseCookies(res) {
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie')].filter(Boolean);
  const out = [];
  for (const line of setCookies) {
    if (!line) continue;
    const first = String(line).split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) out.push({ name: first.slice(0, eq).trim(), value: first.slice(eq + 1).trim() });
  }
  return out;
}

function extractCsrfFromHtml(html) {
  const patterns = [
    /name=["']csrfmiddlewaretoken["']\s+value=["']([^"']+)["']/i,
    /value=["']([^"']+)["'][^>]*name=["']csrfmiddlewaretoken["']/i,
    /name="csrfmiddlewaretoken"\s+value="([^"]+)"/i,
  ];
  for (const re of patterns) {
    const m = String(html || '').match(re);
    if (m) return m[1];
  }
  return '';
}

export async function loginAndCreateToken({ serverUrl, username, password, code, deviceId, deviceName }) {
  const base = normalizeServerUrl(serverUrl);
  const origin = new URL(base).origin;
  const jar = new Map();
  const cookieHeader = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  const absorb = (res) => {
    for (const c of parseCookies(res)) jar.set(c.name, c.value);
  };

  let passwordRef = password;
  try {
    const getLogin = await fetch(`${base}/admin/login/`, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(20000),
      headers: { Cookie: cookieHeader(), Accept: 'text/html' },
    });
    absorb(getLogin);
    const loginHtml = await getLogin.text();
    let csrf = jar.get('csrftoken') || extractCsrfFromHtml(loginHtml);

    const form = new URLSearchParams({
      csrfmiddlewaretoken: csrf,
      username: String(username || ''),
      password: String(passwordRef || ''),
      next: '/admin/',
    });
    if (code) form.set('code', String(code));

    const postLogin = await fetch(`${base}/admin/login/`, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(20000),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: cookieHeader(),
        'X-CSRFToken': csrf || '',
        Origin: origin,
        Referer: `${base}/admin/login/`,
      },
      body: form.toString(),
    });
    absorb(postLogin);
    csrf = jar.get('csrftoken') || csrf;

    const status = postLogin.status;
    const loc = postLogin.headers.get('location') || '';
    const text = await postLogin.text();
    const stillLoginForm = /name=["']password["']/.test(text) && /(csrfmiddlewaretoken|login|登录)/i.test(text);

    let loggedIn = false;
    if (status === 301 || status === 302 || status === 303) {
      loggedIn = !loc.includes('/admin/login') && loc !== '' && loc !== '/login/';
    } else if (status === 200) {
      loggedIn = !stillLoginForm && (jar.has('sessionid') || !/name=["']password["']/.test(text));
    }
    if (!loggedIn || status === 429) {
      const err = new Error('账号、密码或动态验证码不正确，或触发登录限制');
      err.status = status === 429 ? 429 : 401;
      throw err;
    }

    // Refresh CSRF cookie via admin page if needed
    if (!csrf) csrf = jar.get('csrftoken') || '';

    const tokenRes = await fetch(`${base}/notebook-sync/web/tokens`, {
      method: 'POST',
      signal: AbortSignal.timeout(20000),
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader(),
        'X-CSRFToken': csrf || '',
        Origin: origin,
        Referer: `${base}/admin/blog/notebook-sync/`,
        Accept: 'application/json',
      },
      body: JSON.stringify({ name: `本地笔记本 · ${deviceName}`, deviceId }),
    });
    absorb(tokenRes);
    if (!tokenRes.ok) {
      let msg = `创建同步令牌失败 (HTTP ${tokenRes.status})`;
      try {
        const body = await tokenRes.json();
        if (body?.message) msg = body.message;
      } catch { /* ignore */ }
      const err = new Error(msg);
      err.status = tokenRes.status === 401 || tokenRes.status === 403 ? 401 : 502;
      throw err;
    }
    const tokenData = await tokenRes.json();
    if (!tokenData?.token) throw new Error('服务器未返回同步令牌');
    return { token: tokenData.token, deviceId: tokenData.deviceId || tokenData.pairing?.deviceId };
  } finally {
    passwordRef = null;
    jar.clear();
  }
}

class FallbackSecretStore {
  constructor({ dir }) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.keyPath = path.join(dir, '.local-aes-key');
    this.tokenPath = path.join(dir, 'sync-token.enc');
    if (!fs.existsSync(this.keyPath)) {
      fs.writeFileSync(this.keyPath, crypto.randomBytes(32), { mode: 0o600 });
    }
  }

  _key() {
    return fs.readFileSync(this.keyPath);
  }

  async saveToken(token) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this._key(), iv);
    const enc = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
    const payload = { v: 1, iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), data: enc.toString('hex') };
    fs.writeFileSync(this.tokenPath, JSON.stringify(payload), { mode: 0o600 });
  }

  async loadToken() {
    if (!fs.existsSync(this.tokenPath)) return '';
    try {
      const payload = JSON.parse(fs.readFileSync(this.tokenPath, 'utf8'));
      const decipher = crypto.createDecipheriv('aes-256-gcm', this._key(), Buffer.from(payload.iv, 'hex'));
      decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
      return Buffer.concat([decipher.update(Buffer.from(payload.data, 'hex')), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  }

  async clearToken() {
    try { fs.unlinkSync(this.tokenPath); } catch { /* ignore */ }
  }

  protection() {
    return 'AES-256-GCM';
  }
}

export async function createTokenSecretStore(dataDir) {
  try {
    const mod = await import('./secrets.js');
    if (typeof mod?.createSecretStore === 'function') {
      const store = mod.createSecretStore({ dir: dataDir });
      // Probe interface compatibility
      if (typeof store.saveToken === 'function' && typeof store.loadToken === 'function') return store;
    }
  } catch {
    // Fall back to local AES-GCM store when secrets.js is unavailable.
  }
  return new FallbackSecretStore({ dir: path.join(dataDir, 'secrets') });
}

export class SyncActions {
  constructor({ httpClient, getToken, repo }) {
    this.http = httpClient;
    this.getToken = getToken || (() => '');
    this.repo = repo;
  }

  async verifyToken(serverUrl, token, deviceId = '') {
    const primary = initialApiBase(serverUrl);
    const alt = `${normalizeServerUrl(serverUrl)}/notebook-sync/v1`;
    const bases = primary === alt ? [primary] : [primary, alt];
    let lastError = null;
    for (const base of bases) {
      try {
        const res = await fetch(`${base}/session`, {
          headers: { Authorization: `Bearer ${token}`, 'X-Sync-Device': deviceId, Accept: 'application/json' },
          signal: AbortSignal.timeout(20000),
        });
        if (res.status === 404 && base === primary && bases.length > 1) continue;
        return await this._checkSessionResponse(res);
      } catch (err) {
        lastError = err;
        if (err && err.status) throw err;
      }
    }
    const err = new Error(`无法连接博客服务器：${lastError?.message || '网络错误'}`);
    err.status = 502;
    throw err;
  }

  async _checkSessionResponse(res) {
    if (!res.ok) {
      const msg = res.status === 401 ? '同步令牌无效或已过期' : (res.status === 403 ? '该令牌无权访问同步接口' : `验证令牌失败 (HTTP ${res.status})`);
      const err = new Error(msg);
      err.status = res.status === 401 || res.status === 403 ? 401 : 502;
      throw err;
    }
    const data = await res.json();
    if (data?.user && data.user.staff === false) {
      const err = new Error('该账号不是工作人员（staff），无法使用笔记本同步');
      err.status = 403;
      throw err;
    }
    return data;
  }

  async callOnlineAction(action, params = {}, options = {}) {
    if (!this.getToken()) {
      const err = new Error('尚未配对博客账号，无法执行在线操作');
      err.status = 400;
      throw err;
    }
    if (!options.verified) await this.verifyConnection?.();
    return this.http.request('/actions', { method: 'POST', body: { action, ...params }, signal: options.signal });
  }

  canRetry(action, params) {
    if (action === 'projectSync') return true;
    const supported = JSON.parse(this.repo.db.getState('idempotentActions', '[]'));
    return Boolean(params?.requestId && supported.includes(action));
  }

  async onlineAction(payload = {}) {
    const { action, queueIfOffline, ...params } = payload;
    if (!action) {
      const err = new Error('action 不能为空');
      err.status = 400;
      throw err;
    }
    params.requestId = uuid();
    try {
      const result = await this.callOnlineAction(action, params);
      this._recordActionResult(action, result, true, '');
      return result;
    } catch (error) {
      const networkFail = isNetworkError(error);
      if (networkFail && queueIfOffline && this.canRetry(action, params)) {
        const id = params.requestId;
        this.repo.db.run('INSERT INTO action_queue(id,action,payload_json,attempts,next_retry_at,last_error,created_at) VALUES(?,?,?,0,0,?,?)',
          id, action, JSON.stringify(params), '', nowIso());
        return { queued: true };
      }
      const uncertain = networkFail && queueIfOffline;
      const message = uncertain ? '未能确认博客是否已执行，请联网后核对在线结果。' : error.message;
      if (uncertain) this.recordUnconfirmedAction(action, params, message);
      const err = new Error(message);
      err.status = networkFail ? 502 : (error.status || 500);
      throw err;
    }
  }

  _recordActionResult(action, result, ok, message) {
    this.repo.db.run('INSERT INTO action_results(id,action,result_json,ok,message,created_at) VALUES(?,?,?,?,?,?)',
      uuid(), action, JSON.stringify(result ?? null), ok ? 1 : 0, message || '', nowIso());
    this.repo.db.run('DELETE FROM action_results WHERE id NOT IN (SELECT id FROM action_results ORDER BY created_at DESC, rowid DESC LIMIT 200)');
  }

  recordUnconfirmedAction(action, params, message) {
    this._recordActionResult(action, { unconfirmed: true, draft: action === 'commentReply' ? params.body : undefined }, false, message);
  }

  listActionResults(limit = 20) {
    const rows = this.repo.db.all('SELECT * FROM action_results ORDER BY created_at DESC, rowid DESC LIMIT ?', Math.min(Number(limit) || 20, 200));
    return {
      items: rows.map((r) => {
        const parsed = JSON.parse(r.result_json || 'null');
        return { id: r.id, action: r.action, ok: !!r.ok, message: r.message, createdAt: r.created_at, result: parsed, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
      }),
    };
  }

  async uploadAttachmentToDrive(attachmentRow, buffer, { share = false } = {}) {
    if (!this.getToken()) {
      const err = new Error('尚未配对博客账号，无法上传到网盘');
      err.status = 502;
      throw err;
    }
    await this.verifyConnection?.();
    const fd = new FormData();
    fd.append('file', new Blob([buffer], { type: attachmentRow.mime || 'application/octet-stream' }), safeFilename(attachmentRow.name, 'file'));
    try {
      const data = await this.http.request('/drive', { method: 'POST', formData: fd, timeoutMs: 60000 });
      const item = data?.item || data;
      const driveId = String(item.id ?? item.remote_id ?? '');
      if (!driveId) throw new Error('网盘上传响应缺少文件 ID');
      let shareUrl = null;
      let shareExpiresAt = null;
      if (share) {
        const sr = await this.callOnlineAction('driveShare', { id: Number(driveId) || driveId, revoke: false });
        shareUrl = sr?.shareUrl || sr?.share_url || null;
        shareExpiresAt = sr?.expires || sr?.expiresAt || sr?.share_until || null;
      }
      this.repo.db.run('UPDATE attachments SET remote_drive_id=? WHERE id=?', driveId, attachmentRow.id);
      return { remoteDriveId: driveId, shareUrl, shareExpiresAt };
    } catch (error) {
      const err = new Error(isNetworkError(error) ? `上传网盘失败（网络不可用）：${error.message}` : error.message);
      err.status = 502;
      throw err;
    }
  }

  async cacheRemoteDriveFile(remoteId) {
    if (!this.getToken()) {
      const err = new Error('尚未配对博客账号，无法下载远端网盘文件');
      err.status = 502;
      throw err;
    }
    await this.verifyConnection?.();
    try {
      const res = await this.http.request(`/drive/${encodeURIComponent(String(remoteId))}/content`, {
        rawResponse: true, timeoutMs: 60000,
      });
      const arrayBuf = await res.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      const hash = crypto.createHash('sha256').update(buffer).digest('hex');
      const existing = this.repo.db.get('SELECT * FROM attachments WHERE sha256=? ORDER BY created_at LIMIT 1', hash);
      if (existing) {
        return { attachment: this.repo.serializeAttachment(existing) };
      }
      let name = '';
      const cd = res.headers.get('content-disposition') || '';
      const star = cd.match(/filename\*=UTF-8''([^;]+)/i);
      const plain = cd.match(/filename="?([^";]+)"?/i);
      if (star) name = decodeURIComponent(star[1].trim());
      else if (plain) name = plain[1].trim();
      if (!name) {
        const rec = this.repo.db.get("SELECT data_json FROM remote_records WHERE type='drive_file' AND remote_id=?", String(remoteId));
        name = rec ? JSON.parse(rec.data_json).name : '';
      }
      const mime = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0];
      const saved = this.repo.saveAttachment({ name: safeFilename(name || `drive-${remoteId}`, 'file'), mime, data: buffer });
      return { attachment: saved.attachment };
    } catch (error) {
      const err = new Error(isNetworkError(error) ? `下载远端网盘文件失败（网络不可用）：${error.message}` : error.message);
      err.status = error.status === 404 ? 404 : 502;
      throw err;
    }
  }

  async exportRemotePost(remoteId, format) {
    await this.verifyConnection?.();
    const res = await this.http.request(`/export/post/${encodeURIComponent(String(remoteId))}/${encodeURIComponent(format)}`, {
      rawResponse: true, timeoutMs: 60000,
    });
    const buf = Buffer.from(await res.arrayBuffer());
    return {
      buffer: buf,
      contentType: res.headers.get('content-type') || 'application/octet-stream',
      contentDisposition: res.headers.get('content-disposition') || undefined,
    };
  }
}

export { HttpError };
