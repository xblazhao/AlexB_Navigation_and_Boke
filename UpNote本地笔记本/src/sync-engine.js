import { deepEqual, nowIso, parseJson, uuid } from './util.js';
import {readTasks, syncTasks} from './personal-tasks.js';
import { HttpError, isNetworkError, normalizeServerUrl, requireServerUrl } from './sync-http.js';
import { loginAndCreateToken } from './sync-actions.js';
import { hasLocalLinks, postKind } from './publication.js';

const NETWORK_BACKOFFS = [2000, 5000, 15000, 30000, 60000];
const SSE_BACKOFFS = [1000, 2000, 5000, 10000, 30000];
const AUTH_MESSAGE = '同步令牌无效、已过期或被撤销，请在同步设置中重新配对';
const OFFLINE_MESSAGE = '网络不可用，修改已安全保存在本地，联网后自动同步';
const EXPLICIT_OFFLINE_MESSAGE = '博客服务器当前不可达，修改已安全保存在本地，联网后可重试';
const DEFAULT_VERSION_CONFLICT_MESSAGE = '博客上的内容已被修改，与本地待上传版本不一致（本地内容已完整保留）';
const PULL_CONFLICT_MESSAGE = '博客上的内容与本地待上传修改不一致，本地修改已完整保留（未覆盖博客）';
const REMOTE_DELETED_MESSAGE = '博客上的这篇文章已被永久删除，本地内容已完整保留。您可以选择另发为新草稿，或解除同步关联。';
const SOURCE_MESSAGE = '当前博客地址或账号与笔记库的配对不一致。请恢复原地址，或在另一个数据目录配对。';

function sourceError() {
  return makeSyncError(409, SOURCE_MESSAGE, { code: 'SYNC_SOURCE_MISMATCH' });
}

function uploadErrorSummaryMessage(count) {
  return `上传失败：${count} 篇内容与博客不一致或未通过博客校验（本地修改已全部保留，未覆盖博客）`;
}

function makeSyncError(status, message, extra = {}) {
  const err = new HttpError(status, message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function statusForConflictCode(code) {
  if (code === 'VALIDATION_ERROR') return 422;
  if (code === 'FORBIDDEN') return 403;
  return 409;
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normTs(v) {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? String(v) : new Date(t).toISOString();
}

export class SyncEngine {
  constructor({ repo, configStore, secretStore, httpClient, syncActions, onSyncState, onLibraryChange, onSession }) {
    this.repo = repo;
    this.db = repo.db;
    this.configStore = configStore;
    this.secretStore = secretStore;
    this.http = httpClient;
    this.actions = syncActions;
    this.onSyncStateCb = onSyncState || (() => {});
    this.onLibraryChange = onLibraryChange || (() => {});
    this.onSession = onSession || (() => {});

    this.token = '';
    this.source = parseJson(this.db.getState('syncSource', ''), null) || {
      url: normalizeServerUrl(this.config.serverUrl),
    };
    this.changingConnection = false;
    this.started = false;
    this.stopped = false;
    this.generation = 0;
    this.timers = new Set();
    this.sseAbort = null;
    this.ssePullTimer = null;
    this.debouncePushTimer = null;
    this.authPausedUntil = 0;

    this.runningPromise = null;
    this.rerunRequested = false;
    this.pendingSignalSeq = 0;
    this.completedSignalSeq = Number(this.db.getState('completedSignalSeq', '0')) || 0;
    this.confirmedAfterSync = false;
    this.autoMergedCount = 0;
    this.cycleNotice = null;

    this.state = {
      configured: false,
      serverUrl: this.config.serverUrl,
      deviceId: this.config.deviceId,
      deviceName: this.config.deviceName,
      online: false,
      state: 'offline',
      message: '',
      lastSyncAt: this.db.getState('lastSyncAt', null),
      cursor: this.db.getState('cursor', '0') || '0',
      pendingCount: 0,
      conflictCount: 0,
      errorCount: 0,
      uploadErrors: [],
      actionPending: 0,
      protection: this._protection(),
      lastError: null,
      signalSeq: this.completedSignalSeq,
    };

    // Trigger debounced push after local user edits create/update outbox rows.
    this.repo.onOutboxChange = () => this.schedulePush();
  }

  get config() {
    return this.configStore.get();
  }

  _protection() {
    try { return this.secretStore.protection(); } catch { return 'AES-GCM'; }
  }

  _scheduleTimer(fn, ms, interval = false) {
    const t = interval ? setInterval(fn, ms) : setTimeout(fn, ms);
    t.unref?.();
    this.timers.add(t);
    if (!interval) {
      // Remove one-shot timer from set once fired
      const wrapped = setTimeout(() => {}, 0);
      clearTimeout(wrapped);
    }
    return t;
  }

  getStatus() {
    this._refreshCounts();
    if (this.state.state === 'error' && this.state.errorCount === 0 && this.authPausedUntil <= Date.now() && this.state.message.startsWith('上传失败：')) {
      this._computeFinalState();
    }
    return {
      ...this.state,
      configured: !!this.token || this.state.configured,
      protection: this._protection(),
      sourceUrl: this.source.url,
      updateHint: this.http.updateHint || '',
      autoSync: this.config.autoSync !== false,
      lastRecheckAt: this.db.getState('lastRecheckAt', null),
      rechecking: Boolean(this.rechecking),
      serverUrl: this.config.serverUrl,
      deviceId: this.config.deviceId,
      deviceName: this.config.deviceName,
    };
  }

  _emitSync() {
    const st = this.getStatus();
    try { this.onSyncStateCb(st); } catch { /* ignore */ }
  }

  _refreshCounts() {
    this.state.pendingCount = this.db.get('SELECT COUNT(*) AS c FROM sync_outbox').c;
    this.state.reviewCount = this.db.get('SELECT COUNT(*) AS c FROM sync_outbox WHERE review_required=1').c;
    this.state.conflictCount = this.db.get('SELECT COUNT(*) AS c FROM conflicts').c;
    this.state.errorCount = this.state.conflictCount;
    const errRows = this.db.all('SELECT id, subject_key, subject_kind, title, code, message FROM conflicts ORDER BY created_at DESC, rowid DESC LIMIT 50');
    this.state.uploadErrors = errRows.map((r) => ({
      id: r.id,
      subjectKey: r.subject_key,
      noteId: r.subject_kind === 'note' ? r.subject_key.slice(r.subject_key.indexOf(':') + 1) : null,
      title: r.title || '',
      code: r.code || 'VERSION_CONFLICT',
      message: r.message || '',
    }));
    this.state.actionPending = this.db.get('SELECT COUNT(*) AS c FROM action_queue').c;
    this.state.cursor = this.db.getState('cursor', '0') || '0';
    this.state.signalSeq = this.completedSignalSeq;
  }

  _applyUploadErrorBanner() {
    this._refreshCounts();
    if (this.state.errorCount > 0) {
      this.state.state = 'error';
      this.state.message = uploadErrorSummaryMessage(this.state.errorCount);
      this.state.lastError = this.state.message;
      return true;
    }
    return false;
  }

  async start() {
    if (this.started) return;
    this.stopped = false;
    this.started = true;
    try {
      this.token = (await this.secretStore.loadToken()) || '';
    } catch {
      this.token = '';
    }
    this.state.configured = !!this.token;
    this._startLoops();
  }

  _startLoops() {
    this._stopLoopsOnly();
    if (!this.token) {
      this.state.configured = false;
      this.state.online = false;
      this.state.state = 'offline';
      this._refreshCounts();
      this._emitSync();
      return;
    }
    this.state.configured = true;
    this.state.online = true;
    if (this.state.state === 'offline') this.state.state = 'idle';
    this._emitSync();

    if (!this.config.autoSync || !this.isPairedAddress()) {
      this.state.online = false;
      this.state.state = 'idle';
      this.state.message = this.isPairedAddress() ? '自动同步已关闭，可手动同步' : SOURCE_MESSAGE;
      this._emitSync();
      return;
    }

    // Immediate background sync without blocking listen()
    const immediate = setTimeout(() => {
      this.timers.delete(immediate);
      if (this.stopped) return;
      this.syncNow({ reason: 'startup' }).catch(() => {});
      this._startSseLoop();
    }, 50);
    this.timers.add(immediate);
    immediate.unref?.();

    const pollMs = Math.max(2000, Number(this.config.pollIntervalMs) || 5000);
    const pollTimer = setInterval(() => {
      if (this.stopped || !this.token) return;
      if (!this.config.autoSync) return;
      this.syncNow({ reason: 'poll' }).catch(() => {});
    }, pollMs);
    pollTimer.unref?.();
    this.timers.add(pollTimer);

    const hbTimer = setInterval(() => {
      if (this.stopped || !this.token || this.runningPromise) return;
      this._sendHeartbeat().catch(() => {});
    }, 15000);
    hbTimer.unref?.();
    this.timers.add(hbTimer);
  }

  _stopLoopsOnly() {
    this.generation++;
    for (const t of this.timers) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.timers.clear();
    if (this.sseAbort) {
      try { this.sseAbort.abort(); } catch { /* ignore */ }
      this.sseAbort = null;
    }
    if (this.ssePullTimer) { clearTimeout(this.ssePullTimer); this.ssePullTimer = null; }
    if (this.debouncePushTimer) { clearTimeout(this.debouncePushTimer); this.debouncePushTimer = null; }
    if (this._libTimer) { clearTimeout(this._libTimer); this._libTimer = null; }
  }

  async stop() {
    clearTimeout(this.taskTimer);
    this.stopped = true;
    this.started = false;
    this._stopLoopsOnly();
    if (this.runningPromise) {
      // Allow current sync cycle a brief moment to finish writing, don't hang close
      this.cycleAbort?.abort();
      await this.runningPromise;
    }
  }

  schedulePush() {
    if (this.stopped || !this.token || !this.config.autoSync) return;
    if (this.debouncePushTimer) clearTimeout(this.debouncePushTimer);
    this.debouncePushTimer = setTimeout(() => {
      this.debouncePushTimer = null;
      if (this.stopped || !this.token) return;
      this.syncNow({ reason: 'debounce-push' }).catch(() => {});
    }, Math.max(200, Number(this.config.pushDebounceMs) || 800));
    this.debouncePushTimer.unref?.();
  }

  async pair(input = {}) {
    if (this.changingConnection) throw makeSyncError(409, '已有连接设置操作正在进行');
    this.changingConnection = true;
    const wasStarted = this.started;
    let password = input.password;
    try {
      await this.stop();
      const serverUrl = requireServerUrl(input.serverUrl || input.pairing?.serverUrl || this.config.serverUrl);
      let token = input.token || input.pairing?.token || '';
      let pairingDeviceId = input.pairing?.deviceId;

      if (!token) {
        if (!input.username || !password) {
          const err = new Error('请提供同步令牌，或输入账号和密码进行配对');
          err.status = 400;
          throw err;
        }
        const loginResult = await loginAndCreateToken({
          serverUrl,
          username: String(input.username),
          password,
          code: input.code ? String(input.code) : undefined,
          deviceId: pairingDeviceId || this.config.deviceId,
          deviceName: this.config.deviceName,
        });
        token = loginResult.token;
        pairingDeviceId = pairingDeviceId || loginResult.deviceId;
      }

      const session = await this.actions.verifyToken(serverUrl, token, pairingDeviceId || this.config.deviceId);
      const source = this._checkSource(serverUrl, session);
      const settings = { serverUrl };
      if (typeof pairingDeviceId === 'string' && pairingDeviceId.length >= 1 && pairingDeviceId.length <= 80) {
        settings.deviceId = pairingDeviceId;
      }
      const previousToken = this.token || await this.secretStore.loadToken() || '';
      await this.secretStore.saveToken(token);
      try {
        this.configStore.update(settings);
        this._rememberSource(source);
      } catch (error) {
        if (previousToken) await this.secretStore.saveToken(previousToken);
        else await this.secretStore.clearToken();
        throw error;
      }
      this.token = token;
      this._rememberActionCapabilities(session);
      this.onSession(session);
      this.authPausedUntil = 0;
      password = null;
      this.http.setApiBaseOverride(''); // reset override for new serverUrl

      this.state.configured = true;
      this.state.online = true;
      this.state.state = 'idle';
      this.state.message = '';
      this.state.serverUrl = serverUrl;
      this.state.deviceId = this.config.deviceId;
      this._emitSync();

      // Restart loops with new token / serverUrl / deviceId (whether previously started or not)
      this.stopped = false;
      this.started = true;
      this._startLoops();
      return { ok: true, user: session?.user || null };
    } finally {
      this.changingConnection = false;
      if (wasStarted && !this.started && this.token) {
        this.stopped = false;
        this.started = true;
        this._startLoops();
      }
      password = null;
      input.password = undefined;
    }
  }

  async unpair() {
    if (this.changingConnection) throw makeSyncError(409, '已有连接设置操作正在进行');
    this.changingConnection = true;
    try {
      await this.stop();
      await this.secretStore.clearToken();
      const tasks=readTasks(this.db);
      if(tasks.enabled)this.db.setSetting('personal_tasks',{...tasks,enabled:false,rev:tasks.rev+1,error:''});
      this.token = '';
      this.onSession(null);
      this.authPausedUntil = 0;
      this.state.configured = false;
      this.state.online = false;
      this.state.state = 'offline';
      this.state.message = '已解除配对，本地笔记完整保留';
      this.state.protection = this._protection();
      this._emitSync();
      return { ok: true };
    } finally {
      this.changingConnection = false;
    }
  }

  async updateSyncSettings(patch = {}) {
    if (this.changingConnection) throw makeSyncError(409, '已有连接设置操作正在进行');
    this.changingConnection = true;
    const restart = this.started || Boolean(this.token);
    try {
      // Keep the legacy address before editing settings, and stop the active
      // cycle before its HTTP client can see the new address.
      await this.stop();
      if (!this.db.getState('syncSource', '')) this._rememberSource(this.source);
      const { serverChanged } = this.configStore.update(patch);
      if (serverChanged) this.http.setApiBaseOverride('');
    } finally {
      this.changingConnection = false;
      if (restart) {
        this.stopped = false;
        this.started = true;
        this._startLoops();
      }
    }
    return this.getSyncSettings();
  }

  isPairedAddress() {
    return this.source.url === normalizeServerUrl(this.config.serverUrl);
  }

  async verifyConnection(options = {}) {
    if (this.changingConnection || !this.isPairedAddress()) throw sourceError();
    const url = normalizeServerUrl(this.config.serverUrl);
    const token = this.token;
    const session = await this._request('/session', { timeoutMs: 12000, ...options });
    if (this.changingConnection || !this.isPairedAddress() || token !== this.token) throw sourceError();
    this._rememberSource(this._checkSource(url, session));
    this._rememberActionCapabilities(session);
    this.onSession(session);
    return session;
  }

  _checkSource(url, session) {
    if (session?.apiVersion !== 1 || !session.user?.staff || session.user.id == null) {
      throw makeSyncError(502, '博客没有返回有效的笔记本同步会话', { code: 'SYNC_PROTOCOL_ERROR' });
    }
    const userId = String(session.user.id);
    const serverId = typeof session.serverId === 'string' && session.serverId ? session.serverId : null;
    const old = this.source;
    // Legacy profiles have only the URL. A stable server ID permits an
    // authenticated move to a new address without attaching to a different DB.
    const sameServer = old.serverId && serverId ? old.serverId === serverId : old.url === url && !old.serverId;
    const hasLegacyMirror = this.db.getState('initializedSnapshot', '') === '1' || this.db.get(`
      SELECT EXISTS(SELECT 1 FROM notes WHERE remote_id IS NOT NULL)
        OR EXISTS(SELECT 1 FROM remote_records WHERE remote_id IS NOT NULL)
        OR EXISTS(SELECT 1 FROM tags WHERE remote_id IS NOT NULL)
        OR EXISTS(SELECT 1 FROM sync_outbox WHERE remote_id IS NOT NULL OR attempts > 0)
        OR EXISTS(SELECT 1 FROM action_queue) AS present
    `).present;
    if ((old.userId || hasLegacyMirror) && (!sameServer || (old.userId && old.userId !== userId))) {
      throw sourceError();
    }
    return { url, userId, serverId };
  }

  _rememberSource(source) {
    if (!deepEqual(source, this.source) || !this.db.getState('syncSource', '')) {
      this.db.setState('syncSource', JSON.stringify(source));
    }
    this.source = source;
  }

  _rememberActionCapabilities(session) {
    const data = JSON.stringify(Array.isArray(session.idempotentActions) ? session.idempotentActions : []);
    if (this.db.getState('idempotentActions', '') !== data) this.db.setState('idempotentActions', data);
  }

  getSyncSettings() {
    const c = this.config;
    return {
      serverUrl: c.serverUrl,
      deviceId: c.deviceId,
      deviceName: c.deviceName,
      autoSync: c.autoSync !== false,
      pollIntervalMs: c.pollIntervalMs,
      pushDebounceMs: c.pushDebounceMs,
      configured: !!this.token,
      protection: this._protection(),
    };
  }

  // ---------------- Sync cycle mutex ----------------

  async restoreLocalBackup(restore) {
    if (this.changingConnection) throw makeSyncError(409, '已有连接设置操作正在进行');
    this.changingConnection = true;
    const restart = this.started;
    try {
      await this.stop();
      return restore();
    } finally {
      this.changingConnection = false;
      if (restart) {
        this.stopped = false;
        this.started = true;
        this._startLoops();
      }
    }
  }

  syncNow(opts = {}) {
    if (this.changingConnection) return Promise.resolve(this.getStatus());
    if (this.uploadingNote && this.runningPromise) {
      return this.runningPromise.then(() => this.stopped ? this.getStatus() : this.syncNow(opts));
    }
    if (opts.signalSeq !== undefined && opts.signalSeq !== null && Number.isFinite(Number(opts.signalSeq))) {
      this.pendingSignalSeq = Math.max(this.pendingSignalSeq || 0, Number(opts.signalSeq));
    }
    const manual = opts.manual === true || opts.reason === 'manual' || opts.reason === 'sync-now' || opts.reason === 'pair';
    if (manual) {
      this.authPausedUntil = 0;
      this.db.run('UPDATE sync_outbox SET next_retry_at=0 WHERE blocked=0');
    }
    if (this.runningPromise) {
      this.rerunRequested = true;
      return this.runningPromise;
    }
    this.runningPromise = (async () => {
      this.cycleAbort = new AbortController();
      let result;
      let rounds = 0;
      let manualFlag = manual;
      do {
        this.rerunRequested = false;
        result = await this._runCycle(manualFlag);
        rounds++;
        manualFlag = false;
      } while (this.rerunRequested && rounds < 4 && !this.stopped);
      return result;
    })().finally(() => {
      this.cycleAbort = null;
      this.runningPromise = null;
    });
    return this.runningPromise;
  }

  // Share the sync mutex, but never reset retries, send other entries, or
  // advance the global pull cursor/heartbeat for a single post submission.
  syncOneNote(id) {
    return this.submitOne('note:' + id);
  }

  scheduleTaskSync() {
    clearTimeout(this.taskTimer);
    if(this.stopped || !this.token || !this.config.autoSync)return;
    this.taskTimer=setTimeout(()=>this.syncTaskList().catch(()=>{}),400);
    this.taskTimer.unref?.();
  }

  async syncTaskList() {
    clearTimeout(this.taskTimer);
    while(this.runningPromise)await this.runningPromise;
    if(!this.token || this.changingConnection || this.stopped || !this.isPairedAddress())
      throw makeSyncError(409,'请检查博客配对和网络连接。');
    if(!readTasks(this.db).enabled)throw makeSyncError(409,'请先开启独立待办同步。');
    this.uploadingNote=true;
    this.cycleAbort=new AbortController();
    this.runningPromise=this._runCycle(true,{tasksOnly:true}).finally(()=>{
      this.uploadingNote=false;
      this.cycleAbort=null;
      this.runningPromise=null;
      this._emitSync();
    });
    const status=await this.runningPromise;
    if(!status.online || status.errorCode)throw makeSyncError(503,status.message || '博客暂时不可用。');
  }

  async submitOne(key) {
    const queued = this.db.get('SELECT mutation_id FROM sync_outbox WHERE subject_key=?', key);
    if (!queued) return this.getStatus();
    while (this.runningPromise) await this.runningPromise;
    if (this.changingConnection || this.stopped) return this.getStatus();
    const submission = { key, mutation: queued.mutation_id };
    this.uploadingNote = true;
    this.cycleAbort = new AbortController();
    this.runningPromise = this._runCycle(true, { submission }).finally(() => {
      this.uploadingNote = false;
      this.cycleAbort = null;
      this.runningPromise = null;
      this._emitSync();
    });
    return this.runningPromise;
  }

  async recheck() {
    if (this.changingConnection) throw makeSyncError(409, '连接设置正在更新，请稍后再核对');
    if (this.rechecking) return this.runningPromise;
    if (this.runningPromise) await this.runningPromise;
    if (this.rechecking || this.changingConnection || this.runningPromise) {
      throw makeSyncError(409, '已有同步操作正在运行，请稍后再核对');
    }
    this.rechecking = true;
    this.cycleAbort = new AbortController();
    this.runningPromise = this._runCycle(true, { pullOnly: true }).finally(() => {
      this.rechecking = false;
      this.cycleAbort = null;
      this.runningPromise = null;
      this._emitSync();
      if (this.pendingSignalSeq > this.completedSignalSeq && this.config.autoSync) this.schedulePush();
    });
    await this.runningPromise;
    return this.getStatus();
  }

  async _runCycle(manual = false, { pullOnly = false, submission = null, tasksOnly = false } = {}) {
    const signalToConfirm = this.pendingSignalSeq;
    if (!this.token) {
      try { this.token = (await this.secretStore.loadToken()) || ''; } catch { this.token = ''; }
    }
    if (!this.token) {
      this.state.configured = false;
      this.state.online = false;
      this.state.state = 'offline';
      this.state.message = '尚未配对博客账号';
      this._refreshCounts();
      if (this.state.errorCount > 0) {
        this.state.state = 'error';
        this.state.message = uploadErrorSummaryMessage(this.state.errorCount);
      }
      this._emitSync();
      return this.getStatus();
    }
    this.state.configured = true;
    if (!this.isPairedAddress()) {
      this.state.online = false;
      this.state.state = 'error';
      this.state.message = this.state.lastError = SOURCE_MESSAGE;
      this.state.errorCode = 'SYNC_SOURCE_MISMATCH';
      this._emitSync();
      return this.getStatus();
    }
    if (this.authPausedUntil > Date.now() && !manual) {
      this.state.state = 'error';
      this.state.message = AUTH_MESSAGE;
      this._refreshCounts();
      this._emitSync();
      return this.getStatus();
    }

    this.state.state = 'syncing';
    this.state.errorCode = null;
    this.state.online = true;
    this.cycleNotice = null;
    this._emitSync();

    try {
      const session = await this.verifyConnection();
      if (tasksOnly) {
        await syncTasks(this,session);
        this._computeFinalState();
        return this.getStatus();
      }
      const permissions = JSON.stringify({
        superuser: Boolean(session.user.superuser),
        names: Array.isArray(session.user.permissions) ? [...session.user.permissions].sort() : [],
      });
      const cursor = this.db.getState('cursor', '0') || '0';
      const highWater = String(session.cursorHighWater ?? '');
      if (/^\d+$/.test(cursor) && /^\d+$/.test(highWater) && BigInt(cursor) > BigInt(highWater)) {
        throw makeSyncError(409, '博客数据库的同步进度早于本机，待同步修改已保留。请先核对博客数据库是否已恢复。', { code: 'SYNC_CURSOR_AHEAD' });
      }
      // 1. Snapshot if first sync
      if (pullOnly || this.db.getState('initializedSnapshot', '') !== '1' ||
          this.db.getState('syncPermissions', '') !== permissions) {
        await this._pullSnapshot();
        this.db.setState('syncPermissions', permissions);
      }
      if (pullOnly) {
        await this._pullChanges();
        await syncTasks(this,session,true);
        this.db.setState('lastRecheckAt', nowIso());
        this.cycleNotice = '博客内容核对完成';
        this._computeFinalState();
        this.onLibraryChange('recheck');
        return this.getStatus();
      }

      // 2. Push outbox
      const pushRes = submission ? await this._pushBatch(submission) : await this._pushOutbox();
      if (pushRes.authFailed) {
        this._markAuthError();
        return this.getStatus();
      }
      if (pushRes.networkFailed) {
        this._markOffline();
        return this.getStatus();
      }

      if (submission) {
        this.authPausedUntil = 0;
        this._computeFinalState();
        return this.getStatus();
      }

      // 3. Pull changes
      const pullRes = await this._pullChanges();
      if (pullRes.authFailed) { this._markAuthError(); return this.getStatus(); }
      if (pullRes.networkFailed) { this._markOffline(); return this.getStatus(); }

      // 4. Drain action queue
      await syncTasks(this,session);
      const actionRes = await this._drainActionQueue();
      if (actionRes.authFailed) { this._markAuthError(); return this.getStatus(); }
      if (actionRes.networkFailed) { this._markOffline(); return this.getStatus(); }

      // 5. Completed full cycle -> confirm signalSeq via heartbeat
      const confirmedSignal = Math.max(this.completedSignalSeq, signalToConfirm || 0);
      this.completedSignalSeq = confirmedSignal;
      if (this.pendingSignalSeq <= confirmedSignal) this.pendingSignalSeq = 0;
      this.db.setState('completedSignalSeq', String(this.completedSignalSeq));
      this.state.lastSyncAt = nowIso();
      this.db.setState('lastSyncAt', this.state.lastSyncAt);
      this.state.online = true;

      this._computeFinalState();
      // Send heartbeat after full push+pull+queue finished
      await this._sendHeartbeat();
      this._emitSync();
      if (this.autoMergedCount > 0) {
        this.onLibraryChange('sync');
        this.autoMergedCount = 0;
      }
      return this.getStatus();
    } catch (error) {
      if (this.cycleAbort?.signal.aborted) return this.getStatus();
      if (error.code === 'SYNC_SOURCE_MISMATCH') {
        this.state.state = 'error';
        this.state.online = false;
        this.state.message = this.state.lastError = error.message;
      } else if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
        this._markAuthError();
      } else if (isNetworkError(error)) {
        this._markOffline();
      } else {
        this.state.state = 'error';
        this.state.message = error.message || '同步出现异常';
        this.state.lastError = error.message || '';
      }
      this.state.errorCode = error.code || null;
      this._refreshCounts();
      this._emitSync();
      return this.getStatus();
    }
  }

  _computeFinalState() {
    this._refreshCounts();
    const blocked = this.db.get('SELECT COUNT(*) AS c FROM sync_outbox WHERE blocked=1').c;
    if (this.state.errorCount > 0) {
      this.state.state = 'error';
      this.state.message = uploadErrorSummaryMessage(this.state.errorCount);
      this.state.lastError = this.state.message;
    } else if (blocked > 0) {
      const first = this.db.get('SELECT last_error FROM sync_outbox WHERE blocked=1 ORDER BY updated_at LIMIT 1');
      this.state.state = 'error';
      this.state.message = first?.last_error ? `部分修改未能上传：${first.last_error}` : '有修改被服务器拒绝上传';
      this.state.lastError = this.state.message;
    } else if (this.state.pendingCount || this.state.actionPending) {
      this.state.state = 'idle';
      this.state.message = this.state.reviewCount ? '有 ' + this.state.reviewCount + ' 篇修改需要在编辑器确认提交' : '仍有本地修改等待同步';
      this.state.lastError = null;
    } else {
      this.state.state = 'synced';
      this.state.message = this.cycleNotice || '同步完成';
      this.state.lastError = null;
    }
  }

  _markOffline() {
    this.state.online = false;
    this._refreshCounts();
    if (this.state.errorCount > 0) {
      this.state.state = 'error';
      this.state.message = uploadErrorSummaryMessage(this.state.errorCount);
    } else {
      this.state.state = 'offline';
      this.state.message = OFFLINE_MESSAGE;
    }
    this._emitSync();
  }

  _markAuthError() {
    this.authPausedUntil = Date.now() + 5 * 60_000;
    this.state.online = false;
    this.state.state = 'error';
    this.state.message = AUTH_MESSAGE;
    this.state.lastError = AUTH_MESSAGE;
    this._refreshCounts();
    this._emitSync();
  }

  async _sendHeartbeat() {
    if (!this.token || !this.isPairedAddress() || this.changingConnection || this.state.state === 'error' && !this.state.online) return;
    this._refreshCounts();
    try {
      const result = await this._request('/heartbeat', {
        method: 'POST',
        body: {
          deviceId: this.config.deviceId,
          label: this.config.deviceName,
          cursor: this.db.getState('cursor', '0') || '0',
          state: this.state.conflictCount > 0 ? 'conflict' : (this.state.state === 'syncing' ? 'synced' : this.state.state),
          message: String(this.state.message || '').slice(0, 280),
          pendingCount: this.state.pendingCount,
          conflictCount: this.state.conflictCount,
          lastSyncAt: this.state.lastSyncAt,
          signalSeq: this.completedSignalSeq,
        },
        timeoutMs: 15000,
      });
      const seq = Number(result?.signalSeq);
      if (Number.isSafeInteger(seq) && seq > this.completedSignalSeq && seq > this.pendingSignalSeq &&
          this.config.autoSync && !this.stopped && !this.changingConnection) {
        this.syncNow({ reason: 'heartbeat-signal', signalSeq: seq }).catch(() => {});
      }
    } catch {
      // Heartbeat failure does not discard already-pulled data
    }
  }

  // ---------------- Snapshot & Changes ----------------

  _request(path, options) {
    return this.http.request(path, { ...options, signal: this.cycleAbort?.signal });
  }

  async _pullSnapshot() {
    let afterType = '';
    let afterId = '';
    let highWater = null;
    let pages = 0;
    while (true) {
      pages++;
      if (pages > 5000) throw new Error('snapshot 分页异常中止');
      const qs = new URLSearchParams({ limit: '200' });
      if (afterType) { qs.set('afterType', afterType); qs.set('afterId', afterId || ''); }
      if (highWater !== null && highWater !== undefined) qs.set('highWater', String(highWater));
      const res = await this._request(`/snapshot?${qs.toString()}`, { timeoutMs: 30000 });
      if (!Array.isArray(res?.items) || typeof res?.done !== 'boolean' || !/^\d+$/.test(String(res.highWater ?? ''))) {
        throw new Error('博客快照响应不完整，已保留同步进度');
      }
      const items = res.items;
      if (highWater === null) highWater = String(res.highWater);
      if (String(res.highWater) !== highWater) throw new Error('博客快照分页水位不一致，请重试');
      this.db.transaction(() => {
        for (const item of items) this.applyRemoteItem(item, { fromSync: true });
      });
      this._emitLibrarySoon('sync');
      if (res?.done === true) break;
      const nextType = res?.nextType ?? '';
      const nextId = res?.nextId ?? '';
      if (!nextType || !nextId || (nextType === afterType && nextId === afterId)) {
        throw new Error('博客快照分页未推进，请重试');
      }
      afterType = nextType;
      afterId = nextId;
    }
    const hw = highWater !== null && highWater !== undefined ? String(highWater) : '0';
    this.db.transaction(() => {
      this.db.setState('cursor', hw);
      this.db.setState('initializedSnapshot', '1');
    });
    this.state.cursor = hw;
  }

  async _pullChanges() {
    let cursor = this.db.getState('cursor', '0') || '0';
    let pages = 0;
    while (true) {
      pages++;
      if (pages > 2000) throw new Error('changes 分页异常中止');
      const qs = new URLSearchParams({ after: String(cursor), limit: '200' });
      const res = await this._request(`/changes?${qs.toString()}`, { timeoutMs: 30000 });
      if (res?.resetRequired) {
        this.db.setState('initializedSnapshot', '');
        await this._pullSnapshot();
        cursor = this.db.getState('cursor', '0') || '0';
        continue;
      }
      if (!Array.isArray(res?.items) || res.nextCursor == null || typeof res.hasMore !== 'boolean') {
        throw new Error('博客增量响应不完整，已保留同步进度');
      }
      const items = res.items;
      const nextCursor = String(res.nextCursor);
      if (!nextCursor || (res.hasMore && nextCursor === cursor)) {
        throw new Error('博客增量分页未推进，请重试');
      }
      this.db.transaction(() => {
        for (const item of items) this.applyRemoteItem(item, { fromSync: true });
        this.db.setState('cursor', nextCursor);
      });
      cursor = nextCursor;
      this.state.cursor = cursor;
      if (items.length || res?.hasMore) this._emitLibrarySoon('sync');

      const pureNumeric = /^\d+$/.test(cursor);
      if (res?.hasMore === false && pureNumeric) break;
      if (res?.hasMore === false && !pureNumeric) {
        // Fetch continuation so opaque token resolves to final numeric high-water cursor
        continue;
      }
      if (res?.hasMore === true) continue;
      if (!items.length) break;
    }
    return { ok: true };
  }

  // ---------------- Push outbox ----------------

  _buildMutationForRow(row) {
    const localId = row.subject_key.slice(row.subject_key.indexOf(':') + 1);
    let entity = null;
    if (row.subject_kind === 'note') entity = this.db.get('SELECT * FROM notes WHERE id=?', localId);
    else if (row.subject_kind === 'tag') entity = this.db.get('SELECT * FROM tags WHERE id=?', localId);
    else entity = this.db.get('SELECT * FROM remote_records WHERE id=?', localId);
    if (!entity && row.op !== 'delete') return { orphan: true };
    const remoteId = entity?.remote_id ?? row.remote_id ?? null;
    const data = this.repo.buildOutboxPayload(row);
    const mutation = {
      mutationId: row.mutation_id,
      clientKey: row.client_key || localId,
      type: row.type,
      id: remoteId !== null && remoteId !== undefined && remoteId !== '' ? String(remoteId) : '0',
      op: row.op || 'upsert',
      baseVersion: Number(row.base_version) || 0,
      data,
    };
    if (row.op === 'delete') mutation.confirm = true;
    const localRev = entity?.local_rev ?? row.local_rev ?? 1;
    return {
      mutation,
      meta: {
        subjectKey: row.subject_key, subjectKind: row.subject_kind, type: row.type, localId,
        clientKey: mutation.clientKey, mutationId: row.mutation_id, localRev, op: mutation.op,
      },
    };
  }

  async _pushOutbox() {
    for (let batchIdx = 0; batchIdx < 50; batchIdx++) {
      const r = await this._pushBatch();
      if (r.authFailed || r.networkFailed) return r;
      if (!r.hadItems) return { ok: true };
    }
    return { ok: true };
  }

  async _pushBatch(submission = null) {
    const now = Date.now();
    const rows = submission ? this.db.all(
      "SELECT * FROM sync_outbox WHERE subject_key=? AND mutation_id=? AND op='upsert' AND blocked=0 AND subject_key NOT IN (SELECT subject_key FROM conflicts)",
      submission.key, submission.mutation,
    ) : this.db.all(
      `SELECT * FROM sync_outbox
       WHERE blocked=0 AND review_required=0 AND next_retry_at<=? AND subject_key NOT IN (SELECT subject_key FROM conflicts)
       ORDER BY created_at, rowid LIMIT 20`,
      now,
    );
    if (!rows.length) return { ok: true, hadItems: false };

    const built = [];
    for (const row of rows) {
      const b = this._buildMutationForRow(row);
      if (b.orphan) {
        this.db.run('DELETE FROM sync_outbox WHERE subject_key=?', row.subject_key);
        continue;
      }
      // A local attachment URL cannot be resolved on a published blog page.
      if (row.subject_kind === 'note' && row.op !== 'delete') {
        const body = String(b.mutation.data?.body ?? b.mutation.data?.introduction ?? '');
        if (b.mutation.data?.status === 'scheduled' && !(Date.parse(b.mutation.data.publish_at) > Date.now())) {
          this.db.transaction(() => this._recordUploadErrorConflict(b.meta, {
            message: '定时时间已过。请重新选择未来时间或改为立即发布。',
          }, 'VALIDATION_ERROR'));
          continue;
        }
        if (hasLocalLinks(body)) {
          this.db.transaction(() => this._recordUploadErrorConflict(b.meta, {
            message: '正文含仅本机可用的附件或链接，请先换成可公开访问的地址再同步。',
          }, 'VALIDATION_ERROR'));
          continue;
        }
      }
      built.push(b);
    }
    if (!built.length) return { ok: true, hadItems: true };

    let res;
    try {
      res = await this._request('/mutations', {
        method: 'POST',
        body: { deviceId: this.config.deviceId, mutations: built.map((b) => b.mutation) },
        timeoutMs: 30000,
      });
    } catch (error) {
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) return { authFailed: true };
      if (isNetworkError(error)) {
        this._backoffRows(built.map((b) => b.meta.subjectKey), now);
        return { networkFailed: true };
      }
      throw error;
    }

    const results = Array.isArray(res?.results) ? res.results : [];
    const byMutationId = new Map(results.map((r) => [r?.mutationId, r]));
    if (byMutationId.size !== results.length || results.length !== built.length) {
      throw new Error('博客返回的上传回执不完整，修改仍在待同步队列中');
    }
    for (const { meta, mutation } of built) {
      const result = byMutationId.get(meta.mutationId);
      if (typeof result?.ok !== 'boolean') throw new Error('博客未返回对应的上传回执，已保留待同步修改');
      const current = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', meta.subjectKey);
      if (!current || current.client_key !== meta.clientKey) continue;
      if (!result.ok && current.mutation_id !== meta.mutationId) continue;
      this.db.transaction(() => {
        if (result.ok) {
          const item = result.item;
          const fixedId = mutation.id !== '0' && !mutation.id.startsWith('local:');
          if (!item || item.type !== meta.type || item.id == null || !Number.isSafeInteger(Number(item.version)) ||
              Number(item.version) < 1 || (fixedId && String(item.id) !== mutation.id) ||
              (meta.op === 'delete' ? item.deleted !== true
                : item.deleted ? result.duplicate !== true
                  : !item.data || Array.isArray(item.data) || typeof item.data !== 'object')) {
            throw new Error('博客上传回执缺少正确的对象和版本，已保留待同步修改');
          }
          this._handlePushOk(meta, item, result.duplicate === true, mutation.data);
        } else if (result.code === 'VERSION_CONFLICT') {
          this._handleVersionConflict(meta, result);
        } else {
          const code = ['VALIDATION_ERROR', 'FORBIDDEN', 'NOT_FOUND'].includes(result.code) ? result.code : 'UPLOAD_REJECTED';
          this._recordUploadErrorConflict(meta, result, code);
        }
      });
    }

    this._refreshCounts();
    return { ok: true, hadItems: true };
  }

  _backoffRows(subjectKeys, now = Date.now()) {
    for (const key of subjectKeys) {
      const row = this.db.get('SELECT attempts FROM sync_outbox WHERE subject_key=?', key);
      if (!row) continue;
      const attempts = (row.attempts || 0) + 1;
      const delay = NETWORK_BACKOFFS[Math.min(attempts - 1, NETWORK_BACKOFFS.length - 1)];
      this.db.run('UPDATE sync_outbox SET attempts=?, next_retry_at=?, last_error=?, updated_at=? WHERE subject_key=?',
        attempts, now + delay, OFFLINE_MESSAGE, nowIso(), key);
    }
  }

  _reconcileTagsFromItemData(data) {
    if (!data || !Array.isArray(data.tags)) return;
    for (const t of data.tags) {
      if (!t || t.id === undefined || !t.name) continue;
      const remoteId = String(t.id);
      let tag = this.db.get('SELECT * FROM tags WHERE remote_id=?', remoteId);
      if (!tag) {
        tag = this.db.get('SELECT * FROM tags WHERE name=? AND remote_id IS NULL AND deleted=0 AND dirty=0 AND local_only=0 ORDER BY created_at LIMIT 1', t.name);
      }
      if (tag) {
        if (!tag.remote_id) {
          const dup = this.db.get('SELECT id FROM tags WHERE remote_id=?', remoteId);
          if (!dup || dup.id === tag.id) this.db.run('UPDATE tags SET remote_id=? WHERE id=?', remoteId, tag.id);
        }
        if (!tag.slug && t.slug) this.db.run('UPDATE tags SET slug=? WHERE id=?', t.slug, tag.id);
      } else if (t.name) {
        // Ensure a tag row exists so note_tags can point to local UUIDs
        const id = uuid();
        const now = nowIso();
        try {
          this.db.run('INSERT INTO tags(id,remote_id,name,slug,remote_version,data_json,base_json,dirty,deleted,local_rev,created_at,updated_at) VALUES(?,?,?,?,0,?,?,0,0,1,?,?)',
            id, remoteId, t.name, t.slug || '', JSON.stringify({ id: t.id, name: t.name, slug: t.slug || '' }), '{}', now, now);
        } catch { /* ignore duplicate */ }
      }
    }
  }

  _localTagIdsForRemoteTagIds(tagIds = [], tagsMeta = []) {
    const out = [];
    for (const rid of tagIds || []) {
      const t = this.db.get('SELECT id FROM tags WHERE remote_id=? AND deleted=0', String(rid));
      if (t) out.push(t.id);
    }
    for (const tm of tagsMeta || []) {
      const t = tm?.id ? this.db.get('SELECT id FROM tags WHERE remote_id=?', String(tm.id)) : null;
      if (t && !out.includes(t.id)) out.push(t.id);
    }
    return out;
  }

  _handlePushOk(meta, item, duplicate = false, sentData = {}) {
    const now = nowIso();
    if (duplicate && item.deleted && meta.op !== 'delete') {
      const remoteId = String(item.id);
      if (meta.subjectKind === 'note') this.db.run('UPDATE notes SET remote_id=? WHERE id=?', remoteId, meta.localId);
      if (meta.subjectKind === 'record') this.db.run('UPDATE remote_records SET remote_id=? WHERE id=?', remoteId, meta.localId);
      if (meta.subjectKind === 'tag') this.db.run('UPDATE tags SET remote_id=? WHERE id=?', remoteId, meta.localId);
      this.db.run('UPDATE sync_outbox SET remote_id=? WHERE subject_key=?', remoteId, meta.subjectKey);
      this._recordUploadErrorConflict(meta, { currentItem: item }, 'NOT_FOUND');
      return;
    }
    if (meta.subjectKind === 'note') {
      const note = this.db.get('SELECT * FROM notes WHERE id=?', meta.localId);
      if (!note) { this.repo.deleteOutbox(meta.subjectKey); return; }
      // A response can arrive after the user detached the post, cancelled
      // creation, or continued writing while a delete was in flight.
      const outstanding = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', meta.subjectKey);
      if (!outstanding || !note.remote_type || (meta.clientKey && outstanding.client_key !== meta.clientKey)) return;
      if (meta.op === 'delete') {
        if (outstanding.mutation_id !== meta.mutationId || !note.pending_delete) {
          this._recordUploadErrorConflict(meta, { message: '博客文章已删除，保留本地修改' }, 'NOT_FOUND');
          return;
        }
        this.repo.deleteNoteLocal(note.id);
        return;
      }
      const remoteId = item.id !== undefined && item.id !== null ? String(item.id) : note.remote_id;
      const version = Number(item.version) || (note.remote_version || 0) + 1;
      const itemData = item.data && typeof item.data === 'object' ? item.data : {};
      if (!note.remote_id && remoteId) {
        // A lost create response followed by a pull can materialize a mirror.
        // Only the acknowledged server ID proves the identity, never the title,
        // slug or body. Preserve any independently edited copy and its queue.
        const mirror = this._findLocalNoteForRemote(meta.type, remoteId);
        if (mirror && mirror.id !== note.id) {
          const pristine = !mirror.dirty && !mirror.conflict && !mirror.pending_delete &&
            mirror.local_rev === 1 && mirror.remote_version === version && !mirror.locked &&
            !mirror.bookmarked && !mirror.favorite && !mirror.archived && !mirror.trashed &&
            !this.repo.getSettings().localPins?.includes(mirror.id) &&
            !this.db.get("SELECT 1 FROM sync_outbox WHERE subject_key=?", 'note:' + mirror.id) &&
            !this.db.get("SELECT 1 FROM note_history WHERE note_id=? AND source!='create' UNION ALL SELECT 1 FROM attachments WHERE note_id=? UNION ALL SELECT 1 FROM note_notebooks WHERE note_id=? UNION ALL SELECT 1 FROM note_links WHERE target_note_id=? AND target_remote_id IS NULL LIMIT 1", mirror.id, mirror.id, mirror.id, mirror.id);
          if (!pristine) {
            this.repo.detachNote(note.id);
            this.onLibraryChange('sync');
            return;
          }
          this.db.run('UPDATE note_links SET target_note_id=? WHERE target_note_id=?', note.id, mirror.id);
          this.db.run("UPDATE note_history SET note_id=?,source='sync-recovered' WHERE note_id=?", note.id, mirror.id);
          this.repo.deleteNoteLocal(mirror.id);
        }
      }
      this._reconcileTagsFromItemData(itemData);

      const curOutbox = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', meta.subjectKey);
      if (duplicate && !this._matchesCreation(sentData, itemData, meta.type)) {
        // A previous create committed despite a lost response. Its canonical
        // snapshot is not an acknowledgement of the currently queued draft.
        this.db.run('UPDATE notes SET remote_id=? WHERE id=?', remoteId, note.id);
        this.db.run('UPDATE sync_outbox SET remote_id=? WHERE subject_key=?', remoteId, meta.subjectKey);
        this._recordUploadErrorConflict(meta, {
          currentItem: item, message: '博客已收到较早的草稿，本地有更新的版本。请核对后继续上传。',
        }, 'VERSION_CONFLICT');
        return;
      }
      const unchanged = curOutbox.mutation_id === meta.mutationId;

      if (unchanged) {
        this.repo.deleteOutbox(meta.subjectKey);
        // Apply canonical server item cleanly preserving local-only flags
        this._writeCleanNoteFromItem(note.id, { ...item, id: item.id ?? remoteId, data: itemData, version, deleted: false });
      } else {
        // Newer local edits exist -> keep local fields, advance base_version to acked version
        this.db.run('UPDATE notes SET remote_id=?, remote_version=?, base_json=?, dirty=1, updated_at=? WHERE id=?',
          remoteId, version, JSON.stringify(itemData), now, note.id);
        this.db.run('UPDATE sync_outbox SET base_version=?, remote_id=?, updated_at=? WHERE subject_key=?', version, remoteId, now, meta.subjectKey);
      }
      this.db.run('DELETE FROM conflicts WHERE subject_key=?', meta.subjectKey);
      this.onLibraryChange('sync');
      return;
    }

    if (meta.subjectKind === 'tag') {
      const tag = this.db.get('SELECT * FROM tags WHERE id=?', meta.localId);
      if (!tag) { this.repo.deleteOutbox(meta.subjectKey); return; }
      const curOutbox = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', meta.subjectKey);
      if (!curOutbox || curOutbox.client_key !== meta.clientKey) return;
      const unchanged = curOutbox.mutation_id === meta.mutationId;
      if (meta.op === 'delete') {
        if (!unchanged) {
          this._recordUploadErrorConflict(meta, { currentItem: item }, 'NOT_FOUND');
          return;
        }
        this.db.run('DELETE FROM note_tags WHERE tag_id=?', tag.id);
        this.db.run('DELETE FROM tags WHERE id=?', tag.id);
        this.repo.deleteOutbox(meta.subjectKey);
        return;
      }
      const remoteId = String(item.id);
      const itemData = item.data || {};
      // Handle case another local tag already holds this remote_id
      const other = this.db.get('SELECT * FROM tags WHERE remote_id=? AND id != ?', remoteId, tag.id);
      let targetTagId = tag.id;
      if (other) {
        if (!unchanged || other.dirty || other.remote_version > Number(item.version)) {
          this._recordUploadErrorConflict(meta, {
            currentItem: item, message: '同名博客标签已有本地副本，待同步修改已保留。',
          }, 'VERSION_CONFLICT');
          return;
        }
        this.db.run('INSERT OR IGNORE INTO note_tags(note_id,tag_id) SELECT note_id, ? FROM note_tags WHERE tag_id=?', other.id, tag.id);
        this.db.run('DELETE FROM note_tags WHERE tag_id=?', tag.id);
        this.db.run('DELETE FROM tags WHERE id=?', tag.id);
        targetTagId = other.id;
      }
      this.db.run('UPDATE tags SET remote_id=?, name=COALESCE(?,name), slug=COALESCE(?,slug), remote_version=?, data_json=?, base_json=?, dirty=?, local_only=0, updated_at=? WHERE id=?',
        remoteId, unchanged ? itemData.name || null : null, unchanged ? itemData.slug || null : null, Number(item.version),
        unchanged ? JSON.stringify(itemData) : tag.data_json, JSON.stringify(itemData), unchanged ? 0 : 1, now, targetTagId);
      if (unchanged) this.repo.deleteOutbox(meta.subjectKey);
      else if (curOutbox) this.db.run('UPDATE sync_outbox SET base_version=? WHERE subject_key=?', Number(item.version) || 1, meta.subjectKey);

      // Propagate new remote tag id into notes' data_json.tag_ids without dirtying notes
      const linkedNotes = this.db.all('SELECT n.id, n.data_json FROM notes n JOIN note_tags nt ON nt.note_id=n.id WHERE nt.tag_id=?', targetTagId);
      for (const ln of linkedNotes) {
        const d = parseJson(ln.data_json, {});
        const set = new Set((d.tag_ids || []).map(Number).filter(Number.isFinite));
        set.add(Number(remoteId));
        d.tag_ids = [...set].sort((a, b) => a - b);
        this.db.run('UPDATE notes SET data_json=? WHERE id=?', JSON.stringify(d), ln.id);
      }
      return;
    }

    // remote_records
    const rec = this.db.get('SELECT * FROM remote_records WHERE id=?', meta.localId);
    if (!rec) { this.repo.deleteOutbox(meta.subjectKey); return; }
    const curOutbox = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', meta.subjectKey);
    if (!curOutbox || curOutbox.client_key !== meta.clientKey) return;
    const unchanged = curOutbox.mutation_id === meta.mutationId;
    if (meta.op === 'delete') {
      if (!unchanged) {
        this._recordUploadErrorConflict(meta, { currentItem: item }, 'NOT_FOUND');
        return;
      }
      this.db.run('DELETE FROM remote_records WHERE id=?', rec.id);
      this.repo.deleteOutbox(meta.subjectKey);
      this.db.run('DELETE FROM conflicts WHERE subject_key=?', meta.subjectKey);
      if (rec.type === 'category') {
        const itemId = item.id != null ? String(item.id) : rec.remote_id;
        this.db.run("UPDATE notebooks SET source='local', remote_category_id=NULL, category_record_id=NULL WHERE category_record_id=? OR (remote_category_id IS NOT NULL AND remote_category_id=?)", rec.id, itemId || '');
      }
      return;
    }
    const remoteId = item.id !== undefined ? String(item.id) : rec.remote_id;
    const version = Number(item.version) || 1;
    const itemData = item.data && typeof item.data === 'object' ? item.data : {};
    if (!rec.remote_id && rec.type === 'category') {
      const mirror = this.db.get("SELECT id FROM remote_records WHERE type='category' AND remote_id=?", remoteId);
      if (mirror && mirror.id !== rec.id) {
        if (!unchanged || !this._matchesCreation(sentData, itemData, 'category')) {
          this._recordUploadErrorConflict(meta, {currentItem:item, message:'此分类还有其他修改，请在分类管理中核对。'}, 'VERSION_CONFLICT');
          return;
        }
        // The downloaded category already owns the remote ID. Retain local
        // notebook memberships if the placeholder was used before the receipt.
        this.db.run("UPDATE notebooks SET source='local',category_record_id=NULL,remote_category_id=NULL WHERE category_record_id=? AND (EXISTS(SELECT 1 FROM note_notebooks WHERE notebook_id=notebooks.id) OR EXISTS(SELECT 1 FROM notebooks child WHERE child.parent_id=notebooks.id))", rec.id);
        this.db.run("DELETE FROM notebooks WHERE category_record_id=? AND remote_category_id IS NULL", rec.id);
        this.db.run('DELETE FROM remote_records WHERE id=?', rec.id);
        this.repo.deleteOutbox(meta.subjectKey);
        this.onLibraryChange('sync');
        return;
      }
    }
    if (duplicate && !this._matchesCreation(sentData, itemData, meta.type)) {
      this.db.run('UPDATE remote_records SET remote_id=? WHERE id=?', remoteId, rec.id);
      this.db.run('UPDATE sync_outbox SET remote_id=? WHERE subject_key=?', remoteId, meta.subjectKey);
      this._recordUploadErrorConflict(meta, {
        currentItem: item, message: '博客已收到较早的版本，本地有更新的修改，请核对后继续上传。',
      }, 'VERSION_CONFLICT');
      return;
    }
    this.db.run('UPDATE remote_records SET remote_id=?, remote_version=?, base_json=?, updated_at=? WHERE id=?',
      remoteId, version, JSON.stringify(itemData), now, rec.id);
    if (unchanged) {
      this.db.run('UPDATE remote_records SET data_json=?, dirty=0, pending_delete=0 WHERE id=?', JSON.stringify(itemData), rec.id);
      this.repo.deleteOutbox(meta.subjectKey);
    } else if (curOutbox) {
      this.db.run('UPDATE sync_outbox SET base_version=?, remote_id=? WHERE subject_key=?', version, remoteId, meta.subjectKey);
    }
    if (rec.type === 'category') {
      this.repo.ensureCategoryNotebook(remoteId, unchanged ? itemData : parseJson(rec.data_json, {}), { categoryRecordId: rec.id });
      this.db.run("UPDATE notebooks SET remote_category_id=?, source='category' WHERE category_record_id=?", remoteId, rec.id);
    }
    this.onLibraryChange('sync');
  }

  _matchesCreation(sent, remote, type) {
    if (type === 'post') {
      const equivalent = { ...sent };
      if (!equivalent.slug) equivalent.slug = remote.slug;
      if (equivalent.status === 'published' && !equivalent.publish_at) equivalent.publish_at = remote.publish_at;
      if (equivalent.tag_names?.length) {
        const names = new Set(equivalent.tag_names);
        const expectedIds = new Set((equivalent.tag_ids || []).map(String));
        for (const tag of remote.tags || []) if (names.delete(tag.name)) expectedIds.add(String(tag.id));
        if (names.size) return false;
        equivalent.tag_ids = [...expectedIds];
      }
      return this._semanticEqual(equivalent, remote);
    }
    return Object.entries(sent).every(([key, value]) => key === 'slug' && !value || deepEqual(value, remote[key]));
  }

  _extractRemoteConflictInfo(result, noteRow) {
    const ci = result?.currentItem && typeof result.currentItem === 'object' ? result.currentItem : null;
    let remoteData = null;
    if (ci) {
      if (ci.data !== undefined) remoteData = ci.data;
      else if ('body' in ci || 'title' in ci || 'name' in ci) remoteData = ci;
    }
    if (remoteData === null && result?.data && typeof result.data === 'object') remoteData = result.data;
    let remoteVersion = 0;
    if (ci && ci.version !== undefined && ci.version !== null && ci.version !== '') remoteVersion = Number(ci.version) || 0;
    if (!remoteVersion && result?.currentVersion !== undefined && result?.currentVersion !== null) remoteVersion = Number(result.currentVersion) || 0;
    if (!remoteVersion && noteRow) remoteVersion = Number(noteRow.remote_version) || 0;
    const currentItem = ci && remoteData && typeof remoteData === 'object'
      ? { type: ci.type || noteRow?.remote_type || 'post', id: ci.id ?? noteRow?.remote_id, version: remoteVersion, deleted: !!ci.deleted, data: remoteData }
      : null;
    return { remoteData, remoteVersion, currentItem };
  }

  _handleVersionConflict(meta, result) {
    if (result.currentItem?.deleted === true) {
      this.applyRemoteItem(result.currentItem);
      return;
    }
    if (meta.subjectKind !== 'note') {
      const currentItem = result?.currentItem || null;
      const localId = meta.localId;
      const table = meta.subjectKind === 'tag' ? 'tags' : 'remote_records';
      const row = this.db.get(`SELECT * FROM ${table} WHERE id=?`, localId);
      if (!row) { this.repo.deleteOutbox(meta.subjectKey); return; }
      const local = meta.subjectKind === 'tag' ? { name: row.name, slug: row.slug } : parseJson(row.data_json, {});
      const base = parseJson(row.base_json || '{}', {});
      this.repo.upsertConflict({
        subjectKey: meta.subjectKey, subjectKind: meta.subjectKind, type: meta.type,
        title: local.name || local.title || meta.type, base, local, remote: currentItem?.data ?? null,
        remoteVersion: currentItem?.version ?? result.currentVersion ?? 0, remoteItem: currentItem,
        code: 'VERSION_CONFLICT', message: result.message || DEFAULT_VERSION_CONFLICT_MESSAGE,
      });
      this.db.run('UPDATE sync_outbox SET last_error=? WHERE subject_key=?', result.message || DEFAULT_VERSION_CONFLICT_MESSAGE, meta.subjectKey);
      this._refreshCounts();
      return;
    }
    const note = this.db.get('SELECT * FROM notes WHERE id=?', meta.localId);
    if (!note) { this.repo.deleteOutbox(meta.subjectKey); return; }
    const { remoteData, remoteVersion, currentItem } = this._extractRemoteConflictInfo(result, note);
    const message = result?.message || DEFAULT_VERSION_CONFLICT_MESSAGE;
    const localPayload = this.repo.buildNotePayload(note);
    if (meta.op === 'upsert' && remoteData && typeof remoteData === 'object' &&
        !result?.currentItem?.deleted && this._remoteBusinessEqual(remoteData, note.remote_type, note)) {
      this.repo.deleteOutbox(meta.subjectKey);
      this.db.run('DELETE FROM conflicts WHERE subject_key=?', meta.subjectKey);
      this._writeCleanNoteFromItem(note.id, { ...currentItem, type: currentItem?.type || note.remote_type || 'post', id: currentItem?.id ?? note.remote_id, version: remoteVersion || 1, data: remoteData, deleted: false });
      this._refreshCounts();
      return;
    }
    const base = parseJson(note.base_json, {});
    const local = { ...parseJson(note.data_json, {}), ...localPayload };
    this.repo.upsertConflict({
      subjectKey: meta.subjectKey, subjectKind: 'note', type: note.remote_type || meta.type,
      title: note.title || '未命名笔记', base, local, remote: remoteData,
      remoteVersion, remoteItem: currentItem, code: 'VERSION_CONFLICT', message,
    });
    // Retain outbox row with original base_version; conflicts table excludes it from auto push
    if (this.db.get('SELECT 1 FROM sync_outbox WHERE subject_key=?', meta.subjectKey)) {
      this.db.run('UPDATE sync_outbox SET last_error=?, next_retry_at=0, updated_at=? WHERE subject_key=?', message, nowIso(), meta.subjectKey);
    } else {
      this.repo.upsertOutbox({
        subjectKey: meta.subjectKey, subjectKind: 'note', type: note.remote_type || 'post', remoteId: note.remote_id,
        baseVersion: note.remote_version || 0, op: 'upsert', payload: localPayload, localRev: note.local_rev, clientKey: note.id, preserveBase: false,
      });
      this.db.run('UPDATE sync_outbox SET last_error=? WHERE subject_key=?', message, meta.subjectKey);
    }
    this.db.run('UPDATE notes SET dirty=1, conflict=1 WHERE id=?', note.id);
    this._refreshCounts();
  }

  _recordUploadErrorConflict(meta, result, code) {
    const defaults = {
      VERSION_CONFLICT: DEFAULT_VERSION_CONFLICT_MESSAGE,
      VALIDATION_ERROR: '内容未通过博客校验规则',
      FORBIDDEN: '缺少博客对应模型的操作权限',
      NOT_FOUND: REMOTE_DELETED_MESSAGE,
    };
    const message = result?.message || defaults[code] || '上传被博客拒绝';
    if (meta.subjectKind === 'note') {
      const note = this.db.get('SELECT * FROM notes WHERE id=?', meta.localId);
      if (!note) return;
      const ci = result?.currentItem && typeof result.currentItem === 'object' ? result.currentItem : null;
      const remoteData = ci && ci.data !== undefined ? ci.data : null;
      const remoteVersion = Number(ci?.version ?? result?.currentVersion ?? note.remote_version ?? 0) || 0;
      const localPayload = this.repo.buildNotePayload(note);
      const local = { ...parseJson(note.data_json, {}), ...localPayload };
      this.repo.upsertConflict({
        subjectKey: meta.subjectKey, subjectKind: 'note', type: note.remote_type || meta.type,
        title: note.title || '未命名笔记', base: parseJson(note.base_json, {}), local,
        remote: remoteData, remoteVersion, remoteItem: ci, code, message,
      });
      if (this.db.get('SELECT 1 FROM sync_outbox WHERE subject_key=?', meta.subjectKey)) {
        this.db.run('UPDATE sync_outbox SET last_error=?, updated_at=? WHERE subject_key=?', message, nowIso(), meta.subjectKey);
      } else {
        this.repo.upsertOutbox({
          subjectKey: meta.subjectKey, subjectKind: 'note', type: note.remote_type || 'post', remoteId: note.remote_id,
          baseVersion: note.remote_version || 0, op: meta.op || 'upsert', payload: localPayload, localRev: note.local_rev, clientKey: note.id, preserveBase: false,
        });
        this.db.run('UPDATE sync_outbox SET last_error=? WHERE subject_key=?', message, meta.subjectKey);
      }
      this.db.run('UPDATE notes SET dirty=1, conflict=1 WHERE id=?', note.id);
    } else {
      const table = meta.subjectKind === 'tag' ? 'tags' : 'remote_records';
      const row = this.db.get(`SELECT * FROM ${table} WHERE id=?`, meta.localId);
      if (!row) return;
      const local = meta.subjectKind === 'tag' ? { name: row.name, slug: row.slug } : parseJson(row.data_json, {});
      this.repo.upsertConflict({
        subjectKey: meta.subjectKey, subjectKind: meta.subjectKind, type: meta.type,
        title: local.name || local.title || meta.type, base: parseJson(row.base_json || '{}', {}), local,
        remote: result?.currentItem?.data ?? null, remoteVersion: Number(result?.currentItem?.version ?? result?.currentVersion ?? 0) || 0,
        remoteItem: result?.currentItem || null, code, message,
      });
      this.db.run('UPDATE sync_outbox SET last_error=? WHERE subject_key=?', message, meta.subjectKey);
    }
    this._refreshCounts();
  }

  _semanticEqual(localPayload, remoteData, noteRow) {
    const fields = ['title', 'slug', 'excerpt', 'body', 'kind', 'status', 'category_id', 'library_book_id', 'allow_comments', 'pinned'];
    for (const k of fields) {
      if (k in localPayload || k in remoteData) {
        const lv = localPayload[k];
        const rv = remoteData[k];
        if (['category_id', 'library_book_id'].includes(k)) {
          if ((lv ? Number(lv) : null) !== (rv ? Number(rv) : null)) return false;
        } else if (typeof lv === 'boolean' || typeof rv === 'boolean') {
          if (!!lv !== !!rv) return false;
        } else if ((lv ?? '') !== (rv ?? '')) return false;
      }
    }
    if (normTs(localPayload.publish_at) !== normTs(remoteData.publish_at)) return false;
    const lt = [...(localPayload.tag_ids || [])].map(Number).sort((a, b) => a - b);
    const rt = [...(remoteData.tag_ids || [])].map(Number).sort((a, b) => a - b);
    if (JSON.stringify(lt) !== JSON.stringify(rt)) return false;
    if (localPayload.tag_names?.length) {
      const remoteNames = new Set((remoteData.tags || []).map((t) => t.name));
      for (const n of localPayload.tag_names) if (!remoteNames.has(n)) return false;
    }
    void noteRow;
    return true;
  }

  // ---------------- Apply remote items ----------------

  applyRemoteItem(item) {
    if (!item?.type || item.id == null || !Number.isSafeInteger(Number(item.version)) ||
        Number(item.version) < 1 || typeof item.deleted !== 'boolean') {
      throw new Error('博客同步对象缺少有效标识或版本，请重新同步');
    }
    const type = String(item.type);
    const id = String(item.id);
    const version = Number(item.version);
    const tombstone = this.db.get('SELECT version FROM sync_tombstones WHERE type=? AND remote_id=?', type, id);
    if (tombstone && version <= tombstone.version) return;
    // The local row may be gone after a deletion. Keep its terminal version
    // so an overlapping page or a delayed result cannot resurrect it.
    if (item.deleted) {
      const table = type === 'post' || type === 'page' || type === 'site'
        ? 'notes' : type === 'tag' ? 'tags' : 'remote_records';
      const qualifier = table === 'notes' ? ' AND remote_type=?' : table === 'remote_records' ? ' AND type=?' : '';
      const row = qualifier
        ? this.db.get(`SELECT remote_version FROM ${table} WHERE remote_id=?${qualifier}`, id, type)
        : this.db.get('SELECT remote_version FROM tags WHERE remote_id=?', id);
      if (row && row.remote_version > version) return;
      this.db.run(`INSERT INTO sync_tombstones(type,remote_id,version) VALUES(?,?,?)
        ON CONFLICT(type,remote_id) DO UPDATE SET version=excluded.version`, type, id, version);
    } else if (!item.data || Array.isArray(item.data) || typeof item.data !== 'object') {
      throw new Error('博客同步对象缺少正文数据，请重新同步');
    }
    if (type === 'post' || type === 'page' || type === 'site') {
      if (type === 'post' && item.data?.kind === 'reference') {
        item = { ...item, data: { ...item.data, kind: 'article' } };
      }
      this._applyRemoteNoteItem(item, type);
      return;
    }
    if (type === 'tag') {
      this._applyRemoteTagItem(item);
      return;
    }
    this._applyRemoteRecordItem(item, type);
  }

  _findLocalNoteForRemote(type, remoteId) {
    return this.db.get('SELECT * FROM notes WHERE remote_type=? AND remote_id=?', type, String(remoteId));
  }

  _notePatchFromRemoteData(type, data, itemId) {
    const body = type === 'site' ? String(data.introduction || '') : String(data.body || '');
    if (type === 'site') {
      return {
        remoteType: 'site', remoteId: String(itemId), dataJson: JSON.stringify(data), noteType: 'about', kind: 'about',
        title: '关于我', body, excerpt: String(data.description || ''), preview: String(data.description || '').slice(0, 160),
        status: 'published', publishAt: null, categoryId: null, libraryBookId: null, slug: '',
        hasTodo: 0, wordCount: this.repo._wordCount ? this.repo._wordCount(body) : body.length,
        syncEnabled: 1, pendingDelete: 0, trashed: 0, trashedAt: null,
      };
    }
    if (type === 'page') {
      const desc = String(data.description || '');
      return {
        remoteType: 'page', remoteId: String(itemId), dataJson: JSON.stringify(data), noteType: 'page', kind: 'page',
        title: String(data.title || ''), body, excerpt: desc, preview: desc.slice(0, 160) || String(data.body || '').slice(0, 80),
        slug: String(data.slug || ''), status: 'published', publishAt: null, categoryId: null, libraryBookId: null,
        syncEnabled: 1, pendingDelete: 0, trashed: 0, trashedAt: null,
      };
    }
    const categoryId = data.category_id != null ? String(data.category_id) : null;
    const libraryBookId = data.library_book_id != null ? String(data.library_book_id) : null;
    const excerpt = String(data.excerpt || '');
    return {
      remoteType: 'post', remoteId: String(itemId), dataJson: JSON.stringify(data), noteType: 'post',
      kind: postKind(data.kind), title: String(data.title || ''), body, excerpt,
      preview: String(excerpt || body.replace(/[#>*`~[\]]/g, ' ')).replace(/\s+/g, ' ').slice(0, 160),
      slug: String(data.slug || ''), status: data.status || 'draft', publishAt: data.publish_at || null,
      categoryId, libraryBookId,
      syncEnabled: 1, pendingDelete: 0, trashed: 0, trashedAt: null,
    };
  }

  _ensureCategoryForNoteData(data) {
    if (data.category_id == null) return;
    const catId = String(data.category_id);
    let catInfo = data.category && typeof data.category === 'object' ? data.category : null;
    if (!catInfo || !catInfo.name) {
      const rec = this.db.get("SELECT data_json FROM remote_records WHERE type='category' AND remote_id=? AND deleted=0", catId);
      if (rec) catInfo = parseJson(rec.data_json, {});
    }
    this.repo.ensureCategoryNotebook(catId, catInfo || { name: `分类 ${catId}` });
  }

  _writeCleanNoteFromItem(existingId, item, { historySource = 'remote' } = {}) {
    if (!item || item.deleted || !item.data || typeof item.data !== "object") return null;
    const type = item.type || this.db.get('SELECT remote_type FROM notes WHERE id=?', existingId)?.remote_type || 'post';
    const data = item.data || {};
    this._reconcileTagsFromItemData(data);
    const patch = {
      ...this._notePatchFromRemoteData(type, data, item.id),
      remoteVersion: Number(item.version) || 0,
      baseJson: JSON.stringify(data),
      dirty: 0,
      conflict: 0,
    };
    patch.allowComments = data.allow_comments === false ? 0 : 1;
    patch.pinned = data.pinned ? 1 : 0;
    const tagIds = this._localTagIdsForRemoteTagIds(data.tag_ids || [], data.tags || []);
    const row = this.db.get('SELECT * FROM notes WHERE id=?', existingId);
    if (!row) return null;
    const updated = this.repo.writeCleanNote(row.id, patch, { tagIds, historySource });
    this._applySyncedBooleans(row.id, data, type);
    if (type === 'post') this._ensureCategoryForNoteData(data);
    if (type === 'post') this.repo.relinkUnresolvedForRemoteNote(existingId, String(item.id));
    return updated;
  }

  _applySyncedBooleans(noteId, data, type) {
    const row = this.db.get('SELECT * FROM notes WHERE id=?', noteId);
    if (!row) return;
    // word_count / has_todo computed cleanly using repo helpers via update patch
    const wc = (String(row.body || '').match(/[㐀-鿿]/g) || []).length +
      (String(row.body || '').replace(/[㐀-鿿]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
    const hasTodo = (this.repo.md.extractTasks(row.body || '') || []).some((t) => !t.checked) ? 1 : 0;
    const allowComments = type === 'post' ? (data.allow_comments === false ? 0 : 1) : row.allow_comments;
    const pinned = type === 'post' ? (data.pinned ? 1 : 0) : row.pinned;
    this.db.run('UPDATE notes SET allow_comments=?, pinned=?, word_count=?, has_todo=? WHERE id=?', allowComments, pinned, wc, hasTodo, noteId);
  }

  _applyRemoteNoteItem(item, type) {
    const remoteId = String(item.id);
    const existing = this._findLocalNoteForRemote(type, remoteId);
    const subjectKey = existing ? `note:${existing.id}` : null;

    if (item.deleted) {
      if (!existing) return;
      this._applyRemoteDeletionToNote(existing, item);
      return;
    }
    const data = item.data || {};
    if (type === 'site' && item.id !== undefined) {
      // Keep single About site mapping
    }

    if (!existing) {
      this._reconcileTagsFromItemData(data);
      const patch = this._notePatchFromRemoteData(type, data, remoteId);
      const tagIds = this._localTagIdsForRemoteTagIds(data.tag_ids || [], data.tags || []);
      const row = this.repo.createNote({
        title: patch.title, body: patch.body, excerpt: patch.excerpt, slug: patch.slug,
        kind: patch.kind, status: patch.status, publishAt: patch.publishAt,
        categoryId: patch.categoryId, libraryBookId: patch.libraryBookId,
        remoteType: patch.remoteType, remoteId: patch.remoteId, remoteVersion: item.version || 1,
        noteType: patch.noteType, data, tagIds,
      }, { fromSync: true });
      this.db.transaction(() => {
        const id = row.id;
        this.db.run('UPDATE notes SET data_json=?, base_json=?, dirty=0, local_rev=1, conflict=0 WHERE id=?',
          JSON.stringify(data), JSON.stringify(data), id);
        this._applySyncedBooleans(id, data, type);
        if (type === 'post') this._ensureCategoryForNoteData(data);
        if (tagIds.length) this.repo.writeCleanNote(id, {}, { tagIds, historySource: null });
        if (type === 'post') this.repo.relinkUnresolvedForRemoteNote(id, remoteId);
      });
      this._emitLibrarySoon('sync');
      return;
    }

    // Existing conflict: refresh remote side + local_json only; never overwrite local note fields
    if (this.repo.hasConflict(subjectKey)) {
      const c = this.db.get('SELECT id, remote_version, code FROM conflicts WHERE subject_key=?', subjectKey);
      const localSnapshot = { ...parseJson(existing.data_json, {}), ...this.repo.buildNotePayload(existing) };
      if (!c || (Number(item.version) || 0) >= (c.remote_version || 0)) {
        this.repo.upsertConflict({
          subjectKey, subjectKind: 'note', type, title: existing.title || '未命名笔记',
          local: localSnapshot, remote: data, remoteVersion: Number(item.version) || 0, remoteItem: item,
          code: c?.code,
        });
      }
      this.db.run('UPDATE notes SET conflict=1 WHERE id=?', existing.id);
      this._applyUploadErrorBanner();
      this._emitSync();
      return;
    }

    const outboxRow = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
    const isDirty = !!existing.dirty || !!outboxRow;

    if (!isDirty) {
      if ((Number(item.version) || 0) < (existing.remote_version || 0)) return;
      this.db.transaction(() => {
        this._writeCleanNoteFromItem(existing.id, item, { historySource: 'remote' });
      });
      this._emitLibrarySoon('sync');
      return;
    }

    // Dirty / outbox handling (local-first: never overwrite local unsynced edits)
    const baseVersion = outboxRow ? (outboxRow.base_version || 0) : (existing.remote_version || 0);
    const incomingVersion = Number(item.version) || 0;
    const B = parseJson(existing.base_json, {});

    // Our own write echo or stale remote version: do not overwrite local edits
    if (outboxRow && incomingVersion <= baseVersion) {
      this.db.run("UPDATE notes SET remote_version=MAX(remote_version, ?) WHERE id=?", incomingVersion, existing.id);
      return;
    }

    // Local payload already equals remote state -> clean up outbox and adopt canonical
    if (outboxRow?.op !== 'delete' && this._remoteBusinessEqual(data, type, existing)) {
      this.db.transaction(() => {
        if (outboxRow) this.repo.deleteOutbox(subjectKey);
        this._writeCleanNoteFromItem(existing.id, item, { historySource: null });
      });
      this.onLibraryChange("sync");
      return;
    }

    // Remote version advanced but canonical business fields unchanged vs base -> just advance base_version
    if (!this._remoteChangedFromBase(B, data, type)) {
      this.db.transaction(() => {
        this.db.run("UPDATE notes SET remote_version=?, base_json=? WHERE id=?", incomingVersion, JSON.stringify(data), existing.id);
        if (outboxRow) this.db.run("UPDATE sync_outbox SET base_version=? WHERE subject_key=?", incomingVersion, subjectKey);
        this.repo.relinkUnresolvedForRemoteNote(existing.id, remoteId);
      });
      return;
    }

    // Concurrent divergence -> local-first: keep local note untouched, record VERSION_CONFLICT and pause push
    this._recordPullConflict(existing, item);
  }

  _remoteChangedFromBase(B, R, type) {
    const keys = type === "page"
      ? ["title", "description", "slug", "public", "body"]
      : (type === "site" ? ["name", "author", "description", "introduction", "navigation", "social", "footer", "reading_category_id"] : ["title", "excerpt", "slug", "kind", "status", "category_id", "library_book_id", "publish_at", "allow_comments", "pinned", "body"]);
    for (const k of keys) {
      const bv = k === "publish_at" ? (B[k] || null) : B[k];
      const rv = k === "publish_at" ? (R[k] || null) : R[k];
      if (JSON.stringify(bv ?? null) !== JSON.stringify(rv ?? null)) return true;
    }
    if (type === "post" && JSON.stringify([...(B.tag_ids || [])].map(Number).sort((a, b) => a - b)) !== JSON.stringify([...(R.tag_ids || [])].map(Number).sort((a, b) => a - b))) return true;
    return false;
  }

  _recordPullConflict(noteRow, item) {
    if (!noteRow || !item) return;
    const subjectKey = `note:${noteRow.id}`;
    const localPayload = this.repo.buildNotePayload(noteRow);
    const local = { ...parseJson(noteRow.data_json, {}), ...localPayload };
    const base = parseJson(noteRow.base_json, {});
    const message = PULL_CONFLICT_MESSAGE;
    this.db.transaction(() => {
      this.repo.upsertConflict({
        subjectKey, subjectKind: 'note', type: noteRow.remote_type || item.type || 'post',
        title: noteRow.title || '未命名笔记', base, local, remote: item.data || {},
        remoteVersion: Number(item.version) || 0, remoteItem: item, code: 'VERSION_CONFLICT', message,
      });
      const outbox = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
      if (outbox) {
        this.db.run('UPDATE sync_outbox SET last_error=?, next_retry_at=0, updated_at=? WHERE subject_key=?', message, nowIso(), subjectKey);
      } else {
        this.repo.upsertOutbox({
          subjectKey, subjectKind: 'note', type: noteRow.remote_type || 'post', remoteId: noteRow.remote_id,
          baseVersion: noteRow.remote_version || 0, op: 'upsert', payload: localPayload, localRev: noteRow.local_rev,
          clientKey: noteRow.id, preserveBase: false,
        });
        this.db.run('UPDATE sync_outbox SET last_error=? WHERE subject_key=?', message, subjectKey);
      }
      this.db.run('UPDATE notes SET dirty=1, conflict=1 WHERE id=?', noteRow.id);
    });
    this._applyUploadErrorBanner();
    this._emitSync();
    this.onLibraryChange('conflict');
  }

  _remoteBusinessEqual(remoteData, type, note) {
    const localPayload = this.repo.buildNotePayload(note);
    if (type === 'site' && !Object.hasOwn(localPayload,'reading_category_id')) {
      localPayload.reading_category_id = parseJson(note.data_json, {}).reading_category_id;
    }
    if (type === 'page' || type === 'site') return !this._remoteChangedFromBase(localPayload, remoteData, type);
    return this._semanticEqual(localPayload, remoteData, note);
  }

  _applyRemoteDeletionToNote(existing, item, { forceClean = false } = {}) {
    const subjectKey = `note:${existing.id}`;
    const outbox = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
    if (existing.remote_type === 'site') return; // Never hard-delete About site note
    if (!forceClean && outbox?.op === 'delete' && existing.pending_delete) {
      this.repo.deleteNoteLocal(existing.id);
      this.onLibraryChange('sync');
      return;
    }

    if (!forceClean && (existing.dirty || outbox)) {
      // Local-first: never delete/move/touch local dirty note on remote hard-delete. Record NOT_FOUND conflict and pause push.
      this.db.transaction(() => {
        const cur = this.db.get('SELECT * FROM notes WHERE id=?', existing.id);
        if (!cur) return;
        this.repo.recordSnapshot(cur, 'remote-delete-preserve');
        const local = { ...parseJson(cur.data_json, {}), ...this.repo.buildNotePayload(cur) };
        this.repo.upsertConflict({
          subjectKey, subjectKind: 'note', type: cur.remote_type || 'post', title: cur.title || '未命名笔记',
          base: parseJson(cur.base_json, {}), local, remote: { deleted: true },
          remoteVersion: Number(item?.version) || Number(cur.remote_version) || 0, remoteItem: item || null,
          code: 'NOT_FOUND', message: REMOTE_DELETED_MESSAGE,
        });
        const ob = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
        if (ob) {
          this.db.run('UPDATE sync_outbox SET last_error=?, updated_at=? WHERE subject_key=?', REMOTE_DELETED_MESSAGE, nowIso(), subjectKey);
        } else {
          this.repo.upsertOutbox({
            subjectKey, subjectKind: 'note', type: cur.remote_type || 'post', remoteId: cur.remote_id,
            baseVersion: cur.remote_version || 0, op: 'upsert', payload: this.repo.buildNotePayload(cur), localRev: cur.local_rev,
            clientKey: cur.id, preserveBase: false,
          });
          this.db.run('UPDATE sync_outbox SET last_error=? WHERE subject_key=?', REMOTE_DELETED_MESSAGE, subjectKey);
        }
        this.db.run('UPDATE notes SET dirty=1, conflict=1 WHERE id=?', cur.id);
      });
      this._applyUploadErrorBanner();
      this._emitSync();
      this.onLibraryChange('conflict');
      return;
    }

    // Clean local note: detach remote identity and keep as pure local note in place (never resurrect remote, never trash).
    this.db.transaction(() => {
      const snap = { ...this.repo.serializeNote(existing), deletedBackup: true };
      this.db.run('INSERT INTO deleted_backups(id,origin_type,origin_remote_id,title,snapshot_json,created_at) VALUES(?,?,?,?,?,?)',
        uuid(), existing.remote_type, existing.remote_id, existing.title, JSON.stringify(snap), nowIso());
      this.repo.recordSnapshot(existing, 'remote-delete-detach');
      this.repo.deleteOutbox(subjectKey);
      this.db.run('DELETE FROM conflicts WHERE subject_key=?', subjectKey);
      this._detachNoteRowToPureLocal(existing.id);
    });
    this.onLibraryChange('sync');
  }

  _detachNoteRowToPureLocal(noteId) {
    const row = this.db.get('SELECT * FROM notes WHERE id=?', noteId);
    if (!row) return;
    const nextStatus = row.status === 'trash' ? 'draft' : (row.status || 'draft');
    this.db.run(
      `UPDATE notes SET remote_type=NULL, remote_id=NULL, remote_version=0, base_json='{}', sync_enabled=0, note_type='local',
       status=?, trashed=0, trashed_at=NULL, dirty=0, conflict=0, pending_delete=0, updated_at=? WHERE id=?`,
      nextStatus, nowIso(), noteId,
    );
  }

  _applyRemoteTagItem(item) {
    const remoteId = String(item.id);
    const version = Number(item.version);
    if (item.deleted) {
      const tag = this.db.get('SELECT * FROM tags WHERE remote_id=?', remoteId);
      if (tag) {
        const subjectKey = `tag:${tag.id}`;
        const outbox = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
        if (outbox?.op !== 'delete' && (tag.dirty || outbox || this.repo.hasConflict(subjectKey))) {
          const local = { name: tag.name, slug: tag.slug };
          this.repo.upsertConflict({
            subjectKey, subjectKind: 'tag', type: 'tag', title: tag.name,
            base: parseJson(tag.base_json, {}), local, remote: { deleted: true },
            remoteVersion: version,
            remoteItem: item, code: 'NOT_FOUND',
            message: '博客标签已删除，本地标签与关联内容已保留，请选择解除同步或另行处理。',
          });
          this.db.run('UPDATE tags SET dirty=1 WHERE id=?', tag.id);
          this._applyUploadErrorBanner();
          return;
        }
        this.db.transaction(() => {
          this.repo.deleteOutbox(subjectKey);
          this.db.run('DELETE FROM conflicts WHERE subject_key=?', subjectKey);
          if (outbox?.op === 'delete') this.db.run('DELETE FROM tags WHERE id=?', tag.id);
          else this._detachTag(tag);
        });
      } else {
        this.db.run('DELETE FROM sync_outbox WHERE subject_kind=? AND type=? AND remote_id=?', 'tag', 'tag', remoteId);
      }
      return;
    }
    const data = item.data || { name: `tag-${remoteId}` };
    const name = String(data.name || '标签');
    const slug = String(data.slug || '');
    this.db.transaction(() => {
      let tag = this.db.get('SELECT * FROM tags WHERE remote_id=?', remoteId);
      if (!tag) {
        tag = this.db.get('SELECT * FROM tags WHERE name=? AND remote_id IS NULL AND local_only=0 AND deleted=0 AND dirty=0 ORDER BY created_at LIMIT 1', name);
      }
      const now = nowIso();
      if (tag) {
        if (version < tag.remote_version) return;
        const subjectKey = `tag:${tag.id}`;
        const conflict = this.db.get('SELECT remote_version FROM conflicts WHERE subject_key=?', subjectKey);
        const outbox = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
        if (conflict || tag.dirty || outbox) {
          if (version <= (outbox?.base_version ?? tag.remote_version) || version < (conflict?.remote_version ?? 0)) return;
          if (outbox?.op === 'upsert' && !conflict && tag.name === name && tag.slug === slug) {
            this.repo.deleteOutbox(subjectKey);
          } else {
            this.repo.upsertConflict({
              subjectKey, subjectKind: 'tag', type: 'tag', title: tag.name,
              base: parseJson(tag.base_json, {}), local: { name: tag.name, slug: tag.slug }, remote: data,
              remoteVersion: version, remoteItem: item, code: 'VERSION_CONFLICT',
              message: '本地标签有未上传修改，博客版本未覆盖本地标签。',
            });
            return;
          }
        }
        this.db.run('UPDATE tags SET remote_id=?, name=?, slug=?, remote_version=?, data_json=?, base_json=?, dirty=0, deleted=0, updated_at=? WHERE id=?',
          remoteId, name, slug, Number(item.version) || 1, JSON.stringify(data), JSON.stringify(data), now, tag.id);
      } else {
        this.db.run('INSERT INTO tags(id,remote_id,name,slug,remote_version,data_json,base_json,dirty,deleted,local_rev,created_at,updated_at) VALUES(?,?,?,?,?,?,?,0,0,1,?,?)',
          uuid(), remoteId, name, slug, Number(item.version) || 1, JSON.stringify(data), JSON.stringify(data), now, now);
      }
    });
  }

  _detachTag(tag) {
    this.db.run(`UPDATE tags SET remote_id=NULL, remote_version=0, base_json='{}',
      dirty=0, deleted=0, local_only=1 WHERE id=?`, tag.id);
  }

  _applyRemoteRecordItem(item, type) {
    const remoteId = String(item.id);
    const data = item.data || {};
    const version = Number(item.version);
    const existing = this.db.get('SELECT * FROM remote_records WHERE type=? AND remote_id=?', type, remoteId);

    if (item.deleted) {
      if (existing) {
        const subjectKey = `record:${existing.id}`;
        const outbox = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
        if ((existing.dirty && !existing.pending_delete) || (outbox && outbox.op !== 'delete')) {
          this.repo.upsertConflict({
            subjectKey, subjectKind: 'record', type, title: `${data.name || data.title || type}（远端已删除）`,
            base: parseJson(existing.base_json, {}), local: parseJson(existing.data_json, {}), remote: { deleted: true },
            remoteVersion: version, remoteItem: item, code: 'NOT_FOUND',
            message: '博客已删除这条记录，本地修改已保留。',
          });
          return;
        }
        this.db.transaction(() => {
          this.repo.deleteOutbox(subjectKey);
          this.db.run('DELETE FROM conflicts WHERE subject_key=?', subjectKey);
          this.db.run('DELETE FROM remote_records WHERE id=?', existing.id);
          if (type === 'category') {
            this.db.run("UPDATE notebooks SET source='local', remote_category_id=NULL, category_record_id=NULL WHERE remote_category_id=?", remoteId);
          }
        });
      } else {
        this.db.run('DELETE FROM sync_outbox WHERE subject_kind=? AND type=? AND remote_id=?', 'record', type, remoteId);
        if (type === 'category') this.db.run("UPDATE notebooks SET source='local', remote_category_id=NULL WHERE remote_category_id=?", remoteId);
      }
      return;
    }

    const now = nowIso();
    this.db.transaction(() => {
      if (!existing) {
        const id = uuid();
        this.db.run(
          `INSERT INTO remote_records(id,type,remote_id,remote_version,data_json,base_json,dirty,deleted,local_rev,pending_delete,created_at,updated_at)
           VALUES(?,?,?,?,?,?,0,0,1,0,?,?)`,
          id, type, remoteId, Number(item.version) || 1, JSON.stringify(data), JSON.stringify(data), now, now,
        );
      } else {
        if (version < existing.remote_version) return;
        const subjectKey = `record:${existing.id}`;
        const outbox = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
        if (this.repo.hasConflict(subjectKey)) {
          const c = this.db.get('SELECT remote_version FROM conflicts WHERE subject_key=?', subjectKey);
          if ((Number(item.version) || 0) >= (c.remote_version || 0)) {
            this.repo.upsertConflict({ subjectKey, subjectKind: 'record', type, remote: data, remoteVersion: version, remoteItem: item });
          }
          return;
        }
        if (existing.dirty || outbox) {
          const B = parseJson(existing.base_json, {});
          const L = parseJson(existing.data_json, {});
          const R = data;
          if (version <= (outbox?.base_version ?? existing.remote_version)) return;
          if (outbox?.op !== 'delete' && deepEqual(L, R)) {
            this.db.run('UPDATE remote_records SET data_json=?, base_json=?, remote_version=?, dirty=0, pending_delete=0, updated_at=? WHERE id=?',
              JSON.stringify(R), JSON.stringify(R), Number(item.version) || 0, now, existing.id);
            this.repo.deleteOutbox(subjectKey);
          } else {
            this.repo.upsertConflict({
              subjectKey, subjectKind: 'record', type, title: L.title || L.name || type, base: B, local: L, remote: R,
              remoteVersion: Number(item.version) || 0, remoteItem: item,
            });
            return;
          }
        } else {
          this.db.run('UPDATE remote_records SET data_json=?, base_json=?, remote_version=?, dirty=0, deleted=0, updated_at=? WHERE id=?',
            JSON.stringify(data), JSON.stringify(data), Number(item.version) || 1, now, existing.id);
        }
      }
      if (type === 'category') {
        const rec = this.db.get('SELECT id FROM remote_records WHERE type=? AND remote_id=?', type, remoteId);
        this.repo.ensureCategoryNotebook(remoteId, data, { categoryRecordId: rec?.id || null });
      }
    });
    if (type === 'category' || type === 'home_tools' || type === 'library_book') this._emitLibrarySoon('sync');
  }

  _emitLibrarySoon(reason) {
    if (this._libTimer) return;
    this._libTimer = setTimeout(() => {
      this._libTimer = null;
      if (!this.stopped) this.onLibraryChange(reason);
    }, 100);
    this._libTimer.unref?.();
  }

  // ---------------- Action queue drain ----------------

  async _drainActionQueue() {
    const rows = this.db.all('SELECT * FROM action_queue WHERE next_retry_at<=? ORDER BY created_at LIMIT 20', Date.now());
    for (const row of rows) {
      let params = {};
      try { params = JSON.parse(row.payload_json || '{}'); } catch { params = {}; }
      if (!this.actions.canRetry(row.action, params)) {
        this.db.transaction(() => {
          this.actions.recordUnconfirmedAction(row.action, params, '旧版队列缺少可核对的操作编号，请检查博客后决定是否重试。');
          this.db.run('DELETE FROM action_queue WHERE id=?', row.id);
        });
        continue;
      }
      try {
        const result = await this.actions.callOnlineAction(row.action, params, { signal: this.cycleAbort?.signal, verified: true });
        this.db.run('INSERT INTO action_results(id,action,result_json,ok,message,created_at) VALUES(?,?,?,1,?,?)',
          uuid(), row.action, JSON.stringify(result ?? null), '队列动作已完成', nowIso());
        this.db.run('DELETE FROM action_queue WHERE id=?', row.id);
      } catch (error) {
        if (this.cycleAbort?.signal.aborted) throw error;
        if (error instanceof HttpError && error.status === 401) return { authFailed: true };
        if (isNetworkError(error)) {
          const attempts = (row.attempts || 0) + 1;
          const delay = NETWORK_BACKOFFS[Math.min(attempts - 1, NETWORK_BACKOFFS.length - 1)];
          this.db.run('UPDATE action_queue SET attempts=?, next_retry_at=?, last_error=? WHERE id=?', attempts, Date.now() + delay, OFFLINE_MESSAGE, row.id);
          return { networkFailed: true };
        }
        this.db.run('INSERT INTO action_results(id,action,result_json,ok,message,created_at) VALUES(?,?,?,0,?,?)',
          uuid(), row.action, 'null', String(error.message || '动作执行失败'), nowIso());
        this.db.run('DELETE FROM action_queue WHERE id=?', row.id);
      }
    }
    return { ok: true };
  }

  // ---------------- Conflict resolution ----------------

  _logResolution(c, strategy, preservedNoteId, localSnapshot, remoteSnapshot) {
    const noteIdPart = c.subject_key.slice(c.subject_key.indexOf(':') + 1);
    const note = c.subject_kind === 'note' ? this.db.get('SELECT remote_id, title, base_json FROM notes WHERE id=?', noteIdPart) : null;
    this.db.run(
      'INSERT INTO conflict_log(id,subject_key,remote_id,title,strategy,preserved_note_id,base_json,local_json,remote_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      uuid(), c.subject_key, note?.remote_id || '', note?.title || c.title || '', strategy, preservedNoteId || null,
      note?.base_json || JSON.stringify(c.base_json ? parseJson(c.base_json, {}) : {}),
      JSON.stringify(localSnapshot ?? {}), JSON.stringify(remoteSnapshot ?? {}), nowIso(),
    );
  }

  _assertSubjectCleanAfterPush(subjectKey, subjectKind, localId) {
    const c = this.db.get('SELECT * FROM conflicts WHERE subject_key=?', subjectKey);
    if (c) {
      const code = c.code || 'VERSION_CONFLICT';
      const noteRow = subjectKind === 'note' ? this.db.get('SELECT * FROM notes WHERE id=?', localId) : null;
      throw makeSyncError(statusForConflictCode(code), c.message || '上传内容与博客不一致', {
        code,
        conflictId: c.id,
        ...(noteRow ? { note: this.repo.serializeNote(noteRow) } : {}),
        remote: c.remote_json ? parseJson(c.remote_json, null) : null,
      });
    }
    const outbox = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
    if (subjectKind === 'note') {
      const noteRow = this.db.get('SELECT * FROM notes WHERE id=?', localId);
      if (!noteRow) throw Object.assign(new Error('笔记不存在'), { status: 404 });
      if (outbox || noteRow.dirty || !noteRow.remote_id) {
        throw makeSyncError(503, outbox?.blocked ? (outbox.last_error || EXPLICIT_OFFLINE_MESSAGE) : EXPLICIT_OFFLINE_MESSAGE, {
          code: 'OFFLINE', note: this.repo.serializeNote(noteRow),
        });
      }
      return noteRow;
    }
    if (outbox) throw makeSyncError(503, EXPLICIT_OFFLINE_MESSAGE, { code: 'OFFLINE' });
    return null;
  }

  async resolveConflict(id, strategy, data) {
    const c = this.db.get('SELECT * FROM conflicts WHERE id=? OR subject_key=?', String(id), String(id));
    if (!c) {
      const log = this.db.get('SELECT * FROM conflict_log WHERE id=?', String(id));
      if (log || data?.preservedNoteId) {
        return { ok: true, preservedNoteId: log?.preserved_note_id || data?.preservedNoteId || null };
      }
      const err = new Error('冲突记录不存在');
      err.status = 404;
      throw err;
    }
    const subjectKey = c.subject_key;
    const localId = subjectKey.slice(subjectKey.indexOf(':') + 1);
    const baseVersion = Number(c.remote_version) || 0;

    if (strategy === 'remote') {
      let resultNote = null;
      this.db.transaction(() => {
        if (c.subject_kind === 'note') {
          const note = this.db.get('SELECT * FROM notes WHERE id=?', localId);
          if (!note) throw Object.assign(new Error('笔记不存在'), { status: 404 });
          const localBefore = { ...parseJson(note.data_json, {}), ...this.repo.buildNotePayload(note) };
          this.repo.recordSnapshot(note, 'before-remote-apply');
          const remoteItem = c.remote_item_json ? parseJson(c.remote_item_json, null) : null;
          let remote = c.remote_json ? parseJson(c.remote_json, null) : null;
          if ((!remote || !Object.keys(remote).length) && remoteItem?.data) remote = remoteItem.data;
          if (remote && typeof remote === 'object' && !remote.deleted) {
            const type = remoteItem?.type || note.remote_type || c.type || 'post';
            const rid = remoteItem?.id ?? (remote.id !== undefined && remote.id !== null && remote.id !== '' ? remote.id : note.remote_id);
            this._writeCleanNoteFromItem(note.id, { type, id: rid, version: baseVersion, data: remote, deleted: false }, { historySource: null });
            this.db.run('UPDATE notes SET dirty=0, conflict=0 WHERE id=?', note.id);
          } else {
            this._detachNoteRowToPureLocal(note.id);
          }
          this.repo.deleteOutbox(subjectKey);
          this.db.run('DELETE FROM conflicts WHERE subject_key=?', subjectKey);
          this._logResolution(c, 'user-chose-remote', note.id, localBefore, remote || { deleted: true });
          resultNote = this.db.get('SELECT * FROM notes WHERE id=?', note.id);
        } else {
          const remote = parseJson(c.remote_json, {});
          this.db.run('DELETE FROM conflicts WHERE subject_key=?', subjectKey);
          this.repo.deleteOutbox(subjectKey);
          if (c.subject_kind === 'tag') {
            this.db.run('UPDATE tags SET name=?, slug=?, remote_version=?, data_json=?, base_json=?, dirty=0, updated_at=? WHERE id=?',
              remote.name || '', remote.slug || '', baseVersion, JSON.stringify(remote), JSON.stringify(remote), nowIso(), localId);
          } else {
            this.db.run('UPDATE remote_records SET data_json=?, base_json=?, remote_version=?, dirty=0, deleted=0, updated_at=? WHERE id=?',
              JSON.stringify(remote), JSON.stringify(remote), baseVersion, nowIso(), localId);
          }
        }
      });
      this.onLibraryChange('conflict-resolved');
      this._refreshCounts();
      return { ok: true, ...(resultNote ? { note: this.repo.serializeNote(resultNote) } : {}) };
    }

    if (strategy === 'local') {
      if (c.remote_version === null || c.remote_version === undefined || c.remote_version === '') {
        throw makeSyncError(409, '尚未获取到博客最新版本号，请先同步获取博客最新版本后再重试');
      }
      const localSnap = parseJson(c.local_json, {});
      const remoteSnap = c.remote_json ? parseJson(c.remote_json, null) : null;
      this.db.transaction(() => {
        this.db.run('DELETE FROM conflicts WHERE subject_key=?', subjectKey);
        this._requeueLocalForConflict(c, localId, baseVersion);
      });
      this.onLibraryChange('conflict-resolved');
      if (c.subject_kind === 'note') await this.syncOneNote(localId);
      else await this.syncNow({ reason: 'conflict-resolve', manual: true });
      const freshNote = this._assertSubjectCleanAfterPush(subjectKey, c.subject_kind, localId);
      this._logResolution(c, 'user-chose-local', freshNote ? freshNote.id : null, localSnap, remoteSnap);
      return { ok: true, ...(freshNote ? { note: this.repo.serializeNote(freshNote) } : {}) };
    }

    if (strategy === 'merged') {
      const localSnap = parseJson(c.local_json, {});
      const remoteSnap = c.remote_json ? parseJson(c.remote_json, null) : null;
      const patch = typeof data === 'string' ? { body: data } : (data && typeof data === 'object' ? { ...data } : {});
      delete patch.expectedLocalRev;
      this.db.transaction(() => {
        this.db.run('DELETE FROM conflicts WHERE subject_key=?', subjectKey);
        if (c.subject_kind === 'note') {
          this.repo.updateNote(localId, patch);
          const note = this.db.get('SELECT * FROM notes WHERE id=?', localId);
          if (!this.db.get('SELECT 1 FROM sync_outbox WHERE subject_key=?', subjectKey)) {
            this.repo.upsertOutbox({
              subjectKey, subjectKind: 'note', type: note.remote_type || 'post', remoteId: note.remote_id, baseVersion,
              op: 'upsert', payload: this.repo.buildNotePayload(note), localRev: note.local_rev, clientKey: note.id, preserveBase: false,
            });
          }
          this.db.run('UPDATE sync_outbox SET base_version=?, mutation_id=?, blocked=0, next_retry_at=0, last_error=\'\' WHERE subject_key=?', baseVersion, uuid(), subjectKey);
          this.db.run('UPDATE notes SET remote_version=?, conflict=0, dirty=1 WHERE id=?', baseVersion, localId);
        } else if (c.subject_kind === 'record') {
          const rec = this.db.get('SELECT * FROM remote_records WHERE id=?', localId);
          const nextData = { ...parseJson(rec.data_json, {}), ...patch };
          this.db.run('UPDATE remote_records SET data_json=?, dirty=1, local_rev=local_rev+1, updated_at=? WHERE id=?', JSON.stringify(nextData), nowIso(), localId);
          this.repo.upsertOutbox({
            subjectKey, subjectKind: 'record', type: rec.type, remoteId: rec.remote_id, baseVersion,
            op: 'upsert', payload: nextData, localRev: rec.local_rev + 1, clientKey: rec.id, preserveBase: false,
          });
          this.db.run('UPDATE sync_outbox SET base_version=? WHERE subject_key=?', baseVersion, subjectKey);
        }
      });
      this.onLibraryChange('conflict-resolved');
      if (c.subject_kind === 'note') await this.syncOneNote(localId);
      else await this.syncNow({ reason: 'conflict-resolve', manual: true });
      const freshNote = this._assertSubjectCleanAfterPush(subjectKey, c.subject_kind, localId);
      this._logResolution(c, 'user-merged', freshNote ? freshNote.id : null, localSnap, remoteSnap);
      return { ok: true, ...(freshNote ? { note: this.repo.serializeNote(freshNote) } : {}) };
    }

    if (strategy === 'reupload') {
      const newClientKey = uuid();
      const localSnap = parseJson(c.local_json, {});
      this.db.transaction(() => {
        this.db.run('DELETE FROM conflicts WHERE subject_key=?', subjectKey);
        this.repo.deleteOutbox(subjectKey);
        if (c.subject_kind === 'note') {
          const note = this.db.get('SELECT * FROM notes WHERE id=?', localId);
          if (!note) throw Object.assign(new Error('笔记不存在'), { status: 404 });
          const kind = postKind(note.kind);
          const d = { ...parseJson(note.data_json, {}), kind, status: 'draft', publish_at: null };
          this.db.run(
            `UPDATE notes SET remote_type='post', remote_id=NULL, remote_version=0, note_type='post', kind=?, status='draft', publish_at=NULL,
             sync_enabled=1, trashed=0, trashed_at=NULL, dirty=1, conflict=0, pending_delete=0, base_json='{}', data_json=?, updated_at=? WHERE id=?`,
            kind, JSON.stringify(d), nowIso(), localId);
          const fresh = this.db.get('SELECT * FROM notes WHERE id=?', localId);
          this.repo.upsertOutbox({
            subjectKey, subjectKind: 'note', type: 'post', remoteId: null, baseVersion: 0, op: 'upsert',
            payload: this.repo.buildNotePayload(fresh), localRev: fresh.local_rev, clientKey: newClientKey, preserveBase: false,
          });
          this.db.run('UPDATE sync_outbox SET client_key=?, base_version=0, remote_id=NULL WHERE subject_key=?', newClientKey, subjectKey);
        } else if (c.subject_kind === 'record') {
          const rec = this.db.get('SELECT * FROM remote_records WHERE id=?', localId);
          if (rec) {
            this.db.run('UPDATE remote_records SET remote_id=NULL, remote_version=0, dirty=1, pending_delete=0, base_json=\'{}\', updated_at=? WHERE id=?', nowIso(), localId);
            this.repo.upsertOutbox({
              subjectKey, subjectKind: 'record', type: rec.type, remoteId: null, baseVersion: 0, op: 'upsert',
              payload: parseJson(rec.data_json, {}), localRev: rec.local_rev, clientKey: newClientKey, preserveBase: false,
            });
            this.db.run('UPDATE sync_outbox SET client_key=? WHERE subject_key=?', newClientKey, subjectKey);
          }
        }
      });
      this.onLibraryChange('conflict-resolved');
      if (c.subject_kind === 'note') await this.syncOneNote(localId);
      else await this.syncNow({ reason: 'conflict-resolve', manual: true });
      const freshNote = this._assertSubjectCleanAfterPush(subjectKey, c.subject_kind, localId);
      this._logResolution(c, 'user-reupload-new-draft', freshNote ? freshNote.id : null, localSnap, null);
      return { ok: true, ...(freshNote ? { note: this.repo.serializeNote(freshNote) } : {}) };
    }

    if (strategy === 'deleteLocal') {
      let resultNote = null;
      this.db.transaction(() => {
        this.db.run('DELETE FROM conflicts WHERE subject_key=?', subjectKey);
        this.repo.deleteOutbox(subjectKey);
        if (c.subject_kind === 'note') {
          this._detachNoteRowToPureLocal(localId);
          resultNote = this.db.get('SELECT * FROM notes WHERE id=?', localId);
          if (resultNote) {
            this._logResolution(c, 'user-detach-local', resultNote.id, parseJson(c.local_json, {}), null);
          }
        } else if (c.subject_kind === 'record') {
          this.db.run('DELETE FROM remote_records WHERE id=?', localId);
        } else if (c.subject_kind === 'tag') {
          this.db.run('UPDATE tags SET remote_id=NULL, dirty=0 WHERE id=?', localId);
        }
      });
      this.onLibraryChange('conflict-resolved');
      this._refreshCounts();
      return { ok: true, ...(resultNote ? { note: this.repo.serializeNote(resultNote) } : {}) };
    }

    const err = new Error(`不支持的冲突解决策略：${strategy}`);
    err.status = 400;
    throw err;
  }

  _requeueLocalForConflict(c, localId, baseVersion) {
    const subjectKey = c.subject_key;
    this.repo.deleteOutbox(subjectKey);
    if (c.subject_kind === 'note') {
      const note = this.db.get('SELECT * FROM notes WHERE id=?', localId);
      if (!note) return;
      this.db.run('UPDATE notes SET dirty=1, conflict=0, remote_version=? WHERE id=?', baseVersion, localId);
      this.repo.upsertOutbox({
        subjectKey, subjectKind: 'note', type: note.remote_type, remoteId: note.remote_id, baseVersion,
        op: 'upsert', payload: this.repo.buildNotePayload(note), localRev: note.local_rev, clientKey: note.id, preserveBase: false,
      });
      this.db.run('UPDATE sync_outbox SET base_version=?, blocked=0, next_retry_at=0 WHERE subject_key=?', baseVersion, subjectKey);
    } else if (c.subject_kind === 'tag') {
      const tag = this.db.get('SELECT * FROM tags WHERE id=?', localId);
      if (!tag) return;
      this.db.run('UPDATE tags SET dirty=1 WHERE id=?', localId);
      this.repo.upsertOutbox({
        subjectKey, subjectKind: 'tag', type: 'tag', remoteId: tag.remote_id, baseVersion,
        op: 'upsert', payload: { name: tag.name, slug: tag.slug }, localRev: tag.local_rev, clientKey: tag.id, preserveBase: false,
      });
    } else {
      const rec = this.db.get('SELECT * FROM remote_records WHERE id=?', localId);
      if (!rec) return;
      this.db.run('UPDATE remote_records SET dirty=1 WHERE id=?', localId);
      this.repo.upsertOutbox({
        subjectKey, subjectKind: 'record', type: rec.type, remoteId: rec.remote_id, baseVersion,
        op: 'upsert', payload: parseJson(rec.data_json, {}), localRev: rec.local_rev, clientKey: rec.id, preserveBase: false,
      });
    }
  }

  // ---------------- SSE client to blog ----------------

  async _startSseLoop() {
    const gen = this.generation;
    let backoffIdx = 0;
    while (!this.stopped && gen === this.generation && this.token) {
      const controller = new AbortController();
      this.sseAbort = controller;
      try {
        const qs = new URLSearchParams({ deviceId: this.config.deviceId, label: this.config.deviceName });
        const res = await fetch(`${this.http.apiBase}/events?${qs.toString()}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.token}`,
            'X-Sync-Device': this.config.deviceId,
            Accept: 'text/event-stream',
          },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          if (res.status === 401 || res.status === 403) {
            this._markAuthError();
            // Sleep long before trying SSE again
            await abortableSleep(60_000, controller.signal);
            continue;
          }
          throw new Error(`SSE HTTP ${res.status}`);
        }
        backoffIdx = 0;
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        while (!this.stopped && gen === this.generation) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split(/\r?\n\r?\n/);
          buffer = parts.pop() ?? '';
          for (const block of parts) this._handleSseBlock(block);
        }
        try { await reader.cancel(); } catch { /* ignore */ }
      } catch (err) {
        if (this.stopped || gen !== this.generation) break;
      }
      if (this.stopped || gen !== this.generation) break;
      const delay = SSE_BACKOFFS[Math.min(backoffIdx++, SSE_BACKOFFS.length - 1)];
      await abortableSleep(delay, null, this.stopped ? null : () => this.stopped || gen !== this.generation);
    }
  }

  _handleSseBlock(block) {
    let event = 'message';
    const dataLines = [];
    for (const line of String(block || '').split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    }
    const dataStr = dataLines.join('\n');
    let data = {};
    try { data = dataStr ? JSON.parse(dataStr) : {}; } catch { data = {}; }
    if (event === 'hello') {
      const seq = Number(data.signalSeq) || 0;
      this.pendingSignalSeq = Math.max(this.pendingSignalSeq || 0, seq);
      this.syncNow({ signalSeq: seq, reason: 'sse-hello' }).catch(() => {});
    } else if (event === 'change') {
      const seq = Number(data.signalSeq) || 0;
      if (seq > this.completedSignalSeq) {
        this.pendingSignalSeq = Math.max(this.pendingSignalSeq || 0, seq);
        this.syncNow({ signalSeq: seq, reason: 'sse-change' }).catch(() => {});
      } else {
        if (this.ssePullTimer) clearTimeout(this.ssePullTimer);
        this.ssePullTimer = setTimeout(() => {
          this.ssePullTimer = null;
          if (!this.stopped) this.syncNow({ reason: 'sse-pull' }).catch(() => {});
        }, 200);
        this.ssePullTimer.unref?.();
      }
    }
  }
}


function abortableSleep(ms, signal, isCancelled) {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => { clearTimeout(t); cleanup(); resolve(); };
    const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    if (isCancelled?.()) { onAbort(); return; }
    t.unref?.();
  });
}
