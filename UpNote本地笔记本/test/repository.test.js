import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRepository } from '../src/repository.js';

async function makeRepo(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upnote-repo-'));
  const repo = await createRepository({ dataDir: path.join(dir, 'data'), dbPath: path.join(dir, 'data', 'test.sqlite'), ...options });
  t.after(() => {
    repo.close();
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
  });
  return repo;
}

function outboxFor(repo, subjectKey) {
  return repo.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
}

test('initial bootstrap spaces, settings, counts and blogMeta defaults', async (t) => {
  const repo = await makeRepo(t);
  assert.equal(repo.listSpaces().length, 2);
  const settings = repo.getSettings();
  assert.equal(settings.historyLimit, 50);
  assert.equal(settings.theme, 'system');
  const counts = repo.getCounts();
  for (const k of ['all', 'local', 'blog', 'articles', 'notes', 'draft', 'scheduled', 'published', 'library', 'pages', 'todo', 'pinned', 'bookmarked', 'favorites', 'later', 'trash', 'syncPending', 'conflicts']) {
    assert.equal(typeof counts[k], 'number', `counts.${k} should be number`);
  }
  const meta = repo.getBlogMeta('http://example.test');
  assert.equal(meta.readingCategoryId, null);
  assert.equal(meta.kindLabels.library, '馆藏文章');
});

test('pure local notes never enter outbox; nested notebook cycle protection and space delete fallback', async (t) => {
  const repo = await makeRepo(t);
  const n = repo.createNote({ title: '纯本地', body: '只存在本机' });
  assert.equal(n.remoteType, null);
  assert.equal(n.syncEnabled, false);
  assert.equal(outboxFor(repo, `note:${n.id}`), undefined);

  const updated = repo.updateNote(n.id, { title: '改标题', body: '改正文', tagIds: [] });
  assert.equal(updated.title, '改标题');
  assert.equal(updated.localRev, n.localRev + 1);
  assert.equal(outboxFor(repo, `note:${n.id}`), undefined);

  const nbA = repo.createNotebook({ name: 'A' });
  const nbB = repo.createNotebook({ name: 'B', parentId: nbA.id });
  assert.throws(() => repo.updateNotebook(nbA.id, { parentId: nbB.id }), /循环|自身/);
  assert.throws(() => repo.updateNotebook(nbA.id, { parentId: nbA.id }), /循环|自身/);

  const n2 = repo.updateNote(n.id, { notebookIds: [nbA.id, nbB.id] });
  assert.deepEqual(new Set(n2.notebookIds), new Set([nbA.id, nbB.id]));
  const listInNb = repo.listNotes({ view: 'notebook', value: nbA.id });
  assert.equal(listInNb.total, 1);

  // Space operations
  const sp = repo.createSpace({ name: '临时空间' });
  repo.updateNotebook(nbA.id, { spaceId: sp.id });
  repo.updateNotebook(nbB.id, { spaceId: sp.id });
  repo.deleteSpace(sp.id);
  const afterNbA = repo.listNotebooks().find((x) => x.id === nbA.id);
  assert.notEqual(afterNbA.spaceId, sp.id);
});

test('search operators: Chinese, tag:, kind:, is:, quoted phrase and negative terms', async (t) => {
  const repo = await makeRepo(t);
  const tagWork = repo.createTag({ name: '工作' });
  const a = repo.createNote({ title: '季度项目复盘', body: '包含 特殊精确短语 在这里，还有一个普通词苹果', kind: 'article' });
  const b = repo.createNote({ title: '购物清单', body: '香蕉和牛奶，不要出现苹果派', kind: 'note' });
  const c = repo.createNote({ title: '待办事项', body: '- [ ] 未完成事项\n- [x] 已完成事项', pinned: true });
  repo.updateNote(a.id, { tagIds: [tagWork.id], pinned: true });

  assert.equal(repo.listNotes({ view: 'all', q: '季度项目' }).total, 1);
  assert.equal(repo.listNotes({ view: 'all', q: 'tag:工作' }).total, 1);
  assert.equal(repo.listNotes({ view: 'all', q: 'kind:article' }).total, 1);
  assert.equal(repo.listNotes({ view: 'all', q: 'is:todo' }).items[0].id, c.id);
  assert.ok(repo.listNotes({ view: 'all', q: 'is:pinned' }).items.every((x) => x.pinned));
  assert.ok(repo.listNotes({ view: 'all', q: 'is:pinned' }).items.some((x) => x.id === a.id));
  assert.equal(repo.listNotes({ view: 'all', q: '"特殊精确短语"' }).total, 1);
  assert.equal(repo.listNotes({ view: 'all', q: '苹果' }).total, 2);
  assert.equal(repo.listNotes({ view: 'all', q: '苹果 -清单' }).total, 1);
  assert.equal(repo.listNotes({ view: 'all', q: '苹果 -"苹果派"' }).total, 1);
  assert.ok(b.id !== a.id);
});

test('todos extraction skips fenced code blocks and toggle writes correct 0-based line', async (t) => {
  const repo = await makeRepo(t);
  const body = '# 标题\n\n```markdown\n- [ ] 代码块里不算\n```\n\n- [ ] 第一项任务\n文本行\n- [x] 已完成任务\n';
  const n = repo.createNote({ title: '任务笔记', body });
  assert.equal(n.hasTodo, true);
  const todos = repo.listTodos().items;
  assert.equal(todos.filter((x) => x.noteId === n.id).length, 2);
  assert.ok(!todos.some((x) => x.text.includes('代码块里不算')));

  const firstTaskLine = n.body.split('\n').findIndex((l) => l.includes('第一项任务'));
  const toggled = repo.toggleTodo(n.id, firstTaskLine, true);
  assert.equal(toggled.body.split('\n')[firstTaskLine], '- [x] 第一项任务');
  assert.equal(toggled.hasTodo, false); // other unchecked? completed task line 7 is [x], code block skipped -> all checked
});

test('trash/restore and deleteForever semantics differ for local vs remote blog posts', async (t) => {
  const repo = await makeRepo(t);
  // Pure local trash
  const local = repo.createNote({ title: '本地回收', body: 'L' });
  const t1 = repo.trashNote(local.id);
  assert.equal(t1.trashed, true);
  assert.ok(repo.listNotes({ view: 'trash' }).items.some((x) => x.id === local.id));
  assert.equal(repo.listNotes({ view: 'all' }).total, 0);
  const r1 = repo.restoreNote(local.id);
  assert.equal(r1.trashed, false);

  // Remote blog post mirror -> trash via status='trash', restore -> draft
  const remote = repo.createNote({ title: '博客文', body: 'R', remoteType: 'post', remoteId: '88', remoteVersion: 2, noteType: 'post', kind: 'article', status: 'published' }, { fromSync: true });
  const t2 = repo.trashNote(remote.id);
  assert.equal(t2.status, 'trash');
  assert.equal(t2.trashed, true);
  const ob = outboxFor(repo, `note:${remote.id}`);
  assert.ok(ob);
  const r2 = repo.restoreNote(remote.id);
  assert.equal(r2.status, 'draft', '远端回收站恢复必须为 draft 而不是直接 published');

  // deleteForever local immediately deletes with backup
  const df = repo.deleteForever(local.id, true);
  assert.equal(df.deleted, true);
  assert.equal(repo.getNoteRow(local.id), undefined);
  assert.ok(repo.db.get('SELECT * FROM deleted_backups WHERE title=?', '本地回收'));

  // Remote deleteForever queues delete and hides pending_delete
  assert.throws(() => repo.deleteForever(remote.id, false), /confirm/);
  const dfRemote = repo.deleteForever(remote.id, true);
  assert.equal(dfRemote.queued, true);
  assert.equal(outboxFor(repo, `note:${remote.id}`).op, 'delete');
  assert.ok(repo.listNotes({ view: 'trash' }).items.some((x) => x.id === remote.id));
});

test('history snapshots capped by settings.historyLimit and restore returns flat note', async (t) => {
  const repo = await makeRepo(t);
  repo.updateSettings({ historyLimit: 5 });
  const n = repo.createNote({ title: '历史测试', body: '版本 0' });
  for (let i = 1; i <= 12; i++) {
    const row = repo.getNoteRow(n.id);
    repo.recordSnapshot(row, 'manual-test');
    repo.updateNote(n.id, { body: `版本 ${i}` });
  }
  const h = repo.getNoteHistory(n.id);
  assert.ok(h.local.length <= 5, `expected <=5 history items, got ${h.local.length}`);

  // Insert a specific older snapshot to restore reliably
  const row = repo.getNoteRow(n.id);
  row.body = '被保存的旧版本正文';
  row.title = '旧标题';
  repo.recordSnapshot(row, 'manual-seed');
  const h2 = repo.getNoteHistory(n.id);
  const target = h2.local[0];
  const entry = repo.getHistoryEntry(target.id);
  assert.ok(Array.isArray(entry.diff));

  // Create a deterministic snapshot and restore via repository
  repo.db.run('UPDATE note_history SET title=?, body=? WHERE id=?', '恢复目标标题', '恢复目标正文内容', target.id);
  const restored = repo.restoreHistory(target.id);
  assert.equal(restored.title, '恢复目标标题');
  assert.equal(restored.body, '恢复目标正文内容');
  assert.ok(!restored.note, 'restoreHistory returns flat note directly');
});

test('internal links, aliases, upnote:// UUID links and backlinks stay accurate', async (t) => {
  const repo = await makeRepo(t);
  const b = repo.createNote({ title: '被引用的目标笔记', slug: 'new-slug', body: '目标正文', remoteType: 'post', remoteId: '201', noteType: 'post', kind: 'article', status: 'published' }, { fromSync: true });
  repo.db.run('UPDATE notes SET data_json=? WHERE id=?', JSON.stringify({ ...b.data, slug: 'new-slug', aliases: ['old-slug'] }), b.id);

  const a = repo.createNote({
    title: '来源笔记',
    body: '引用1 [旧链接](/post/old-slug/) 引用2 [新链接](https://wv3m3q.ccwu.cc:23232/post/new-slug/) 引用3 [UUID](upnote://note/' + b.id + ') 外链 [外站](https://other.example/post/new-slug/)',
  });
  const aDetail = repo.getNoteDetail(a.id);
  assert.ok(aDetail.outgoing.some((x) => x.id === b.id), 'outgoing should link to target B');
  const bDetail = repo.getNoteDetail(b.id);
  assert.equal(bDetail.backlinks.filter((x) => x.id === a.id).length, 1, 'backlink deduplicated to one per note pair');

  assert.equal(repo.resolveLink(`upnote://note/${b.id}`), b.id);
  assert.equal(repo.resolveLink('/post/old-slug/'), b.id);
  assert.equal(repo.resolveLink('被引用的目标笔记'), b.id);
  assert.equal(repo.resolveLink('/post/not-existing/'), null);

  // Changing A body updates backlinks without dirtying B
  const revBefore = repo.getNoteRow(b.id).local_rev;
  repo.updateNote(a.id, { body: '不再引用目标笔记' });
  assert.equal(repo.getNoteDetail(b.id).backlinks.length, 0);
  assert.equal(repo.getNoteRow(b.id).local_rev, revBefore, 'link index update must not dirty other notes');
});

test('batch actions cover tag, notebook, schedule, publish guard and deleteForever confirmation', async (t) => {
  const repo = await makeRepo(t);
  const n1 = repo.createNote({ title: '批量1', body: 'a' });
  const n2 = repo.createNote({ title: '批量2', body: 'b', status: 'trash' });
  const tag = repo.createTag({ name: '批标签' });
  const nb = repo.createNotebook({ name: '批笔记本' });

  const r1 = repo.batchNotes({ ids: [n1.id], action: 'addTag', value: tag.id });
  assert.equal(r1.okCount, 1);
  assert.ok(repo.getNoteDetail(n1.id).note.tagIds.includes(tag.id));
  repo.batchNotes({ ids: [n1.id], action: 'setNotebook', value: nb.id });
  assert.ok(repo.getNoteDetail(n1.id).note.notebookIds.includes(nb.id));
  repo.batchNotes({ ids: [n1.id], action: 'pin' });
  assert.equal(repo.getNoteDetail(n1.id).note.pinned, true);
  repo.batchNotes({ ids: [n1.id], action: 'bookmark' });
  assert.equal(repo.getNoteDetail(n1.id).note.bookmarked, true);
  assert.equal(outboxFor(repo, `note:${n1.id}`), undefined, 'local-only bookmark must not enqueue outbox');

  const schedFail = repo.batchNotes({ ids: [n1.id], action: 'schedule' });
  assert.equal(schedFail.okCount, 0);
  assert.equal(schedFail.failed.length, 1);
  const schedOk = repo.batchNotes({ ids: [n1.id], action: 'schedule', value: '2027-01-01T08:00:00Z' });
  assert.equal(schedOk.okCount, 1);
  assert.equal(repo.getNoteDetail(n1.id).note.status, 'scheduled');

  const pubFail = repo.batchNotes({ ids: [n2.id], action: 'publish' });
  assert.equal(pubFail.okCount, 0, 'trash note cannot publish directly');
  const dfFail = repo.batchNotes({ ids: [n1.id], action: 'deleteForever', confirm: false });
  assert.equal(dfFail.okCount, 0);
  const dfOk = repo.batchNotes({ ids: [n1.id], action: 'deleteForever', confirm: true });
  assert.equal(dfOk.okCount, 1);
  assert.equal(repo.getNoteRow(n1.id), undefined);
});

test('per-note lock masks detail until session unlocked; About siteFields merge and fixed title', async (t) => {
  const repo = await makeRepo(t);
  const n = repo.createNote({ title: '秘密日记', body: '绝密内容', locked: true });
  const masked = repo.getNoteDetail(n.id, { sessionUnlocked: false });
  assert.equal(masked.locked, true);
  assert.equal(masked.note.title, '已锁定笔记');
  assert.equal(masked.note.body, undefined);
  const unlocked = repo.getNoteDetail(n.id, { sessionUnlocked: true });
  assert.equal(unlocked.note.body, '绝密内容');

  const about = repo.createNote({
    title: '关于我', body: '原始介绍', excerpt: '原描述', remoteType: 'site', remoteId: '1', noteType: 'about', kind: 'about',
    data: { id: 1, name: '博客', author: 'A', description: '原描述', introduction: '原始介绍', navigation: [], social: [], footer: '' },
  }, { fromSync: true });
  const u = repo.updateNote(about.id, { title: '试图改名', body: '新的关于我介绍', siteFields: { name: '新博客名', footer: '新页脚' } });
  assert.equal(u.title, '关于我');
  assert.equal(u.body, '新的关于我介绍');
  assert.equal(u.data.introduction, '新的关于我介绍');
  assert.equal(u.data.name, '新博客名');
  assert.equal(u.data.footer, '新页脚');
  const siteOb = outboxFor(repo, `note:${about.id}`);
  assert.equal(siteOb.type, 'site');

  // Page note creation and description/public sync
  const pg = repo.createNote({ page: true, title: '关于页面', body: '页面正文', excerpt: '摘要1' });
  assert.equal(pg.remoteType, 'page');
  assert.equal(pg.kind, 'page');
  assert.equal(pg.data.public, false, 'page defaults public:false');
  const pg2 = repo.updateNote(pg.id, { excerpt: '摘要2', public: true });
  assert.equal(pg2.data.description, '摘要2');
  assert.equal(pg2.excerpt, '摘要2');
  assert.equal(pg2.public, true);
  assert.equal(outboxFor(repo, `note:${pg.id}`).type, 'page');
});

test('blog category notebook lifecycle, records CRUD and tag sync rename rules', async (t) => {
  const repo = await makeRepo(t);
  const nb = repo.createNotebook({ name: '博客专栏分类', blogCategory: true });
  assert.equal(nb.source, 'category');
  assert.ok(nb.categoryRecordId);
  assert.equal(nb.remoteCategoryId, null);
  const ob = repo.db.get('SELECT * FROM sync_outbox WHERE type=?', 'category');
  assert.ok(ob);

  // Simulate remote push result assigning remote_id=55
  const recId = nb.categoryRecordId;
  repo.db.run('UPDATE remote_records SET remote_id=?, data_json=?, dirty=0 WHERE id=?', '55', JSON.stringify({ id: 55, name: nb.name, slug: '' }), recId);
  repo.db.run('UPDATE notebooks SET remote_category_id=?, name=? WHERE id=?', '55', nb.name, nb.id);
  repo.db.run('DELETE FROM sync_outbox WHERE subject_key=?', `record:${recId}`);

  repo.updateNotebook(nb.id, { name: '改名后的分类', color: '#123456' });
  const recAfter = repo.db.get('SELECT * FROM remote_records WHERE id=?', recId);
  assert.equal(JSON.parse(recAfter.data_json).name, '改名后的分类');
  assert.ok(outboxFor(repo, `record:${recId}`), 'category rename enqueues category record outbox');

  // Pure appearance change does not touch record
  repo.deleteOutbox(`record:${recId}`);
  repo.updateNotebook(nb.id, { color: '#abcdef' });
  assert.equal(outboxFor(repo, `record:${recId}`), undefined);

  // Records CRUD for project/library_book/comment
  const rec = repo.createRecord({ type: 'project', data: { name: '测试项目', repository: 'owner/repo' } });
  assert.equal(rec.remoteId, null);
  assert.ok(outboxFor(repo, `record:${rec.id}`));
  const updated = repo.updateRecord(rec.id, { data: { description: '项目描述' } });
  assert.equal(updated.data.description, '项目描述');
  assert.equal(updated.data.name, '测试项目');
  assert.deepEqual(repo.deleteRecord(rec.id, { confirm: true }).queued, false, 'no remote_id deletes locally');

  const tag = repo.createTag({ name: '纯本地标签' });
  repo.updateTag(tag.id, { name: '本地改名' });
  assert.equal(outboxFor(repo, `tag:${tag.id}`), undefined);
});

test('blog views (reading, book, series order, uncategorized, category, kind) and blogMeta', async (t) => {
  const repo = await makeRepo(t);
  // Seed About site with reading_category_id = 3
  repo.createNote({
    title: '关于我', body: 'intro', remoteType: 'site', remoteId: '1', noteType: 'about', kind: 'about',
    data: { id: 1, name: '站', introduction: 'intro', reading_category_id: 3 },
  }, { fromSync: true });
  assert.equal(repo.getReadingCategoryId(), '3');
  assert.equal(repo.getBlogMeta('http://x').readingCategoryId, '3');

  const book = repo.createRecord({ type: 'library_book', data: { title: '书籍A' } });
  repo.db.run('UPDATE remote_records SET remote_id=99 WHERE id=?', book.id);

  const art = repo.createNote({ title: '阅读分类文章', kind: 'article', status: 'published', categoryId: 3, body: 'a' }, { fromSync: true });
  const libInCat = repo.createNote({ title: '分类里的藏书', kind: 'library', libraryBookId: 99, status: 'published', categoryId: 3, body: 'b' }, { fromSync: true });
  const noCat = repo.createNote({ title: '无分类文章', kind: 'article', status: 'draft', body: 'c', remoteType: 'post', remoteId: '56', noteType: 'post' }, { fromSync: true });

  const reading = repo.listNotes({ view: 'reading' });
  assert.deepEqual(reading.items.map((x) => x.id), [art.id], 'reading view excludes library kind even in reading category');
  assert.equal(repo.listNotes({ view: 'kind', value: 'library' }).items[0].id, libInCat.id);
  assert.equal(repo.listNotes({ view: 'library' }).total, 1);
  assert.equal(repo.listNotes({ view: 'uncategorized' }).items[0].id, noCat.id);

  const bookView = repo.listNotes({ view: 'book', value: '99' });
  assert.equal(bookView.items[0].id, libInCat.id);

  // Auto-switch kind to library when libraryBookId assigned without kind
  const nSwitch = repo.createNote({ title: '普通笔记', kind: 'note' });
  const switched = repo.updateNote(nSwitch.id, { libraryBookId: '99' });
  assert.equal(switched.kind, 'library');

  // Series strict order post_ids [libInCat remote 50?] -> create explicit remote IDs
  const p10 = repo.createNote({ title: '章节10', remoteType: 'post', remoteId: '10', kind: 'note', status: 'draft', body: 'ch10' }, { fromSync: true });
  const p20 = repo.createNote({ title: '章节20', remoteType: 'post', remoteId: '20', kind: 'article', status: 'published', body: 'ch20' }, { fromSync: true });
  const p30 = repo.createNote({ title: '章节30', remoteType: 'post', remoteId: '30', kind: 'article', status: 'published', body: 'ch30' }, { fromSync: true });
  const ht = repo.createRecord({ type: 'home_tools', data: { series: [{ name: '专栏甲', slug: 'col-a', intro: '介绍', post_ids: [20, 10, 30] }] } });
  repo.db.run('UPDATE remote_records SET remote_id=? WHERE id=?', '1', ht.id);

  const sView = repo.listNotes({ view: 'series', value: 'col-a', sort: 'updated_desc' });
  assert.deepEqual(sView.items.map((x) => x.remoteId), ['20', '10', '30'], 'series must follow post_ids order, not updated_desc');
  assert.equal(sView.seriesMeta.configuredCount, 3);
  const sPublic = repo.listNotes({ view: 'series', value: 'col-a', publicOnly: 1 });
  assert.deepEqual(sPublic.items.map((x) => x.remoteId), ['20', '30']);

  const d20 = repo.getNoteDetail(p20.id).note;
  assert.equal(d20.columns.length, 1);
  assert.equal(d20.columns[0].position, 1);
  assert.equal(d20.columns[0].next.remoteId, '10', 'next chapter includes draft chapters in full local order');
  assert.equal(d20.columns[0].publicNext.remoteId, '30', 'publicNext skips draft chapter');
  void p30;

  // category view by local notebook UUID and remote id
  const catNb = repo.createNotebook({ name: '映射分类', blogCategory: true });
  const catRecId = catNb.categoryRecordId;
  repo.db.run('UPDATE remote_records SET remote_id=? WHERE id=?', '777', catRecId);
  repo.db.run('UPDATE notebooks SET remote_category_id=? WHERE id=?', '777', catNb.id);
  const catNote = repo.createNote({ title: '777下的文章', kind: 'article', categoryId: '777' }, { fromSync: true });
  assert.equal(repo.listNotes({ view: 'category', value: '777' }).items[0].id, catNote.id);
  assert.equal(repo.listNotes({ view: 'category', value: catNb.id }).items[0].id, catNote.id);
});

test('outbound_ids canonical links vs local provisional links and graph scopes', async (t) => {
  const repo = await makeRepo(t);
  const target = repo.createNote({ title: '目标公开文', slug: 'target-a', kind: 'article', status: 'published', remoteType: 'post', remoteId: '900', noteType: 'post', body: '目标正文' }, { fromSync: true });
  const src = repo.createNote({
    title: '来源公开文', slug: 'src-a', kind: 'article', status: 'published', remoteType: 'post', remoteId: '901', noteType: 'post',
    body: '正文提及另一篇，但未直接贴链接。', data: { outbound_ids: [900] },
  }, { fromSync: true });
  repo.db.run('UPDATE notes SET data_json=? WHERE id=?', JSON.stringify({ ...repo.getNoteRow(src.id).data_json ? JSON.parse(repo.getNoteRow(src.id).data_json) : {}, outbound_ids: [900], body: src.body }), src.id);
  repo.rebuildLinks(src.id);

  const gPublic = repo.getGraph('public');
  assert.ok(gPublic.edges.some((e) => e.source === src.id && e.target === target.id), 'outbound_ids link produces graph edge even without raw URL in body');
  assert.ok(gPublic.columns !== undefined);

  // Edit local body -> provisional link mode resolves /post/target-a/ via new URL base
  repo.updateNote(src.id, { body: '改成显式链接 [看这里](/post/target-a/) 和代码块 ```\n[假的]( /post/target-a/ )\n``` 还有自链 [自己](/post/src-a/)' });
  const detail = repo.getNoteDetail(target.id);
  assert.ok(detail.backlinks.some((b) => b.id === src.id), 'provisional link resolves to target note');
  const out = repo.getNoteDetail(src.id).outgoing;
  assert.equal(out.filter((o) => o.id === src.id).length, 0, 'self links excluded');

  const gAll = repo.getGraph('all');
  assert.ok(gAll.nodes.length >= 2 && gAll.series !== undefined);
});

test('canonical graph links resolve late aliases without linking local wiki references', async (t) => {
  const repo = await makeRepo(t);
  const source = repo.createNote({
    title: '先同步的文章', slug: 'incoming-source', kind: 'article', status: 'published',
    remoteType: 'post', remoteId: '711', body: '正文中的站内引用',
    data: { outbound_slugs: ['history-target', 'canonical-target'], outbound_ids: [] },
  }, { fromSync: true });
  const localOnly = repo.createNote({ title: '同名本地笔记', slug: 'history-target' });
  assert.equal(repo.getGraph().edges.length, 0);
  const target = repo.createNote({
    title: '后同步的知识条目', slug: 'canonical-target', kind: 'reference', status: 'published',
    remoteType: 'post', remoteId: '712', data: { aliases: ['history-target'] },
  }, { fromSync: true });
  repo.relinkUnresolvedForRemoteNote(target.id, target.remoteId);
  assert.deepEqual(repo.getGraph().edges.map((edge) => [edge.source, edge.target]), [[source.id, target.id]]);
  assert.deepEqual(repo.getNoteDetail(source.id).outgoing.map((item) => item.id), [target.id]);
  assert.equal(repo.getNoteDetail(localOnly.id).backlinks.length, 0);

  repo.updateNote(source.id, { body: '[[/post/canonical-target/]]' });
  assert.deepEqual(repo.getNoteDetail(source.id).outgoing.map((item) => item.id), [target.id]);
  assert.equal(repo.getGraph().edges.length, 0, 'local wiki syntax is not a published Markdown reference');
  repo.updateNote(source.id, { body: '[知识条目](/post/history-target/)' });
  assert.equal(repo.getGraph().edges[0]?.target, target.id);

  const newCanonical = { slug: 'canonical-target', body: '', aliases: [] };
  repo.writeCleanNote(target.id, { baseJson: JSON.stringify(newCanonical), dataJson: JSON.stringify(newCanonical) });
  repo.relinkUnresolvedForRemoteNote(target.id, target.remoteId);
  assert.equal(repo.getGraph().edges.length, 0);
  assert.equal(repo.getNoteDetail(source.id).outgoing.length, 0);
});

test('syncToBlog false cancels unpushed create, keeps remote link when already uploaded; detach and duplicate', async (t) => {
  const repo = await makeRepo(t);
  const n = repo.createNote({ title: '未上传草稿', body: '草稿', syncToBlog: true });
  assert.equal(n.remoteType, 'post');
  assert.ok(outboxFor(repo, `note:${n.id}`));
  const cancelled = repo.updateNote(n.id, { syncToBlog: false });
  assert.equal(cancelled.remoteType, null);
  assert.equal(outboxFor(repo, `note:${n.id}`), undefined);

  const uploaded = repo.createNote({ title: '已上传', remoteType: 'post', remoteId: '66', kind: 'article' }, { fromSync: true });
  const stillRemote = repo.updateNote(uploaded.id, { syncToBlog: false });
  assert.equal(stillRemote.remoteType, 'post', 'syncToBlog:false must NOT detach an uploaded remote_id');
  assert.equal(stillRemote.remoteId, '66');

  const detached = repo.detachNote(uploaded.id);
  assert.equal(detached.remoteType, null);
  assert.equal(detached.remoteId, null);

  const dup = repo.duplicateNote(uploaded.id);
  assert.notEqual(dup.id, uploaded.id);
  assert.equal(dup.remoteType, null);
  assert.equal(dup.slug, '');
});

test('conflicts schema ensureColumn migration on legacy DB and listConflicts noteId/code/message shape', async (t) => {
  const { openDatabase } = await import('../src/db.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upnote-mig-'));
  const dbPath = path.join(dir, 'data', 'legacy.sqlite');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const legacy = openDatabase(dbPath);
  legacy.exec('DROP TABLE conflicts');
  legacy.exec(`CREATE TABLE conflicts (
    id TEXT PRIMARY KEY, subject_key TEXT UNIQUE NOT NULL, subject_kind TEXT NOT NULL, type TEXT NOT NULL,
    title TEXT DEFAULT '', base_json TEXT DEFAULT '{}', local_json TEXT DEFAULT '{}', remote_json TEXT DEFAULT '{}',
    remote_version INTEGER DEFAULT 0, remote_item_json TEXT, code TEXT DEFAULT '', created_at TEXT
  )`);
  legacy.run(`INSERT INTO conflicts(id,subject_key,subject_kind,type,title,code,created_at) VALUES(?,?,?,?,?,?,?)`,
    'legacy-c1', 'record:abc', 'record', 'project', '旧冲突行', '', '2026-01-01T00:00:00.000Z');
  legacy.close();

  const repo = await createRepository({ dataDir: path.join(dir, 'data'), dbPath });
  t.after(() => {
    repo.close();
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {}
  });

  const cols = repo.db.all('PRAGMA table_info(conflicts)').map((c) => c.name);
  assert.ok(cols.includes('code') && cols.includes('message'), 'ensureColumn added message and code safely');
  const cl = repo.listConflicts();
  assert.equal(cl.items.length, 1);
  assert.equal(cl.items[0].id, 'legacy-c1');
  assert.equal(cl.items[0].noteId, null, 'non-note subject returns noteId null');
  assert.equal(typeof cl.items[0].code, 'string');
  assert.equal(typeof cl.items[0].message, 'string');

  // Upsert twice by subject_key updates existing row rather than inserting duplicate
  const n = repo.createNote({ title: '本地', body: 'B' });
  repo.upsertConflict({
    subjectKey: `note:${n.id}`, subjectKind: 'note', type: 'post', title: n.title, code: 'VERSION_CONFLICT', message: '第一次',
    base: { body: '0' }, local: { body: 'L1' }, remote: { body: 'R1' }, remoteVersion: 2,
  });
  const id1 = repo.listConflicts().items.find((x) => x.noteId === n.id).id;
  repo.upsertConflict({
    subjectKey: `note:${n.id}`, subjectKind: 'note', type: 'post', code: 'VERSION_CONFLICT', message: '第二次',
    local: { body: 'L2' }, remote: { body: 'R2' }, remoteVersion: 3,
  });
  const noteConflicts = repo.listConflicts().items.filter((x) => x.noteId === n.id);
  assert.equal(noteConflicts.length, 1, 'same subject_key upserted without duplicate row');
  assert.equal(noteConflicts[0].id, id1);
  assert.equal(noteConflicts[0].message, '第二次');
  assert.equal(noteConflicts[0].remote.body, 'R2');
  assert.equal(noteConflicts[0].local.body, 'L2');
  assert.equal(noteConflicts[0].base.body, '0', 'base_json baseline preserved on upsert');
});

test('repository updateNote conflict rules: VALIDATION_ERROR auto-clear vs VERSION_CONFLICT base preserved', async (t) => {
  const repo = await makeRepo(t);
  const pure = repo.createNote({ title: '纯本地默认草稿', body: '正文' });
  const conv = repo.convertLocalToSync(pure.id);
  assert.equal(conv.status, 'draft');
  assert.equal(conv.remoteType, 'post');
  assert.equal(conv.syncEnabled, true);

  const row = repo.getNoteRow(pure.id);
  repo.db.run('UPDATE notes SET remote_id=?, remote_version=?, dirty=0, base_json=? WHERE id=?', '555', 2, JSON.stringify({ body: '基线' }), row.id);
  repo.deleteOutbox(`note:${row.id}`);
  repo.updateNote(row.id, { body: '第一次本地修改' });
  assert.equal(outboxFor(repo, `note:${row.id}`).base_version, 2);

  // Simulate VERSION_CONFLICT conflict row
  repo.upsertConflict({
    subjectKey: `note:${row.id}`, subjectKind: 'note', type: 'post', code: 'VERSION_CONFLICT', message: '版本不一致',
    base: { body: '基线' }, local: { body: '第一次本地修改' }, remote: { body: '远端' }, remoteVersion: 3,
  });
  repo.updateNote(row.id, { body: '第二次本地修改（VERSION_CONFLICT 期间）' });
  assert.equal(repo.listConflicts().items.length, 1, 'VERSION_CONFLICT conflict kept on edit');
  assert.equal(repo.listConflicts().items[0].local.body, '第二次本地修改（VERSION_CONFLICT 期间）');
  assert.equal(outboxFor(repo, `note:${row.id}`).base_version, 2, 'outbox base_version still original baseline');

  // Switch to VALIDATION_ERROR -> next edit clears it and unblocks outbox
  repo.db.run(`UPDATE conflicts SET code='VALIDATION_ERROR', message='slug 重复' WHERE subject_key=?`, `note:${row.id}`);
  repo.updateNote(row.id, { slug: 'new-valid-slug' });
  assert.equal(repo.listConflicts().items.length, 0, 'VALIDATION_ERROR conflict removed on edit');
  const fresh = repo.getNoteRow(row.id);
  assert.equal(fresh.conflict, 0);
  assert.equal(fresh.slug, 'new-valid-slug');
  assert.equal(outboxFor(repo, `note:${row.id}`).blocked, 0);
  assert.equal(outboxFor(repo, `note:${row.id}`).next_retry_at, 0);
});

test('existing notebook upgrade retains legacy IDs, Markdown, local changes and tags across restart', async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'alexnote-author-'));
  const opts={dataDir:dir,dbPath:path.join(dir,'notes.sqlite')};
  let repo=await createRepository(opts);
  t.after(()=>{repo.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});});
  const tag=repo.createTag({name:'保留关联'});
  const clean=repo.createNote({remoteId:'188',remoteType:'post',title:'甲',status:'published',body:'[原有作者链接](/post/a/)',kind:'article',remoteVersion:13,categoryId:32,tagIds:[tag.id]},{fromSync:true});
  const draft=repo.createNote({remoteId:'189',remoteType:'post',title:'乙',status:'published',body:'正文',kind:'article',remoteVersion:19},{fromSync:true});
  repo.updateNote(draft.id,{body:'未提交的段落'});
  const queued=outboxFor(repo,'note:'+draft.id);
  repo.db.run("UPDATE notes SET kind='reference',data_json=json_set(data_json,'$.kind','reference')");
  repo.db.run("UPDATE templates SET kind='reference' WHERE kind='article'");
  repo.db.setState('authoringVersion','');
  repo.close();
  repo=await createRepository(opts);
  assert.equal(repo.getCounts().articles,2);
  assert.equal(repo.getCounts().review,1);
  const note=repo.getNoteDetail(clean.id).note;
  assert.equal(note.kind,'article');
  assert.equal(note.data.kind,'article');
  assert.equal(note.remoteId,'188');
  assert.equal(note.remoteVersion,13);
  assert.equal(note.categoryId,'32');
  assert.deepEqual(note.tagNames,['保留关联']);
  assert.equal(note.body,clean.body);
  assert.equal(outboxFor(repo,'note:'+clean.id),undefined);
  assert.equal(outboxFor(repo,'note:'+draft.id).client_key,queued.client_key);
  assert.equal(outboxFor(repo,'note:'+draft.id).review_required,1);
  assert.equal(repo.buildNotePayload(draft.id).kind,'article');
  assert.equal(repo.buildNotePayload(draft.id).body,'未提交的段落');
  assert.equal(repo.listNotes({view:'review'}).items[0].id,draft.id);
  assert.equal(repo.listNotes({view:'syncPending',excludeReview:'1'}).total,0);
  assert.equal(repo.listNotes({view:'kind',value:'reference'}).total,0);
  assert(!repo.listTemplates().some(t=>t.kind==='reference'));
  repo.close();repo=await createRepository(opts);
  assert.equal(repo.getCounts().review,1);
  assert.equal(repo.getCounts().articles,2);
});
