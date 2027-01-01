import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRepository } from '../src/repository.js';
import { ConfigStore } from '../src/config.js';
import { SyncHttpClient } from '../src/sync-http.js';
import { SyncActions, createTokenSecretStore } from '../src/sync-actions.js';
import { SyncEngine } from '../src/sync-engine.js';
import { createMockBlogServer } from './mock-blog.mjs';

function makeMemSecretStore(initialToken = '') {
  return {
    t: initialToken,
    async saveToken(token) { this.t = token; },
    async loadToken() { return this.t; },
    async clearToken() { this.t = ''; },
    protection() { return 'TEST-AES'; },
  };
}

async function setupSyncEnv(t, mock, { startEngine = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upnote-sync-'));
  const repo = await createRepository({ dataDir: path.join(dir, 'data'), dbPath: path.join(dir, 'data', 'notebook.sqlite') });
  const configStore = new ConfigStore(path.join(dir, 'data'));
  configStore.update({ serverUrl: mock.url, autoSync: true, pollIntervalMs: 60000, pushDebounceMs: 60000 });
  const secretStore = makeMemSecretStore(mock.token);
  const httpClient = new SyncHttpClient({ getConfig: () => configStore.get(), getToken: () => engine.token });
  const syncActions = new SyncActions({ httpClient, getToken: () => engine.token, repo });
  const syncStates = [];
  const engine = new SyncEngine({
    repo, configStore, secretStore, httpClient, syncActions,
    onSyncState: (s) => syncStates.push(s),
    onLibraryChange: () => {},
  });
  engine.token = mock.token;
  if (startEngine) await engine.start();
  t.after(async () => {
    await engine.stop();
    repo.close();
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
  });
  return { dir, repo, configStore, secretStore, httpClient, syncActions, engine, syncStates };
}

function findLocalByRemote(repo, type, remoteId) {
  return repo.db.get('SELECT * FROM notes WHERE remote_type=? AND remote_id=?', type, String(remoteId));
}

test('temporary address changes and mismatched pairing preserve the local queue and original blog IDs', async (t) => {
  const original = await createMockBlogServer();
  const candidate = await createMockBlogServer();
  t.after(() => Promise.all([original.close(), candidate.close()]));
  original.seed('post', 101, { title: '原博客', body: '原稿', slug: 'original' });
  candidate.seed('post', 101, { title: '其它博客', body: '其它站点的同号文章', slug: 'other' });
  const { repo, engine, configStore } = await setupSyncEnv(t, original);
  configStore.update({ autoSync: false });
  await engine.syncNow({ manual: true });
  const note = findLocalByRemote(repo, 'post', 101);
  repo.updateNote(note.id, { body: '离线期间的修改' });
  const cursor = repo.db.getState('cursor');
  await engine.updateSyncSettings({ serverUrl: candidate.url });
  const blocked = await engine.syncNow({ manual: true });
  assert.equal(blocked.errorCode, 'SYNC_SOURCE_MISMATCH');
  assert.equal(repo.db.getState('cursor'), cursor);
  await assert.rejects(engine.pair({ serverUrl: candidate.url, token: candidate.token }), { code: 'SYNC_SOURCE_MISMATCH' });
  original.state.userId = 2;
  await assert.rejects(engine.pair({ serverUrl: original.url, token: original.token }), { code: 'SYNC_SOURCE_MISMATCH' });
  original.state.userId = 1;
  assert.equal(repo.getNoteRow(note.id).remote_id, '101');
  assert.equal(repo.getCounts().syncPending, 1);
  assert.equal(candidate.state.mutationRequestCount, 0);
  await engine.updateSyncSettings({ serverUrl: original.url });
  await engine.syncNow({ manual: true });
  assert.equal(original.itemView('post', 101).data.body, '离线期间的修改');
  assert.equal(candidate.itemView('post', 101).data.body, '其它站点的同号文章');
  assert.equal(repo.getCounts().syncPending, 0);
});

test('snapshot continues through filtered empty pages and recheck only pulls changes', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.state.pageSizeSnapshot = 2;
  mock.state.snapshotFilter = (item) => item.type !== 'editor_draft';
  for (let i = 0; i < 5; i++) mock.seed('editor_draft', `2:${i}`, { fields: { title: '无权读取' } });
  mock.seed('post', 101, { title: '稿件', body: '原稿', slug: 'example' });
  mock.seed('library_book', 12, { title: '书目', slug: 'book' });
  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const note = findLocalByRemote(repo, 'post', 101);
  assert.ok(note);
  assert.equal(repo.listRecords({ type: 'editor_draft' }).total, 0);
  repo.updateNote(note.id, { body: '待上传' });
  mock.updateRemote('library_book', 12, { title: '更新后的书目' });
  const status = await engine.recheck();
  assert.ok(status.lastRecheckAt);
  assert.equal(repo.listRecords({ type: 'library_book' }).items[0].data.title, '更新后的书目');
  assert.equal(repo.getNoteRow(note.id).body, '待上传');
  assert.equal(mock.itemView('post', 101).data.body, '原稿');
  assert.equal(repo.getCounts().syncPending, 1);
});

test('later edits survive an ambiguous create response and detach makes a fresh creation key', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  const { repo, engine } = await setupSyncEnv(t, mock);
  const note = repo.createNote({ title: '草稿', body: '较早版本', syncToBlog: true });
  mock.state.dropNextMutationResponse = true;
  await engine.syncNow({ manual: true });
  repo.updateNote(note.id, { body: '回执丢失后继续写的新稿' });
  await engine.syncNow({ manual: true });
  let local = repo.getNoteRow(note.id);
  const firstRemote = local.remote_id;
  assert.equal(local.body, '回执丢失后继续写的新稿');
  assert.equal(local.dirty, 1);
  assert.equal(repo.listConflicts().items[0].code, 'VERSION_CONFLICT');
  assert.equal(mock.itemView('post', firstRemote).data.body, '较早版本');
  await engine.resolveConflict(repo.listConflicts().items[0].id, 'local');
  assert.equal(mock.itemView('post', firstRemote).data.body, local.body);
  repo.detachNote(note.id);
  repo.updateNote(note.id, { title: '另存稿', slug: 'second', body: '独立草稿' });
  repo.convertLocalToSync(note.id);
  await engine.syncNow({ manual: true });
  local = repo.getNoteRow(note.id);
  assert.ok(local.remote_id);
  assert.notEqual(local.remote_id, firstRemote);
  assert.equal(mock.itemView('post', local.remote_id).data.body, '独立草稿');
  assert.equal(mock.state.appliedCreateCount, 2);
});

test('malformed mutation acknowledgement keeps the original mutation queued', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  const { repo, engine } = await setupSyncEnv(t, mock);
  const note = repo.createNote({ title: '待确认', body: '保护正文', syncToBlog: true });
  const before = repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', `note:${note.id}`);
  mock.state.mutationHook = (mutation) => ({ mutationId: mutation.mutationId, ok: true });
  const status = await engine.syncNow({ manual: true });
  assert.equal(status.state, 'error');
  assert.equal(repo.getNoteRow(note.id).body, '保护正文');
  assert.equal(repo.db.get('SELECT mutation_id FROM sync_outbox WHERE subject_key=?', before.subject_key).mutation_id, before.mutation_id);
  mock.state.mutationHook = null;
  await engine.syncNow({ manual: true });
  assert.equal(repo.getCounts().syncPending, 0);
});

test('JSON restore keeps the current mirror and its queue when another backup reuses the same remote ID', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: '当前博客', body: '线上', slug: 'current' });
  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const mirror = findLocalByRemote(repo, 'post', 101);
  repo.updateNote(mirror.id, { body: '当前待上传' });
  const restored = repo.restoreBackupObject({
    notes: [{ id: 'elsewhere', remote_type: 'post', remote_id: '101', remote_version: 200, kind: 'article', body: '备份中的版本' }],
    remoteRecords: [{ id: 'other-book', type: 'library_book', remote_id: '101', data_json: '{"title":"其它书目"}' }],
  });
  assert.equal(restored.count, 1);
  assert.equal(repo.getNoteRow(mirror.id).body, '当前待上传');
  assert.equal(repo.getNoteRow(restored.imported[0].id).remote_type, null);
  assert.equal(repo.getNoteRow(restored.imported[0].id).body, '备份中的版本');
  assert.equal(repo.listRecords({ type: 'library_book' }).total, 0);
  assert.equal(repo.getCounts().syncPending, 1);
});

test('a network failure queues one reply request ID only when replay is supported', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  const { repo, syncActions, engine } = await setupSyncEnv(t, mock);
  const params = { action: 'commentReply', commentId: 14, body: '保留这条回复', queueIfOffline: true };
  const original = syncActions.callOnlineAction.bind(syncActions);
  let sentId;
  syncActions.callOnlineAction = async (action, data) => {
    sentId = data.requestId;
    throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
  };
  await assert.rejects(syncActions.onlineAction(params), /未能确认/);
  assert.equal(repo.db.get('SELECT COUNT(*) AS count FROM action_queue').count, 0);
  assert.equal(syncActions.listActionResults().items[0].result.draft, params.body);
  repo.db.setState('idempotentActions', '["commentReply"]');
  assert.equal((await syncActions.onlineAction(params)).queued, true);
  const id = sentId;
  syncActions.callOnlineAction = async (action, data) => {
    assert.equal(data.requestId, id);
    assert.equal(action, 'commentReply');
    return { replyId: 111 };
  };
  try {
    assert.equal((await engine._drainActionQueue()).ok, true);
    assert.equal(repo.db.get('SELECT COUNT(*) AS count FROM action_queue').count, 0);
  } finally {
    syncActions.callOnlineAction = original;
  }
});

test('stale updates and tombstones cannot undo the newest notes, tags, or records', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  const { repo, engine } = await setupSyncEnv(t, mock);
  const item = (type, version, data, deleted = false) => ({ type, id: '101', version, deleted, data });
  const post = (version, body) => item('post', version, { title: '文章', body, slug: 'post', status: 'published' });
  engine.applyRemoteItem(post(10, '新版本'));
  engine.applyRemoteItem(item('post', 9, null, true));
  assert.equal(findLocalByRemote(repo, 'post', 101).body, '新版本');
  engine.applyRemoteItem(item('library_book', 6, { title: '最新书名' }));
  engine.applyRemoteItem(item('library_book', 3, { title: '旧书名' }));
  assert.equal(repo.listRecords({ type: 'library_book' }).items[0].data.title, '最新书名');
  engine.applyRemoteItem(item('library_book', 7, null, true));
  engine.applyRemoteItem(item('library_book', 6, { title: '已删书目' }));
  assert.equal(repo.listRecords({ type: 'library_book' }).total, 0);
  engine.applyRemoteItem(item('tag', 4, { name: '保留标签', slug: 'tag' }));
  const tag = repo.listTags()[0];
  const note = repo.createNote({ title: '本地有标签', tagIds: [tag.id] });
  engine.applyRemoteItem(item('tag', 5, null, true));
  engine.applyRemoteItem(item('tag', 4, { name: '保留标签', slug: 'tag' }));
  assert.equal(repo.listTags().length, 1);
  assert.equal(repo.listTags()[0].localOnly, true);
  assert.deepEqual(repo.serializeNote(repo.getNoteRow(note.id)).tagIds, [tag.id]);
  assert.equal(repo.buildNotePayload(repo.getNoteRow(note.id)).tag_names, undefined);
});

async function waitFor(cond, timeoutMs = 6000, interval = 50) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, interval));
  }
  return cond();
}

test('initial snapshot paginates keyset + opaque changes cursor and imports all blog types cleanly without outbox', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());

  mock.seed('category', 7, { name: '技术分类', slug: 'tech' });
  mock.seed('category', 3, { name: '阅读分类', slug: 'reading' });
  mock.seed('tag', 11, { name: '标签甲', slug: 'tag-a' });
  mock.seed('library_book', 4, { title: '书A', slug: 'book-a', author: '作者' });
  mock.seed('post', 101, { title: '远端文章101', slug: 'post-101', body: '正文101', kind: 'article', status: 'published', category_id: 3, tag_ids: [11] });
  mock.seed('post', 102, { title: '馆藏102', slug: 'post-102', body: '藏书', kind: 'library', status: 'published', category_id: 3, library_book_id: 4 });
  mock.seed('page', 5, { title: '独立页', slug: 'about-page', description: '页描述', body: '页面正文', public: true });
  mock.seed('site', 1, { name: '我的博客', author: 'Alex', description: '签名', introduction: '关于我正文的介绍', navigation: [], social: [], footer: '', reading_category_id: 3 });
  mock.seed('home_tools', 1, { links: [], series: [{ name: '专栏一', slug: 'col1', intro: '序', post_ids: [102, 101] }] });
  mock.seed('project', 201, { name: '开源项目', repository: 'a/b' });
  mock.seed('link', 202, { name: '友链', url: 'https://example.com' });
  mock.seed('comment', 203, { post_id: 101, body: '一条评论', status: 'approved' });
  mock.seed('version', 204, { post_id: 101, snapshot: { title: '远端文章101', body: '旧正文' }, created: '2026-12-01T00:00:00Z' });
  mock.seed('drive_file', 205, { name: '附件.txt', size: 10, download_url: '/api/notebook-sync/v1/drive/205/content' });
  mock.seed('reader_progress', '1:star:101', { owner_id: 1, item: 'star:101', payload: true });
  mock.seed('redirect', 'category:old-new', { model: 'category', old_slug: 'old-new', target: 'tech' });

  const { repo, engine, configStore } = await setupSyncEnv(t, mock);
  engine.token = mock.token;
  const st = await engine.syncNow({ manual: true, reason: 'manual' });
  assert.equal(st.state, 'synced');
  assert.equal(st.online, true);
  assert.match(repo.db.getState('cursor', ''), /^\d+$/, 'final cursor must be pure numeric after opaque pages');
  assert.equal(configStore.get().serverUrl, mock.url);

  assert.equal(repo.db.get('SELECT COUNT(*) AS c FROM sync_outbox').c, 0, 'remote snapshot apply must not create outbox');

  const p101 = findLocalByRemote(repo, 'post', 101);
  const p102 = findLocalByRemote(repo, 'post', 102);
  assert.ok(p101 && p102);
  assert.equal(p101.dirty, 0);
  assert.equal(repo.getNoteDetail(p101.id).note.tagNames.includes('标签甲'), true);

  const page = findLocalByRemote(repo, 'page', 5);
  assert.equal(page.kind, 'page');
  assert.equal(page.excerpt, '页描述');
  const about = findLocalByRemote(repo, 'site', '1');
  assert.equal(about.title, '关于我');
  assert.equal(about.body, '关于我正文的介绍');
  assert.equal(repo.getReadingCategoryId(), '3');

  // Category notebook auto-created in blog space
  const nb = repo.db.get('SELECT * FROM notebooks WHERE remote_category_id=?', '3');
  assert.ok(nb && nb.source === 'category' && nb.name === '阅读分类');

  for (const type of ['library_book', 'home_tools', 'project', 'link', 'comment', 'version', 'drive_file', 'reader_progress', 'redirect']) {
    assert.ok(repo.db.get('SELECT id FROM remote_records WHERE type=?', type), `remote_records should contain ${type}`);
  }
  assert.equal(repo.getNoteHistory(p101.id).remote.length, 1, 'remote version history visible on note history');
  assert.equal(repo.getNoteDetail(p101.id).comments.length, 1, 'comments for post expanded in note detail');

  // reading view excludes library kind even in reading category
  assert.deepEqual(repo.listNotes({ view: 'reading' }).items.map((x) => x.id), [p101.id]);
  assert.equal(repo.listNotes({ view: 'book', value: '4' }).total, 1);
  assert.deepEqual(repo.listNotes({ view: 'series', value: 'col1' }).items.map((x) => x.remoteId), ['102', '101']);
  assert.ok(repo.getNoteDetail(p102.id).note.columns.length >= 1);

  // Apply tags to note tags association
  const tagRow = repo.db.get('SELECT * FROM tags WHERE remote_id=?', '11');
  assert.ok(tagRow && tagRow.name === '标签甲');
});

test('local edits to remote article push once with preserved baseVersion and merge during in-flight push', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: '标题', slug: 's1', body: '初始正文', kind: 'article', status: 'draft', tag_ids: [] });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const local = findLocalByRemote(repo, 'post', 101);
  assert.equal(local.remote_version, 1);

  const tag = repo.createTag({ name: '新本地标签' });
  repo.updateNote(local.id, { body: '第一次本地修改', tagIds: [tag.id] });
  const ob1 = repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', `note:${local.id}`);
  assert.ok(ob1);
  assert.equal(ob1.base_version, 1);
  assert.equal(ob1.client_key, local.id, 'clientKey is local note UUID');

  const midMutation = ob1.mutation_id;
  repo.updateNote(local.id, { body: '第二次本地修改（合并）' });
  const ob2 = repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', `note:${local.id}`);
  assert.equal(ob2.base_version, 1, 'base_version preserved across merges');
  assert.notEqual(ob2.mutation_id, midMutation, 'payload change generates new mutationId');

  await engine.syncNow({ manual: true });
  assert.equal(repo.db.get('SELECT COUNT(*) AS c FROM sync_outbox WHERE subject_key=?', `note:${local.id}`).c, 0);
  const remoteE = mock.entities.get('post:101');
  assert.equal(remoteE.data.body, '第二次本地修改（合并）');
  assert.equal(remoteE.version, 2, 'merged local edits pushed in single mutation');
  assert.ok(remoteE.data.tag_ids.length === 1, 'local tag uploaded via tag_names and linked as tag_id');
  const afterPush = findLocalByRemote(repo, 'post', 101);
  assert.equal(afterPush.dirty, 0);
  assert.equal(afterPush.id, local.id, 'local note UUID never changes');
  assert.equal(afterPush.remote_version, 2);

  // Pure local note never uploaded even after many syncNow
  const pure = repo.createNote({ title: '纯本地绝不上传', body: '秘密' });
  repo.updateNote(pure.id, { body: '秘密修改' });
  await engine.syncNow({ manual: true });
  await engine.syncNow({ manual: true });
  assert.equal(repo.getNoteRow(pure.id).remote_type, null);
  assert.equal(outboxCount(repo), 0);
});

function outboxCount(repo) {
  return repo.db.get('SELECT COUNT(*) AS c FROM sync_outbox').c;
}

test('lost push response retries with same mutationId without duplicating remote post', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: '幂等测试', slug: 'idem', body: 'v1', kind: 'note', status: 'draft' });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const local = findLocalByRemote(repo, 'post', 101);
  repo.updateNote(local.id, { body: '本地修改等待推送 v2' });
  const firstOutbox = repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', `note:${local.id}`);
  const mid = firstOutbox.mutation_id;

  mock.state.dropNextMutationResponse = true; // Server commits and returns stored result later, but drops response now
  const st1 = await engine.syncNow({ manual: true });
  assert.equal(st1.online, false, 'connection reset marks offline');
  const stillOb = repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', `note:${local.id}`);
  assert.ok(stillOb, 'outbox retained after dropped response');
  assert.equal(stillOb.mutation_id, mid, 'retry preserves mutationId for idempotency');
  assert.equal(mock.entities.get('post:101').version, 2, 'server committed once before dropping response');

  const st2 = await engine.syncNow({ manual: true });
  assert.equal(st2.online, true);
  assert.equal(st2.state, 'synced');
  assert.equal(mock.entities.get('post:101').version, 2, 'idempotent retry must not bump version twice');
  assert.equal(mock.entities.get('post:101').data.body, '本地修改等待推送 v2');
  assert.equal(outboxCount(repo), 0);

  // New local post with clientKey dedupe on retry
  const newLocal = repo.createNote({ title: '离线新建上传', body: 'N', syncToBlog: true });
  mock.state.dropNextMutationResponse = true;
  await engine.syncNow({ manual: true });
  assert.equal(outboxCount(repo), 1);
  await engine.syncNow({ manual: true });
  assert.equal(outboxCount(repo), 0);
  const remoteCount = [...mock.entities.values()].filter((e) => e.type === 'post' && !e.deleted && e.data.title === '离线新建上传').length;
  assert.equal(remoteCount, 1, 'clientKey dedupes new post creation across dropped response retry');
  assert.equal(newLocal.remoteType, 'post');
});

test('offline edits survive SQLite restart and sync after network recovers', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: '远端旧文', slug: 'r101', body: '线上原文', kind: 'article', status: 'published' });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upnote-persist-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {} });

  // First session: online snapshot then go offline by closing mock and mutating
  {
    const dataDir = path.join(dir, 'data');
    const repo = await createRepository({ dataDir, dbPath: path.join(dataDir, 'notebook.sqlite') });
    const configStore = new ConfigStore(dataDir);
    configStore.update({ serverUrl: mock.url, autoSync: false, pollIntervalMs: 60000, pushDebounceMs: 60000 });
    const secretStore = makeMemSecretStore(mock.token);
    const httpClient = new SyncHttpClient({ getConfig: () => configStore.get(), getToken: () => engine.token });
    const engine = new SyncEngine({ repo, configStore, secretStore, httpClient, syncActions: new SyncActions({ httpClient, getToken: () => '', repo }), onSyncState: () => {}, onLibraryChange: () => {} });
    engine.token = mock.token;
    await engine.syncNow({ manual: true });
    const local = findLocalByRemote(repo, 'post', 101);
    repo.updateNote(local.id, { body: '断网前已有正文 + 离线修改A' });
    await mock.close(); // Go offline

    repo.createNote({ title: '离线新建待同步1', body: 'B1', syncToBlog: true });
    repo.createNote({ title: '离线新建待同步2', body: 'B2', syncToBlog: true });
    repo.createNote({ title: '纯本地不上传', body: 'C' });
    const offStatus = await engine.syncNow({ manual: true });
    assert.equal(offStatus.online, false);
    assert.equal(outboxCount(repo), 3);
    repo.close();
  }

  // Second session: reopen SQLite while still offline, verify data persisted, then bring mock back up
  const dataDir = path.join(dir, 'data');
  const repo2 = await createRepository({ dataDir, dbPath: path.join(dataDir, 'notebook.sqlite') });
  const configStore2 = new ConfigStore(dataDir);
  const httpClient2 = new SyncHttpClient({ getConfig: () => configStore2.get(), getToken: () => engine2.token });
  const engine2 = new SyncEngine({
    repo: repo2, configStore: configStore2, secretStore: makeMemSecretStore(mock.token), httpClient: httpClient2,
    syncActions: new SyncActions({ httpClient: httpClient2, getToken: () => engine2.token, repo: repo2 }),
    onSyncState: () => {}, onLibraryChange: () => {},
  });
  engine2.token = mock.token;
  t.after(async () => { await engine2.stop(); repo2.close(); });

  assert.equal(outboxCount(repo2), 3, 'outbox persisted in SQLite across repository restart');
  assert.ok(repo2.listNotes({ view: 'local' }).items.some((x) => x.title === '纯本地不上传'));
  assert.equal((await engine2.syncNow({ manual: true })).online, false);

  // Restart mock listening on the SAME port
  await mock.close().catch(() => {});
  await new Promise((resolve, reject) => {
    mock.server.removeAllListeners('close');
    mock.server.once('listening', resolve);
    mock.server.once('error', reject);
    mock.server.listen(new URL(mock.url).port, '127.0.0.1');
  });

  const st = await engine2.syncNow({ manual: true });
  assert.equal(st.online, true);
  assert.equal(st.state, 'synced');
  assert.equal(outboxCount(repo2), 0);
  const p101Local = findLocalByRemote(repo2, 'post', 101);
  assert.equal(p101Local.body, '断网前已有正文 + 离线修改A');
  assert.equal(repo2.getNoteRow(p101Local.id).body, '断网前已有正文 + 离线修改A');
  assert.equal(repo2.listNotes({ view: 'local' }).items.filter((x) => x.title.startsWith('离线新建')).length, 0, 'two uploaded drafts no longer pure local');
  assert.equal(repo2.listNotes({ view: 'local' }).items.some((x) => x.title === '纯本地不上传'), true, 'pure local never uploaded');
});

test('local-first pull divergence: dirty note keeps body/UUID/position, error state shown, never auto-pushed on repeated sync', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('tag', 11, { name: '保留标签', slug: 'keep' });
  mock.seed('category', 3, { name: '原分类', slug: 'cat-3' });
  mock.seed('post', 101, { title: '协作文章', slug: 'coop', body: '共同起点段落', kind: 'article', status: 'published', category_id: 3, tag_ids: [11] });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const local = findLocalByRemote(repo, 'post', 101);
  const manualNb = repo.createNotebook({ name: '我的原笔记本' });
  repo.db.run('INSERT OR IGNORE INTO note_notebooks(note_id,notebook_id,is_primary,manual) VALUES(?,?,0,1)', local.id, manualNb.id);

  const localTag = repo.createTag({ name: '本地私有标签' });
  repo.updateNote(local.id, { body: '本地用户未上传的独特文字 987654', tagIds: [localTag.id] });
  assert.ok(outboxCount(repo) >= 1);
  const obBefore = repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', `note:${local.id}`);
  const totalNotesBefore = repo.listNotes({ view: 'all' }).total;

  // Remote changes on another device; pull applies item directly
  const remoteItem = mock.updateRemote('post', 101, { body: '博客线上其他人的修改版本 123456' });
  engine.applyRemoteItem(remoteItem, { fromSync: true });

  const origAfter = findLocalByRemote(repo, 'post', 101);
  assert.ok(origAfter, 'original sync note still exists with same local UUID');
  assert.equal(origAfter.body, '本地用户未上传的独特文字 987654', 'local body never overwritten by remote pull');
  assert.equal(origAfter.title, '协作文章');
  assert.equal(origAfter.category_id, '3');
  assert.equal(origAfter.remote_id, '101');
  assert.equal(origAfter.dirty, 1);
  assert.equal(origAfter.conflict, 1);
  assert.deepEqual(repo.db.all('SELECT notebook_id FROM note_notebooks WHERE note_id=?', local.id).map((r) => r.notebook_id).sort(), [manualNb.id].sort(), 'manual notebook placement unchanged');
  assert.equal(repo.listNotes({ view: 'all' }).total, totalNotesBefore, 'no conflict copy note auto-created');
  assert.equal(repo.db.get("SELECT COUNT(*) AS c FROM notebooks WHERE name='冲突保留副本'").c, 0);

  // Outbox retained with old base_version, excluded from push
  const obAfter = repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', `note:${local.id}`);
  assert.ok(obAfter, 'outbox row retained');
  assert.equal(obAfter.base_version, obBefore.base_version, 'outbox base_version stays old');
  assert.ok(obAfter.last_error.length > 0);

  // Conflict list & sync status fields
  const cl = repo.listConflicts();
  assert.equal(cl.items.length, 1);
  assert.equal(cl.items[0].code, 'VERSION_CONFLICT');
  assert.equal(cl.items[0].noteId, local.id);
  assert.equal(cl.items[0].remote.body, '博客线上其他人的修改版本 123456');
  assert.equal(cl.items[0].message.length > 0, true);
  assert.equal(cl.recentResolved.length, 0, 'automatic pull conflict is NOT recorded as user-resolved history');
  const stDirect = engine.getStatus();
  assert.equal(stDirect.state, 'error');
  assert.equal(stDirect.errorCount, 1);
  assert.equal(stDirect.conflictCount, 1);
  assert.match(stDirect.message, /上传失败|不一致/);
  assert.equal(stDirect.uploadErrors.length, 1);
  assert.deepEqual(Object.keys(stDirect.uploadErrors[0]).sort(), ['code', 'id', 'message', 'noteId', 'subjectKey', 'title'].sort());
  assert.equal(stDirect.uploadErrors[0].noteId, local.id);

  // 3 rounds of background/manual sync must not re-push conflicted subject or overwrite either side
  const mutReqBefore = mock.state.mutationRequestCount;
  for (let i = 0; i < 3; i++) {
    const st = await engine.syncNow({ manual: true });
    assert.equal(st.state, 'error');
    assert.equal(st.errorCount, 1);
    assert.notEqual(st.state, 'synced');
  }
  assert.equal(mock.state.mutationRequestCount, mutReqBefore, 'conflicted outbox row never triggers /mutations push');
  assert.equal(mock.entities.get('post:101').data.body, '博客线上其他人的修改版本 123456', 'blog keeps its own text');
  assert.equal(findLocalByRemote(repo, 'post', 101).body, '本地用户未上传的独特文字 987654', 'local keeps its own text');
  assert.equal(repo.listConflicts().items.length, 1, 'upsert does not duplicate conflict rows');
});

test('push VERSION_CONFLICT + local edit + manual resolve local / merged (success and 409 on repeated failure)', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: 'CAS测试', slug: 'cas1', body: '基线正文', kind: 'article', status: 'draft' });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const local = findLocalByRemote(repo, 'post', 101);
  repo.updateNote(local.id, { body: '本地分叉修改 BODY' });

  mock.updateRemote('post', 101, { body: '远端分叉修改 REMOTE' });
  await engine.syncNow({ manual: true });

  let cur = repo.getNoteRow(local.id);
  assert.equal(cur.body, '本地分叉修改 BODY', 'push VERSION_CONFLICT never overwrites local body');
  assert.equal(cur.dirty, 1);
  assert.equal(cur.conflict, 1);
  assert.equal(outboxCount(repo), 1);
  const ob = repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', `note:${local.id}`);
  assert.equal(ob.base_version, 1, 'outbox base_version not advanced on conflict');
  const c0 = repo.listConflicts().items[0];
  assert.equal(c0.code, 'VERSION_CONFLICT');
  assert.equal(c0.remote.body, '远端分叉修改 REMOTE', 'remote_json from result.currentItem.data');
  assert.equal(c0.remoteVersion, 2, 'remote version prefers currentItem.version');
  assert.equal(c0.base.body, '基线正文', 'base_json keeps original baseline');
  assert.equal(mock.entities.get('post:101').data.body, '远端分叉修改 REMOTE');

  // Typing again keeps VERSION_CONFLICT paused but updates local_json and preserves outbox base_version
  repo.updateNote(local.id, { body: '冲突期间继续本地编辑 V3' });
  assert.equal(repo.listConflicts().items.length, 1);
  assert.equal(repo.listConflicts().items[0].local.body, '冲突期间继续本地编辑 V3');
  await engine.syncNow({ manual: true });
  assert.equal(mock.entities.get('post:101').data.body, '远端分叉修改 REMOTE');
  assert.equal(repo.getNoteRow(local.id).body, '冲突期间继续本地编辑 V3');

  // resolve 'local' pushes latest current local fields onto blog with conflict.remote_version as base
  const okRes = await engine.resolveConflict(repo.listConflicts().items[0].id, 'local');
  assert.equal(okRes.ok, true);
  assert.equal(okRes.note.body, '冲突期间继续本地编辑 V3');
  assert.equal(mock.entities.get('post:101').data.body, '冲突期间继续本地编辑 V3');
  assert.equal(repo.listConflicts().items.length, 0);
  assert.equal(outboxCount(repo), 0);
  assert.equal(repo.getNoteRow(local.id).dirty, 0);
  assert.ok(repo.listConflicts().recentResolved.some((r) => r.strategy === 'user-chose-local'));

  // Create another divergence and resolve 'local' -> remote mutates again during push -> throws 409 with fields, local unchanged
  repo.updateNote(local.id, { body: '第二轮本地候选 LOCAL2' });
  mock.updateRemote('post', 101, { body: '第二轮远端候选 REMOTE2' });
  await engine.syncNow({ manual: true });
  const cid2 = repo.listConflicts().items[0].id;
  mock.state.mutationHook = (m) => {
    mock.state.mutationHook = null;
    mock.updateRemote('post', 101, { body: 'resolve 推送瞬间远端又改了' });
    return null; // run normal applyMutation which now sees baseVersion mismatch
  };
  await assert.rejects(
    engine.resolveConflict(cid2, 'local'),
    (err) => {
      assert.equal(err.status, 409);
      assert.equal(err.code, 'VERSION_CONFLICT');
      assert.ok(err.conflictId);
      assert.equal(err.note.body, '第二轮本地候选 LOCAL2');
      assert.ok(err.message);
      return true;
    },
  );
  assert.equal(repo.getNoteRow(local.id).body, '第二轮本地候选 LOCAL2', 'local unchanged after failed resolve local');
  assert.notEqual(mock.entities.get('post:101').data.body, '第二轮本地候选 LOCAL2');
  assert.equal(repo.listConflicts().items.length, 1, 'conflict re-created after failed resolve');

  // resolve 'merged' success pushes merged body and logs history
  const cid3 = repo.listConflicts().items[0].id;
  const mRes = await engine.resolveConflict(cid3, 'merged', { body: '用户手动合并后的正文内容' });
  assert.equal(mRes.ok, true);
  assert.equal(mock.entities.get('post:101').data.body, '用户手动合并后的正文内容');
  assert.equal(repo.getNoteRow(local.id).body, '用户手动合并后的正文内容');
  assert.equal(repo.listConflicts().items.length, 0);
  assert.equal(outboxCount(repo), 0);

  // resolve 'merged' failure -> active error (409)
  repo.updateNote(local.id, { body: 'merge 前本地' });
  mock.updateRemote('post', 101, { body: 'merge 前远端' });
  await engine.syncNow({ manual: true });
  const cid4 = repo.listConflicts().items[0].id;
  mock.state.mutationHook = (m) => ({ mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'VALIDATION_ERROR', message: '合并结果 slug 不合法' });
  await assert.rejects(
    engine.resolveConflict(cid4, 'merged', { body: '合并但校验失败' }),
    (err) => {
      assert.equal(err.status, 422);
      assert.equal(err.code, 'VALIDATION_ERROR');
      assert.equal(err.message, '合并结果 slug 不合法');
      assert.equal(err.note.body, '合并但校验失败');
      return true;
    },
  );
  assert.equal(repo.getNoteRow(local.id).body, '合并但校验失败');
});

test('manual resolve remote snapshots local history first; deleteLocal detaches keeping content and tags', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: '标题A', slug: 'sa', body: '博客最终正文 R', kind: 'article', status: 'published' });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const local = findLocalByRemote(repo, 'post', 101);
  const tag = repo.createTag({ name: '保留标签X' });
  repo.updateNote(local.id, { body: '本地不想丢的正文 L 2026', tagIds: [tag.id] });
  mock.updateRemote('post', 101, { body: '博客最终正文 R', slug: 'sa-remote' });
  await engine.syncNow({ manual: true });

  assert.equal(repo.listConflicts().items.length, 1);
  const cid = repo.listConflicts().items[0].id;
  const res = await engine.resolveConflict(cid, 'remote');
  assert.equal(res.ok, true);
  const after = repo.getNoteRow(local.id);
  assert.equal(after.body, '博客最终正文 R');
  assert.equal(after.remote_version, mock.entities.get('post:101').version);
  assert.equal(after.base_json && JSON.parse(after.base_json).body, '博客最终正文 R');
  assert.equal(after.dirty, 0);
  assert.equal(after.conflict, 0);
  assert.equal(outboxCount(repo), 0);
  assert.equal(repo.listConflicts().items.length, 0);

  const hist = repo.getNoteHistory(local.id);
  const beforeRemoteEntry = hist.local.find((h) => h.source === 'before-remote-apply');
  assert.ok(beforeRemoteEntry, 'getNoteHistory contains before-remote-apply record');
  const entry = repo.getHistoryEntry(beforeRemoteEntry.id);
  assert.ok(entry.body.includes('本地不想丢的正文 L 2026'), 'history snapshot preserves full old local body');
  assert.ok(beforeRemoteEntry.preview.includes('本地不想丢的正文 L 2026'));
  assert.ok(repo.listConflicts().recentResolved.some((r) => r.strategy === 'user-chose-remote'));

  // Now test deleteLocal on a fresh conflict (content/tags preserved, detached pure local, NOT trashed)
  repo.updateNote(local.id, { body: '第二次本地修改保留内容', tagIds: [tag.id] });
  mock.updateRemote('post', 101, { body: '第二次远端' });
  await engine.syncNow({ manual: true });
  const cid2 = repo.listConflicts().items[0].id;
  const dRes = await engine.resolveConflict(cid2, 'deleteLocal');
  assert.equal(dRes.ok, true);
  const det = repo.getNoteRow(local.id);
  assert.equal(det.remote_type, null);
  assert.equal(det.remote_id, null);
  assert.equal(det.sync_enabled, 0);
  assert.equal(det.note_type, 'local');
  assert.equal(det.trashed, 0, 'deleteLocal keeps note out of trash');
  assert.equal(det.dirty, 0);
  assert.equal(det.conflict, 0);
  assert.equal(det.body, '第二次本地修改保留内容');
  assert.ok(repo.getNoteDetail(local.id).note.tagNames.includes('保留标签X'));
  assert.equal(outboxCount(repo), 0);
  assert.equal(repo.listConflicts().items.length, 0);
});

test('VALIDATION_ERROR: specific reason recorded & push paused, local edit auto-clears and next sync uploads cleanly', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: '校验文章', slug: 'valid-1', body: '原始正文', kind: 'article', status: 'draft' });
  mock.seed('post', 102, { title: '占用者', slug: 'taken-slug', body: '别人占用', kind: 'article', status: 'draft' });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const local = findLocalByRemote(repo, 'post', 101);
  const reason = 'slug “taken-slug” 已被其它文章占用，请更换后再上传';
  mock.state.mutationHook = (m) => {
    if (m.data && m.data.slug === 'taken-slug') {
      return { mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'VALIDATION_ERROR', message: reason };
    }
    return null;
  };
  repo.updateNote(local.id, { slug: 'taken-slug', body: 'slug出错正文保持不变' });
  await engine.syncNow({ manual: true });

  const cl = repo.listConflicts().items;
  assert.equal(cl.length, 1);
  assert.equal(cl[0].code, 'VALIDATION_ERROR');
  assert.equal(cl[0].message, reason);
  assert.equal(cl[0].noteId, local.id);
  assert.equal(cl[0].remote, null, 'remote_json is null when currentItem absent');
  const cur = repo.getNoteRow(local.id);
  assert.equal(cur.slug, 'taken-slug');
  assert.equal(cur.body, 'slug出错正文保持不变');
  assert.equal(cur.dirty, 1);
  assert.equal(cur.conflict, 1);
  const st = engine.getStatus();
  assert.equal(st.state, 'error');
  assert.equal(st.errorCount, 1);
  assert.equal(st.conflictCount, 1);

  // Auto push excluded
  const mutCount = mock.state.mutationRequestCount;
  await engine.syncNow({ manual: true });
  await engine.syncNow({ manual: true });
  assert.equal(mock.state.mutationRequestCount, mutCount);

  // User edits slug via updateNote -> auto clears VALIDATION_ERROR conflict, unblocks outbox
  repo.updateNote(local.id, { slug: 'brand-new-free-slug' });
  assert.equal(repo.listConflicts().items.length, 0, 'VALIDATION_ERROR conflict auto-deleted on note edit');
  const cur2 = repo.getNoteRow(local.id);
  assert.equal(cur2.conflict, 0);
  const ob2 = repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', `note:${local.id}`);
  assert.equal(ob2.blocked, 0);
  assert.equal(ob2.next_retry_at, 0);

  const st2 = await engine.syncNow({ manual: true });
  assert.equal(st2.state, 'synced');
  assert.equal(st2.errorCount, 0);
  assert.equal(st2.conflictCount, 0);
  assert.equal(outboxCount(repo), 0);
  assert.equal(mock.entities.get('post:101').data.slug, 'brand-new-free-slug');
  assert.equal(mock.entities.get('post:101').data.body, 'slug出错正文保持不变');
});

test('FORBIDDEN and push NOT_FOUND are upserted into conflicts with server message and excluded from push', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: '权限文', slug: 'p1', body: 'b1', kind: 'note', status: 'draft' });
  mock.seed('post', 102, { title: '找不到文', slug: 'p2', body: 'b2', kind: 'note', status: 'draft' });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const l1 = findLocalByRemote(repo, 'post', 101);
  const l2 = findLocalByRemote(repo, 'post', 102);
  repo.updateNote(l1.id, { body: '需要权限的正文' });
  repo.updateNote(l2.id, { body: '目标已被删除的正文' });

  mock.state.mutationHook = (m) => {
    if (m.data?.body === '需要权限的正文') {
      return { mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'FORBIDDEN', message: '您没有 change_post 权限，无法修改该文章' };
    }
    if (m.data?.body === '目标已被删除的正文') {
      return { mutationId: m.mutationId, clientKey: m.clientKey, ok: false, code: 'NOT_FOUND', message: '博客上的这篇文章已被永久删除' };
    }
    return null;
  };
  await engine.syncNow({ manual: true });
  const items = repo.listConflicts().items;
  assert.equal(items.length, 2);
  const f = items.find((i) => i.code === 'FORBIDDEN');
  const nf = items.find((i) => i.code === 'NOT_FOUND');
  assert.equal(f.message, '您没有 change_post 权限，无法修改该文章');
  assert.equal(nf.message, '博客上的这篇文章已被永久删除');
  assert.equal(f.noteId, l1.id);
  assert.equal(nf.noteId, l2.id);
  assert.equal(repo.getNoteRow(l1.id).body, '需要权限的正文');
  assert.equal(repo.getNoteRow(l2.id).body, '目标已被删除的正文');
  const st = engine.getStatus();
  assert.equal(st.errorCount, 2);
  assert.equal(st.conflictCount, 2);
  assert.equal(st.uploadErrors.length, 2);
});

test('remote hard-delete: dirty note -> NOT_FOUND conflict without resurrection + reupload with new clientKey; clean note -> detached pure local', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 102, { title: '硬删干净文章', slug: 'hard-clean', body: '硬删前正文备份', kind: 'note', status: 'published' });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });

  // Create dirty local post synced to remote first so clientMap maps old clientKey -> old remote id
  const created = repo.createNote({ title: '硬删脏文章', body: '原始正文', slug: 'hard-dirty', status: 'draft', syncToBlog: true });
  await engine.syncNow({ manual: true });
  const dirtyMirror = repo.getNoteRow(created.id);
  assert.ok(dirtyMirror.remote_id, 'dirty test post uploaded to remote');
  const oldRemoteId = String(dirtyMirror.remote_id);
  assert.ok([...mock.entities.keys()].includes(`post:${oldRemoteId}`));

  // Clean hard delete -> detached pure local note in place (content kept, no remote binding, no resurrection)
  mock.deleteRemote('post', 102);
  await engine.syncNow({ manual: true });
  const cleanDetached = repo.db.get('SELECT * FROM notes WHERE body=?', '硬删前正文备份');
  assert.ok(cleanDetached, 'clean hard-deleted note kept locally with original body');
  assert.equal(cleanDetached.remote_type, null);
  assert.equal(cleanDetached.remote_id, null);
  assert.equal(cleanDetached.trashed, 0);
  assert.equal(cleanDetached.body, '硬删前正文备份');
  assert.equal(repo.listNotes({ view: 'trash' }).items.some((n) => n.id === cleanDetached.id), false, 'clean detached note not sent to trash');
  await engine.syncNow({ manual: true });
  assert.equal(mock.entities.get('post:102').deleted, true, 'detached pure local note never resurrects remote');

  // Dirty local + remote hard delete -> stays in original list with UUID/body/tags, NOT_FOUND conflict
  const dirtyTag = repo.createTag({ name: '脏笔记标签' });
  repo.updateNote(dirtyMirror.id, { body: '未上传的重要补充 777', tagIds: [dirtyTag.id] });
  const createCountBefore = mock.state.appliedCreateCount;
  mock.deleteRemote('post', oldRemoteId);
  await engine.syncNow({ manual: true });

  const still = repo.getNoteRow(dirtyMirror.id);
  assert.ok(still, 'local dirty note not deleted');
  assert.equal(still.id, dirtyMirror.id, 'same UUID');
  assert.equal(still.body, '未上传的重要补充 777', 'body unchanged');
  assert.equal(still.title, '硬删脏文章');
  assert.equal(still.trashed, 0, 'not moved to trash');
  assert.equal(still.conflict, 1);
  assert.equal(still.remote_id, oldRemoteId);
  assert.ok(repo.listNotes({ view: 'all' }).items.some((n) => n.id === dirtyMirror.id), 'stays in original list view');
  assert.ok(repo.getNoteDetail(dirtyMirror.id).note.tagNames.includes('脏笔记标签'));

  const conflicts = repo.listConflicts().items;
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].code, 'NOT_FOUND');
  assert.equal(conflicts[0].message, '博客上的这篇文章已被永久删除，本地内容已完整保留。您可以选择另发为新草稿，或解除同步关联。');
  assert.equal(conflicts[0].noteId, dirtyMirror.id);
  assert.equal(still.conflict, 1);
  assert.equal(engine.getStatus().state, 'error');
  assert.equal(engine.getStatus().errorCount, 1);

  await engine.syncNow({ manual: true });
  assert.equal(mock.state.appliedCreateCount, createCountBefore, 'no auto resurrection create');
  assert.equal(mock.entities.get(`post:${oldRemoteId}`).deleted, true);

  // resolve 'reupload' -> brand-new clientKey, new remote draft (count +1), old remote stays deleted, note bound to new id
  const oldClientKey = dirtyMirror.id;
  const cid = conflicts[0].id;
  const activePostsBeforeReupload = [...mock.entities.values()].filter((e) => e.type === 'post' && !e.deleted).length;
  const seenClientKeys = [];
  mock.state.mutationHook = (m) => { seenClientKeys.push(m.clientKey); return null; };
  const rRes = await engine.resolveConflict(cid, 'reupload');
  mock.state.mutationHook = null;
  assert.equal(rRes.ok, true);
  const afterRe = repo.getNoteRow(dirtyMirror.id);
  assert.ok(afterRe.remote_id, 'local note bound to new remote id');
  assert.notEqual(String(afterRe.remote_id), oldRemoteId);
  assert.equal(afterRe.status, 'draft');
  assert.equal(afterRe.publish_at, null);
  assert.equal(afterRe.remote_type, 'post');
  assert.equal(afterRe.note_type, 'post');
  assert.equal(afterRe.dirty, 0);
  assert.equal(afterRe.conflict, 0);
  assert.equal(afterRe.body, '未上传的重要补充 777');
  assert.ok(seenClientKeys.length >= 1);
  assert.notEqual(seenClientKeys[0], oldClientKey, 'reupload sends brand-new clientKey instead of old note UUID');
  assert.match(String(seenClientKeys[0]), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  const newRemoteEntity = mock.entities.get(`post:${afterRe.remote_id}`);
  assert.equal(newRemoteEntity.data.body, '未上传的重要补充 777');
  assert.equal(newRemoteEntity.data.status, 'draft');
  assert.equal(mock.entities.get(`post:${oldRemoteId}`).deleted, true, 'old remote id never restored');
  assert.equal([...mock.entities.values()].filter((e) => e.type === 'post' && !e.deleted).length, activePostsBeforeReupload + 1, 'remote post count +1 from new draft');
  assert.equal(outboxCount(repo), 0);
  assert.equal(repo.listConflicts().items.length, 0);
  assert.equal(engine.getStatus().errorCount, 0);
  assert.ok(repo.listConflicts().recentResolved.some((r) => r.strategy === 'user-reupload-new-draft'));
});

test('remote status=trash syncs to trash and restores as draft', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: '软删文章', slug: 'soft', body: '软删正文', kind: 'note', status: 'published' });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });

  mock.updateRemote('post', 101, { status: 'trash' });
  await engine.syncNow({ manual: true });
  const softLocal = findLocalByRemote(repo, 'post', 101);
  assert.equal(softLocal.status, 'trash');
  assert.ok(repo.listNotes({ view: 'trash' }).items.some((x) => x.id === softLocal.id));

  repo.batchNotes({ ids: [softLocal.id], action: 'restore' });
  await engine.syncNow({ manual: true });
  assert.equal(mock.entities.get('post:101').data.status, 'draft', 'remote trash restored as draft');
});

test('SSE change signal triggers sync and heartbeat reports signalSeq only after pull applied, plus pair deviceId switch', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());

  const { repo, engine, configStore } = await setupSyncEnv(t, mock);
  engine.token = ''; // start unpaired then pair with pairing file

  const pairResult = await engine.pair({ pairing: { serverUrl: mock.url, token: mock.token, deviceId: 'pair-file-device-001' } });
  assert.equal(pairResult.ok, true);
  assert.equal(configStore.get().deviceId, 'pair-file-device-001');
  assert.equal(JSON.parse(fs.readFileSync(path.join(configStore.dataDir || path.dirname(configStore.filePath), 'config.json'), 'utf8')).deviceId, 'pair-file-device-001');

  // Seed a remote post then emit SSE change with a fresh signalSeq
  const post = mock.seed('post', 888, { title: 'SSE带来的新文章', slug: 'sse-888', body: 'sse正文', kind: 'note', status: 'published' });
  mock.state.signalSeq = 42;
  let localHadPostWhenHeartbeat = null;
  mock.onHeartbeat((hb) => {
    if (Number(hb.signalSeq) === 42) {
      localHadPostWhenHeartbeat = !!findLocalByRemote(repo, 'post', '888');
    }
  });
  mock.emitSseChange(42);

  const ok = await waitFor(() => mock.heartbeats.some((h) => Number(h.signalSeq) === 42 && h.state !== 'syncing'), 8000);
  assert.ok(ok, 'heartbeat with confirmed signalSeq 42 should arrive after SSE change');
  assert.equal(localHadPostWhenHeartbeat, true, 'signalSeq reported to blog only AFTER note pulled and applied locally');
  assert.ok(findLocalByRemote(repo, 'post', post.id));

  const lastHb = mock.heartbeats.filter((h) => Number(h.signalSeq) === 42).pop();
  assert.equal(typeof lastHb.pendingCount, 'number');
  assert.equal(typeof lastHb.conflictCount, 'number');
  assert.ok(engine.getStatus().protection);
});

test('HTTP 401 pauses token retry storm with clear message and preserves local data', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('post', 101, { title: '受保护的文章', body: '内容', kind: 'note', status: 'published' });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const noteCount = repo.listNotes({ view: 'all' }).total;

  mock.state.rejectAuth = true;
  repo.updateNote(repo.listNotes({ view: 'all' }).items[0].id, { body: '本地编辑在令牌失效期间' });
  const st = await engine.syncNow({ manual: true });
  assert.equal(st.state, 'error');
  assert.match(st.message, /重新配对/);
  assert.ok(engine.authPausedUntil > Date.now(), 'auth retry paused');
  const reqsAfter401 = mock.state.mutationRequestCount;
  await engine.syncNow({ reason: 'poll' }); // non-manual while authPaused -> should NOT spam /mutations
  assert.equal(mock.state.mutationRequestCount, reqsAfter401, 'no Bearer retry storm while authPaused');
  assert.equal(repo.listNotes({ view: 'all' }).total, noteCount, 'local notes not wiped on 401');
  assert.ok(repo.getNoteRow(repo.listNotes({ view: 'all' }).items[0].id).body.length > 0);
});

test('password pairing performs Cookie+CSRF login, saves encrypted token and never persists password', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upnote-pair-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {} });
  const dataDir = path.join(dir, 'data');
  const repo = await createRepository({ dataDir, dbPath: path.join(dataDir, 'notebook.sqlite') });
  const configStore = new ConfigStore(dataDir);
  const secretStore = await createTokenSecretStore(dataDir); // real L2 secrets.js (DPAPI/AES-GCM)
  const secretHolder = { token: '' };
  const httpClient = new SyncHttpClient({ getConfig: () => configStore.get(), getToken: () => secretHolder.token });
  const engine = new SyncEngine({
    repo, configStore, secretStore, httpClient,
    syncActions: new SyncActions({ httpClient, getToken: () => secretHolder.token, repo }),
    onSyncState: () => {}, onLibraryChange: () => {},
  });

  const password = mock.state.loginPassword;
  const res = await engine.pair({ serverUrl: mock.url, username: 'admin', password });
  assert.equal(res.ok, true);
  assert.equal(res.user.staff, true);
  assert.ok(engine.token.startsWith('abn_'), 'bearer token acquired');
  secretHolder.token = engine.token;

  const configRaw = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8');
  assert.ok(!configRaw.includes(password), 'password must never appear in config.json');
  assert.ok(!configRaw.includes(engine.token), 'token must never be stored in config.json');
  const dbRaw = fs.readFileSync(path.join(dataDir, 'notebook.sqlite'));
  assert.equal(dbRaw.includes(Buffer.from(password)), false, 'password must not appear in SQLite file');
  for (const fname of fs.readdirSync(dataDir)) {
    if (fname.includes('token') || fname.endsWith('.json') || fname.endsWith('.bin')) {
      const content = fs.readFileSync(path.join(dataDir, fname));
      assert.equal(content.includes(Buffer.from(password)), false, `password leaked in ${fname}`);
    }
  }
  const loadedToken = await secretStore.loadToken();
  assert.equal(loadedToken, engine.token, 'encrypted token roundtrips through secretStore');
  assert.ok(['DPAPI', 'AES-GCM', 'AES-256-GCM'].some((m) => secretStore.protection().includes(m)) || secretStore.protection().length > 0);

  // Wrong password rejected with Chinese message and never writes config
  await engine.unpair();
  await assert.rejects(engine.pair({ serverUrl: mock.url, username: 'admin', password: 'wrong-password-xyz' }), /不正确|限制/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')).serverUrl, mock.url);
  assert.equal(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8').includes('wrong-password-xyz'), false);

  await engine.stop();
  repo.close();
});

test('clearing all tags and allowComments/publishAt null pushes authoritative note_tags and canonical fields', async (t) => {
  const mock = await createMockBlogServer();
  t.after(() => mock.close());
  mock.seed('tag', 11, { name: '旧标签一', slug: 'old1' });
  mock.seed('tag', 12, { name: '旧标签二', slug: 'old2' });
  mock.seed('post', 101, {
    title: '带标签文章', slug: 'tagged', body: '正文', kind: 'article', status: 'published',
    tag_ids: [11, 12], allow_comments: true, publish_at: '2026-12-01T08:00:00Z',
  });

  const { repo, engine } = await setupSyncEnv(t, mock);
  await engine.syncNow({ manual: true });
  const local = findLocalByRemote(repo, 'post', 101);
  const initial = repo.getNoteDetail(local.id).note;
  assert.equal(initial.tagIds.length, 2, 'remote tags mapped to note_tags');

  const payload = repo.updateNote(local.id, { tagIds: [], allowComments: false, publishAt: null });
  assert.deepEqual(payload.tagIds, []);
  const built = repo.buildNotePayload(payload.id);
  assert.deepEqual(built.tag_ids, [], 'buildNotePayload must not fall back to stale data_json.tag_ids');
  assert.equal('tag_names' in built, false);
  assert.equal(built.allow_comments, false);
  assert.equal(built.publish_at, null);

  await engine.syncNow({ manual: true });
  const remoteData = mock.entities.get('post:101').data;
  assert.deepEqual(remoteData.tag_ids, [], 'server received cleared tags');
  assert.deepEqual(remoteData.tags, []);
  assert.equal(remoteData.allow_comments, false);
  assert.equal(remoteData.publish_at, null);
  const syncedLocal = repo.getNoteDetail(local.id).note;
  assert.deepEqual(syncedLocal.tagIds, []);
  assert.equal(syncedLocal.allowComments, false);
  assert.equal(syncedLocal.publishAt, null);
});

test('manual mode does not sync at startup or on SSE, and explicitly requested sync still works',async t=>{
  const mock=await createMockBlogServer();t.after(()=>mock.close());
  const {repo,engine,configStore}=await setupSyncEnv(t,mock);
  configStore.update({autoSync:false});
  await engine.start();
  repo.createNote({title:'等我手动同步',body:'草稿正文',syncToBlog:true});
  await new Promise(resolve=>setTimeout(resolve,300));
  mock.emitSseChange(2);
  await new Promise(resolve=>setTimeout(resolve,250));
  assert.equal(mock.state.mutationRequestCount,0);
  assert.equal(mock.heartbeats.length,0);
  await engine.syncNow({manual:true});
  assert.equal(mock.state.appliedCreateCount,1);
  assert.equal(repo.getCounts().syncPending,0);
});

test('a local-only URL stops an invalid blog push and does not block other posts', async t=>{
  const mock=await createMockBlogServer();t.after(()=>mock.close());
  const {repo,engine}=await setupSyncEnv(t,mock);
  const a=repo.createNote({title:'图片',body:'![本地图](attachment://123)',syncToBlog:true});
  repo.createNote({title:'别的草稿',body:'可以上传',syncToBlog:true});
  await engine.syncNow({manual:true});
  assert.equal(mock.state.appliedCreateCount,1);
  assert.equal(repo.getNoteRow(a.id).remote_id,null);
  assert.equal(repo.listConflicts().items[0].code,'VALIDATION_ERROR');
  repo.updateNote(a.id,{body:'![博客图](https://example.com/photo.jpg)'});
  await engine.syncNow({manual:true});
  assert.equal(mock.state.appliedCreateCount,2);
  assert.equal(repo.listConflicts().items.length,0);
});

test('a delayed acknowledgement cannot relink a note detached during an upload', async t=>{
  const mock=await createMockBlogServer();t.after(()=>mock.close());
  const {repo,engine}=await setupSyncEnv(t,mock);
  const a=repo.createNote({title:'仅本地',body:'保留',syncToBlog:true});
  const out=repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?','note:'+a.id);
  const {meta}=engine._buildMutationForRow(out);
  repo.detachNote(a.id);
  engine._handlePushOk(meta,{id:55,version:4,data:{title:'服务器正文',body:'旧版'}});
  assert.equal(repo.getNoteRow(a.id).remote_type,null);
  assert.equal(repo.getNoteRow(a.id).body,'保留');
  assert.equal(repo.getCounts().syncPending,0);
});
