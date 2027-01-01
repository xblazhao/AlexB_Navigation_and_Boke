import http from 'node:http';
import {changeTasks,taskView} from './personal-tasks.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { authoringRequest, postKind, preparePostUpload, publicationTargets } from './publication.js';

const require = createRequire(import.meta.url);
const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(SRC_DIR, '..');
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version;
const DESKTOP_PROTOCOL = 7;
const DEFAULT_SERVER_URL = 'http://wv3m3q.ccwu.cc:23232';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; connect-src 'self'; font-src 'self' data:";

const MIME_TYPES = {
  '.html': 'text/html;charset=UTF-8',
  '.js': 'text/javascript;charset=UTF-8',
  '.mjs': 'text/javascript;charset=UTF-8',
  '.css': 'text/css;charset=UTF-8',
  '.json': 'application/json;charset=UTF-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json;charset=UTF-8',
};

function hasSqliteSync() {
  try { require('node:sqlite'); return true; } catch { return false; }
}

function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponentSafe(v);
  }
  return out;
}

function decodeURIComponentSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function contentDispositionAttachment(filename) {
  const ascii = String(filename || 'export').replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_');
  return `attachment; filename="${ascii || 'export'}"; filename*=UTF-8''${encodeURIComponent(filename || 'export')}`;
}

function asciiFallbackName(name) {
  return String(name || 'export').replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_') || 'export';
}

function readBodyBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        reject(httpError(413, `请求体超过大小限制 (${Math.round(maxBytes / 1024 / 1024)}MB)`));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!aborted) resolve(Buffer.concat(chunks)); });
    req.on('error', (err) => { if (!aborted) reject(err); });
  });
}

function parseMultipartFile(buffer, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) return null;
  const boundary = `--${m[1] || m[2]}`;
  const raw = buffer.toString('latin1');
  const parts = raw.split(boundary);
  for (const part of parts) {
    const sep = part.indexOf('\r\n\r\n');
    if (sep < 0) continue;
    const headersText = part.slice(0, sep);
    if (!/filename=/i.test(headersText)) continue;
    const fnMatch = /filename="([^"]*)"/i.exec(headersText) || /filename\*=UTF-8''([^;\r\n]+)/i.exec(headersText);
    const ctMatch = /Content-Type:\s*([^\r\n]+)/i.exec(headersText);
    let bodyStr = part.slice(sep + 4);
    bodyStr = bodyStr.replace(/\r\n--$/, '');
    if (bodyStr.endsWith('\r\n')) bodyStr = bodyStr.slice(0, -2);
    return {
      name: fnMatch ? decodeURIComponentSafe(fnMatch[1]) : 'file',
      mime: ctMatch ? ctMatch[1].trim() : 'application/octet-stream',
      data: Buffer.from(bodyStr, 'latin1'),
    };
  }
  return null;
}

export async function createNotebookServer(options = {}) {
  const { openDatabase, loadDatabaseSync } = await import('./db.js');
  loadDatabaseSync();
  const { createRepository } = await import('./repository.js');
  const { ConfigStore } = await import('./config.js');
  const { SyncHttpClient } = await import('./sync-http.js');
  const { SyncEngine } = await import('./sync-engine.js');
  const { SyncActions, createTokenSecretStore } = await import('./sync-actions.js');

  const rootDir = path.resolve(options.rootDir || APP_ROOT);
  const dataDir = path.resolve(options.dataDir || path.join(rootDir, 'data'));
  const host = options.host || '127.0.0.1';
  fs.mkdirSync(dataDir, { recursive: true });
  const publicDir = path.join(rootDir, 'public');
  const vendorDir = path.join(rootDir, 'vendor');
  const attachDir = path.join(dataDir, 'attachments');
  fs.mkdirSync(attachDir, { recursive: true });

  const configStore = new ConfigStore(dataDir);
  const secretStore = await createTokenSecretStore(dataDir);

  // Local SSE to browser windows
  const localSseClients = new Set();
  let libBroadcastTimer = null;
  let libraryRevision = 0;
  const sendLocalSse = (event, payload) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of [...localSseClients]) {
      try { res.write(frame); } catch { localSseClients.delete(res); }
    }
  };
  const broadcastLibrary = (reason = 'change') => {
    libraryRevision++;
    if (libBroadcastTimer) return;
    libBroadcastTimer = setTimeout(() => {
      libBroadcastTimer = null;
      sendLocalSse('library', { reason });
    }, 40);
    libBroadcastTimer.unref?.();
  };

  const syncEngineRef = { current: null };
  const repo = await createRepository({
    dbPath: options.dbPath || path.join(dataDir, 'notebook.sqlite'),
    dataDir,
    rootDir,
    getServerUrl: () => syncEngineRef.current?.source.url || configStore.get().serverUrl,
    onLibraryChange: (reason) => broadcastLibrary(reason),
  });

  const client = new SyncHttpClient({ getConfig: () => configStore.get(), getToken: () => syncEngineRef.current?.token || '' });
  const syncActions = new SyncActions({ httpClient: client, getToken: () => syncEngineRef.current?.token || '', repo });
  const sync = new SyncEngine({
    repo, configStore, secretStore, httpClient: client, syncActions,
    onSyncState: (stateObj) => sendLocalSse('sync', stateObj),
    onLibraryChange: (reason) => broadcastLibrary(reason),
    onSession: (session) => {
      const data = session ? JSON.stringify(mapCapabilities(session)) : '';
      if (repo.db.getState('capabilitiesJson', '') !== data) repo.db.setState('capabilitiesJson', data);
    },
  });
  syncEngineRef.current = sync;
  syncActions.verifyConnection = () => sync.verifyConnection();

  const sessions = new Map();
  const SESSION_TTL = 30 * 24 * 3600 * 1000;
  const UNLOCK_TTL = 30 * 60 * 1000;

  function isSessionUnlocked(session) {
    if (!session?.unlocked) return false;
    if (Date.now() - (session.unlockedAt || 0) > UNLOCK_TTL) {
      session.unlocked = false;
      return false;
    }
    session.unlockedAt = Date.now();
    return true;
  }

  function getOrCreateSessionFromReq(req, res, forceCookie = false) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies.nb_session;
    let session = token ? sessions.get(token) : null;
    if (session && Date.now() - session.lastSeen > SESSION_TTL) {
      sessions.delete(token);
      session = null;
    }
    if (session) {
      session.lastSeen = Date.now();
      return session;
    }
    const newToken = crypto.randomBytes(32).toString('base64url');
    session = { token: newToken, createdAt: Date.now(), lastSeen: Date.now(), unlocked: false, unlockedAt: 0, fails: 0, lockUntil: 0 };
    sessions.set(newToken, session);
    if (res) setSessionCookie(res, newToken);
    void forceCookie;
    return session;
  }

  function setSessionCookie(res, token) {
    res.setHeader('Set-Cookie', `nb_session=${token}; HttpOnly; SameSite=Strict; Path=/`);
  }

  function getExpectedRuntimeToken() {
    if (options.runtimeToken) return options.runtimeToken;
    try {
      const rt = JSON.parse(fs.readFileSync(path.join(dataDir, '.runtime.json'), 'utf8'));
      return rt.runtimeToken || '';
    } catch { return ''; }
  }

  function applySecurityHeaders(res, isApi = true) {
    if (res.headersSent) return;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Robots-Tag', 'noindex');
    if (isApi) res.setHeader('Cache-Control', 'no-store');
  }

  function sendJson(res, status, obj) {
    if (res.writableEnded) return;
    const body = Buffer.from(JSON.stringify(obj ?? {}), 'utf8');
    applySecurityHeaders(res, true);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json;charset=UTF-8');
    res.setHeader('Content-Length', body.length);
    res.end(body);
  }

  function sendBuffer(res, status, buffer, contentType, extraHeaders = {}) {
    if (res.writableEnded) return;
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    applySecurityHeaders(res, false);
    res.statusCode = status;
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', buf.length);
    for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
    res.end(buf);
  }

  function checkCapabilities() {
    const saved = repo.db.getState('capabilitiesJson', '');
    let caps = saved ? JSON.parse(saved) : null;
    if (!caps) {
      caps = {
        loaded: false, userName: '', staff: false, superuser: false, permissions: [],
        canEditPosts: false, canPublish: false, canDeletePosts: false, canModerateComments: false, canEditSite: false,
      };
    }
    return caps;
  }

  function checkPasscodeWithRateLimit(session, passcode) {
    if (session.lockUntil && Date.now() < session.lockUntil) {
      throw httpError(429, '密码尝试次数过多，请稍后再试');
    }
    const cfg = repo.getLockConfig();
    let ok = false;
    if (cfg.hash) ok = repo.verifyPasscode(passcode, cfg.salt, cfg.hash);
    if (!ok) {
      session.fails = (session.fails || 0) + 1;
      if (session.fails >= 5) {
        session.fails = 0;
        session.lockUntil = Date.now() + 30_000;
      }
    } else {
      session.fails = 0;
      session.lockUntil = 0;
    }
    return ok;
  }

  // ---------------- Route Table ----------------
  const routes = [];
  function add(method, pattern, handler) {
    const regex = new RegExp('^' + pattern.split('/').map((seg) => (seg.startsWith(':') ? '([^/]+)' : escapeRegExp(seg))).join('/') + '$');
    const keys = pattern.split('/').filter((s) => s.startsWith(':')).map((s) => s.slice(1));
    routes.push({ method, regex, keys, handler, pattern });
  }

  add('GET', '/bootstrap', async () => {
    const b = repo.bootstrap();
    b.quickAccess = repo.db.all(`SELECT id,title,favorite FROM notes WHERE (bookmarked=1 OR favorite=1)
      AND locked=0 AND trashed=0 AND status!='trash' AND pending_delete=0 ORDER BY updated_at DESC LIMIT 3`)
      .map(n => ({ ...n, favorite: Boolean(n.favorite) }));
    b.libraryRevision = libraryRevision;
    b.blogMeta = repo.getBlogMeta(configStore.get().serverUrl);
    b.sync = sync.getStatus();
    b.capabilities = checkCapabilities();
    b.app = { name: 'AlexNote', version: APP_VERSION, markdown: repo.folder.status, port: server.address()?.port || 0, defaultServerUrl: DEFAULT_SERVER_URL };
    return b;
  });

  add('POST', '/markdown/open', async (c) => {
    repo.folder.scan();
    const match = repo.db.get('SELECT note_id FROM md_files WHERE name=?', String(c.body.name || ''));
    if (!match || repo.folder.status.paused) throw httpError(404, '文件未载入，请检查应用锁与文件编码');
    return { id: match.note_id };
  });

  // Notes
  add('GET', '/notes', async (c) => repo.listNotes(Object.fromEntries(c.url.searchParams.entries())));
  add('POST', '/notes', async (c) => repo.createNote(c.body || {}));
  add('POST', '/notes/batch', async (c) => repo.batchNotes(c.body || {}));
  add('GET', '/publication', async () => ({
    ...publicationTargets(repo), capabilities: checkCapabilities(), configured: sync.getStatus().configured,
  }));
  add('POST', '/publication/categories', async (c) => {
    const name = typeof c.body?.name === 'string' ? c.body.name.trim() : '';
    if (!name || Array.from(name).length > 50 || /[\r\n]/.test(name)) throw httpError(422, '分类名称须为 1 至 50 个字符。');
    if (!sync.getStatus().configured || !sync.isPairedAddress() || sync.changingConnection) {
      throw httpError(409, '请先核对博客配对信息。');
    }
    // Retry the same creation key on lost acknowledgements. A category must
    // have a real server ID before it can be selected as a post destination.
    const find = () => repo.db.get("SELECT * FROM remote_records WHERE type='category' AND deleted=0 AND pending_delete=0 AND json_extract(data_json,'$.name')=? ORDER BY remote_id IS NULL LIMIT 1", name);
    let category = find();
    if (!category?.remote_id) {
      const caps = checkCapabilities();
      if (caps.loaded && !caps.superuser && !caps.canAddCategories) throw httpError(403, '当前账号没有新增分类的权限。');
      const id = category?.id || repo.createRecord({ type: 'category', data:{ name, slug:'' } }, {schedule:false}).id;
      const key = 'record:' + id;
      await sync.submitOne(key);
      const blocked = repo.db.get('SELECT message FROM conflicts WHERE subject_key=?', key);
      if (blocked) throw httpError(409, blocked.message || '博客未接受此分类，请在分类管理中核对。');
      category = find();
    }
    if (!category?.remote_id) throw httpError(503, '分类已存到本机，博客尚未确认。请稍后刷新或重试。');
    return { id:String(category.remote_id), name };
  });
  add('GET', '/notes/:id', async (c) => repo.getNoteDetail(c.params.id, { sessionUnlocked: isSessionUnlocked(c.session) }));
  add('PUT', '/notes/:id', async (c) => repo.updateNote(c.params.id, {
    ...c.body, holdForReview: c.body?.title !== undefined || c.body?.body !== undefined,
  }));
  add('DELETE', '/notes/:id', async (c) => {
    const confirm = c.body?.confirm === true || c.url.searchParams.get('confirm') === 'true';
    const r = repo.deleteForever(c.params.id, confirm);
    return r.deleted ? { ok: true, deleted: true } : r.note;
  });
  const safeParseJson = (text, fallback = null) => {
    try { return text ? JSON.parse(text) : fallback; } catch { return fallback; }
  };
  const handleExplicitNoteUpload = async (c) => {
    const rowBefore = repo.getNoteRow(c.params.id);
    if (!rowBefore) throw httpError(404, '笔记不存在');
    const noteId = rowBefore.id;
    const body = c.body || {};
    const qWait = c.url.searchParams.get('wait');
    const wait = qWait === '1' || qWait === 'true' || body.wait === true;
    if (rowBefore.locked && !isSessionUnlocked(c.session)) throw httpError(423, '请先解锁笔记。');
    if (rowBefore.pending_delete || rowBefore.trashed || rowBefore.status === 'trash') {
      throw httpError(422, '请先从回收站恢复这篇内容。', { code: 'VALIDATION_ERROR' });
    }
    const composing = authoringRequest(body);
    if ((composing || !rowBefore.remote_type) && !sync.getStatus().configured) {
      throw httpError(409, '请先配对博客账号，内容仍保存在本机。', { code: 'PAIR_REQUIRED' });
    }
    if (sync.changingConnection || (sync.token && !sync.isPairedAddress())) {
      throw httpError(409, '请先核对博客地址和配对账号。', { code: 'SYNC_SOURCE_MISMATCH' });
    }
    // Older clients also use this single-note endpoint to explicitly submit
    // the current revision. The general sync endpoint cannot release a review.
    const reviewed = repo.db.get('SELECT 1 FROM sync_outbox WHERE subject_key=? AND review_required=1', 'note:' + noteId);
    const note = composing || (reviewed && !rowBefore.conflict)
      ? preparePostUpload(repo, noteId, body, checkCapabilities()) : repo.convertLocalToSync(noteId);
    if (!wait) {
      sync.syncOneNote(noteId).catch(() => {});
      return note;
    }

    let timedOut = false;
    let timer = null;
    try {
      await Promise.race([
        sync.syncOneNote(noteId).catch(() => {}),
        new Promise((resolve) => {
          timer = setTimeout(() => { timedOut = true; resolve(); }, 25000);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }

    const row = repo.getNoteRow(noteId);
    if (!row) throw httpError(404, '笔记不存在');
    const subjectKey = `note:${row.id}`;
    const conflict = repo.db.get('SELECT * FROM conflicts WHERE subject_key=?', subjectKey);
    const outbox = repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
    const flatNote = repo.serializeNote(row);
    if (!row.remote_type && note.remoteType) {
      throw httpError(409, '原稿已保留在本机。博客记录已在其他笔记中关联或关联已解除，请先核对博客列表。', {
        code: 'NOTE_DETACHED', note: flatNote,
      });
    }

    if (conflict) {
      const code = conflict.code || 'VERSION_CONFLICT';
      const status = code === 'VALIDATION_ERROR' ? 422 : (code === 'FORBIDDEN' ? 403 : 409);
      throw httpError(status, conflict.message || '上传内容与博客不一致或未通过校验', {
        code,
        conflictId: conflict.id,
        note: flatNote,
        remote: conflict.remote_json !== null && conflict.remote_json !== undefined ? safeParseJson(conflict.remote_json, null) : null,
      });
    }
    if (timedOut || (sync.state.state === 'syncing' && outbox)) {
      sendJson(c.res, 202, { started: true, pending: true, note: flatNote });
      return undefined;
    }
    if (outbox) {
      const status = sync.getStatus();
      if (outbox.review_required && status.online && !status.lastError) {
        throw httpError(409, '提交期间正文有新改动，请核对后重新提交。', { code: 'STALE_PUBLICATION', note: flatNote });
      }
      const mismatch = ['SYNC_SOURCE_MISMATCH', 'SYNC_CURSOR_AHEAD'].includes(status.errorCode);
      const message = sync.authPausedUntil > Date.now() ? status.message : !mismatch && !status.online
        ? '博客服务器当前不可达，修改已安全保存在本地，联网后可重试'
        : status.lastError || status.message || '修改已保存在待同步队列中';
      throw httpError(mismatch ? 409 : 503, message, {
        code: status.errorCode || (status.online ? 'SYNC_PENDING' : 'OFFLINE'), note: flatNote,
      });
    }
    const fresh = repo.getNoteRow(noteId);
    if (fresh && fresh.remote_id && !fresh.dirty) {
      return repo.serializeNote(fresh);
    }
    sendJson(c.res, 202, { started: true, pending: true, note: fresh ? repo.serializeNote(fresh) : flatNote });
    return undefined;
  };
  add('POST', '/notes/:id/sync', handleExplicitNoteUpload);
  add('POST', '/notes/:id/upload', handleExplicitNoteUpload);
  add('POST', '/notes/:id/detach', async (c) => repo.detachNote(c.params.id));
  add('POST', '/notes/:id/duplicate', async (c) => repo.duplicateNote(c.params.id));
  add('POST', '/notes/:id/trash', async (c) => repo.trashNote(c.params.id));
  add('POST', '/notes/:id/restore', async (c) => repo.restoreNote(c.params.id));
  add('POST', '/notes/:id/delete-forever', async (c) => repo.deleteForever(c.params.id, c.body?.confirm === true));
  add('GET', '/notes/:id/history', async (c) => repo.getNoteHistory(c.params.id));
  add('POST', '/notes/:id/remote-version/restore', async (c) => repo.restoreRemoteVersion(c.params.id, c.body?.recordId));

  // Todos
  add('GET', '/todos', async (c) => ({...repo.listTodos({ includeLocked: isSessionUnlocked(c.session) }),personal:taskView(repo.db)}));
  add('POST', '/todos/personal', async c => {
    const result=changeTasks(repo,c.body || {},sync);
    if(result.enabled && sync.config.autoSync)sync.scheduleTaskSync();
    return result;
  });
  add('POST', '/todos/sync', async () => {
    await sync.syncTaskList();
    return taskView(repo.db);
  });
  add('POST', '/todos/toggle', async (c) => {
    const row=repo.getNoteRow(c.body?.noteId);
    if(row?.locked && !isSessionUnlocked(c.session))throw httpError(423,'请先解锁笔记。');
    const note = repo.toggleTodo(c.body?.noteId, c.body?.line, c.body?.checked !== undefined ? !!c.body.checked : true,c.body?.expectedLocalRev);
    return { ...note, note };
  });

  // Spaces & notebooks
  add('POST', '/spaces', async (c) => repo.createSpace(c.body || {}));
  add('PUT', '/spaces/:id', async (c) => repo.updateSpace(c.params.id, c.body || {}));
  add('DELETE', '/spaces/:id', async (c) => repo.deleteSpace(c.params.id));
  add('GET', '/notebooks', async () => ({ items: repo.listNotebooks() }));
  add('POST', '/notebooks', async (c) => repo.createNotebook(c.body || {}));
  add('PUT', '/notebooks/:id', async (c) => repo.updateNotebook(c.params.id, c.body || {}));
  add('DELETE', '/notebooks/:id', async (c) => {
    const q = c.url.searchParams.get('deleteBlogCategory');
    return repo.deleteNotebook(c.params.id, { deleteBlogCategory: c.body?.deleteBlogCategory === true || q === 'true' });
  });

  // Tags
  add('GET', '/tags', async () => ({ items: repo.listTags() }));
  add('POST', '/tags', async (c) => repo.createTag(c.body || {}));
  add('PUT', '/tags/:id', async (c) => repo.updateTag(c.params.id, c.body || {}));
  add('DELETE', '/tags/:id', async (c) => repo.deleteTag(c.params.id, { deleteRemote: c.body?.deleteRemote === true || c.url.searchParams.get('deleteRemote') === 'true' }));

  // Remote records
  add('GET', '/records', async (c) => {
    const q = c.url.searchParams;
    const type = q.get('type') || undefined;
    if (type === 'tag') {
      const tags = repo.listTags();
      return { items: tags.map((t) => ({ id: t.id, type: 'tag', remoteId: t.remoteId, remoteVersion: t.remoteVersion, data: { id: t.remoteId ? Number(t.remoteId) : null, name: t.name, slug: t.slug }, dirty: t.dirty, deleted: false, updatedAt: t.updatedAt })), total: tags.length };
    }
    return repo.listRecords({ type, limit: Number(q.get('limit')) || 500, offset: Number(q.get('offset')) || 0 });
  });
  add('POST', '/records', async (c) => {
    const rec = repo.createRecord(c.body || {});
    if (c.body?.syncNow) sync.syncNow({ reason: 'record-create' }).catch(() => {});
    return rec;
  });
  add('PUT', '/records/:id', async (c) => repo.updateRecord(c.params.id, c.body || {}));
  add('POST', '/records/:id/delete', async (c) => repo.deleteRecord(c.params.id, { confirm: c.body?.confirm }));
  add('DELETE', '/records/:id', async (c) => {
    const confirm = c.url.searchParams.get('confirm') === 'true' || c.body?.confirm === true;
    if (!confirm) {
      const row = repo.db.get('SELECT * FROM remote_records WHERE id=?', c.params.id);
      if (row?.remote_id) throw httpError(400, '删除远端记录需要 confirm:true');
    }
    return repo.deleteRecord(c.params.id, { confirm });
  });

  // Links & graph
  add('GET', '/link-suggestions', async (c) => repo.linkSuggestions(c.url.searchParams.get('q') || ''));
  add('POST', '/links/resolve', async (c) => {
    const noteId = repo.resolveLink(c.body?.target);
    if (!noteId) throw httpError(404, '未找到目标笔记');
    return { noteId };
  });
  add('GET', '/graph', async (c) => repo.getGraph(c.url.searchParams.get('scope') === 'all' ? 'all' : 'public'));

  // History & conflicts
  add('GET', '/history/:historyId', async (c) => repo.getHistoryEntry(c.params.historyId));
  add('POST', '/history/:historyId/restore', async (c) => repo.restoreHistory(c.params.historyId));
  add('GET', '/conflicts', async () => repo.listConflicts());
  add('POST', '/conflicts/:id/resolve', async (c) => {
    if (c.body?.preservedNoteId && !c.body?.strategy) return { ok: true, preservedNoteId: c.body.preservedNoteId };
    return sync.resolveConflict(c.params.id, c.body?.strategy || 'remote', c.body?.data);
  });

  // Online actions & results
  add('POST', '/online-action', async (c) => syncActions.onlineAction(c.body || {}));
  add('GET', '/action-results', async (c) => syncActions.listActionResults(c.url.searchParams.get('limit') || 20));

  // Export
  add('POST', '/export', async (c) => {
    const b = c.body || {};
    const { buildExports } = await import('./exports.js');
    let noteRows = [];
    if (Array.isArray(b.noteIds) && b.noteIds.length) {
      for (const id of b.noteIds) {
        const r = repo.getNoteRow(id);
        if (r) noteRows.push(r);
      }
    } else {
      const view = b.view || (b.notebookId ? 'notebook' : 'all');
      const listed = repo.listNotes({
        view, value: b.notebookId || b.value || '', q: b.q || '', sort: b.sort,
        blogOnly: b.blogOnly === true || b.blogOnly === '1' ? '1' : undefined, limit: 5000,
      });
      noteRows = listed.items.map((item) => repo.db.get('SELECT * FROM notes WHERE id=?', item.id)).filter(Boolean);
    }
    if (noteRows.some(row => row.locked) && !isSessionUnlocked(c.session)) {
      throw httpError(423, '所选笔记中有加锁内容，请解锁后再导出');
    }
    const notes = noteRows.map((r) => {
      const full = repo.serializeNote(r);
      return {
        id: full.id, title: full.title, body: full.body, excerpt: full.excerpt, slug: full.slug, kind: full.kind,
        status: full.status, tags: full.tagNames, categoryName: full.categoryName, updatedAt: full.updatedAt,
        publishAt: full.publishAt, pinned: full.pinned,
      };
    });
    const workDir = path.join(dataDir, 'tmp', `export-${crypto.randomBytes(4).toString('hex')}`);
    fs.mkdirSync(workDir, { recursive: true });
    try {
      const result = await buildExports({
        format: String(b.format || 'md').toLowerCase(),
        combine: !!b.combine,
        includeMetadata: b.includeMetadata !== false,
        includeAttachments: b.includeAttachments !== false,
        pageSize: b.pageSize || 'A4',
      }, {
        notes,
        getAttachment: async (id) => {
          const att = repo.getAttachment(id);
          if (!att) return null;
          try { return { name: att.name, mime: att.mime, data: repo.readAttachmentFile(att) }; } catch { return null; }
        },
        workDir,
        katexPath: path.join(rootDir, 'vendor', 'katex', 'katex.min.js'),
      });
      if (b.saveToFolder === true) {
        const defaultDir = path.join(rootDir, '导出', new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19));
        const outDir = path.resolve(String(b.outputDir || defaultDir));
        fs.mkdirSync(outDir, { recursive: true });
        const files = [];
        for (const entry of result.entries || []) {
          const target = path.resolve(outDir, entry.path || entry.name);
          if (target !== outDir && !target.startsWith(outDir + path.sep)) continue; // prevent Zip Slip
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, entry.data);
          files.push(target);
        }
        return { directory: outDir, files, count: result.count ?? files.length };
      }
      const dl = result.download || { name: 'export.bin', mime: 'application/octet-stream', data: Buffer.alloc(0) };
      const headers = { 'Content-Disposition': contentDispositionAttachment(dl.name) };
      return { __binary: dl.data, __mime: dl.mime, __headers: headers };
    } finally {
      try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });

  // Import & clip
  add('POST', '/import', async (c) => {
    const b = c.body || {};
    const format = String(b.format || 'auto').toLowerCase();
    let buffer;
    if (b.contentBase64) buffer = Buffer.from(b.contentBase64, 'base64');
    else if (c.rawBody?.length) buffer = c.rawBody;
    else throw httpError(400, '导入内容不能为空');

    if (format === 'json' || b.filename?.endsWith('.json')) {
      const text = buffer.toString('utf8');
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      if (parsed && (parsed.app === 'upnote-local-backup' || (Array.isArray(parsed.notes) && (parsed.spaces || parsed.notebooks)))) {
        const r = repo.restoreBackupObject(parsed, 'merge');
        return { imported: r.imported || [], count: r.count || 0, skipped: r.skipped || [] };
      }
    }

    const { parseImport } = await import('./importers.js');
    const parsed = await parseImport({ filename: b.filename || 'import.md', buffer, format });
    const imported = [];
    for (const item of parsed.items || []) {
      const tags = Array.isArray(item.tags) ? item.tags.map((t) => (typeof t === 'string' ? t : t?.name)).filter(Boolean) : [];
      const note = repo.createNote({
        title: item.title || '导入笔记',
        body: item.markdown || '',
        excerpt: item.excerpt || item.metadata?.excerpt || '',
        kind: postKind(item.metadata?.kind),
        notebookId: b.notebookId || undefined,
        tags,
        syncToBlog: b.syncEnabled === true,
      });
      imported.push({ id: note.id, title: note.title });
    }
    return { imported, count: imported.length, skipped: parsed.skipped || [] };
  });

  add('POST', '/clip', async (c) => {
    const b = c.body || {};
    const url = String(b.url || '').trim();
    let parsedTitle = '';
    let markdown = '';
    if (b.html && String(b.html).trim()) {
      const { clipHtmlToMarkdown } = await import('./importers.js');
      const r = clipHtmlToMarkdown(String(b.html), url);
      parsedTitle = r.title || '';
      markdown = r.markdown || '';
    } else if (b.selection && String(b.selection).trim()) {
      markdown = String(b.selection).trim();
      if (url) parsedTitle = url;
    } else {
      if (!url) throw httpError(400, '请提供网页 URL 或 HTML/选区内容');
      let parsedUrl;
      try { parsedUrl = new URL(url); } catch { throw httpError(400, 'URL 格式不正确'); }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') throw httpError(400, '只支持 http/https 链接');
      if (parsedUrl.username || parsedUrl.password) throw httpError(400, 'URL 不允许包含用户名或密码');
      const fetched = await fetchWebPageSafe(url, 3, 10_000, 5 * 1024 * 1024);
      const { clipHtmlToMarkdown } = await import('./importers.js');
      const r = clipHtmlToMarkdown(fetched.html, fetched.finalUrl);
      parsedTitle = r.title || '';
      markdown = r.markdown || '';
    }
    const sourceLine = url ? `> 来源：[${url}](${url})\n\n` : '';
    const bodyText = sourceLine && !markdown.includes(url) ? sourceLine + markdown : markdown;
    const note = repo.createNote({
      title: b.title || parsedTitle || (url ? `网页剪藏 ${url}` : '网页剪藏'),
      body: bodyText,
      notebookId: b.notebookId || undefined,
      tags: Array.isArray(b.tags) ? b.tags : [],
      syncToBlog: false,
    });
    return note;
  });

  // Attachments & drive
  add('POST', '/attachments', async (c) => {
    let name = c.url.searchParams.get('name') || '';
    let noteId = c.url.searchParams.get('noteId') || null;
    let mime = String(c.req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim();
    let data = c.rawBody || Buffer.alloc(0);
    if (String(c.req.headers['content-type'] || '').toLowerCase().startsWith('multipart/form-data')) {
      const part = parseMultipartFile(data, c.req.headers['content-type']);
      if (part) { data = part.data; name = name || part.name; mime = part.mime; }
    } else if (c.req.headers['x-filename'] && !name) {
      name = decodeURIComponentSafe(String(c.req.headers['x-filename']));
    }
    if (!data.length) throw httpError(400, '上传文件内容为空');
    return repo.saveAttachment({ name: name || 'file', mime, data, noteId });
  });
  add('GET', '/attachments', async () => repo.listAttachments());
  add('GET', '/attachments/:id/raw', async (c) => {
    const att = repo.getAttachment(c.params.id);
    if (!att) throw httpError(404, '附件不存在');
    const buf = repo.readAttachmentFile(att);
    const unsafeInline = att.mime === 'image/svg+xml' || att.mime.includes('html') || att.mime.includes('javascript');
    const disp = `${unsafeInline ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(att.name)}`;
    return { __binary: buf, __mime: att.mime || 'application/octet-stream', __headers: { 'Content-Disposition': disp } };
  });
  add('DELETE', '/attachments/:id', async (c) => repo.deleteAttachment(c.params.id));
  add('POST', '/attachments/:id/upload-drive', async (c) => {
    const att = repo.getAttachment(c.params.id);
    if (!att) throw httpError(404, '附件不存在');
    const buf = repo.readAttachmentFile(att);
    return syncActions.uploadAttachmentToDrive(att, buf, { share: c.body?.share === true });
  });
  add('POST', '/drive/:remoteId/cache', async (c) => syncActions.cacheRemoteDriveFile(c.params.remoteId));

  // Templates, settings, lock, backup
  add('GET', '/templates', async () => ({ items: repo.listTemplates() }));
  add('POST', '/templates', async (c) => repo.createTemplate(c.body || {}));
  add('PUT', '/templates/:id', async (c) => repo.updateTemplate(c.params.id, c.body || {}));
  add('DELETE', '/templates/:id', async (c) => repo.deleteTemplate(c.params.id));

  add('GET', '/settings', async () => repo.getSettings());
  add('PUT', '/settings', async (c) => repo.updateSettings(c.body || {}));

  add('GET', '/lock/status', async (c) => ({
    enabled: repo.getLockConfig().enabled === true,
    unlocked: isSessionUnlocked(c.session),
    hasPasscode: repo.hasAppPasscode(),
  }));
  add('POST', '/lock/setup', async (c) => {
    const passcode = String(c.body?.passcode || '');
    if (passcode.length < 1) throw httpError(400, '密码不能为空');
    const cfg = repo.getLockConfig();
    if (cfg.hash) {
      const ok = checkPasscodeWithRateLimit(c.session, c.body?.currentPasscode);
      if (!ok) throw httpError(401, '当前密码不正确');
    }
    const { salt, hash } = repo.hashPasscode(passcode);
    repo.setLockConfig({ ...cfg, salt, hash });
    c.session.unlocked = true;
    c.session.unlockedAt = Date.now();
    return { ok: true, enabled: repo.getLockConfig().enabled };
  });
  add('POST', '/lock/unlock', async (c) => {
    const ok = checkPasscodeWithRateLimit(c.session, String(c.body?.passcode ?? ''));
    if (!ok) throw httpError(401, '密码不正确');
    c.session.unlocked = true;
    c.session.unlockedAt = Date.now();
    return { ok: true, unlocked: true };
  });
  add('POST', '/lock/lock', async (c) => {
    c.session.unlocked = false;
    c.session.unlockedAt = 0;
    return { ok: true, unlocked: false };
  });
  add('POST', '/lock/enable', async (c) => {
    const ok = checkPasscodeWithRateLimit(c.session, String(c.body?.passcode ?? ''));
    if (!ok) throw httpError(401, '密码不正确');
    const cfg = { ...repo.getLockConfig(), enabled: c.body?.enabled === true };
    repo.setLockConfig(cfg);
    if (cfg.enabled) { c.session.unlocked = true; c.session.unlockedAt = Date.now(); }
    return { ok: true, enabled: cfg.enabled };
  });

  add('POST', '/backup', async () => repo.createBackup());
  add('GET', '/backups', async () => repo.listBackups());
  add('POST', '/backup/restore', async (c) => {
    if (c.body?.confirm !== true) throw httpError(400, '恢复备份需要 confirm:true');
    const name = String(c.body?.name || '');
    if (c.body?.mode === 'replace') return sync.restoreLocalBackup(() => repo.restoreBackupFile(name, 'replace'));
    return repo.restoreBackupFile(name, c.body?.mode || 'merge');
  });

  // Sync settings & pairing
  add('GET', '/sync/settings', async () => sync.getSyncSettings());
  add('PUT', '/sync/settings', async (c) => sync.updateSyncSettings(c.body || {}));
  add('POST', '/sync/pair', async (c) => sync.pair(c.body || {}));
  add('POST', '/sync/pairing-file', async (c) => {
    let pairing = c.body?.pairing || c.body;
    if (c.body?.contentBase64) {
      try { pairing = JSON.parse(Buffer.from(c.body.contentBase64, 'base64').toString('utf8')); } catch { pairing = null; }
    }
    if (!pairing?.token) throw httpError(400, '配对文件内容无效（缺少 token）');
    return sync.pair({ pairing });
  });
  add('POST', '/sync/unpair', async () => sync.unpair());
  add('POST', '/sync/now', async (c) => {
    const p = sync.syncNow({ reason: 'manual', manual: true });
    if (c.url.searchParams.get('wait') === '1') {
      let timer = null;
      await Promise.race([p, new Promise((r) => { timer = setTimeout(r, 20_000); timer.unref?.(); })]);
      if (timer) clearTimeout(timer);
      return { started: true, ...sync.getStatus() };
    }
    return { started: true };
  });
  add('GET', '/sync/status', async () => ({ ...sync.getStatus(), lastError: sync.state.lastError || null }));
  add('GET', '/sync/coverage', async () => repo.getSyncCoverage());
  add('POST', '/sync/recheck', async (c) => {
    if (!sync.getStatus().configured) throw httpError(409, '请先配对博客');
    const job = sync.recheck();
    let timer;
    try {
      const status = await Promise.race([
        job,
        new Promise((resolve) => { timer = setTimeout(resolve, 20_000); timer.unref?.(); }),
      ]);
      if (status) return { pending: false, ...status };
      sendJson(c.res, 202, { pending: true, ...sync.getStatus() });
    } finally {
      clearTimeout(timer);
    }
  });

  add('POST', '/shutdown', async (c) => {
    sendJson(c.res, 200, { ok: true });
    setTimeout(() => {
      instance.close({}).then(() => { if (options.exitOnShutdown) process.exit(0); }).catch(() => {});
    }, 200).unref?.();
    return undefined;
  });

  // ---------------- HTTP Server ----------------

  const LOCK_EXEMPT = new Set(['/lock/status', '/lock/unlock', '/lock/setup', '/shutdown']);

  const server = http.createServer(async (req, res) => {
    const isApiPath = (req.url || '').startsWith('/local-api');
    applySecurityHeaders(res, isApiPath);

    // Host validation
    const hostHeader = String(req.headers.host || '').toLowerCase();
    let hostname = hostHeader;
    if (hostname.startsWith('[')) hostname = hostname.slice(1, hostname.indexOf(']'));
    else hostname = hostname.split(':')[0];
    if (!['127.0.0.1', 'localhost', '::1'].includes(hostname)) {
      sendJson(res, 403, { message: '非法 Host 请求' });
      return;
    }

    let url;
    try { url = new URL(req.url || '/', `http://${hostHeader || '127.0.0.1'}`); } catch {
      sendJson(res, 400, { message: '非法请求 URL' });
      return;
    }
    const pathname = url.pathname;

    try {
      if (!pathname.startsWith('/local-api')) {
        await handleStaticOrIndex(req, res, url);
        return;
      }

      // Public endpoints (no session needed)
      if (pathname === '/local-api/health' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, app: 'upnote-local', pid: process.pid, desktopVersion: DESKTOP_PROTOCOL });
        return;
      }
      if (pathname === '/local-api/markdown.js' && req.method === 'GET') {
        const mdFile = path.join(SRC_DIR, 'markdown.js');
        if (!fs.existsSync(mdFile)) { sendJson(res, 404, { message: 'markdown.js 不存在' }); return; }
        sendBuffer(res, 200, fs.readFileSync(mdFile), 'text/javascript;charset=UTF-8', { 'Cache-Control': 'no-cache' });
        return;
      }

      const apiSub = pathname.slice('/local-api'.length) || '/';
      const cookies = parseCookies(req.headers.cookie);
      const existingToken = cookies.nb_session;
      let session = existingToken ? sessions.get(existingToken) : null;
      if (session && Date.now() - session.lastSeen > SESSION_TTL) { sessions.delete(existingToken); session = null; }
      if (session) session.lastSeen = Date.now();

      const expectedRt = getExpectedRuntimeToken();
      const rtHeader = String(req.headers['x-runtime-token'] || '');
      const hasRuntimeAuth = !!expectedRt && rtHeader.length === expectedRt.length && crypto.timingSafeEqual(Buffer.from(rtHeader), Buffer.from(expectedRt));

      const isShutdown = apiSub === '/shutdown' && req.method === 'POST';
      if (isShutdown && hasRuntimeAuth) {
        sendJson(res, 200, { ok: true });
        setTimeout(() => { instance.close({}).then(() => { if (options.exitOnShutdown) process.exit(0); }).catch(() => {}); }, 200).unref?.();
        return;
      }

      if (!session) {
        sendJson(res, 401, { message: '未登录或会话已失效，请刷新页面' });
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const origin = req.headers.origin;
        const port = server.address()?.port;
        const allowedOrigins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`];
        if (origin && !allowedOrigins.includes(String(origin).toLowerCase())) {
          sendJson(res, 403, { message: 'Origin 校验失败，拒绝跨站请求' });
          return;
        }
        if (String(req.headers['x-requested-with'] || '') !== 'XMLHttpRequest') {
          sendJson(res, 403, { message: '缺少 X-Requested-With: XMLHttpRequest 请求头' });
          return;
        }
      }

      if (repo.getLockConfig().enabled && !isSessionUnlocked(session) && !LOCK_EXEMPT.has(apiSub)) {
        sendJson(res, 423, { locked: true, message: '笔记本已锁定，请先输入密码解锁' });
        return;
      }

      if (apiSub === '/events' && req.method === 'GET') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream;charset=UTF-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();
        res.write(`retry: 3000\n\n`);
        res.write(`event: sync\ndata: ${JSON.stringify(sync.getStatus())}\n\n`);
        localSseClients.add(res);
        req.on('close', () => localSseClients.delete(res));
        res.on('close', () => localSseClients.delete(res));
        return;
      }

      // Find matching route (allow HEAD to fall back to GET)
      let match = null;
      for (const r of routes) {
        if (r.method !== req.method && !(req.method === 'HEAD' && r.method === 'GET')) continue;
        const m = r.regex.exec(apiSub);
        if (m) { match = { r, m }; break; }
      }
      if (!match) {
        sendJson(res, 404, { message: '接口不存在：' + req.method + ' ' + apiSub });
        return;
      }

      const params = {};
      match.r.keys.forEach((k, i) => { params[k] = decodeURIComponentSafe(match.m[i + 1]); });

      let rawBody = Buffer.alloc(0);
      let body = {};
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const isAttachUpload = apiSub === '/attachments';
        const isImport = apiSub === '/import';
        const maxBytes = isAttachUpload ? 50 * 1024 * 1024 : (isImport ? 32 * 1024 * 1024 : 2 * 1024 * 1024);
        rawBody = await readBodyBuffer(req, maxBytes);
        if (!isAttachUpload) {
          const ct = String(req.headers['content-type'] || '').toLowerCase();
          if (isImport && (ct.startsWith('multipart/form-data') || (!ct.includes('application/json') && rawBody.length && bLooksBinary(rawBody)))) {
            if (ct.startsWith('multipart/form-data')) {
              const part = parseMultipartFile(rawBody, ct);
              if (part) body = { filename: part.name, contentBase64: part.data.toString('base64') };
            } else {
              body = { filename: url.searchParams.get('filename') || 'import.md', contentBase64: rawBody.toString('base64') };
            }
          } else if (rawBody.length) {
            try { body = JSON.parse(rawBody.toString('utf8')); } catch { throw httpError(400, '请求体不是有效的 JSON'); }
            if (body === null || typeof body !== 'object') body = { value: body };
          }
        }
      }

      const result = await match.r.handler({ req, res, url, params, body, rawBody, session });
      if (req.method !== 'GET' && req.method !== 'HEAD' && apiSub !== '/shutdown') broadcastLibrary(apiSub);
      if (result === undefined || res.writableEnded) return;
      if (result && typeof result === 'object' && result.__binary !== undefined) {
        sendBuffer(res, 200, result.__binary, result.__mime, result.__headers || {});
        return;
      }
      sendJson(res, 200, result);
    } catch (error) {
      const rawStatus = Number(error?.status);
      const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;
      const payload = { message: error?.message || '服务器内部错误' };
      const code = error?.code;
      const isBusinessCode = typeof code === 'string' && code.length > 0 &&
        !code.startsWith('SQLITE_') && !/^E[A-Z0-9]{2,}$/.test(code) &&
        (['VERSION_CONFLICT', 'VALIDATION_ERROR', 'FORBIDDEN', 'NOT_FOUND', 'OFFLINE', 'REMOTE_DELETED'].includes(code) || /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(code));
      if (isBusinessCode) payload.code = code;
      if (status === 423) payload.locked = true;
      if (error?.conflictId !== undefined && error?.conflictId !== null) payload.conflictId = error.conflictId;
      if (error?.note) payload.note = error.note;
      if (error && 'remote' in error && error.remote !== undefined) payload.remote = error.remote;
      if (status >= 500 && options.debug) console.error('[local-api error]', error);
      sendJson(res, status, payload);
    }
  });

  const sockets = new Set();
  server.on('connection', (sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
  });

  async function handleStaticOrIndex(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { message: 'Method Not Allowed' });
      return;
    }
    const pathname = decodeURIComponentSafe(url.pathname);
    let session = parseCookies(req.headers.cookie).nb_session;
    if (!session || !sessions.has(session)) {
      const s = getOrCreateSessionFromReq(req, res);
      session = s.token;
    } else {
      sessions.get(session).lastSeen = Date.now();
    }
    res.setHeader('Set-Cookie', `nb_session=${session}; HttpOnly; SameSite=Strict; Path=/`);

    if (pathname === '/' || pathname === '/index.html') {
      const indexFile = path.join(publicDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        sendBuffer(res, 200, fs.readFileSync(indexFile), 'text/html;charset=UTF-8', { 'Cache-Control': 'no-cache' });
      } else {
        sendBuffer(res, 200, Buffer.from('<!doctype html><meta charset="utf-8"><title>UpNote 本地笔记本</title><p>本地服务已启动。</p>'), 'text/html;charset=UTF-8');
      }
      return;
    }

    const fromVendor = pathname.startsWith('/vendor/');
    const root = fromVendor ? vendorDir : publicDir;
    const rel = fromVendor ? pathname.slice('/vendor/'.length) : pathname.replace(/^\/+/, '');
    const resolved = path.resolve(root, rel);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      sendJson(res, 403, { message: '禁止访问目录外文件' });
      return;
    }
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      const ext = path.extname(resolved).toLowerCase();
      sendBuffer(res, 200, fs.readFileSync(resolved), MIME_TYPES[ext] || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
      return;
    }
    // SPA fallback for non-file routes (only if extensionless)
    if (!path.extname(pathname) && fs.existsSync(path.join(publicDir, 'index.html'))) {
      sendBuffer(res, 200, fs.readFileSync(path.join(publicDir, 'index.html')), 'text/html;charset=UTF-8', { 'Cache-Control': 'no-cache' });
      return;
    }
    sendJson(res, 404, { message: '文件不存在' });
  }

  // SSE ping interval (cleared in close)
  const ssePingTimer = setInterval(() => {
    for (const res of [...localSseClients]) {
      try { res.write(': ping\n\n'); } catch { localSseClients.delete(res); }
    }
  }, 25_000);
  ssePingTimer.unref?.();

  // Daily backup when enabled (CLI)
  let backupTimer = null;
  if (options.autoBackup === true) {
    const runDailyBackup = () => {
      try {
        const dir = path.join(dataDir, 'backups');
        const latest = fs.existsSync(dir)
          ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => fs.statSync(path.join(dir, f)).mtimeMs).sort((a, b) => b - a)[0]
          : null;
        if (!latest || Date.now() - latest > 24 * 3600 * 1000) repo.createBackup();
      } catch (e) { console.warn('自动备份跳过:', e.message); }
    };
    const initialTimer = setTimeout(runDailyBackup, 15_000);
    initialTimer.unref?.();
    backupTimer = setInterval(runDailyBackup, 6 * 3600 * 1000);
    backupTimer.unref?.();
    sockets.initialBackupTimer = initialTimer;
  }

  if (startSyncRequested(options)) {
    await sync.start();
  } else {
    // Load token state so status.configured reflects paired token even before starting loop
    try {
      const t = await secretStore.loadToken();
      if (t) {
        sync.token = t;
        sync.state.configured = true;
        sync.state.online = false;
        sync.state.state = 'idle';
      }
    } catch { /* ignore */ }
  }

  // Listen with optional port range search
  let boundPort = Number(options.port) || 0;
  if (options.findFreePort || options.portRange) {
    const startP = Number(options.portRange?.[0] ?? options.port ?? 27345);
    const endP = Number(options.portRange?.[1] ?? (startP + 35));
    let lastErr = null;
    let okListen = false;
    for (let p = startP; p <= endP; p++) {
      try {
        await listenOnce(server, p, host);
        boundPort = p;
        okListen = true;
        break;
      } catch (err) {
        lastErr = err;
        if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
      }
    }
    if (!okListen) throw lastErr || new Error('找不到可用端口');
  } else {
    await listenOnce(server, boundPort, host);
    boundPort = server.address().port;
  }

  let closePromise = null;
  const instance = {
    server,
    port: boundPort,
    origin: `http://127.0.0.1:${boundPort}`,
    repository: repo,
    repo,
    sync,
    dataDir,
    async close(opts = {}) {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        try { await sync.stop(); } catch { /* ignore */ }
        clearInterval(ssePingTimer);
        if (backupTimer) clearInterval(backupTimer);
        if (sockets.initialBackupTimer) clearTimeout(sockets.initialBackupTimer);
        if (libBroadcastTimer) clearTimeout(libBroadcastTimer);
        for (const res of localSseClients) {
          try { res.end(); } catch { /* ignore */ }
        }
        localSseClients.clear();
        await new Promise((resolve) => {
          try { server.close(() => resolve()); } catch { resolve(); }
          if (server.closeIdleConnections) try { server.closeIdleConnections(); } catch { /* ignore */ }
          for (const s of sockets) { try { s.destroy(); } catch { /* ignore */ } }
          setTimeout(resolve, 500).unref?.();
        });
        repo.close();

      })();
      return closePromise;
    },
  };

  return instance;
}

function startSyncRequested(options) {
  if (options.startSync !== undefined) return options.startSync === true;
  return false;
}

function listenOnce(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (err) => { server.off('listening', onListening); reject(err); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function bLooksBinary(buf) {
  const sample = buf.subarray(0, Math.min(buf.length, 256)).toString('utf8').trimStart();
  return !(sample.startsWith('{') || sample.startsWith('['));
}

function mapCapabilities(sessionInfo = {}) {
  const caps = sessionInfo.capabilities || {};
  const user = sessionInfo.user || {};
  return {
    loaded: true,
    userName: user.name || '',
    staff: !!user.staff,
    superuser: !!user.superuser,
    permissions: user.permissions || [],
    canAddPosts: caps.canAddPosts ?? (Array.isArray(user.permissions)
      ? user.permissions.some(name => name === 'add_post' || name.endsWith('.add_post')) : !!user.staff),
    canAddCategories: caps.canAddCategories ?? (Array.isArray(user.permissions)
      ? user.permissions.some(name => name === 'add_category' || name.endsWith('.add_category')) : !!user.staff),
    canEditPosts: caps.canEditPosts !== undefined ? !!caps.canEditPosts : !!user.staff,
    canPublish: caps.canPublish !== undefined ? !!caps.canPublish : !!user.staff,
    canDeletePosts: caps.canDeletePosts !== undefined ? !!caps.canDeletePosts : !!user.staff,
    canModerateComments: caps.canModerateComments !== undefined ? !!caps.canModerateComments : !!user.staff,
    canEditSite: caps.canEditSite !== undefined ? !!caps.canEditSite : !!user.staff,
  };
}

async function fetchWebPageSafe(startUrl, maxRedirects, timeoutMs, maxBytes) {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = new URL(currentUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw httpError(400, '只允许 http/https 网页地址');
    if (u.username || u.password) throw httpError(400, 'URL 不允许包含账号密码');
    if (isBlockedMetadataHost(u.hostname)) throw httpError(403, '禁止访问链路本地元数据地址');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    let res;
    try {
      res = await fetch(currentUrl, { redirect: 'manual', signal: controller.signal, headers: { 'User-Agent': 'UpNoteLocalNotebook/1.0 (+local clip)' } });
    } catch (e) {
      clearTimeout(timer);
      throw httpError(502, `抓取网页失败：${e.message || '网络错误'}`);
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      clearTimeout(timer);
      const loc = res.headers.get('location');
      if (!loc || hop === maxRedirects) throw httpError(502, '网页重定向次数过多');
      currentUrl = new URL(loc, currentUrl).toString();
      try { await res.body?.cancel(); } catch { /* ignore */ }
      continue;
    }
    if (!res.ok) { clearTimeout(timer); throw httpError(502, `网页返回 HTTP ${res.status}`); }
    const ct = String(res.headers.get('content-type') || '');
    if (ct && !/text\/html|application\/xhtml|text\/plain/i.test(ct)) { clearTimeout(timer); throw httpError(400, '目标地址不是网页内容'); }
    const lenHeader = Number(res.headers.get('content-length') || 0);
    if (lenHeader > maxBytes) { clearTimeout(timer); throw httpError(413, '网页内容超过 5MB 限制'); }
    const chunks = [];
    let total = 0;
    const reader = res.body?.getReader();
    if (!reader) { clearTimeout(timer); throw httpError(502, '无法读取网页内容'); }
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        controller.abort();
        clearTimeout(timer);
        throw httpError(413, '网页内容超过 5MB 限制');
      }
      chunks.push(Buffer.from(value));
    }
    clearTimeout(timer);
    return { html: Buffer.concat(chunks).toString('utf8'), finalUrl: currentUrl };
  }
  throw httpError(502, '网页重定向次数过多');
}

function isBlockedMetadataHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (h === '169.254.169.254' || h.startsWith('169.254.') || h === 'metadata.google.internal') return true;
  return false;
}

// ---------------- CLI entry ----------------

async function runCli() {
  if (!hasSqliteSync()) {
    if (!process.execArgv.some((a) => a.includes('experimental-sqlite'))) {
      const r = spawnSync(process.execPath, ['--experimental-sqlite', ...process.argv.slice(1)], { stdio: 'inherit' });
      process.exit(r.status ?? 1);
    }
    console.error('当前 Node.js 不支持 node:sqlite，请使用 Node.js 22.12 或更高版本。');
    process.exit(1);
  }

  const args = process.argv.slice(2);
  const desktop = args.includes('--desktop');
  const quiet = desktop || args.includes('--quiet');
  const dataDir = process.env.UPNOTE_DATA_DIR || path.join(APP_ROOT, 'data');
  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });
  const logStream = fs.createWriteStream(path.join(dataDir, 'logs', 'server.log'), { flags: 'a' });

  const writeLog = (level, argsArr) => {
    const line = `[${new Date().toISOString()}] [${level}] ${argsArr.map((a) => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')}\n`;
    try { logStream.write(line); } catch { /* ignore */ }
  };
  const origLog = console.log.bind(console);
  const origErr = console.error.bind(console);
  console.log = (...a) => { writeLog('INFO', a); if (!quiet) origLog(...a); };
  console.warn = (...a) => { writeLog('WARN', a); if (!quiet) origLog(...a); };
  console.error = (...a) => { writeLog('ERROR', a); if (!quiet) origErr(...a); };

  process.on('uncaughtException', (err) => { writeLog('FATAL', [err.stack || String(err)]); });
  process.on('unhandledRejection', (err) => { writeLog('ERROR', ['unhandledRejection', String(err?.stack || err)]); });

  // Reuse existing healthy instance if running
  const rtFile = path.join(dataDir, '.runtime.json');
  if (fs.existsSync(rtFile)) {
    try {
      const rt = JSON.parse(fs.readFileSync(rtFile, 'utf8'));
      if (rt.port && rt.pid) {
        const res = await fetch(`http://127.0.0.1:${rt.port}/local-api/health`, { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          const j = await res.json();
          if (j.ok && j.pid === rt.pid) {
            console.log(`笔记本已在运行：http://127.0.0.1:${rt.port}/`);
            if (desktop) process.stdout.write(j.desktopVersion === DESKTOP_PROTOCOL ? 'PORT ' + rt.port + '\n' : 'LEGACY\n');
            logStream.end();
            return;
          }
        }
      }
    } catch { /* stale runtime file */ }
  }

  let portArg = null;
  for (const a of args) {
    if (a.startsWith('--port=')) portArg = Number(a.slice(7));
  }
  const portIdx = args.indexOf('--port');
  if (portIdx >= 0 && args[portIdx + 1]) portArg = Number(args[portIdx + 1]);

  const runtimeToken = crypto.randomBytes(32).toString('hex');
  const instance = await createNotebookServer({
    rootDir: APP_ROOT,
    dataDir,
    port: portArg || 27345,
    findFreePort: !portArg,
    host: '127.0.0.1',
    startSync: true,
    autoBackup: true,
    exitOnShutdown: true,
    runtimeToken,
  });

  const runtimeInfo = {
    port: instance.port,
    pid: process.pid,
    runtimeToken,
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(rtFile, JSON.stringify(runtimeInfo, null, 2), { encoding: 'utf8', mode: 0o600 });

  const cleanupRuntimeFile = () => {
    try {
      const cur = JSON.parse(fs.readFileSync(rtFile, 'utf8'));
      if (cur.pid === process.pid) fs.unlinkSync(rtFile);
    } catch { /* ignore */ }
  };
  const origClose = instance.close;
  instance.close = async (opts) => {
    cleanupRuntimeFile();
    const r = await origClose(opts);
    try { logStream.end(); } catch { /* ignore */ }
    return r;
  };

  console.log(`UpNote 本地笔记本已启动：${instance.origin}/（仅本机回环访问）`);
  if (!quiet) origLog(`UpNote 本地笔记本已启动：${instance.origin}/`);

  const graceful = async () => {
    await instance.close({ exit: false }).catch(() => {});
    process.exit(0);
  };
  if (desktop) {
    process.stdout.write('PORT ' + instance.port + '\n');
    process.stdin.once('end', graceful);
    process.stdin.resume();
  }
  process.once('SIGINT', graceful);
  process.once('SIGTERM', graceful);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((err) => {
    console.error('启动失败：', err);
    process.exit(1);
  });
}
