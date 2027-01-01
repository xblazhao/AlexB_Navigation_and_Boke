import http from 'node:http';
import crypto from 'node:crypto';

export async function createMockBlogServer() {
  const entities = new Map(); // `${type}:${id}` -> {type,id,version,deleted,data}
  const mutationsById = new Map();
  const clientMap = new Map();
  const changes = []; // {xid, type, id}
  const pageSessions = new Map();
  const sseClients = new Set();
  const heartbeats = [];
  const state = {
    signalSeq: 1,
    nextRemoteId: 500,
    currentXid: 10,
    dropNextMutationResponse: false,
    rejectAuth: false,
    forceResetChanges: false,
    pageSizeSnapshot: 3,
    loginPassword: 'correct-horse-battery',
    username: 'admin',
    lastCookieHeader: '',
    acceptedTokens: new Set(),
    lastCsrfHeader: '',
    mutationRequestCount: 0,
    appliedCreateCount: 0,
    mutationHook: null,
    serverId: crypto.randomUUID(),
    userId: 1,
    snapshotFilter: null,
  };
  const onHeartbeatHooks = [];
  const defaultToken = 'abn_test_default_token_0123456789abcdefghijklmnopqrstuvwxyz';
  state.acceptedTokens.add(defaultToken);

  function key(type, id) { return `${type}:${String(id)}`; }
  function nowIso() { return new Date().toISOString(); }

  function recordChange(type, id) {
    state.currentXid += 1;
    changes.push({ xid: state.currentXid, type, id: String(id), seq: changes.length + 1 });
  }

  function canonicalize(type, data, prevData) {
    const d = { ...(prevData || {}), ...(data || {}) };
    if (type === 'post') {
      const tagIds = [...new Set((d.tag_ids || []).map(Number))].sort((a, b) => a - b);
      const tagObjs = [];
      for (const tid of tagIds) {
        const te = entities.get(key('tag', tid));
        if (te && !te.deleted) tagObjs.push({ id: Number(tid), name: te.data.name, slug: te.data.slug });
      }
      const tagNames = Array.isArray(d.tag_names) ? d.tag_names : [];
      for (const name of tagNames) {
        let existing = [...entities.values()].find((e) => e.type === 'tag' && !e.deleted && e.data.name === name);
        if (!existing) {
          const id = String(state.nextRemoteId++);
          existing = { type: 'tag', id, version: 1, deleted: false, data: { id: Number(id), name, slug: name } };
          entities.set(key('tag', id), existing);
          recordChange('tag', id);
        }
        if (!tagIds.includes(Number(existing.id))) tagIds.push(Number(existing.id));
        if (!tagObjs.some((t) => t.id === Number(existing.id))) tagObjs.push({ id: Number(existing.id), name, slug: existing.data.slug });
      }
      tagIds.sort((a, b) => a - b);
      const catId = d.category_id != null ? Number(d.category_id) : null;
      const ce = catId ? entities.get(key('category', catId)) : null;
      // Compute simple outbound_ids from /post/<slug>/ links
      const outIds = new Set(Array.isArray(d.outbound_ids) ? d.outbound_ids : []);
      const body = String(d.body || '');
      const linkRe = /\/post\/([^/\s)]+)\/?/g;
      let lm;
      while ((lm = linkRe.exec(body))) {
        const slug = decodeURIComponent(lm[1]);
        for (const p of entities.values()) {
          if (p.type === 'post' && !p.deleted && (p.data.slug === slug || (p.data.aliases || []).includes(slug))) {
            if (String(p.id) !== String(d.id || '')) outIds.add(Number(p.id));
          }
        }
      }
      return {
        id: d.id !== undefined ? Number(d.id) : undefined,
        title: d.title || '', slug: d.slug || '', excerpt: d.excerpt || '', body: d.body || '',
        kind: d.kind || 'note', status: d.status || 'draft', pinned: !!d.pinned,
        pinned_at: d.pinned_at || null, allow_comments: d.allow_comments !== false,
        publish_at: d.publish_at || null, updated: nowIso(),
        category_id: catId, library_book_id: d.library_book_id != null ? Number(d.library_book_id) : null,
        tag_ids: tagIds, tags: tagObjs,
        category: ce ? { id: Number(ce.id), name: ce.data.name, slug: ce.data.slug } : null,
        library_book: null, aliases: d.aliases || [], outbound_ids: [...outIds].filter(Number.isFinite),
        ...(d.outbound_ids === undefined && prevData?.outbound_ids === undefined && !body.includes('/post/') ? { outbound_ids: [] } : {}),
      };
    }
    if (type === 'page') {
      return { title: d.title || '', slug: d.slug || '', description: d.description || '', body: d.body || '', public: d.public === true, updated: nowIso(), id: d.id !== undefined ? Number(d.id) : undefined };
    }
    if (type === 'tag') return { id: d.id !== undefined ? Number(d.id) : undefined, name: d.name || '', slug: d.slug || '' };
    if (type === 'category') return { id: d.id !== undefined ? Number(d.id) : undefined, name: d.name || '', slug: d.slug || '' };
    return d;
  }

  function itemView(e, origin = 'server') {
    return { type: e.type, id: String(e.id), version: e.version, deleted: !!e.deleted, seq: 0, origin, data: e.deleted ? null : JSON.parse(JSON.stringify(e.data)) };
  }

  function upsertSeed(type, id, data, version = 1) {
    const sid = String(id);
    const e = { type, id: sid, version, deleted: false, data: canonicalize(type, { ...data, id: isNaN(Number(sid)) ? sid : Number(sid) }, data) };
    if (type === 'site' || type === 'home_tools') e.data = { ...data, id: Number(sid) };
    entities.set(key(type, sid), e);
    return itemView(e);
  }

  function updateEntityRemotely(type, id, patchData, { deleted = false } = {}) {
    const sid = String(id);
    const e = entities.get(key(type, sid));
    if (!e) return null;
    e.deleted = deleted;
    if (!deleted) e.data = canonicalize(type, { ...e.data, ...patchData, id: Number(sid) }, e.data);
    e.version += 1;
    recordChange(type, sid);
    return itemView(e);
  }

  function deleteEntityRemotely(type, id) {
    return updateEntityRemotely(type, id, {}, { deleted: true });
  }

  async function readBody(req) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    return Buffer.concat(chunks);
  }

  function sendJson(res, status, obj) {
    if (res.writableEnded || res.destroyed) return;
    const buf = Buffer.from(JSON.stringify(obj));
    res.writeHead(status, { 'Content-Type': 'application/json;charset=UTF-8', 'Content-Length': buf.length });
    res.end(buf);
  }

  function parseCookies(header) {
    const out = {};
    for (const p of String(header || '').split(';')) {
      const i = p.indexOf('=');
      if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
    }
    return out;
  }

  function applyMutation(m, deviceId) {
    const existingResult = mutationsById.get(m.mutationId);
    if (existingResult) return JSON.parse(JSON.stringify(existingResult));

    const type = m.type;
    const isCreate = m.id === '0' || m.id === '' || m.id === null || m.id === undefined;
    if (isCreate && m.clientKey) {
      const mappedId = clientMap.get(`${type}:${m.clientKey}`);
      if (mappedId) {
        const e = entities.get(key(type, mappedId));
        const dupResult = { mutationId: m.mutationId, clientKey: m.clientKey, ok: true, item: itemView(e), duplicate: true };
        mutationsById.set(m.mutationId, dupResult);
        return JSON.parse(JSON.stringify(dupResult));
      }
    }

    let e = isCreate ? null : entities.get(key(type, String(m.id)));
    if (!isCreate && !e) {
      const r = { mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'NOT_FOUND', message: '远端对象不存在' };
      mutationsById.set(m.mutationId, r);
      return r;
    }
    if (e && (Number(m.baseVersion) || 0) !== e.version) {
      const r = { mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'VERSION_CONFLICT', currentVersion: e.version, currentItem: itemView(e), message: '版本冲突' };
      mutationsById.set(m.mutationId, r);
      return r;
    }
    if (isCreate && Number(m.baseVersion) !== 0 && m.baseVersion !== undefined) {
      const r = { mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'VALIDATION_ERROR', message: '新建 baseVersion 必须为 0' };
      mutationsById.set(m.mutationId, r);
      return r;
    }

    if (m.op === 'delete') {
      if (!m.confirm) {
        const r = { mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'VALIDATION_ERROR', message: '删除需要 confirm:true' };
        mutationsById.set(m.mutationId, r);
        return r;
      }
      e.deleted = true;
      e.version += 1;
      recordChange(type, e.id);
      const r = { mutationId: m.mutationId, clientKey: m.clientKey, ok: true, item: itemView(e), duplicate: false };
      mutationsById.set(m.mutationId, r);
      return r;
    }

    if (isCreate) {
      const id = String(state.nextRemoteId++);
      e = { type, id, version: 0, deleted: false, data: {} };
      e.data = canonicalize(type, { ...m.data, id: Number(id) }, {});
      e.version = 1;
      entities.set(key(type, id), e);
      state.appliedCreateCount += 1;
      if (m.clientKey) clientMap.set(`${type}:${m.clientKey}`, id);
      recordChange(type, id);
    } else {
      e.data = canonicalize(type, { ...e.data, ...m.data, id: Number(e.id) }, e.data);
      e.version += 1;
      recordChange(type, e.id);
    }
    const r = { mutationId: m.mutationId, clientKey: m.clientKey, ok: true, item: itemView(e, `device:${deviceId}`), duplicate: false };
    mutationsById.set(m.mutationId, r);
    return r;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname;

      // Web session login & token creation (no Bearer)
      if (p === '/admin/login/') {
        if (req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/html;charset=UTF-8', 'Set-Cookie': 'csrftoken=csrf-seed-123; Path=/' });
          res.end('<html><form id="login-form" method="post"><input type="hidden" name="csrfmiddlewaretoken" value="csrf-seed-123"><input name="username"><input type="password" name="password"></form></html>');
          return;
        }
        if (req.method === 'POST') {
          const body = (await readBody(req)).toString('utf8');
          const params = new URLSearchParams(body);
          state.lastCsrfHeader = req.headers['x-csrftoken'] || '';
          const cookies = parseCookies(req.headers.cookie);
          if (!params.get('csrfmiddlewaretoken') || params.get('csrfmiddlewaretoken') !== cookies.csrftoken || !req.headers.origin) {
            sendJson(res, 403, { message: 'CSRF verification failed' });
            return;
          }
          if (params.get('username') === state.username && params.get('password') === state.loginPassword && params.get('code') !== '000000bad') {
            res.writeHead(302, { Location: '/admin/', 'Set-Cookie': ['sessionid=sess-staff-xyz; Path=/; HttpOnly', 'csrftoken=csrf-after-login; Path=/'] });
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html;charset=UTF-8' });
          res.end('<form><div class="errornote">登录失败</div><input type="password" name="password"></form>');
          return;
        }
      }
      if (p === '/notebook-sync/web/tokens' && req.method === 'POST') {
        const cookies = parseCookies(req.headers.cookie);
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (cookies.sessionid !== 'sess-staff-xyz') { sendJson(res, 401, { message: '需要 staff session' }); return; }
        state.lastCookieHeader = req.headers.cookie || '';
        const rawToken = 'abn_' + crypto.randomBytes(32).toString('base64url');
        state.generatedToken = rawToken;
        state.acceptedTokens.add(rawToken);
        const devId = body.deviceId || 'generated-device';
        sendJson(res, 200, { token: rawToken, id: 99, deviceId: devId, name: body.name, pairing: { serverUrl: serverUrlValue, token: rawToken, deviceId: devId } });
        return;
      }

      // All v1 sync endpoints below require Bearer (or session for SSE; tests use Bearer)
      if (p.startsWith('/notebook-sync/v1/') || p.startsWith('/api/notebook-sync/v1/')) {
        const bearer = String(req.headers.authorization || '').replace(/^Bearer /, '');
        if (state.rejectAuth || !state.acceptedTokens.has(bearer)) {
          sendJson(res, 401, { message: '同步令牌无效或已撤销' });
          return;
        }
      }

      const v1Prefix = p.startsWith('/api/notebook-sync/v1/') ? '/api/notebook-sync/v1' : '/notebook-sync/v1';
      if (!p.startsWith(v1Prefix)) {
        // Direct Java fallback: paths without /api also work
        if (p.startsWith('/notebook-sync/')) {
          // handled via v1Prefix above
        } else {
          sendJson(res, 404, { message: 'Not Found' });
          return;
        }
      }
      const sub = p.slice(v1Prefix.length);

      if (sub === '/session' && req.method === 'GET') {
        sendJson(res, 200, {
          apiVersion: 1, serverId: state.serverId, serverTime: nowIso(),
          user: { id: state.userId, name: state.username, staff: true, superuser: true, permissions: ['view_post', 'change_post', 'add_post'] },
          capabilities: { canEditPosts: true, canPublish: true, canDeletePosts: true, canViewComments: true, canModerateComments: true, canEditSite: true, canEditCategories: true, canEditTags: true, canEditBooks: true, canEditPages: true, canEditProjects: true, canEditLinks: true, canViewDrive: true, canUploadDrive: true, isSuperuser: true },
          cursorHighWater: String(state.currentXid),
        });
        return;
      }

      if (sub === '/snapshot' && req.method === 'GET') {
        const afterType = url.searchParams.get('afterType') || '';
        const afterId = url.searchParams.get('afterId') || '';
        const limit = Math.min(Number(url.searchParams.get('limit')) || 200, state.pageSizeSnapshot || 200);
        const all = [...entities.values()].filter((e) => e.version > 0);
        all.sort((a, b) => a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
        const filtered = all.filter((e) => !afterType || e.type > afterType || (e.type === afterType && e.id > afterId));
        const slice = filtered.slice(0, limit);
        const done = filtered.length <= limit;
        sendJson(res, 200, {
          items: slice.filter(e => !state.snapshotFilter || state.snapshotFilter(e)).map((e) => itemView(e, 'snapshot')),
          nextType: slice.length ? slice[slice.length - 1].type : null,
          nextId: slice.length ? slice[slice.length - 1].id : null,
          done,
          highWater: url.searchParams.get('highWater') || String(state.currentXid),
        });
        return;
      }

      if (sub === '/changes' && req.method === 'GET') {
        const after = url.searchParams.get('after') || '0';
        const limit = Number(url.searchParams.get('limit')) || 200;
        if (state.forceResetChanges) {
          state.forceResetChanges = false;
          sendJson(res, 200, { resetRequired: true, items: [], nextCursor: String(state.currentXid), hasMore: false });
          return;
        }
        if (after.startsWith('pg:')) {
          const ps = pageSessions.get(after);
          if (!ps) { sendJson(res, 200, { resetRequired: true, items: [], nextCursor: String(state.currentXid), hasMore: false }); return; }
          const pageItems = ps.chunks[ps.index];
          const nextIdx = ps.index + 1;
          if (nextIdx >= ps.chunks.length) {
            pageSessions.delete(after);
            sendJson(res, 200, { items: pageItems, nextCursor: String(ps.toXid), hasMore: false, resetRequired: false });
          } else {
            ps.index = nextIdx;
            const nextToken = 'pg:' + nextIdx + ':' + crypto.randomBytes(4).toString('hex');
            pageSessions.set(nextToken, ps);
            pageSessions.delete(after);
            sendJson(res, 200, { items: pageItems, nextCursor: nextToken, hasMore: true, resetRequired: false });
          }
          return;
        }
        const sinceXid = Number(after) || 0;
        const toXid = state.currentXid;
        const matching = changes.filter((c) => c.xid >= sinceXid && c.xid <= toXid);
        // Dedupe per entity keeping last change
        const byEnt = new Map();
        for (const c of matching) byEnt.set(`${c.type}:${c.id}`, c);
        const entKeys = [...byEnt.keys()].sort();
        const uniqueEntities = entKeys.map((k) => byEnt.get(k)).map((c) => entities.get(key(c.type, c.id))).filter(Boolean);
        // Split into multiple opaque pages when > 1 entity so client exercises opaque token continuation
        if (uniqueEntities.length > 1) {
          const mid = Math.ceil(uniqueEntities.length / 2);
          const chunks = [uniqueEntities.slice(0, mid), uniqueEntities.slice(mid)];
          const nextToken = 'pg:1:' + crypto.randomBytes(4).toString('hex');
          pageSessions.set(nextToken, { chunks, index: 1, toXid });
          sendJson(res, 200, { items: chunks[0].map((e) => itemView(e)), nextCursor: nextToken, hasMore: true, resetRequired: false });
          return;
        }
        sendJson(res, 200, { items: uniqueEntities.map((e) => itemView(e)), nextCursor: String(state.currentXid), hasMore: false, resetRequired: false });
        void limit;
        return;
      }

      if (sub === '/mutations' && req.method === 'POST') {
        state.mutationRequestCount += 1;
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const results = (body.mutations || []).slice(0, 50).map((m) => {
          if (typeof state.mutationHook === 'function') {
            const custom = state.mutationHook(m);
            if (custom) return custom;
          }
          return applyMutation(m, body.deviceId || '');
        });
        if (state.dropNextMutationResponse) {
          state.dropNextMutationResponse = false;
          res.destroy(); // Simulate lost response AFTER commit
          return;
        }
        sendJson(res, 200, { results });
        return;
      }

      if (sub === '/heartbeat' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        heartbeats.push(body);
        for (const fn of onHeartbeatHooks) fn(body);
        sendJson(res, 200, { ok: true, serverTime: nowIso(), signalSeq: state.signalSeq, online: true });
        return;
      }

      if (sub === '/events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=UTF-8', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
        sseClients.add(res);
        res.write(`event: hello\ndata: ${JSON.stringify({ serverTime: nowIso(), signalSeq: state.signalSeq })}\n\n`);
        req.on('close', () => sseClients.delete(res));
        res.on('close', () => sseClients.delete(res));
        return;
      }

      if (sub === '/actions' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (body.action === 'markdown') sendJson(res, 200, { html: `<p>${body.body || ''}</p>`, headings: [] });
        else if (body.action === 'sharePreviewCreate') sendJson(res, 200, { id: 1, url: `${serverUrlValue}/preview/post/#secret123`, expiresAt: nowIso() });
        else sendJson(res, 200, { ok: true, echoed: body.action });
        return;
      }

      if (sub.startsWith('/drive/') && sub.endsWith('/content') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': "attachment; filename*=UTF-8''hello.txt" });
        res.end(Buffer.from('hello drive content'));
        return;
      }

      sendJson(res, 404, { message: 'Not Found: ' + sub });
    } catch (e) {
      if (!res.destroyed) sendJson(res, 500, { message: e.message || 'mock error' });
    }
  });

  function expectedToken() {
    return state.currentExpectedToken || state.generatedToken || defaultToken;
  }
  state.currentExpectedToken = defaultToken;

  function emitSseChange(signalSeq) {
    state.signalSeq = signalSeq;
    for (const res of sseClients) {
      try { res.write(`event: change\ndata: ${JSON.stringify({ maxSeq: changes.length, signalSeq })}\n\n`); } catch { sseClients.delete(res); }
    }
  }

  let serverUrlValue = '';
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  serverUrlValue = `http://127.0.0.1:${server.address().port}`;

  return {
    url: serverUrlValue,
    server,
    state,
    entities,
    heartbeats,
    onHeartbeat(fn) { onHeartbeatHooks.push(fn); },
    seed: upsertSeed,
    itemView(type, id) { const e = entities.get(key(type, String(id))); return e ? itemView(e) : null; },
    updateRemote: updateEntityRemotely,
    deleteRemote: deleteEntityRemotely,
    emitSseChange,
    token: defaultToken,
    setToken(t) { state.currentExpectedToken = t; state.acceptedTokens.add(t); },
    async close() {
      for (const res of sseClients) { try { res.destroy(); } catch { /* ignore */ } }
      sseClients.clear();
      server.closeAllConnections?.();
      await new Promise((r) => server.close(() => r()));
    },
  };
}
