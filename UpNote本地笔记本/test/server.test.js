import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createNotebookServer } from '../src/server.js';
import { createMockBlogServer } from './mock-blog.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function startServer(t, extraOpts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upnote-srv-'));
  const dataDir = path.join(dir, 'data');
  const inst = await createNotebookServer({ rootDir: APP_ROOT, dataDir, port: 0, startSync: false, ...extraOpts });
  const jar = { cookie: '' };
  async function call(method, pathname, { body, rawBody, headers = {}, withSession = true, origin, xrw = true } = {}) {
    const h = { ...headers };
    if (withSession && jar.cookie) h.Cookie = jar.cookie;
    if (origin !== undefined) h.Origin = origin;
    if (reqIsUnsafe(method) && xrw) h['X-Requested-With'] = 'XMLHttpRequest';
    let payload;
    if (rawBody !== undefined) payload = rawBody;
    else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(inst.origin + pathname, { method, headers: h, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) {
      const m = sc.match(/nb_session=[^;]+/);
      if (m) jar.cookie = m[0];
    }
    const ct = res.headers.get('content-type') || '';
    const isJson = ct.includes('application/json');
    const data = isJson ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, data };
  }
  // Establish session cookie via top-level GET
  const home = await fetch(inst.origin + '/', { headers: {} });
  const sc = home.headers.get('set-cookie') || '';
  jar.cookie = (sc.match(/nb_session=[^;]+/) || [''])[0];

  t.after(async () => {
    await inst.close();
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
  });
  return { inst, dataDir, dir, jar, call };
}

function reqIsUnsafe(method) {
  return !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
}

test('security: session cookie, Host check, CSRF Origin and X-Requested-With, public markdown.js and health', async (t) => {
  const { inst, call } = await startServer(t);

  const home = await fetch(inst.origin + '/');
  assert.equal(home.status, 200);
  const homeHtml = await home.text();
  assert.ok(homeHtml.includes('<'));
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.ok((home.headers.get('content-security-policy') || '').includes("default-src 'self'"));
  assert.match(home.headers.get('set-cookie') || '', /HttpOnly/);
  assert.match(home.headers.get('set-cookie') || '', /SameSite=Strict/);

  // No session on protected API -> 401
  const noSession = await call('GET', '/local-api/bootstrap', { withSession: false });
  assert.equal(noSession.status, 401);

  // Public endpoints work without session
  const health = await call('GET', '/local-api/health', { withSession: false });
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.pid, process.pid);

  const mdJs = await call('GET', '/local-api/markdown.js', { withSession: false });
  assert.equal(mdJs.status, 200);
  assert.match(mdJs.headers.get('content-type'), /text\/javascript/);

  // CSRF failures
  assert.equal((await call('POST', '/local-api/notes', { body: { title: 'x' }, xrw: false })).status, 403);
  assert.equal((await call('POST', '/local-api/notes', { body: { title: 'x' }, origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('POST', '/local-api/notes', { body: { title: 'x' }, origin: inst.origin })).status, 200);

  // Malformed JSON -> 400
  const badJson = await call('POST', '/local-api/notes', { rawBody: '{broken json', headers: { 'Content-Type': 'application/json' } });
  assert.equal(badJson.status, 400);

  // Host header validation via raw http.request
  const hostStatus = await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: new URL(inst.origin).port, path: '/local-api/health', headers: { Host: 'evil.example' } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.end();
  });
  assert.equal(hostStatus, 403);

  // Path traversal attempt on static files blocked (404 or 403, never leaks file content)
  const traversal = await fetch(inst.origin + '/..%2fpackage.json');
  assert.ok([403, 404].includes(traversal.status));
});

test('full local HTTP endpoints: bootstrap, notes CRUD, page creation, batch, todos, tags, notebooks, records, history, links', async (t) => {
  const { call } = await startServer(t);
  const b = await call('GET', '/local-api/bootstrap');
  assert.equal(b.status, 200);
  assert.equal(b.data.spaces.length, 2);
  assert.ok(b.data.blogMeta);
  assert.ok(b.data.sync && 'protection' in b.data.sync);

  // Local note CRUD flat returns
  const cn = await call('POST', '/local-api/notes', { body: { title: '本地一', body: '- [ ] 待办事项\n正文内容', tagIds: [] } });
  assert.equal(cn.status, 200);
  assert.ok(cn.data.id && cn.data.body.includes('正文内容') && !cn.data.note);
  assert.equal(cn.data.remoteType, null);

  const tg = await call('POST', '/local-api/tags', { body: { name: '标签X' } });
  assert.ok(tg.data.id);
  const upd = await call('PUT', `/local-api/notes/${cn.data.id}`, { body: { title: '本地一改', tagIds: [tg.data.id] } });
  assert.deepEqual(upd.data.tagNames, ['标签X']);
  const conflictRev = await call('PUT', `/local-api/notes/${cn.data.id}`, { body: { title: '过期版本', expectedLocalRev: 999 } });
  assert.equal(conflictRev.status, 409);
  assert.ok(conflictRev.data.note);

  // Todo toggle supports both flat and .note
  const todos = await call('GET', '/local-api/todos');
  assert.equal(todos.data.items.length, 1);
  const tline = todos.data.items[0].line;
  const tog = await call('POST', '/local-api/todos/toggle', { body: { noteId: cn.data.id, line: tline, checked: true } });
  assert.equal(tog.status, 200);
  const flatNote = tog.data.note || tog.data;
  assert.ok(flatNote.body.includes('- [x] 待办事项'));

  // Page creation
  const pg = await call('POST', '/local-api/notes', { body: { page: true, title: '页面甲', body: 'p' } });
  assert.equal(pg.data.remoteType, 'page');
  assert.equal(pg.data.data.public, false);

  // Notebook category blogCategory + tags list + records
  const nb = await call('POST', '/local-api/notebooks', { body: { name: '远程分类NB', blogCategory: true } });
  assert.equal(nb.data.source, 'category');
  assert.ok(nb.data.categoryRecordId);
  const nbCycle = await call('PUT', `/local-api/notebooks/${nb.data.id}`, { body: { parentId: nb.data.id } });
  assert.equal(nbCycle.status, 400);

  const rec = await call('POST', '/local-api/records', { body: { type: 'project', data: { name: 'R项目' } } });
  assert.ok(rec.data.id);
  const recUp = await call('PUT', `/local-api/records/${rec.data.id}`, { body: { data: { technology: 'Java' } } });
  assert.equal(recUp.data.data.technology, 'Java');
  assert.equal((await call('GET', '/local-api/records?type=project')).data.total, 1);

  // A local draft cannot be queued for an unknown future account.
  const unpaired = await call('POST', '/local-api/notes/' + cn.data.id + '/sync', { body: { status: 'draft' } });
  assert.equal(unpaired.status, 409);
  assert.equal(unpaired.data.code, 'PAIR_REQUIRED');
  assert.equal((await call('GET', '/local-api/notes/' + cn.data.id)).data.note.remoteType, null);

  // History endpoints
  const h = await call('GET', `/local-api/notes/${cn.data.id}/history`);
  assert.ok(h.data.local.length >= 1);
  const hid = h.data.local[0].id;
  const he = await call('GET', `/local-api/history/${hid}`);
  assert.ok(Array.isArray(he.data.diff));
  const hr = await call('POST', `/local-api/history/${hid}/restore`);
  assert.ok(hr.data.id && hr.data.body !== undefined);

  // Links resolve & graph
  const resLink = await call('POST', '/local-api/links/resolve', { body: { target: `upnote://note/${cn.data.id}` } });
  assert.equal(resLink.data.noteId, cn.data.id);
  const graph = await call('GET', '/local-api/graph?scope=all');
  assert.ok(Array.isArray(graph.data.nodes) && Array.isArray(graph.data.edges) && Array.isArray(graph.data.series));

  // Settings & templates
  const s1 = await call('PUT', '/local-api/settings', { body: { fontSize: 17, unknownKey: 'drop' } });
  assert.equal(s1.data.fontSize, 17);
  assert.equal(s1.data.unknownKey, undefined);
  const tpls = await call('GET', '/local-api/templates');
  assert.ok(tpls.data.items.length >= 4);
  const customTpl = await call('POST', '/local-api/templates', { body: { name: '自定义模板', body: 'B' } });
  assert.ok(customTpl.data.id);
  await call('DELETE', `/local-api/templates/${customTpl.data.id}`);
});

test('export md/docx/zip and saveToFolder, import markdown, web clip html', async (t) => {
  const { call, dir } = await startServer(t);
  const n1 = await call('POST', '/local-api/notes', { body: { title: '中文标题笔记', body: '# 大标题\n\n正文段落 **加粗**' } });
  const n2 = await call('POST', '/local-api/notes', { body: { title: '第二篇', body: '第二篇内容' } });

  const ex = await call('POST', '/local-api/export', { body: { format: 'md', noteIds: [n1.data.id] } });
  assert.equal(ex.status, 200);
  assert.match(ex.headers.get('content-disposition'), /filename\*=UTF-8''/);
  assert.ok((ex.headers.get('content-disposition') || '').includes(encodeURIComponent('中文标题笔记')));
  assert.match(ex.data.toString('utf8'), /正文段落/);

  // saveToFolder writes inside outputDir
  const outDir = path.join(dir, 'export-out');
  const sf = await call('POST', '/local-api/export', { body: { format: 'md', noteIds: [n1.data.id, n2.data.id], saveToFolder: true, outputDir: outDir, combine: false } });
  assert.equal(sf.status, 200);
  assert.equal(sf.data.count, 2);
  assert.ok(sf.data.files.length >= 2 && sf.data.files.every((f) => f.startsWith(outDir) && fs.existsSync(f)));

  // DOCX export via L2
  const docx = await call('POST', '/local-api/export', { body: { format: 'docx', noteIds: [n1.data.id] } });
  assert.equal(docx.status, 200, 'docx export should succeed');
  assert.equal(docx.data.subarray(0, 2).toString(), 'PK', 'docx is a real ZIP/OOXML file');

  // ZIP export
  const zp = await call('POST', '/local-api/export', { body: { format: 'zip', noteIds: [n1.data.id] } });
  assert.equal(zp.status, 200);
  assert.equal(zp.data.subarray(0, 2).toString(), 'PK');

  // Import markdown file default pure local
  const imp = await call('POST', '/local-api/import', {
    body: { filename: '导入测试.md', contentBase64: Buffer.from('---\n{"title":"导入的标题","tags":["导入标签"]}\n---\n\n导入正文', 'utf8').toString('base64'), format: 'md' },
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.data.count, 1);
  const impNote = (await call('GET', `/local-api/notes/${imp.data.imported[0].id}`)).data.note;
  assert.equal(impNote.remoteType, null, 'imported note is pure local by default');
  assert.equal(impNote.title, '导入的标题');

  // Clip from HTML directly
  const clip = await call('POST', '/local-api/clip', { body: { url: 'https://example.com/article/1', title: '剪藏标题', html: '<article><h1>标题</h1><p>正文内容段落</p></article>' } });
  assert.equal(clip.status, 200);
  assert.equal(clip.data.remoteType, null);
  assert.ok(clip.data.body.includes('example.com'));

  // Clip with embedded credentials rejected
  assert.equal((await call('POST', '/local-api/clip', { body: { url: 'https://user:pw@example.com/' } })).status, 400);
});

test('attachments upload/raw/download/delete and online offline guards', async (t) => {
  const { call } = await startServer(t);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const up = await call('POST', '/local-api/attachments?name=%E5%9B%BE%E7%89%87.png', { rawBody: png, headers: { 'Content-Type': 'image/png' } });
  assert.equal(up.status, 200);
  assert.equal(up.data.attachment.name, '图片.png');
  assert.match(up.data.markdown, /!\[.*\]\(attachment:\/\//);
  const id = up.data.attachment.id;

  const rawNoSession = await call('GET', `/local-api/attachments/${id}/raw`, { withSession: false });
  assert.equal(rawNoSession.status, 401);
  const raw = await call('GET', `/local-api/attachments/${id}/raw`);
  assert.equal(raw.status, 200);
  assert.equal(raw.data.toString('hex'), png.toString('hex'));
  assert.equal(raw.headers.get('content-type'), 'image/png');

  assert.equal((await call('POST', `/local-api/attachments/${id}/upload-drive`, { body: {} })).status, 502);
  assert.equal((await call('DELETE', `/local-api/attachments/${id}`)).status, 200);
  assert.equal((await call('GET', `/local-api/attachments/${id}/raw`)).status, 404);
});

test('backup create/list/restore merge with safe pre-backup and filename traversal guard', async (t) => {
  const { call, dataDir } = await startServer(t);
  const n = await call('POST', '/local-api/notes', { body: { title: '备份前笔记', body: '备份时正文' } });
  const bk = await call('POST', '/local-api/backup');
  assert.equal(bk.status, 200);
  assert.ok(bk.data.files.length >= 1);
  const list = await call('GET', '/local-api/backups');
  assert.ok(list.data.items.length >= 1);
  const name = list.data.items[0].name;

  assert.equal((await call('POST', '/local-api/backup/restore', { body: { name: '../config.json', mode: 'merge', confirm: true } })).status, 400);
  assert.equal((await call('POST', '/local-api/backup/restore', { body: { name, mode: 'merge', confirm: false } })).status, 400);

  await call('PUT', `/local-api/notes/${n.data.id}`, { body: { body: '后来被改掉的正文' } });
  const restore = await call('POST', '/local-api/backup/restore', { body: { name, mode: 'merge', confirm: true } });
  assert.equal(restore.status, 200);
  assert.ok(restore.data.ok);
  // Merge created a new pure local note with original body
  const notes = (await call('GET', '/local-api/notes?view=all&limit=100')).data.items;
  const found = notes.map((s) => s.id);
  const bodies = await Promise.all(found.map(async (id) => (await call('GET', `/local-api/notes/${id}`)).data.note.body));
  assert.ok(bodies.includes('备份时正文'), 'merge restore recovered original body as separate note');
  assert.ok(fs.existsSync(path.join(dataDir, 'backups')));
});

test('app lock returns 423 across data APIs while markdown.js remains loadable; per-note lock masks body', async (t) => {
  const { call } = await startServer(t);
  assert.equal((await call('POST', '/local-api/lock/setup', { body: { passcode: '2468' } })).status, 200);
  assert.equal((await call('POST', '/local-api/lock/enable', { body: { enabled: true, passcode: '2468' } })).status, 200);
  await call('POST', '/local-api/lock/lock', { body: {} });

  const bs = await call('GET', '/local-api/bootstrap');
  assert.equal(bs.status, 423);
  assert.equal(bs.data.locked, true);
  const notes = await call('GET', '/local-api/notes');
  assert.equal(notes.status, 423);
  // markdown.js exempt from app lock
  assert.equal((await call('GET', '/local-api/markdown.js')).status, 200);
  assert.equal((await call('GET', '/local-api/lock/status')).data.unlocked, false);

  assert.equal((await call('POST', '/local-api/lock/unlock', { body: { passcode: 'wrong' } })).status, 401);
  assert.equal((await call('POST', '/local-api/lock/unlock', { body: { passcode: '2468' } })).status, 200);
  assert.equal((await call('GET', '/local-api/bootstrap')).status, 200);

  // Disable app lock and test per-note lock session unlock
  const note = await call('POST', '/local-api/notes', { body: { title: '锁定单篇', body: '正文密码内容', locked: true } });
  await call('POST', '/local-api/lock/enable', { body: { enabled: false, passcode: '2468' } });
  await call('POST', '/local-api/lock/lock', { body: {} });
  const masked = await call('GET', `/local-api/notes/${note.data.id}`);
  assert.equal(masked.status, 200);
  assert.equal(masked.data.locked, true);
  assert.equal(masked.data.note.title, '已锁定笔记');
  assert.equal(masked.data.note.body, undefined);
  const guardedExport = await call('POST', '/local-api/export', { body: { noteIds: [note.data.id], format: 'md' } });
  assert.equal(guardedExport.status, 423);
  await call('POST', '/local-api/lock/unlock', { body: { passcode: '2468' } });
  const unlockedExport = await call('POST', '/local-api/export', { body: { noteIds: [note.data.id], format: 'md' } });
  assert.equal(unlockedExport.status, 200);
  const shown = await call('GET', `/local-api/notes/${note.data.id}`);
  assert.equal(shown.data.note.body, '正文密码内容');
});

test('local SSE broadcasts sync and library events; shutdown with X-Runtime-Token closes server', async (t) => {
  const { inst, call } = await startServer(t);
  const ctrl = new AbortController();
  const received = [];
  const home = await fetch(inst.origin + '/');
  const sseCookie = (home.headers.get('set-cookie') || '').match(/nb_session=[^;]+/)[0];
  const sseTask = (async () => {
    const res = await fetch(`${inst.origin}/local-api/events`, { headers: { Cookie: sseCookie }, signal: ctrl.signal });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      while (received.filter((s) => s.startsWith('event: library')).length < 1) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';
        for (const p of parts) if (p.trim()) received.push(p);
      }
    } catch { /* aborted */ }
  })();
  await new Promise((r) => setTimeout(r, 120));
  await call('POST', '/local-api/notes', { body: { title: 'SSE测试笔记' } });
  await new Promise((r) => setTimeout(r, 300));
  ctrl.abort();
  await sseTask.catch(() => {});

  assert.ok(received.some((s) => s.startsWith('event: sync')), 'SSE initial sync event received');
  assert.ok(received.some((s) => s.startsWith('event: library')), 'SSE library event broadcast after note creation');

  // Shutdown via runtime token in dataDir/.runtime.json
  fs.writeFileSync(path.join(inst.dataDir, '.runtime.json'), JSON.stringify({ port: inst.port, pid: process.pid, runtimeToken: 'test-runtime-token-123' }));
  const sd = await fetch(`${inst.origin}/local-api/shutdown`, { method: 'POST', headers: { 'X-Runtime-Token': 'test-runtime-token-123' } });
  assert.equal(sd.status, 200);
  assert.deepEqual(await sd.json(), { ok: true });
  await new Promise((r) => setTimeout(r, 450));
  // Server should now refuse new connections
  await assert.rejects(fetch(`${inst.origin}/local-api/health`));
});

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

test('real CLI child process writes runtime.json, reuses instance, and stops via runtime-token', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upnote-cli-'));
  const dataDir = path.join(dir, 'data');
  // Pick a free port to pass explicitly
  const freePort = await new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });

  const child = spawn(process.execPath, ['src/server.js', '--quiet', `--port=${freePort}`], {
    cwd: APP_ROOT,
    env: { ...process.env, UPNOTE_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  t.after(async () => {
    if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch {} }
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {}
  });

  const rtPath = path.join(dataDir, '.runtime.json');
  let rt = null;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (fs.existsSync(rtPath)) {
      try {
        rt = JSON.parse(fs.readFileSync(rtPath, 'utf8'));
        const h = await fetch(`http://127.0.0.1:${rt.port}/local-api/health`, { signal: AbortSignal.timeout(500) });
        if (h.ok) break;
      } catch { /* retry */ }
    }
    await sleep(150);
  }
  assert.ok(rt && rt.port === freePort && rt.pid === child.pid && rt.runtimeToken, 'runtime.json written with pid/port/token; stderr=' + stderr);

  // Second CLI run should detect running instance and exit 0 without starting duplicate
  const second = spawn(process.execPath, ['src/server.js', `--port=${freePort}`], {
    cwd: APP_ROOT, env: { ...process.env, UPNOTE_DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let secondOut = '';
  second.stdout.on('data', (d) => { secondOut += d.toString(); });
  const secondCode = await new Promise((resolve) => second.on('exit', resolve));
  assert.equal(secondCode, 0, 'second CLI instance exits cleanly');
  assert.ok(secondOut.includes('已在运行'), 'second CLI prints already-running message');

  // Shutdown with runtime token via plain POST (no cookie / CSRF headers)
  const sd = await fetch(`http://127.0.0.1:${rt.port}/local-api/shutdown`, {
    method: 'POST', headers: { 'X-Runtime-Token': rt.runtimeToken },
  });
  assert.equal(sd.status, 200);
  const exitCode = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), 7000);
    child.once('exit', (code) => { clearTimeout(timer); resolve(code); });
  });
  assert.equal(exitCode, 0, 'child process exited cleanly with code 0 after shutdown');
  assert.equal(fs.existsSync(rtPath), false, '.runtime.json cleaned up on graceful exit');
});

test('explicit note upload wait: 200 clean, 409 VERSION_CONFLICT with fields via /sync and /upload, resolve errors active', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: '文章101', slug: 's101', body: '线上原文', kind: 'note', status: 'draft' });

  const { call } = await startServer(t, { startSync: false });
  const pair = await call('POST', '/local-api/sync/pair', { body: { serverUrl: mock.url, token: mock.token } });
  assert.equal(pair.status, 200);
  await call('PUT', '/local-api/sync/settings', { body: { autoSync: false, pushDebounceMs: 60000, pollIntervalMs: 60000 } });
  await call('POST', '/local-api/sync/now?wait=1', { body: {} });

  // Pure local note explicit upload (default draft)
  const n = (await call('POST', '/local-api/notes', { body: { title: '纯本地显式上传', body: '本地正文首版' } })).data;
  const up = await call('POST', `/local-api/notes/${n.id}/upload`, { body: { wait: true } });
  assert.equal(up.status, 200);
  assert.equal(up.data.id, n.id);
  assert.equal(up.data.remoteType, 'post');
  assert.equal(up.data.status, 'draft');
  assert.equal(up.data.body, '本地正文首版');
  assert.equal(up.data.dirty, false);
  assert.ok(up.data.remoteId);

  // Local dirty + remote concurrent edit -> background sync keeps both texts, wait upload returns 409
  await call('PUT', `/local-api/notes/${n.id}`, { body: { body: '本地冲突修改正文 ABC' } });
  mock.updateRemote('post', up.data.remoteId, { body: '博客并发远端正文 XYZ' });
  const u1 = await call('POST', `/local-api/notes/${n.id}/sync?wait=1`, { body: {} });
  assert.equal(u1.status, 409);
  assert.equal(u1.data.code, 'VERSION_CONFLICT');
  assert.ok(u1.data.conflictId);
  assert.equal(typeof u1.data.message, 'string');
  assert.equal(u1.data.note.id, n.id);
  assert.equal(u1.data.note.body, '本地冲突修改正文 ABC');
  assert.ok('remote' in u1.data);
  assert.equal(u1.data.remote.body, '博客并发远端正文 XYZ');

  // Alias /upload?wait=1 also returns 409 and never overwrites local note
  const u2 = await call('POST', `/local-api/notes/${n.id}/upload?wait=1`, { body: {} });
  assert.equal(u2.status, 409);
  assert.equal(u2.data.code, 'VERSION_CONFLICT');
  assert.equal(u2.data.note.body, '本地冲突修改正文 ABC');

  // Also try 3 background syncs -> never push conflicted item, blog unchanged
  for (let i = 0; i < 3; i++) await call('POST', '/local-api/sync/now?wait=1', { body: {} });
  assert.equal(mock.entities.get(`post:${up.data.remoteId}`).data.body, '博客并发远端正文 XYZ');
  const detail = await call('GET', `/local-api/notes/${n.id}`);
  assert.equal(detail.data.note.body, '本地冲突修改正文 ABC');
  assert.equal(detail.data.note.conflict, true);

  // bootstrap.sync & status & conflicts summary
  const boot = await call('GET', '/local-api/bootstrap');
  assert.equal(boot.data.sync.state, 'error');
  assert.equal(boot.data.sync.errorCount, 1);
  assert.equal(boot.data.sync.conflictCount, 1);
  assert.equal(boot.data.sync.uploadErrors.length, 1);
  assert.equal(boot.data.sync.uploadErrors[0].noteId, n.id);
  assert.match(boot.data.sync.message, /上传失败/);
  const cs = await call('GET', '/local-api/conflicts');
  assert.equal(cs.data.items[0].noteId, n.id);
  assert.equal(cs.data.items[0].code, 'VERSION_CONFLICT');
  assert.ok(cs.data.items[0].message.length > 0);

  // HTTP resolve 'local' fails again -> global error handler emits code/conflictId/note/remote
  mock.state.mutationHook = () => {
    mock.state.mutationHook = null;
    mock.updateRemote('post', up.data.remoteId, { body: 'resolve 瞬间远端又变了' });
    return null;
  };
  const rFail = await call('POST', `/local-api/conflicts/${u1.data.conflictId}/resolve`, { body: { strategy: 'local' } });
  assert.equal(rFail.status, 409);
  assert.equal(rFail.data.code, 'VERSION_CONFLICT');
  assert.ok(rFail.data.conflictId);
  assert.equal(rFail.data.note.body, '本地冲突修改正文 ABC');
  assert.ok(rFail.data.message && 'remote' in rFail.data);

  // HTTP resolve 'remote' succeeds and writes history
  const rOk = await call('POST', `/local-api/conflicts/${rFail.data.conflictId}/resolve`, { body: { strategy: 'remote' } });
  assert.equal(rOk.status, 200);
  assert.equal(rOk.data.ok, true);
  assert.equal(rOk.data.note.body, 'resolve 瞬间远端又变了');
  const hist = await call('GET', `/local-api/notes/${n.id}/history`);
  assert.ok(hist.data.local.some((h) => h.source === 'before-remote-apply'));
  const bootAfter = await call('GET', '/local-api/bootstrap');
  assert.equal(bootAfter.data.sync.errorCount, 0);
  assert.equal(bootAfter.data.sync.state, 'synced');
});

test('explicit note upload wait: 422 VALIDATION_ERROR auto-recovery on PUT, 403 FORBIDDEN, 409 NOT_FOUND, 503 OFFLINE', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close().catch(() => {}));
  mock.seed('post', 201, { title: '校验目标', slug: 'orig-slug', body: '原文201', kind: 'note', status: 'draft' });

  const { call } = await startServer(t, { startSync: false });
  await call('POST', '/local-api/sync/pair', { body: { serverUrl: mock.url, token: mock.token } });
  await call('PUT', '/local-api/sync/settings', { body: { autoSync: false, pushDebounceMs: 60000, pollIntervalMs: 60000 } });
  await call('POST', '/local-api/sync/now?wait=1', { body: {} });

  const listed = (await call('GET', '/local-api/notes?view=blog')).data.items;
  const noteId = listed[0].id;

  const slugReason = '别名（slug）taken-slug 已被另一篇文章占用';
  mock.state.mutationHook = (m) => {
    if (m.data?.slug === 'taken-slug') return { mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'VALIDATION_ERROR', message: slugReason };
    if (m.data?.body === '需要 change_post 权限') return { mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'FORBIDDEN', message: '缺少 change_post 权限，禁止上传' };
    if (m.data?.body === '触发找不到') return { mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'NOT_FOUND', message: '该文章在博客端已不存在' };
    return null;
  };

  await call('PUT', `/local-api/notes/${noteId}`, { body: { slug: 'taken-slug', body: 'slug 不符正文' } });
  const vErr = await call('POST', `/local-api/notes/${noteId}/sync`, { body: { wait: true } });
  assert.equal(vErr.status, 422);
  assert.equal(vErr.data.code, 'VALIDATION_ERROR');
  assert.equal(vErr.data.message, slugReason);
  assert.ok(vErr.data.conflictId);
  assert.equal(vErr.data.note.slug, 'taken-slug');
  assert.equal(vErr.data.note.body, 'slug 不符正文');
  assert.ok('remote' in vErr.data);
  assert.equal(vErr.data.remote, null);
  const stErr = await call('GET', '/local-api/sync/status');
  assert.equal(stErr.data.state, 'error');
  assert.equal(stErr.data.errorCount, 1);

  // PUT edit fixes slug -> conflict auto-cleared -> next wait upload succeeds with 200
  await call('PUT', `/local-api/notes/${noteId}`, { body: { slug: 'fixed-slug-ok' } });
  assert.equal((await call('GET', '/local-api/conflicts')).data.items.length, 0);
  const vOk = await call('POST', `/local-api/notes/${noteId}/sync?wait=1`, { body: {} });
  assert.equal(vOk.status, 200);
  assert.equal(vOk.data.slug, 'fixed-slug-ok');
  assert.equal(vOk.data.dirty, false);
  assert.equal(mock.entities.get('post:201').data.slug, 'fixed-slug-ok');
  assert.equal((await call('GET', '/local-api/sync/status')).data.errorCount, 0);

  // FORBIDDEN -> 403
  await call('PUT', `/local-api/notes/${noteId}`, { body: { body: '需要 change_post 权限' } });
  const fErr = await call('POST', `/local-api/notes/${noteId}/upload`, { body: { wait: true } });
  assert.equal(fErr.status, 403);
  assert.equal(fErr.data.code, 'FORBIDDEN');
  assert.equal(fErr.data.message, '缺少 change_post 权限，禁止上传');
  assert.ok(fErr.data.conflictId);
  // deleteLocal via HTTP detaches and keeps body
  const dRes = await call('POST', `/local-api/conflicts/${fErr.data.conflictId}/resolve`, { body: { strategy: 'deleteLocal' } });
  assert.equal(dRes.status, 200);
  assert.equal(dRes.data.note.remoteType, null);
  assert.equal(dRes.data.note.body, '需要 change_post 权限');

  // NOT_FOUND push -> 409
  await call('PUT', `/local-api/notes/${noteId}`, { body: { body: '触发找不到' } });
  const nfErr = await call('POST', `/local-api/notes/${noteId}/sync`, { body: { wait: true } });
  assert.equal(nfErr.status, 409);
  assert.equal(nfErr.data.code, 'NOT_FOUND');
  assert.equal(nfErr.data.message, '该文章在博客端已不存在');
  assert.equal(nfErr.data.note.body, '触发找不到');
  await call('POST', `/local-api/conflicts/${nfErr.data.conflictId}/resolve`, { body: { strategy: 'deleteLocal' } });

  // Offline with no errorCount -> state 'offline' and wait upload -> 503 OFFLINE with local body preserved
  const pure = (await call('POST', '/local-api/notes', { body: { title: '断网笔记', body: '断网前本地正文' } })).data;
  await mock.close();
  await new Promise((r) => setTimeout(r, 50));
  const off = await call('POST', `/local-api/notes/${pure.id}/upload`, { body: { wait: true } });
  assert.equal(off.status, 503);
  assert.equal(off.data.code, 'OFFLINE');
  assert.equal(off.data.message, '博客服务器当前不可达，修改已安全保存在本地，联网后可重试');
  assert.equal(off.data.note.body, '断网前本地正文');
  assert.equal((await call('GET', '/local-api/notes/' + pure.id)).data.note.body, '断网前本地正文');
});

async function authorFixture(t) {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('category', 12, {name:'阅读',slug:'reading'});
  mock.seed('category', 26, {name:'编程',slug:'code'});
  mock.seed('library_book', 16, {title:'读者与作家',author:'示例'});
  mock.seed('site', 1, {name:'本机测试',reading_category_id:12});
  mock.seed('tag', 30, {name:'已有标签',slug:'original'});
  mock.seed('post', 108, {title:'旧文',body:'旧内容',category_id:26,tag_ids:[30],kind:'reference',slug:'old',status:'published',publish_at:'2022-01-01T09:00:00Z'});
  const { call, inst } = await startServer(t);
  const post = (path,body={}) => call('POST', '/local-api/'+path, {body});
  const put = (path,body) => call('PUT', '/local-api/'+path, {body});
  const get = async path => (await call('GET','/local-api/'+path)).data;
  await put('sync/settings',{autoSync:false,pollIntervalMs:60000,pushDebounceMs:60000});
  assert.equal((await post('sync/pair',{serverUrl:mock.url,token:mock.token})).status,200);
  await post('sync/now?wait=1');
  const upload = (n,fields={}) => post('notes/'+n.id+'/upload?wait=1',{expectedLocalRev:n.localRev,expectedRemoteVersion:n.remoteVersion,...fields});
  const create = async (fields={}) => (await post('notes',{title:'笔记',body:'第一段',...fields})).data;
  const detail = async id => (await get('notes/'+id)).note;
  return {mock,inst,post,put,get,upload,create,detail};
}

test('authoring publishes one note only, preserves tags and original identity, no-op does not write twice', async t => {
  const {mock,post,put,get,upload,create,detail} = await authorFixture(t);
  const other=await create({title:'不应一起提交',syncToBlog:true});
  const pending=await post('records',{type:'category',data:{name:'未确认'}});
  const targets=await get('publication');
  assert.deepEqual(targets.categories.map(x=>x.id).sort(),['12','26']);
  assert.equal(targets.books[0].id,'16');
  assert.equal(String(targets.readingCategoryId),'12');
  assert(!targets.categories.some(c=>c.id===pending.data.id));
  const before=mock.state.mutationRequestCount;
  const local=await create({body:'原文不变，包含 #正文 标记。'});
  const draft=await upload(local,{kind:'article',categoryId:'26',excerpt:'摘要',slug:'中文-alex',allowComments:false,pinned:true});
  assert.equal(draft.status,200,JSON.stringify(draft.data));
  const remote=draft.data.remoteId;
  const saved=mock.itemView('post',remote);
  assert.equal(saved.data.kind,'article');
  assert.equal(saved.data.category_id,26);
  assert.equal(saved.data.status,'draft');
  assert.equal(saved.data.excerpt,'摘要');
  assert.equal(saved.data.allow_comments,false);
  assert.equal(saved.data.pinned,true);
  assert.equal(saved.data.body,local.body);
  assert.equal((await detail(other.id)).remoteId,null);
  assert.equal(mock.state.mutationRequestCount,before+1);
  assert.equal((await upload(draft.data,{kind:'article',categoryId:26})).status,200);
  assert.equal(mock.state.mutationRequestCount,before+1);
  const due=new Date(Date.now()+3600000).toISOString();
  const scheduled=await upload(draft.data,{kind:'library',libraryBookId:'16',status:'scheduled',publishAt:due});
  assert.equal(scheduled.status,200);
  assert.equal(scheduled.data.remoteId,remote);
  assert.equal(mock.itemView('post',remote).data.library_book_id,16);
  assert.equal(mock.itemView('post',remote).data.publish_at,due);
  const online=await upload(scheduled.data,{kind:'note',categoryId:'12',status:'published'});
  assert.equal(online.status,200);
  assert.equal(online.data.remoteId,remote);
  assert.equal(online.data.libraryBookId,null);
  assert.equal(mock.itemView('post',remote).data.library_book_id,null);
  assert.equal(online.data.status,'published');
  assert.equal(online.data.categoryName,'阅读');
  assert.equal((await get('notes?view=reading&blogOnly=1')).total,1);
  assert.equal((await get('notes?view=status&value=scheduled&blogOnly=1')).total,0);
  assert.equal((await get('notes?view=status&value=published&blogOnly=1')).total,2);
  const old=(await get('notes?view=kind&value=article&blogOnly=1')).items.find(n=>n.remoteId==='108');
  assert.ok(old);
  assert.deepEqual(old.tagNames,['已有标签']);
  const revised=(await put('notes/'+old.id,{body:'更新后正文'})).data;
  assert.ok(revised.reviewRequired);
  const published=await upload(revised,{kind:'article',status:'published',categoryId:null});
  assert.equal(published.status,200);
  assert.equal(published.data.remoteId,'108');
  assert.equal(published.data.publishAt,'2022-01-01T09:00:00Z');
  assert.equal(published.data.categoryName,null);
  assert.deepEqual(mock.itemView('post',108).data.tag_ids,[30]);
  assert.equal(mock.itemView('post',108).data.kind,'article');
  assert.equal((await detail(other.id)).remoteId,null);
  assert.equal(mock.state.appliedCreateCount,1);
});

test('publication validation, stale versions and local-only attachments fail without association or any queued change', async t=>{
  const {mock,get,upload,create,detail,put} = await authorFixture(t);
  const n=await create();
  const before=mock.state.mutationRequestCount;
  for(const fields of [
    {kind:'reference'}, {kind:'page'}, {status:'trash'}, {status:'bad'}, {categoryId:'random-uuid'},
    {categoryId:99}, {categoryId:0}, {kind:'note',libraryBookId:16}, {kind:'library',libraryBookId:'27'},
    {slug:'带有 空格'}, {slug:'old'}, {slug:'a'.repeat(101)}, {excerpt:'字'.repeat(301)},
    {status:'scheduled',publishAt:'2001-01-01T09:00:00Z'}, {status:'scheduled'}, {pinned:'false'},
  ]) {
    const result=await upload(n,fields);
    assert.equal(result.status,422,JSON.stringify({fields,data:result.data}));
    assert.equal(result.data.code,'VALIDATION_ERROR');
    assert.equal((await detail(n.id)).localRev,n.localRev);
  }
  const stale=await upload(n,{expectedRemoteVersion:9});
  assert.equal(stale.status,409);
  assert.equal(stale.data.code,'STALE_PUBLICATION');
  const edited=(await put('notes/'+n.id,{body:'稍后写好的正文'})).data;
  assert.equal((await upload(n,{categoryId:12})).status,409);
  assert.equal((await detail(n.id)).body,edited.body);
  for(const fields of [{title:'  '},{title:'字'.repeat(141)},{body:'![](attachment://private)'},{body:'[相册](file:///d:/旅行)'},{body:'[参考]: upnote://note/123'},{body:' '}]) {
    const invalid=await create(fields);
    assert.equal((await upload(invalid,{status:'published'})).status,422);
    assert.equal((await detail(invalid.id)).remoteType,null);
  }
  assert.equal(mock.state.mutationRequestCount,before);
  assert.equal((await get('sync/status')).pendingCount,0);
  assert.equal((await detail(n.id)).remoteType,null);
  const sample=await create({title:'😀'.repeat(140),body:'~~~md\n[示例](file:///example)\n~~~'});
  assert.equal((await upload(sample,{kind:'article'})).status,200);
});

test('single category creation chooses a confirmed ID without draining unrelated entries; stale picker rejected',async t=>{
  const {mock,post,get,upload,create,detail}=await authorFixture(t);
  const other=await create({syncToBlog:true});
  const count=mock.state.mutationRequestCount;
  const created=await post('publication/categories',{name:'  编辑方法  '});
  assert.equal(created.status,200);
  assert.equal(mock.itemView('category',created.data.id).data.name,'编辑方法');
  assert.equal((await post('publication/categories',{name:'编辑方法'})).data.id,created.data.id);
  assert.equal((await post('publication/categories',{name:' '.repeat(51)})).status,422);
  assert.equal(mock.state.mutationRequestCount,count+1);
  assert.equal((await detail(other.id)).remoteId,null);
  const n=await create();
  await post('records/'+(await get('records?type=category')).items.find(r=>r.remoteId===created.data.id).id+'/delete',{confirm:true});
  assert.equal((await upload(n,{kind:'note',categoryId:created.data.id})).status,422);
  assert.equal((await detail(n.id)).remoteType,null);
});

test('published and scheduled working revisions wait for deliberate submission through global sync, recheck and concurrent requests',async t=>{
  const {get,post,put,upload,detail,create,mock}=await authorFixture(t);
  const old=await detail((await get('notes?view=blog')).items.find(n=>n.remoteId==='108').id);
  const first=(await put('notes/'+old.id,{title:'仍未提交',body:'保留在本地'})).data;
  assert.equal(first.reviewRequired,true);
  const scheduled=await upload(await create({title:'定时的文章'}),{kind:'article',status:'scheduled',publishAt:new Date(Date.now()+86400000).toISOString()});
  const second=(await put('notes/'+scheduled.data.id,{body:'修订后的定时稿'})).data;
  assert.ok(second.reviewRequired);
  await post('sync/now?wait=1');
  await post('sync/recheck');
  assert.equal((await get('sync/status')).reviewCount,2);
  assert.equal(mock.itemView('post',108).data.body,'旧内容');
  assert.equal(mock.itemView('post',second.remoteId).data.body,'第一段');
  const separate=await create({title:'并行发送'});
  const responses=await Promise.all([upload(first,{kind:'article'}),upload(separate,{kind:'note',categoryId:12})]);
  assert.deepEqual(responses.map(r=>r.status),[200,200]);
  assert.equal(mock.itemView('post',108).data.body,'保留在本地');
  assert.equal(mock.itemView('post',second.remoteId).data.body,'第一段');
  assert.equal((await detail(second.id)).reviewRequired,true);
  assert.equal((await get('sync/status')).reviewCount,1);
  const submit=await upload(second,{kind:'article',status:'scheduled'});
  assert.equal(submit.status,200);
  assert.equal(mock.itemView('post',second.remoteId).data.body,'修订后的定时稿');
  assert.equal(submit.data.publishAt,scheduled.data.publishAt);
  assert.equal((await get('sync/status')).pendingCount,0);
});

test('lost first publish acknowledgement stays unconfirmed and retry cannot create a second remote article',async t=>{
  const {get,post,upload,detail,create,mock}=await authorFixture(t);
  const first=await create({title:'恢复回执',body:'正文',slug:'recovered'});
  mock.state.dropNextMutationResponse=true;
  const result=await upload(first,{kind:'article',categoryId:'26',status:'published'});
  assert.equal(result.status,503);
  const pending=await detail(first.id);
  assert.equal(pending.confirmedStatus,null);
  assert.equal(pending.reviewRequired,true);
  assert.equal((await get('notes?view=status&value=published&blogOnly=1')).total,1);
  assert.equal((await get('bootstrap')).counts.published,1);
  assert.equal(mock.state.appliedCreateCount,1);
  // A pull-only rescan may have downloaded a second, clean representation of
  // the write before we receive an acknowledgement for its creation key.
  await post('sync/recheck');
  const retry=await upload(pending,{kind:'article',categoryId:'26',status:'published'});
  assert.equal(retry.status,200,JSON.stringify(retry.data));
  assert.equal(retry.data.confirmedStatus,'published');
  assert.equal(retry.data.id,first.id);
  assert.equal((await get('notes?view=all&q='+encodeURIComponent(first.title))).total,1);
  assert.equal(mock.state.appliedCreateCount,1);
  await post('sync/now?wait=1');
  assert.equal((await get('notes?view=status&value=published&blogOnly=1')).total,2);
});

test('new posts respect account capabilities and the local lock before creating an association',async t=>{
  const {get,post,upload,detail,create,inst,mock,put}=await authorFixture(t);
  const n=await create({title:'仅管理员可改'});
  const before=mock.state.mutationRequestCount;
  const caps={loaded:true,superuser:false,canAddPosts:false,canEditPosts:true,canPublish:false,canAddCategories:false};
  inst.repo.db.setState('capabilitiesJson',JSON.stringify(caps));
  assert.equal((await upload(n,{kind:'article'})).status,403);
  assert.equal((await post('publication/categories',{name:'被拒绝的新分类'})).status,403);
  inst.repo.db.setState('capabilitiesJson',JSON.stringify({...caps,canAddPosts:true}));
  assert.equal((await upload(n,{kind:'article',status:'published'})).status,403);
  assert.equal((await detail(n.id)).remoteType,null);
  assert.equal((await get('sync/status')).pendingCount,0);
  const locked=(await put('notes/'+n.id,{locked:true})).data;
  assert.equal((await upload(locked,{kind:'article'})).status,423);
  assert.equal(mock.state.mutationRequestCount,before);
});

test('recovery keeps a separately edited pulled copy and preserves both texts',async t=>{
  const {get,post,put,upload,detail,create,mock}=await authorFixture(t);
  const first=await create({title:'需要核对',body:'本地正文'});
  mock.state.dropNextMutationResponse=true;
  const lost=await upload(first,{kind:'note',status:'published'});
  assert.equal(lost.status,503);
  await post('sync/recheck');
  const pulled=(await get('notes?view=all&q='+encodeURIComponent(first.title))).items.find(x=>x.remoteId);
  assert.ok(pulled && pulled.id!==first.id);
  await put('notes/'+pulled.id,{body:'另一处改动'});
  const retry=await upload(await detail(first.id),{kind:'note',status:'published'});
  assert.equal(retry.status,409);
  assert.equal(retry.data.code,'NOTE_DETACHED');
  const old=await detail(first.id);
  const newer=await detail(pulled.id);
  assert.equal(old.remoteId,null);
  assert.equal(old.body,'本地正文');
  assert.equal(newer.remoteId,pulled.remoteId);
  assert.equal(newer.body,'另一处改动');
  assert.equal(newer.reviewRequired,true);
  assert.equal(mock.state.appliedCreateCount,1);
});

test('a lost category receipt and intervening pull cannot leave a phantom category or queue',async t=>{
  const {post,get,mock}=await authorFixture(t);
  mock.state.dropNextMutationResponse=true;
  const name='发布随笔';
  assert.equal((await post('publication/categories',{name})).status,503);
  await post('sync/recheck');
  await post('sync/now?wait=1');
  assert.equal((await get('sync/status')).pendingCount,0);
  assert.equal((await get('records?type=category')).items.filter(r=>r.data.name===name).length,1);
  assert.equal((await get('publication')).categories.filter(r=>r.name===name).length,1);
  assert.equal((await post('publication/categories',{name})).status,200);
  assert.equal(mock.state.appliedCreateCount,1);
});

test('reading section accepts confirmed category IDs and cannot lose a binding or site links on invalid edits',async t=>{
  const {post,get,put,detail,mock,inst}=await authorFixture(t);
  const about=(await get('notes?view=about')).items[0];
  const route='notes/'+about.id;
  const before=await detail(about.id);
  assert.equal(before.data.reading_category_id,12);
  for(const fields of [{navigation:'invalid JSON'},{social:{}},{reading_category_id:'local-uuid'},{reading_category_id:'57'}]) {
    assert.equal((await put(route,{siteFields:fields})).status,422);
  }
  assert.equal((await put(route,{siteFields:{reading_category_id:26},expectedRemoteVersion:0})).status,409);
  assert.equal((await detail(about.id)).localRev,before.localRev);
  assert.equal((await get('sync/status')).pendingCount,0);
  const change=await put(route,{siteFields:{reading_category_id:'26'},expectedRemoteVersion:before.remoteVersion});
  assert.equal(change.status,200);
  assert.equal(inst.repo.buildNotePayload(about.id).reading_category_id,26);
  assert.equal((await post(route+'/sync?wait=1')).status,200);
  assert.equal(mock.itemView('site',1).data.reading_category_id,26);
  assert.equal((await get('notes?view=reading&blogOnly=1')).total,1);
  await put(route,{body:'只更新介绍'});
  assert(!Object.hasOwn(inst.repo.buildNotePayload(about.id),'reading_category_id'));
  await post(route+'/sync?wait=1');
  assert.equal(mock.itemView('site',1).data.reading_category_id,26);
  await put(route,{siteFields:{reading_category_id:null}});
  await post(route+'/sync?wait=1');
  assert.equal(mock.itemView('site',1).data.reading_category_id,null);
  assert.equal((await get('notes?view=reading&blogOnly=1')).total,0);
});

test('library counts include empty books, fixed settings are not deletable, work copies display their entire body',async t=>{
  const {get,post,inst,mock}=await authorFixture(t);
  const {renderRecordsPanel}=await import('../public/js/views/records.js');
  const fullBody='长'.repeat(1300)+'最后一段';
  mock.seed('library_book',31,{title:'仅书目',slug:'book'});
  mock.seed('editor_draft','1:0',{fields:{title:'工作副本',body:fullBody}});
  mock.seed('navigation',1,{preferences:{}});
  mock.seed('site_presentation',1,{notice:'新公告'});
  mock.seed('home_tools',1,{series:[]});
  mock.seed('redirect','category:old',{model:'category',old_slug:'old',target:'/categories/new/'});
  await post('sync/recheck');
  assert.equal((await get('bootstrap')).counts.books,2);
  assert.equal((await get('bootstrap')).counts.library,0);
  for(const type of ['navigation','site_presentation','home_tools','editor_draft','redirect','library_book']){
    const rec=inst.repo.listRecords({type}).items[0];
    const state={recordType:type,rec:{items:[rec]},sync:{serverUrl:mock.url},capabilities:{superuser:true}};
    if(['navigation','site_presentation','home_tools'].includes(type)){
      assert.equal((await post('records/'+rec.id+'/delete',{confirm:true})).status,400);
      assert.equal(inst.repo.listRecords({type}).total,1);
    }
    if(type==='home_tools')continue;
    const view=renderRecordsPanel(state);
    if(type==='editor_draft'){
      const detail=renderRecordsPanel({...state,rec:{...state.rec,editing:{id:rec.id,record:rec}}});
      assert.match(detail,/最后一段/);
      assert.match(detail,/readonly/);
    }
    if(type==='redirect')assert.match(view,/\/categories\/new\//);
    if(type==='library_book')assert.match(view,/\/admin\/blog\/librarybook\/\d+\/change\//);
    if(['navigation','site_presentation','editor_draft'].includes(type))assert.doesNotMatch(view,/data-action="records-delete"/);
  }
  assert.equal((await get('sync/status')).pendingCount,0);
});

test('project cards match current blog presentation while preserving stored values',async ()=>{
  const {projectDisplay}=await import('../public/js/views/records.js');
  const original=Object.freeze({name:'AlexB 手记',technology:'Django / PostgreSQL / MongoDB',description:'独立说明'});
  assert.deepEqual(projectDisplay(original),{name:'AlexB导航',technology:'Spring Boot / Vue 3',description:'独立说明'});
  assert.deepEqual(projectDisplay({name:'我的\r\n项目',technology:'',github:{language:'Java',description:'介绍'}}),
    {name:'我的\n项目',technology:'Java',description:'介绍'});
});
