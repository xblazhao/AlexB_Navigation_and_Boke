import { MarkdownFolder } from './markdown-folder.js';
import { normalizeTasks, mergeTasks } from './task-list.js';
import { readTasks } from './personal-tasks.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openDatabase } from './db.js';
import { fallbackMarkdownTools } from './md-local.js';
import {
  uuid, nowIso, deepClone, deepEqual, slugify, countWords, safeFilename, parseJson, diffLineList,
} from './util.js';

import { POST_KINDS, postKind } from './publication.js';
// Author status filters reflect what the server has acknowledged. A failed
// first publication or an offline status change is not a public post.
const BLOG_STATUS = "CASE WHEN remote_id IS NULL THEN NULL WHEN dirty=1 THEN coalesce(json_extract(base_json,'$.status'),status) ELSE status END";
const DEFAULT_SETTINGS = {
  theme: 'system',
  fontSize: 17,
  editorMode: 'edit',
  typewriter: false,
  historyLimit: 50,
  spellcheck: false,
  focusModeDefault: false,
  localPins: [],
  moveCompletedTodos: false,
  automaticUpdates: true,
  pageWidth: 'normal',
  sort: 'updated_desc',
};
const SETTINGS_KEYS = new Set(Object.keys(DEFAULT_SETTINGS));
const BUILTIN_TEMPLATES_FALLBACK = [
  { name: '每日日记', title: '${date} 日记', kind: 'note', syncToBlog: false, body: '# ${date}\n\n## 今日三件事\n- [ ] \n\n## 记录\n\n' },
  { name: '会议记录', title: '会议记录', kind: 'note', syncToBlog: false, body: '# 会议主题\n\n- 时间：\n- 参会人：\n\n## 讨论要点\n\n## 行动项\n- [ ] \n' },
  { name: '读书笔记', title: '书名', kind: 'article', syncToBlog: false, body: '# 书名\n\n> 作者：\n\n## 摘要\n\n## 摘录与想法\n\n' },
  { name: '待办清单', title: '待办清单', kind: 'note', syncToBlog: false, body: '# 待办清单\n\n## 今天\n- [ ] \n\n## 本周\n- [ ] \n' },
  { name: '博客草稿', title: '新文章标题', kind: 'article', syncToBlog: false, body: '---\n\n正文从这里开始。\n' },
];

function httpError(status, message, extra) {
  const err = new Error(message);
  err.status = status;
  if (extra) Object.assign(err, extra);
  return err;
}

function boolInt(v) {
  return v ? 1 : 0;
}

function normCategoryId(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '' || v === 0 || v === '0') return null;
  return String(v);
}

export class Repository {
  constructor(options) {
    this.options = options;
    this.dataDir = options.dataDir || path.join(options.rootDir || process.cwd(), 'data');
    this.rootDir = options.rootDir || path.resolve(this.dataDir, '..');
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(path.join(this.dataDir, 'attachments'), { recursive: true });
    this.db = options.db || openDatabase(options.dbPath || path.join(this.dataDir, 'notebook.sqlite'));
    this.ownsDb = !options.db;
    this.md = fallbackMarkdownTools();
    this.onLibraryChange = options.onLibraryChange || (() => {});
    this.getServerUrl = options.getServerUrl || (() => 'http://wv3m3q.ccwu.cc:23232');
    this.closed = false;
  }

  async init() {
    try {
      const mod = await import('./markdown.js');
      if (mod && typeof mod.extractTasks === 'function') this.md = mod;
    } catch {
      // L2 markdown.js may not be present yet; fallback covers core tests.
    }
    this.db.transaction(() => {
      const spaceCount = this.db.get('SELECT COUNT(*) AS c FROM spaces').c;
      if (!spaceCount) {
        const now = nowIso();
        this.db.run('INSERT INTO spaces(id,name,icon,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?)',
          uuid(), '本地空间', '📓', 0, now, now);
        this.db.run('INSERT INTO spaces(id,name,icon,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?)',
          uuid(), '博客空间', '🌐', 1, now, now);
      }
      const cur = this.db.getSetting('user_settings', {});
      this.db.setSetting('user_settings', { ...DEFAULT_SETTINGS, ...cur });
      if (!this.db.getSetting('app_lock', null)) {
        this.db.setSetting('app_lock', { enabled: false, salt: '', hash: '' });
      }
      // This is a local representation change only. Never queue a remote
      // update, rewrite Markdown files, or change the identity of a post.
      this.db.run("UPDATE templates SET kind='article' WHERE kind='reference'");
      this.db.run("UPDATE templates SET sync_to_blog=0 WHERE builtin=1 AND sync_to_blog<>0");
      this.db.run("UPDATE notes SET kind='article', data_json=CASE WHEN json_valid(data_json) THEN json_set(data_json,'$.kind','article') ELSE data_json END WHERE kind='reference'");
      if (this.db.getState('authoringVersion', '') !== '1') {
        this.db.run("UPDATE sync_outbox SET review_required=1 WHERE op='upsert' AND subject_key IN (SELECT 'note:' || id FROM notes WHERE remote_type='post' AND status IN ('published','scheduled'))");
        this.db.setState('authoringVersion','1');
      }
      const tplCount = this.db.get('SELECT COUNT(*) AS c FROM templates').c;
      if (!tplCount) {
        this._seedTemplates();
      }
    });
    await this._seedMissingBuiltinTemplates();
    this.folder = new MarkdownFolder(this);
    return this;
  }

  _seedTemplates() {
    const now = nowIso();
    for (const t of BUILTIN_TEMPLATES_FALLBACK) {
      this.db.run('INSERT INTO templates(id,name,title,body,kind,sync_to_blog,builtin,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
        uuid(), t.name, t.title, t.body, t.kind || 'note', boolInt(t.syncToBlog), 1, now, now);
    }
  }

  async _seedMissingBuiltinTemplates() {
    let list = BUILTIN_TEMPLATES_FALLBACK;
    try {
      const mod = await import('./templates.js');
      if (Array.isArray(mod?.DEFAULT_TEMPLATES) && mod.DEFAULT_TEMPLATES.length) list = mod.DEFAULT_TEMPLATES;
    } catch {
      // fallback list
    }
    const now = nowIso();
    this.db.transaction(() => {
      for (const t of list) {
        const exists = this.db.get('SELECT id FROM templates WHERE name=? AND builtin=1', t.name);
        if (!exists) {
          this.db.run('INSERT INTO templates(id,name,title,body,kind,sync_to_blog,builtin,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
            uuid(), t.name, t.title || '', t.body || '', t.kind || 'note', boolInt(t.syncToBlog), 1, now, now);
        }
      }
    });
  }

  close() {
    if (this.closed) return;
    this.folder?.close();
    this.closed = true;
    if (this.ownsDb) this.db.close();
  }

  emitChange(reason) {
    try { this.onLibraryChange(reason); } catch { /* ignore */ }
  }

  // ---------------- Settings & Lock state ----------------

  getSettings() {
    return { ...DEFAULT_SETTINGS, ...this.db.getSetting('user_settings', {}) };
  }

  updateSettings(patch = {}) {
    const cur = this.getSettings();
    const next = { ...cur };
    for (const [k, v] of Object.entries(patch || {})) {
      if (SETTINGS_KEYS.has(k) && v !== undefined) next[k] = v;
    }
    if (next.historyLimit !== 0) {
      const n = Number(next.historyLimit);
      next.historyLimit = Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 5000) : 50;
    }
    this.db.setSetting('user_settings', next);
    return next;
  }

  getLockConfig() {
    return this.db.getSetting('app_lock', { enabled: false, salt: '', hash: '' });
  }

  setLockConfig(cfg) {
    this.db.setSetting('app_lock', cfg);
  }

  hashPasscode(passcode, saltHex = null) {
    const salt = saltHex || crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(String(passcode), salt, 64).toString('hex');
    return { salt, hash };
  }

  verifyPasscode(passcode, saltHex, hashHex) {
    if (!saltHex || !hashHex || passcode === undefined || passcode === null) return false;
    const hash = crypto.scryptSync(String(passcode), saltHex, 64);
    const expected = Buffer.from(hashHex, 'hex');
    return expected.length === hash.length && crypto.timingSafeEqual(hash, expected);
  }

  hasAppPasscode() {
    return !!this.getLockConfig().hash;
  }

  // ---------------- Spaces ----------------

  listSpaces() {
    return this.db.all('SELECT * FROM spaces ORDER BY sort_order, created_at').map((r) => ({
      id: r.id, name: r.name, icon: r.icon || '', sortOrder: r.sort_order || 0,
      createdAt: r.created_at, updatedAt: r.updated_at,
    }));
  }

  getDefaultSpaceId() {
    const local = this.db.get("SELECT id FROM spaces WHERE name='本地空间' ORDER BY sort_order LIMIT 1")
      || this.db.get('SELECT id FROM spaces ORDER BY sort_order, created_at LIMIT 1');
    return local?.id;
  }

  getBlogSpaceId() {
    let row = this.db.get("SELECT * FROM spaces WHERE name='博客空间' ORDER BY sort_order LIMIT 1");
    if (!row) {
      const id = uuid();
      const now = nowIso();
      this.db.run('INSERT INTO spaces(id,name,icon,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?)',
        id, '博客空间', '🌐', 1, now, now);
      row = { id };
    }
    return row.id;
  }

  createSpace(input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw httpError(400, '空间名称不能为空');
    const id = uuid();
    const now = nowIso();
    const maxOrder = this.db.get('SELECT COALESCE(MAX(sort_order),0) AS m FROM spaces').m;
    this.db.run('INSERT INTO spaces(id,name,icon,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?)',
      id, name, input.icon || '', Number(maxOrder) + 1, now, now);
    return this.listSpaces().find((s) => s.id === id);
  }

  updateSpace(id, patch = {}) {
    const row = this.db.get('SELECT * FROM spaces WHERE id=?', id);
    if (!row) throw httpError(404, '空间不存在');
    const name = patch.name !== undefined ? String(patch.name).trim() : row.name;
    if (!name) throw httpError(400, '空间名称不能为空');
    this.db.run('UPDATE spaces SET name=?, icon=?, sort_order=?, updated_at=? WHERE id=?',
      name, patch.icon !== undefined ? patch.icon : row.icon, patch.sortOrder !== undefined ? Number(patch.sortOrder) : row.sort_order, nowIso(), id);
    return this.listSpaces().find((s) => s.id === id);
  }

  deleteSpace(id) {
    const row = this.db.get('SELECT * FROM spaces WHERE id=?', id);
    if (!row) throw httpError(404, '空间不存在');
    const count = this.db.get('SELECT COUNT(*) AS c FROM spaces').c;
    if (count <= 1) throw httpError(400, '至少需要保留一个空间');
    const fallback = this.db.get('SELECT id FROM spaces WHERE id != ? ORDER BY sort_order, created_at LIMIT 1', id);
    this.db.transaction(() => {
      this.db.run('UPDATE notebooks SET space_id=?, updated_at=? WHERE space_id=?', fallback.id, nowIso(), id);
      this.db.run('DELETE FROM spaces WHERE id=?', id);
    });
    return { ok: true };
  }

  // ---------------- Notebooks ----------------

  serializeNotebook(r) {
    let noteCount = 0;
    if (r.source === 'category' && r.remote_category_id) {
      noteCount = this.db.get(
        "SELECT COUNT(*) AS c FROM notes WHERE (category_id=? OR id IN (SELECT note_id FROM note_notebooks WHERE notebook_id=?)) AND trashed=0 AND status!='trash' AND pending_delete=0",
        r.remote_category_id, r.id,
      ).c;
    } else {
      noteCount = this.db.get(
        "SELECT COUNT(DISTINCT n.id) AS c FROM notes n JOIN note_notebooks nn ON nn.note_id=n.id WHERE nn.notebook_id=? AND n.trashed=0 AND n.status!='trash' AND n.pending_delete=0",
        r.id,
      ).c;
    }
    return {
      id: r.id,
      spaceId: r.space_id,
      parentId: r.parent_id || null,
      name: r.name,
      slug: r.slug || '',
      color: r.color || '',
      icon: r.icon || '',
      sortOrder: r.sort_order || 0,
      collapsed: !!r.collapsed,
      hidden: !!r.hidden,
      source: r.source || 'local',
      remoteCategoryId: r.remote_category_id || null,
      categoryRecordId: r.category_record_id || null,
      noteCount,
    };
  }

  listNotebooks() {
    return this.db.all('SELECT * FROM notebooks ORDER BY sort_order, created_at, name').map((r) => this.serializeNotebook(r));
  }

  _assertNoCycle(notebookId, parentId) {
    if (!parentId) return;
    if (parentId === notebookId) throw httpError(400, '笔记本父级不能是自身');
    let cur = this.db.get('SELECT id, parent_id FROM notebooks WHERE id=?', parentId);
    if (!cur) throw httpError(400, '父笔记本不存在');
    const seen = new Set([notebookId]);
    while (cur) {
      if (seen.has(cur.id)) throw httpError(400, '笔记本层级不能形成循环');
      seen.add(cur.id);
      cur = cur.parent_id ? this.db.get('SELECT id, parent_id FROM notebooks WHERE id=?', cur.parent_id) : null;
    }
  }

  createNotebook(input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw httpError(400, '笔记本名称不能为空');
    const id = uuid();
    const now = nowIso();
    const source = input.blogCategory ? 'category' : (input.source || 'local');
    const spaceId = input.spaceId || (source === 'category' ? this.getBlogSpaceId() : this.getDefaultSpaceId());
    const parentId = input.parentId || null;
    this._assertNoCycle(id, parentId);
    let record = null;
    if (input.blogCategory) {
      record = this._createCategoryRecord({ name, slug: input.slug || '' });
    }
    this.db.run(
      `INSERT INTO notebooks(id,space_id,parent_id,name,slug,color,icon,sort_order,collapsed,hidden,source,remote_category_id,category_record_id,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, spaceId, parentId, name, input.slug || '', input.color || '', input.icon || '', Number(input.sortOrder) || 0,
      boolInt(input.collapsed), boolInt(input.hidden), source, input.remoteCategoryId || null, record ? record.id : (input.categoryRecordId || null), now, now,
    );
    const row = this.db.get('SELECT * FROM notebooks WHERE id=?', id);
    return this.serializeNotebook(row);
  }

  updateNotebook(id, patch = {}, { fromSync = false } = {}) {
    const row = this.db.get('SELECT * FROM notebooks WHERE id=?', id);
    if (!row) throw httpError(404, '笔记本不存在');
    const name = patch.name !== undefined ? String(patch.name).trim() : row.name;
    if (!name) throw httpError(400, '笔记本名称不能为空');
    const parentId = patch.parentId !== undefined ? (patch.parentId || null) : row.parent_id;
    if (parentId) this._assertNoCycle(id, parentId);
    const spaceId = patch.spaceId !== undefined ? patch.spaceId : row.space_id;
    const slug = patch.slug !== undefined ? patch.slug : row.slug;
    this.db.run(
      `UPDATE notebooks SET name=?, space_id=?, parent_id=?, color=?, icon=?, sort_order=?, collapsed=?, hidden=?, slug=?, updated_at=? WHERE id=?`,
      name, spaceId, parentId,
      patch.color !== undefined ? patch.color : row.color,
      patch.icon !== undefined ? patch.icon : row.icon,
      patch.sortOrder !== undefined ? Number(patch.sortOrder) || 0 : row.sort_order,
      patch.collapsed !== undefined ? boolInt(patch.collapsed) : row.collapsed,
      patch.hidden !== undefined ? boolInt(patch.hidden) : row.hidden,
      slug || '', nowIso(), id,
    );
    if (!fromSync && (patch.name !== undefined || patch.slug !== undefined) && row.source === 'category') {
      const rec = this._findCategoryRecord(row);
      if (rec) {
        this.updateRecord(rec.id, { data: { name, slug: slug || '' } }, { internal: true });
      }
    }
    return this.serializeNotebook(this.db.get('SELECT * FROM notebooks WHERE id=?', id));
  }

  _findCategoryRecord(nbRow) {
    if (nbRow.category_record_id) {
      const r = this.db.get("SELECT * FROM remote_records WHERE id=? AND type='category'", nbRow.category_record_id);
      if (r) return r;
    }
    if (nbRow.remote_category_id) {
      return this.db.get("SELECT * FROM remote_records WHERE type='category' AND remote_id=? AND deleted=0", nbRow.remote_category_id);
    }
    return null;
  }

  deleteNotebook(id, { deleteBlogCategory = false } = {}) {
    const row = this.db.get('SELECT * FROM notebooks WHERE id=?', id);
    if (!row) throw httpError(404, '笔记本不存在');
    this.db.transaction(() => {
      if (row.source === 'category') {
        const rec = this._findCategoryRecord(row);
        if (rec) {
          if (deleteBlogCategory && rec.remote_id) {
            this.db.run('UPDATE remote_records SET pending_delete=1, dirty=1, updated_at=? WHERE id=?', nowIso(), rec.id);
            this.upsertOutbox({
              subjectKey: `record:${rec.id}`, subjectKind: 'record', type: 'category', remoteId: rec.remote_id,
              baseVersion: rec.remote_version || 0, op: 'delete', payload: { name: rec.data_json.name }, localRev: rec.local_rev, clientKey: rec.id,
            });
          } else {
            this.db.run('DELETE FROM remote_records WHERE id=?', rec.id);
            this.deleteOutbox(`record:${rec.id}`);
          }
        }
      }
      this.db.run('DELETE FROM note_notebooks WHERE notebook_id=?', id);
      this.db.run('DELETE FROM notebooks WHERE id=?', id);
    });
    return { ok: true };
  }

  ensureCategoryNotebook(categoryId, data = {}, { categoryRecordId = null } = {}) {
    const remoteCatId = categoryId != null && categoryId !== '' ? String(categoryId) : null;
    let row = null;
    if (categoryRecordId) row = this.db.get('SELECT * FROM notebooks WHERE category_record_id=?', categoryRecordId);
    if (!row && remoteCatId) row = this.db.get('SELECT * FROM notebooks WHERE remote_category_id=? AND source=?', remoteCatId, 'category');
    const now = nowIso();
    const name = String(data?.name || row?.name || (remoteCatId ? `分类 ${remoteCatId}` : '分类')).slice(0, 80) || '分类';
    if (!row) {
      const id = uuid();
      this.db.run(
        `INSERT INTO notebooks(id,space_id,parent_id,name,slug,color,icon,sort_order,collapsed,hidden,source,remote_category_id,category_record_id,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, this.getBlogSpaceId(), null, name, data?.slug || '', '', '', 0, 0, 0, 'category', remoteCatId, categoryRecordId, now, now,
      );
      return this.db.get('SELECT * FROM notebooks WHERE id=?', id);
    }
    const nextRemote = remoteCatId || row.remote_category_id;
    const nextRecId = categoryRecordId || row.category_record_id;
    if (row.name !== name || (data?.slug && row.slug !== data.slug) || row.remote_category_id !== nextRemote) {
      this.db.run("UPDATE notebooks SET name=?, slug=?, remote_category_id=?, category_record_id=?, source='category', updated_at=? WHERE id=?",
        name, data?.slug || row.slug || '', nextRemote, nextRecId, now, row.id);
    }
    return this.db.get('SELECT * FROM notebooks WHERE id=?', row.id);
  }

  // ---------------- Tags ----------------

  serializeTag(r) {
    return {
      id: r.id,
      remoteId: r.remote_id || null,
      name: r.name,
      slug: r.slug || '',
      remoteVersion: r.remote_version || 0,
      noteCount: this.db.get('SELECT COUNT(*) AS c FROM note_tags WHERE tag_id=?', r.id).c,
      localOnly: !!r.local_only,
      dirty: !!r.dirty,
      localRev: r.local_rev || 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  listTags() {
    return this.db.all('SELECT * FROM tags WHERE deleted=0 ORDER BY name COLLATE NOCASE, created_at').map((r) => this.serializeTag(r));
  }

  createTag(input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw httpError(400, '标签名称不能为空');
    const existing = this.db.get('SELECT * FROM tags WHERE name=? AND deleted=0', name);
    if (existing && !input.forceNew) {
      if (input.slug && !existing.slug) this.db.run('UPDATE tags SET slug=? WHERE id=?', input.slug, existing.id);
      return this.serializeTag(this.db.get('SELECT * FROM tags WHERE id=?', existing.id));
    }
    const id = uuid();
    const now = nowIso();
    const slug = input.slug || slugify(name);
    this.db.run(
      `INSERT INTO tags(id,remote_id,name,slug,remote_version,data_json,base_json,dirty,deleted,local_rev,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, input.remoteId || null, name, slug, input.remoteVersion || 0, JSON.stringify({ name, slug }), '{}', 0, 0, 1, now, now,
    );
    if (input.syncRemote) {
      const r = this.db.get('SELECT * FROM tags WHERE id=?', id);
      this.db.run('UPDATE tags SET dirty=1 WHERE id=?', id);
      this.upsertOutbox({
        subjectKey: `tag:${id}`, subjectKind: 'tag', type: 'tag', remoteId: r.remote_id,
        baseVersion: 0, op: 'upsert', payload: { name, slug }, localRev: 1, clientKey: id,
      });
    }
    return this.serializeTag(this.db.get('SELECT * FROM tags WHERE id=?', id));
  }

  ensureTagByName(name) {
    const clean = String(name || '').trim().replace(/^#/, '');
    if (!clean) return null;
    const exact = this.db.get('SELECT * FROM tags WHERE name=? AND deleted=0', clean)
      || this.db.get('SELECT * FROM tags WHERE LOWER(name)=LOWER(?) AND deleted=0 LIMIT 1', clean);
    if (exact) return exact;
    this.createTag({ name: clean });
    return this.db.get('SELECT * FROM tags WHERE name=? AND deleted=0', clean);
  }

  updateTag(id, patch = {}) {
    const row = this.db.get('SELECT * FROM tags WHERE id=?', id);
    if (!row) throw httpError(404, '标签不存在');
    const name = patch.name !== undefined ? String(patch.name).trim() : row.name;
    if (!name) throw httpError(400, '标签名称不能为空');
    const slug = patch.slug !== undefined ? patch.slug : row.slug;
    const shouldSync = patch.syncRemote === true || (row.remote_id && patch.syncRemote !== false);
    const now = nowIso();
    this.db.run('UPDATE tags SET name=?, slug=?, data_json=?, local_rev=local_rev+1, updated_at=? WHERE id=?',
      name, slug || '', JSON.stringify({ ...parseJson(row.data_json, {}), name, slug: slug || '' }), now, id);
    if (shouldSync) {
      this.db.run('UPDATE tags SET dirty=1 WHERE id=?', id);
      const cur = this.db.get('SELECT * FROM tags WHERE id=?', id);
      this.upsertOutbox({
        subjectKey: `tag:${id}`, subjectKind: 'tag', type: 'tag', remoteId: cur.remote_id,
        baseVersion: cur.remote_version || 0, op: 'upsert', payload: { name, slug: slug || '' }, localRev: cur.local_rev, clientKey: id,
      });
    }
    return this.serializeTag(this.db.get('SELECT * FROM tags WHERE id=?', id));
  }

  deleteTag(id, { deleteRemote = false } = {}) {
    const row = this.db.get('SELECT * FROM tags WHERE id=?', id);
    if (!row) throw httpError(404, '标签不存在');
    this.db.transaction(() => {
      this.db.run('DELETE FROM note_tags WHERE tag_id=?', id);
      if (deleteRemote && row.remote_id) {
        this.db.run('UPDATE tags SET deleted=1, dirty=1, updated_at=? WHERE id=?', nowIso(), id);
        this.upsertOutbox({
          subjectKey: `tag:${id}`, subjectKind: 'tag', type: 'tag', remoteId: row.remote_id,
          baseVersion: row.remote_version || 0, op: 'delete', payload: { name: row.name, slug: row.slug }, localRev: row.local_rev, clientKey: id,
        });
      } else {
        this.db.run('DELETE FROM tags WHERE id=?', id);
        this.deleteOutbox(`tag:${id}`);
        if (row.remote_id) this._removeRemoteTagIdFromNotes(Number(row.remote_id));
      }
    });
    return { ok: true };
  }

  _removeRemoteTagIdFromNotes(remoteNumId) {
    const rows = this.db.all("SELECT id, data_json FROM notes WHERE json_extract(data_json,'$.tag_ids') IS NOT NULL");
    for (const r of rows) {
      const data = parseJson(r.data_json, {});
      if (Array.isArray(data.tag_ids) && data.tag_ids.map(Number).includes(Number(remoteNumId))) {
        data.tag_ids = data.tag_ids.map(Number).filter((x) => x !== Number(remoteNumId));
        this.db.run('UPDATE notes SET data_json=? WHERE id=?', JSON.stringify(data), r.id);
      }
    }
  }

  // ---------------- Note serialization ----------------

  _tagsMapForNotes(noteIds) {
    const map = new Map();
    const ids = [...new Set(noteIds)];
    for (let i = 0; i < ids.length; i += 400) {
      const chunk = ids.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = this.db.all(
        `SELECT nt.note_id AS nid, t.id, t.name, t.slug FROM note_tags nt JOIN tags t ON t.id=nt.tag_id WHERE t.deleted=0 AND nt.note_id IN (${placeholders})`,
        ...chunk,
      );
      rows.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      for (const r of rows) {
        if (!map.has(r.nid)) map.set(r.nid, []);
        map.get(r.nid).push(r);
      }
    }
    return map;
  }

  _categoryNotebooksMap() {
    const map = new Map();
    for (const r of this.db.all("SELECT id, remote_category_id FROM notebooks WHERE remote_category_id IS NOT NULL AND remote_category_id != ''")) {
      if (!map.has(String(r.remote_category_id))) map.set(String(r.remote_category_id), []);
      map.get(String(r.remote_category_id)).push(r.id);
    }
    return map;
  }

  serializeSummary(r, ctx = null) {
    const tags = ctx?.tagsMap ? (ctx.tagsMap.get(r.id) || []) : this._tagsMapForNotes([r.id]).get(r.id) || [];
    const catMap = ctx?.catMap || this._categoryNotebooksMap();
    const notebookIds = new Set();
    if (r.category_id && catMap.has(String(r.category_id))) {
      for (const id of catMap.get(String(r.category_id))) notebookIds.add(id);
    }
    const manualRows = ctx?.nbMap ? (ctx.nbMap.get(r.id) || []) : this.db.all('SELECT notebook_id FROM note_notebooks WHERE note_id=?', r.id).map((x) => ({ notebook_id: x.notebook_id }));
    for (const nr of manualRows) notebookIds.add(nr.notebook_id);

    const data = parseJson(r.data_json, {});
    let categoryName = null;
    if (r.category_id) {
      const catRec = this.db.get("SELECT data_json FROM remote_records WHERE type='category' AND remote_id=? AND deleted=0", String(r.category_id));
      if (catRec) categoryName = parseJson(catRec.data_json, {}).name || null;
      if (!categoryName) {
        const nb = this.db.get("SELECT name FROM notebooks WHERE remote_category_id=? LIMIT 1", String(r.category_id));
        categoryName = nb?.name || null;
      }
    }
    if (!categoryName && r.category_id && String(data.category?.id) === String(r.category_id)) categoryName = data.category.name;

    let publicUrl = null;
    const baseServer = String(this.getServerUrl() || '').replace(/\/+$/, '');
    if (r.slug && r.remote_type === 'post') publicUrl = `${baseServer}/post/${encodeURIComponent(r.slug)}/`;
    else if (r.slug && r.remote_type === 'page') publicUrl = `${baseServer}/page/${encodeURIComponent(r.slug)}/`;

    const trashed = !!(r.trashed || r.status === 'trash');
    const confirmedStatus = !r.remote_id || r.remote_type !== 'post' ? null :
      (r.dirty ? parseJson(r.base_json, {}).status || r.status : r.status);
    return {
      id: r.id,
      remoteType: r.remote_type || null,
      remoteId: r.remote_id || null,
      syncEnabled: !!r.sync_enabled,
      noteType: r.note_type || 'local',
      kind: r.kind || 'note',
      title: r.title || '',
      excerpt: r.excerpt || '',
      preview: r.locked ? '' : (r.preview || ''),
      thumbnail: r.locked ? null : (r.body?.match(/!\[[^\]]*\]\(attachment:\/\/([0-9a-f-]{36})\)/i)?.[1] || null),
      status: r.status || '',
      confirmedStatus,
      categoryId: r.category_id != null ? String(r.category_id) : null,
      categoryName,
      libraryBookId: r.library_book_id || null,
      pinned: !!r.pinned,
      bookmarked: !!r.bookmarked,
      favorite: !!r.favorite,
      locked: !!r.locked,
      archived: !!r.archived,
      trashed,
      pendingDelete: !!r.pending_delete,
      hasTodo: !!r.has_todo,
      tagIds: tags.map((t) => t.id),
      tagNames: tags.map((t) => t.name),
      notebookIds: [...notebookIds],
      wordCount: r.word_count || 0,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      dirty: !!r.dirty,
      reviewRequired: !!r.dirty && !!this.db.get('SELECT 1 FROM sync_outbox WHERE subject_key=? AND review_required=1', 'note:' + r.id),
      conflict: !!r.conflict,
      publicUrl,
    };
  }

  serializeNote(r, ctx = null) {
    const summary = this.serializeSummary(r, ctx);
    const data = parseJson(r.data_json, {});
    return {
      ...summary,
      body: r.body || '',
      slug: r.slug || '',
      publishAt: r.publish_at || data.publish_at || null,
      allowComments: r.allow_comments !== 0,
      public: r.note_type === 'page' ? data.public !== false : data.public,
      data,
      remoteVersion: r.remote_version || 0,
      localRev: r.local_rev || 1,
      lockHashExists: !!(r.lock_hash || this.hasAppPasscode()),
      series: this._seriesForNote(r),
      trashedAt: r.trashed_at || null,
    };
  }

  _homeToolsSeries() {
    const rec = this.db.get("SELECT data_json FROM remote_records WHERE type='home_tools' AND deleted=0 ORDER BY updated_at DESC LIMIT 1");
    if (!rec) return [];
    const series = parseJson(rec.data_json, {}).series;
    return Array.isArray(series) ? series : [];
  }

  isPublicPost(r) {
    if (!r || r.remote_type !== 'post' || r.trashed) return false;
    if (r.status !== 'published' && r.status !== 'scheduled') return false;
    if (r.publish_at) {
      const t = Date.parse(r.publish_at);
      if (!Number.isNaN(t) && t > Date.now()) return false;
    }
    return true;
  }

  _chapterInfo(pidValue, positionInFull) {
    const rid = String(pidValue);
    const row = this.db.get("SELECT * FROM notes WHERE remote_type='post' AND remote_id=? AND status!='trash' LIMIT 1", rid);
    return {
      remoteId: rid,
      id: row?.id || null,
      title: row?.title || `文章 #${rid}`,
      slug: row?.slug || '',
      url: row?.slug ? `/post/${row.slug}/` : `/post/${rid}/`,
      row: row || null,
      position: positionInFull + 1,
    };
  }

  _seriesForNote(r) {
    if (r.remote_type !== 'post' || !r.remote_id) return [];
    const pid = Number(r.remote_id);
    const out = [];
    for (const s of this._homeToolsSeries()) {
      if (!Array.isArray(s.post_ids)) continue;
      const idx = s.post_ids.map(Number).indexOf(pid);
      if (idx >= 0) out.push({ slug: s.slug, name: s.name, position: idx + 1 });
    }
    return out;
  }

  _columnsForNote(r) {
    if (r.remote_type !== 'post' || !r.remote_id) return { columns: [], publicColumns: [] };
    const pid = Number(r.remote_id);
    const columns = [];
    const publicColumns = [];
    for (const s of this._homeToolsSeries()) {
      if (!Array.isArray(s.post_ids)) continue;
      const ids = s.post_ids.map(String);
      const idx = ids.indexOf(String(pid));
      if (idx < 0) continue;
      const fullChapters = ids.map((id, i) => this._chapterInfo(id, i));
      const publicChapters = fullChapters.filter((c) => c.row && this.isPublicPost(c.row));
      const toNav = (c) => c ? { id: c.id, remoteId: c.remoteId, title: c.title } : null;
      columns.push({
        slug: s.slug, name: s.name, intro: s.intro || '', url: `/series/${s.slug}/`,
        position: idx + 1,
        total: fullChapters.length,
        previous: toNav(fullChapters[idx - 1] || null),
        next: toNav(fullChapters[idx + 1] || null),
        publicPrevious: toNav(publicChapters[publicChapters.findIndex((c) => c.remoteId === String(pid)) - 1] || null),
        publicNext: toNav(publicChapters[publicChapters.findIndex((c) => c.remoteId === String(pid)) + 1] || null),
        publicChapters: publicChapters.map((c) => ({ id: c.id, remoteId: c.remoteId, title: c.title, url: c.url })),
      });
      if (publicChapters.length) {
        publicColumns.push({
          slug: s.slug, name: s.name, intro: s.intro || '', url: `/series/${s.slug}/`,
          chapters: publicChapters.map((c) => ({ id: c.id, remoteId: c.remoteId, title: c.title, url: c.url })),
        });
      }
    }
    return { columns, publicColumns };
  }

  getReadingCategoryId() {
    const site = this.db.get("SELECT data_json FROM notes WHERE remote_type='site' AND remote_id='1' LIMIT 1")
      || this.db.get("SELECT data_json FROM notes WHERE note_type='about' ORDER BY updated_at DESC LIMIT 1");
    if (!site) return null;
    const v = parseJson(site.data_json, {}).reading_category_id;
    return v !== undefined && v !== null && v !== '' ? String(v) : null;
  }

  getBlogMeta(serverUrl) {
    return {
      readingCategoryId: this.getReadingCategoryId(),
      serverUrl: serverUrl || this.getServerUrl(),
      kindLabels: { article: '文章', note: '笔记', library: '馆藏文章' },
      statusLabels: { draft: '草稿', published: '已发布', scheduled: '定时发布', trash: '回收站' },
    };
  }

  getNoteRow(id) {
    return this.db.get('SELECT * FROM notes WHERE id=?', id) || this.db.get('SELECT * FROM notes WHERE remote_id=? AND remote_type IS NOT NULL LIMIT 1', String(id));
  }

  getNoteDetail(id, { sessionUnlocked = false } = {}) {
    const row = this.getNoteRow(id);
    if (!row) throw httpError(404, '笔记不存在');
    if (row.locked && !sessionUnlocked) {
      return { note: { id: row.id, locked: true, title: '已锁定笔记' }, locked: true };
    }
    const note = this.serializeNote(row);
    const backlinks = this.db.all(
      `SELECT DISTINCT n.id, n.title, n.preview FROM note_links l JOIN notes n ON n.id=l.source_note_id
       WHERE l.target_note_id=? AND n.id != ? ORDER BY n.updated_at DESC`,
      row.id, row.id,
    ).map((r) => ({ id: r.id, title: r.title, preview: r.preview || '' }));
    const outgoing = this.db.all(
      `SELECT DISTINCT n.id, n.title, n.slug FROM note_links l JOIN notes n ON n.id=l.target_note_id
       WHERE l.source_note_id=? AND n.id != ? ORDER BY n.title`,
      row.id, row.id,
    ).map((r) => ({ id: r.id, title: r.title, slug: r.slug || '' }));
    let comments = [];
    if (row.remote_type === 'post' && row.remote_id) {
      comments = this.db.all("SELECT * FROM remote_records WHERE type='comment' AND deleted=0 AND CAST(json_extract(data_json,'$.post_id') AS TEXT)=? ORDER BY created_at, updated_at", String(row.remote_id))
        .map((r) => ({ ...parseJson(r.data_json, {}), id: r.id, recordId: r.id, remoteId: r.remote_id, postId: parseJson(r.data_json, {}).post_id }));
    }
    const { columns, publicColumns } = this._columnsForNote(row);
    note.columns = columns;
    note.publicColumns = publicColumns;
    return { note, backlinks, outgoing, comments, columns, publicColumns, series: note.series, locked: false };
  }

  // ---------------- List & Search ----------------

  listNotes(query = {}) {
    const view = query.view || 'all';
    const value = query.value !== undefined && query.value !== '' ? String(query.value) : '';
    const params = [];
    const cond = [];
    const nonTrash = "(n.trashed=0 AND n.status!='trash' AND n.pending_delete=0)";
    const isTrash = "(n.trashed=1 OR n.status='trash' OR n.pending_delete=1)";
    let seriesMeta = null;
    let orderedIds = null; // when set, preserve exact custom ID order

    if (query.blogOnly === '1') cond.push('n.remote_type IS NOT NULL');
    switch (view) {
      case 'trash': cond.push(isTrash); break;
      case 'local': cond.push(nonTrash, 'n.remote_type IS NULL'); break;
      case 'blog': cond.push(nonTrash, 'n.remote_type IS NOT NULL'); break;
      case 'reading': {
        cond.push(nonTrash, "n.kind != 'library'");
        const rc = this.getReadingCategoryId();
        if (rc) { cond.push('n.category_id=?'); params.push(String(rc)); } else { cond.push('1=0'); }
        break;
      }
      case 'library': cond.push(nonTrash, "n.kind='library'"); break;
      case 'uncategorized': cond.push(nonTrash, "n.remote_type='post'", 'n.category_id IS NULL'); break;
      case 'category': {
        cond.push(nonTrash);
        let catId = value;
        const nb = value ? this.db.get('SELECT * FROM notebooks WHERE id=?', value) : null;
        if (nb && nb.remote_category_id) catId = nb.remote_category_id;
        cond.push('n.category_id=?');
        params.push(String(catId));
        break;
      }
      case 'book': {
        cond.push(nonTrash, "n.kind='library'", 'CAST(n.library_book_id AS TEXT)=?');
        params.push(value);
        break;
      }
      case 'series': {
        const s = this._homeToolsSeries().find((item) => String(item.slug) === String(value));
        const postIds = (s?.post_ids || []).map(String);
        const configuredCount = postIds.length;
        let keptIds = postIds;
        if (query.publicOnly === true || query.publicOnly === 1 || query.publicOnly === '1' || query.publicOnly === 'true') {
          const nowMs = Date.now();
          keptIds = postIds.filter((pid) => {
            const r = this.db.get("SELECT status, publish_at FROM notes WHERE remote_type='post' AND remote_id=? LIMIT 1", pid);
            if (!r || (r.status !== 'published' && r.status !== 'scheduled')) return false;
            if (r.publish_at) {
              const t = Date.parse(r.publish_at);
              if (!Number.isNaN(t) && t > nowMs) return false;
            }
            return true;
          });
        }
        cond.push("n.remote_type='post'", nonTrash);
        if (keptIds.length) {
          cond.push(`n.remote_id IN (${keptIds.map(() => '?').join(',')})`);
          params.push(...keptIds);
        } else {
          cond.push('1=0');
        }
        orderedIds = keptIds;
        seriesMeta = {
          slug: s?.slug || value, name: s?.name || value || '', intro: s?.intro || '',
          configuredCount, chapterCount: 0,
        };
        break;
      }
      case 'notebook':
        cond.push(nonTrash);
        cond.push('(n.category_id IN (SELECT remote_category_id FROM notebooks WHERE id=? AND remote_category_id IS NOT NULL) OR n.id IN (SELECT note_id FROM note_notebooks WHERE notebook_id=?))');
        params.push(value, value);
        break;
      case 'tag':
        cond.push(nonTrash);
        cond.push(`n.id IN (SELECT nt.note_id FROM note_tags nt JOIN tags t ON t.id=nt.tag_id WHERE t.deleted=0 AND (t.id=? OR t.remote_id=? OR t.name=?))`);
        params.push(value, value, value);
        break;
      case 'space':
        cond.push(nonTrash, '(n.id IN (SELECT nn.note_id FROM note_notebooks nn JOIN notebooks nb ON nb.id=nn.notebook_id WHERE nb.space_id=?) OR n.category_id IN (SELECT remote_category_id FROM notebooks WHERE space_id=? AND remote_category_id IS NOT NULL))');
        params.push(value, value);
        break;
      case 'kind':
        if (value === 'about') cond.push(nonTrash, "(n.note_type='about' OR n.remote_type='site')");
        else if (value === 'page') cond.push(nonTrash, "n.note_type='page'");
        else { cond.push(nonTrash, 'n.kind=?'); params.push(value); }
        break;
      case 'status':
        if (query.blogOnly === '1') cond.push("n.remote_type='post'", BLOG_STATUS + '=?');
        else cond.push('n.status=?');
        cond.push(nonTrash); params.push(value); break;
      case 'review':
        cond.push(nonTrash, "n.id IN (SELECT substr(subject_key,6) FROM sync_outbox WHERE subject_kind='note' AND review_required=1)");
        break;
      case 'about': cond.push(nonTrash, "(n.note_type='about' OR n.remote_type='site')"); break;
      case 'todo': cond.push(nonTrash, 'n.has_todo=1'); break;
      case 'pinned': cond.push(nonTrash, 'n.pinned=1'); break;
      case 'bookmarked': cond.push(nonTrash, 'n.bookmarked=1'); break;
      case 'favorites': cond.push(nonTrash, 'n.favorite=1'); break;
      case 'archived': cond.push(nonTrash, 'n.archived=1'); break;
      case 'later':
        cond.push(nonTrash);
        cond.push("n.remote_id IN (SELECT substr(json_extract(rr.data_json,'$.item'),7) FROM remote_records rr WHERE rr.type='reader_progress' AND rr.deleted=0 AND json_extract(rr.data_json,'$.item') LIKE 'later:%' AND CAST(json_extract(rr.data_json,'$.payload') AS TEXT) NOT IN ('0','false',''))");
        break;
      case 'syncPending':
        cond.push("(n.conflict=1 OR (n.dirty=1 AND (n.remote_type IS NOT NULL OR n.sync_enabled=1)))");
        if (query.excludeReview === '1') cond.push("n.id NOT IN (SELECT substr(subject_key,6) FROM sync_outbox WHERE subject_kind='note' AND review_required=1)");
        break;
      case 'recent':
        cond.push(nonTrash);
        break;
      default:
        cond.push(nonTrash);
    }

    this._applySearch(cond, params, query.q || '');

    const where = cond.length ? cond.join(' AND ') : '1=1';
    const total = this.db.get(`SELECT COUNT(*) AS c FROM notes n WHERE ${where}`, ...params).c;
    const limit = Math.min(Math.max(Number(query.limit) || 200, 1), 5000);
    const offset = Math.max(Number(query.offset) || 0, 0);

    // Series view: preserve configured post_ids order unless explicit non-default sort given
    if (view === 'series' && orderedIds) {
      const explicitSort = query.sort && query.sort !== 'updated_desc' && query.sort !== 'series';
      if (!explicitSort) {
        const orderMap = new Map(orderedIds.map((id, idx) => [id, idx]));
        const allRows = this.db.all(`SELECT * FROM notes n WHERE ${where}`, ...params);
        allRows.sort((a, b) => (orderMap.get(String(a.remote_id)) ?? 1e9) - (orderMap.get(String(b.remote_id)) ?? 1e9));
        const sliced = allRows.slice(offset, offset + limit);
        if (seriesMeta) seriesMeta.chapterCount = allRows.length;
        return this._wrapNoteList(sliced, allRows.length, seriesMeta);
      }
    }

    let orderBy = 'n.updated_at DESC, n.rowid DESC';
    const sortKey = query.sort || (view === 'book' ? 'book_default' : this.getSettings().sort);
    switch (sortKey) {
      case 'updated_asc': orderBy = 'n.updated_at ASC, n.rowid ASC'; break;
      case 'created_desc': orderBy = 'n.created_at DESC, n.rowid DESC'; break;
      case 'title_asc': orderBy = 'n.title COLLATE NOCASE ASC, n.rowid ASC'; break;
      case 'book_default': orderBy = 'n.publish_at DESC, n.remote_id DESC'; break;
      default: orderBy = 'n.updated_at DESC, n.rowid DESC';
    }
    if (view === 'book' && query.sort === 'updated_desc') orderBy = 'n.publish_at DESC, n.remote_id DESC';
    if (view === 'series' && (!query.sort || query.sort === 'updated_desc' || query.sort === 'series')) {
      // Fallback handled above, only reached if explicit sort
    }
    if (query.localPins === '1') {
      orderBy = "n.id IN (SELECT value FROM json_each(?)) DESC, " + orderBy;
      params.push(JSON.stringify(this.getSettings().localPins || []));
    }
    const rows = this.db.all(`SELECT * FROM notes n WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`, ...params, limit, offset);
    return this._wrapNoteList(rows, total, seriesMeta);
  }

  _wrapNoteList(rows, total, seriesMeta = null) {
    const ids = rows.map((r) => r.id);
    const ctx = { tagsMap: this._tagsMapForNotes(ids), catMap: this._categoryNotebooksMap(), nbMap: new Map() };
    const nbRows = ids.length ? this.db.all(`SELECT note_id, notebook_id FROM note_notebooks WHERE note_id IN (${ids.map(() => '?').join(',')})`, ...ids) : [];
    for (const r of nbRows) {
      if (!ctx.nbMap.has(r.note_id)) ctx.nbMap.set(r.note_id, []);
      ctx.nbMap.get(r.note_id).push({ notebook_id: r.notebook_id });
    }
    const out = { items: rows.map((r) => this.serializeSummary(r, ctx)), total };
    if (seriesMeta) out.seriesMeta = seriesMeta;
    return out;
  }

  _applySearch(cond, params, q) {
    const raw = String(q || '').trim();
    if (!raw) return;
    const tokens = [];
    const re = /(-?)"([^"]+)"|(\S+)/g;
    let m;
    while ((m = re.exec(raw))) {
      if (m[3]) tokens.push({ neg: m[3].startsWith('-') && m[3].length > 1, text: m[3].startsWith('-') ? m[3].slice(1) : m[3] });
      else tokens.push({ neg: m[1] === '-', text: m[2] });
    }
    for (const t of tokens) {
      let clause = '';
      const p = [];
      if (t.text.startsWith('tag:')) {
        const v = t.text.slice(4);
        clause = 'n.id IN (SELECT nt.note_id FROM note_tags nt JOIN tags tg ON tg.id=nt.tag_id WHERE tg.deleted=0 AND (LOWER(tg.name)=LOWER(?) OR LOWER(tg.slug)=LOWER(?)))';
        p.push(v, v);
      } else if (t.text.startsWith('kind:')) {
        clause = 'n.kind=?';
        p.push(t.text.slice(5));
      } else if (t.text.startsWith('is:')) {
        const v = t.text.slice(3);
        const map = {
          pinned: 'n.pinned=1', todo: 'n.has_todo=1', bookmarked: 'n.bookmarked=1', starred: 'n.bookmarked=1',
          favorite: 'n.favorite=1', archived: 'n.archived=1', locked: 'n.locked=1', local: 'n.remote_type IS NULL',
          blog: 'n.remote_type IS NOT NULL',
        };
        clause = map[v] || '1=1';
      } else {
        const like = `%${t.text.replace(/[%_]/g, '')}%`;
        clause = "(n.title LIKE ? OR n.body LIKE ? OR n.excerpt LIKE ? OR n.slug LIKE ?)";
        p.push(like, like, like, like);
      }
      cond.push(t.neg ? `NOT (${clause})` : clause);
      params.push(...p);
    }
  }

  getCounts() {
    const nonTrash = "(trashed=0 AND status!='trash' AND pending_delete=0)";
    const c = (sql) => this.db.get(sql).c;
    const laterRows = this.db.all("SELECT data_json FROM remote_records WHERE type='reader_progress' AND deleted=0 AND json_extract(data_json,'$.item') LIKE 'later:%'");
    let laterCount = 0;
    for (const r of laterRows) {
      const d = parseJson(r.data_json, {});
      if (d.payload && String(d.payload) !== '0' && String(d.payload) !== 'false') laterCount++;
    }
    return {
      all: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash}`),
      local: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash} AND remote_type IS NULL`),
      blog: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash} AND remote_type IS NOT NULL`),
      ...Object.fromEntries(['draft','scheduled','published'].map((status) => [
        status, this.db.get("SELECT COUNT(*) AS c FROM notes WHERE " + nonTrash + " AND remote_type='post' AND " + BLOG_STATUS + "=?", status).c,
      ])),
      articles: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash} AND remote_type='post' AND kind='article'`),
      notes: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash} AND remote_type='post' AND kind='note'`),
      library: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash} AND remote_type='post' AND kind='library'`),
      pages: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash} AND note_type='page'`),
      todo: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash} AND has_todo=1`),
      pinned: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash} AND pinned=1`),
      bookmarked: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash} AND bookmarked=1`),
      favorites: c(`SELECT COUNT(*) AS c FROM notes WHERE ${nonTrash} AND favorite=1`),
      later: laterCount,
      trash: c("SELECT COUNT(*) AS c FROM notes WHERE trashed=1 OR status='trash' OR pending_delete=1"),
      syncPending: c('SELECT COUNT(*) AS c FROM sync_outbox'),
      books: c("SELECT COUNT(*) AS c FROM remote_records WHERE type='library_book' AND deleted=0 AND pending_delete=0"),
      queuedNotes: c("SELECT COUNT(*) AS c FROM sync_outbox WHERE subject_kind='note' AND review_required=0"),
      review: c("SELECT COUNT(*) AS c FROM sync_outbox WHERE subject_kind='note' AND review_required=1"),
      conflicts: c('SELECT COUNT(*) AS c FROM conflicts'),
    };
  }

  bootstrap(extraSyncState) {
    return {
      spaces: this.listSpaces(),
      notebooks: this.listNotebooks(),
      tags: this.listTags(),
      counts: this.getCounts(),
      settings: this.getSettings(),
    };
  }

  getSyncCoverage() {
    const mirroredNotes = this.db.all(`
      SELECT remote_type AS type, kind, COUNT(*) AS count FROM notes
      WHERE remote_id IS NOT NULL AND trashed=0 AND pending_delete=0 AND status!='trash'
      GROUP BY remote_type, kind
    `);
    const mirroredRecords = this.db.all(`
      SELECT type, COUNT(*) AS count FROM remote_records
      WHERE remote_id IS NOT NULL AND deleted=0 AND pending_delete=0 GROUP BY type
    `);
    const tagCount = this.db.get('SELECT COUNT(*) AS count FROM tags WHERE remote_id IS NOT NULL AND deleted=0').count;
    const series = this._homeToolsSeries();
    const linkedPostIds = new Set(this.db.all(`
      SELECT remote_id AS id FROM notes WHERE remote_type='post' AND remote_id IS NOT NULL
      AND trashed=0 AND pending_delete=0 AND status!='trash'
    `).map(row => row.id));
    const missingChapterReferences = series.reduce((total, column) =>
      total + (column.post_ids || []).filter(id => !linkedPostIds.has(String(id))).length, 0);
    return {
      notes: mirroredNotes,
      records: [...mirroredRecords, { type: 'tag', count: tagCount }],
      seriesCount: series.length,
      missingChapterReferences,
    };
  }

  // ---------------- Note write helpers ----------------

  _setNoteTagsInternal(noteId, tagIds, { updateDataTagIds = true } = {}) {
    if (updateDataTagIds) this.db.run('DELETE FROM note_tags WHERE note_id=?', noteId);
    else this.db.run('DELETE FROM note_tags WHERE note_id=? AND tag_id NOT IN (SELECT id FROM tags WHERE local_only=1)', noteId);
    const cleanIds = [...new Set((tagIds || []).filter(Boolean))];
    const remoteIds = [];
    for (const tid of cleanIds) {
      const tag = this.db.get('SELECT * FROM tags WHERE id=? AND deleted=0', tid) || this.db.get('SELECT * FROM tags WHERE remote_id=? AND deleted=0', String(tid));
      if (!tag) continue;
      this.db.run('INSERT OR IGNORE INTO note_tags(note_id,tag_id) VALUES(?,?)', noteId, tag.id);
      if (tag.remote_id) remoteIds.push(Number(tag.remote_id));
    }
    if (updateDataTagIds) {
      const row = this.db.get('SELECT data_json FROM notes WHERE id=?', noteId);
      const data = parseJson(row?.data_json, {});
      data.tag_ids = [...new Set(remoteIds.filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
      this.db.run('UPDATE notes SET data_json=? WHERE id=?', JSON.stringify(data), noteId);
    }
  }

  _setManualNotebooks(noteId, notebookIds) {
    this.db.run('DELETE FROM note_notebooks WHERE note_id=? AND manual=1', noteId);
    const list = [...new Set((notebookIds || []).filter(Boolean))];
    list.forEach((nid, idx) => {
      const nb = this.db.get('SELECT id FROM notebooks WHERE id=?', nid);
      if (!nb) return;
      this.db.run('INSERT OR IGNORE INTO note_notebooks(note_id,notebook_id,is_primary,manual) VALUES(?,?,?,1)', noteId, nid, idx === 0 ? 1 : 0);
    });
  }

  _noteTagNamesAndIds(noteId) {
    const tags = this.db.all('SELECT t.* FROM note_tags nt JOIN tags t ON t.id=nt.tag_id WHERE nt.note_id=? AND t.deleted=0', noteId);
    const tagIds = [];
    const tagNames = [];
    for (const t of tags) {
      if (t.local_only) continue;
      if (t.remote_id !== null && t.remote_id !== '') {
        const n = Number(t.remote_id);
        if (Number.isFinite(n)) tagIds.push(n);
      } else {
        tagNames.push(t.name);
      }
    }
    return { tagIds: [...new Set(tagIds)].sort((a, b) => a - b), tagNames: [...new Set(tagNames)] };
  }

  buildNotePayload(rowOrId) {
    const n = typeof rowOrId === 'string' ? this.db.get('SELECT * FROM notes WHERE id=?', rowOrId) : rowOrId;
    if (!n) return {};
    const data = parseJson(n.data_json, {});
    const { tagIds, tagNames } = this._noteTagNamesAndIds(n.id);
    if (n.remote_type === 'site') {
      const base = parseJson(n.base_json, {});
      return {
        name: data.name || '', author: data.author || '', description: data.description || n.excerpt || '',
        introduction: n.body || '', navigation: Array.isArray(data.navigation) ? data.navigation : [],
        social: Array.isArray(data.social) ? data.social : [], footer: data.footer || '',
        // Omit unchanged bindings on normal About edits.
        ...(data.reading_category_id !== undefined && data.reading_category_id !== base.reading_category_id
          ? { reading_category_id: data.reading_category_id } : {}),
      };
    }
    if (n.remote_type === 'page') {
      return {
        title: n.title || '', slug: n.slug || '', description: n.excerpt || data.description || '',
        body: n.body || '', public: data.public === true,
      };
    }
    const categoryId = n.category_id != null && n.category_id !== '' ? Number(n.category_id) : null;
    const bookId = n.library_book_id != null && n.library_book_id !== '' ? Number(n.library_book_id) : null;
    const kind = postKind(n.kind);
    let status = n.status || 'draft';
    if (!['draft', 'published', 'scheduled', 'trash'].includes(status)) status = 'draft';
    return {
      title: n.title || '',
      slug: n.slug || '',
      excerpt: n.excerpt || '',
      body: n.body || '',
      kind,
      status,
      pinned: !!n.pinned,
      allow_comments: n.allow_comments !== 0,
      category_id: categoryId !== null && Number.isFinite(categoryId) ? categoryId : null,
      library_book_id: kind === 'library' && bookId !== null && Number.isFinite(bookId) ? bookId : null,
      publish_at: n.publish_at || data.publish_at || null,
      tag_ids: tagIds,
      ...(tagNames.length ? { tag_names: tagNames } : {}),
    };
  }

  buildOutboxPayload(row) {
    const localId = row.subject_key.slice(row.subject_key.indexOf(':') + 1);
    if (row.op === 'delete') return {};
    if (row.subject_kind === 'note') {
      return this.buildNotePayload(localId);
    }
    if (row.subject_kind === 'tag') {
      const t = this.db.get('SELECT * FROM tags WHERE id=?', localId);
      return t ? { name: t.name, slug: t.slug || slugify(t.name) } : parseJson(row.payload_json, {});
    }
    const rec = this.db.get('SELECT * FROM remote_records WHERE id=?', localId);
    return rec ? { ...parseJson(rec.data_json, {}) } : parseJson(row.payload_json, {});
  }

  upsertOutbox({ subjectKey, subjectKind, type, remoteId, baseVersion, op = 'upsert', payload = {}, localRev = 1, clientKey, resetBlocked = true, preserveBase = true, schedule = true }) {
    const now = nowIso();
    const existing = this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
    const payloadJson = JSON.stringify(payload ?? {});
    const finalBase = existing && preserveBase ? existing.base_version : (baseVersion ?? 0);
    const finalClientKey = existing?.client_key || clientKey || uuid();
    if (existing) {
      this.db.run(
        `UPDATE sync_outbox SET subject_kind=?, type=?, remote_id=?, base_version=?, op=?, payload_json=?, local_rev=?,
         mutation_id=?, next_retry_at=?, blocked=?, attempts=?, last_error=?, updated_at=? WHERE subject_key=?`,
        subjectKind, type, remoteId ?? null, finalBase, op, payloadJson, localRev,
        uuid(), 0, resetBlocked ? 0 : existing.blocked, resetBlocked ? 0 : existing.attempts, resetBlocked ? '' : existing.last_error, now, subjectKey,
      );
    } else {
      this.db.run(
        `INSERT INTO sync_outbox(subject_key,subject_kind,type,remote_id,base_version,op,payload_json,local_rev,client_key,mutation_id,attempts,next_retry_at,blocked,last_error,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,0,0,0,'',?,?)`,
        subjectKey, subjectKind, type, remoteId ?? null, baseVersion ?? 0, op, payloadJson, localRev, finalClientKey, uuid(), now, now,
      );
    }
    if (schedule && typeof this.onOutboxChange === 'function') {
      try { this.onOutboxChange(subjectKey); } catch { /* ignore */ }
    }
    return this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
  }

  deleteOutbox(subjectKey) {
    this.db.run('DELETE FROM sync_outbox WHERE subject_key=?', subjectKey);
  }

  _queueNoteOutbox(row, { op = 'upsert', schedule = true } = {}) {
    const type = row.remote_type;
    if (!type || !['post', 'page', 'site'].includes(type)) return;
    const subjectKey = `note:${row.id}`;
    if (op === 'delete') {
      this.upsertOutbox({
        subjectKey, subjectKind: 'note', type, remoteId: row.remote_id, baseVersion: row.remote_version || 0,
        op: 'delete', payload: {}, localRev: row.local_rev, clientKey: row.id, preserveBase: false,
      });
      return;
    }
    const payload = this.buildNotePayload(row);
    this.upsertOutbox({
      subjectKey, subjectKind: 'note', type, remoteId: row.remote_id, baseVersion: row.remote_version || 0,
      op: 'upsert', payload, localRev: row.local_rev, clientKey: row.remote_id ? row.id : uuid(), preserveBase: true, schedule,
    });
  }

  // ---------------- Create / Update / Actions ----------------

  createNote(input = {}, { fromSync = false } = {}) {
    return this.db.transaction(() => {
      const id = input.id || uuid();
      const now = nowIso();
      const isPage = input.page === true || input.noteType === 'page' || (input.kind === 'page' && input.remoteType !== undefined);
      const isPageReq = input.page === true || input.noteType === 'page';
      const syncToBlog = input.syncToBlog === true || isPageReq;
      let remoteType = input.remoteType || (isPageReq ? 'page' : (syncToBlog ? 'post' : null));
      let noteType = input.noteType || (remoteType === 'page' ? 'page' : (remoteType === 'post' ? 'post' : (input.kind === 'about' ? 'about' : 'local')));
      let kind = input.kind || (noteType === 'page' ? 'page' : (noteType === 'about' ? 'about' : 'note'));
      if (noteType === 'page') kind = 'page';
      if (noteType === 'about') kind = 'about';
      if (noteType === 'post' || noteType === 'local') kind = postKind(kind);

      let body = String(input.body ?? '');
      let title = input.title !== undefined ? String(input.title) : (isPageReq ? '未命名页面' : '');
      let excerpt = String(input.excerpt ?? input.description ?? '');
      let slug = input.slug !== undefined ? String(input.slug) : '';
      if (isPageReq && !slug.trim()) slug = slugify(title);
      let status = input.status || 'draft';
      let publishAt = input.publishAt || null;
      const publicFlag = isPageReq ? input.public === true : (input.public !== undefined ? !!input.public : dataBoolDefault());
      let categoryId = normCategoryId(input.categoryId !== undefined ? input.categoryId : (input.category_id !== undefined ? input.category_id : null));
      let libraryBookId = input.libraryBookId || null;
      if (kind !== 'library') libraryBookId = null;

      // Notebook assignment & category inference
      const manualNbIds = [];
      if (Array.isArray(input.notebookIds)) manualNbIds.push(...input.notebookIds);
      if (input.notebookId) manualNbIds.push(input.notebookId);
      for (const nbId of manualNbIds) {
        const nb = this.db.get('SELECT * FROM notebooks WHERE id=?', nbId);
        if (nb && nb.remote_category_id && categoryId == null) categoryId = String(nb.remote_category_id);
        if (nb && nb.source === 'category' && nb.remote_category_id && input.syncToBlog === undefined && !isPageReq && remoteType === null) {
          // Note placed in a blog category notebook still stays local unless syncToBlog requested (contract).
        }
      }

      let data;
      if (noteType === 'about') {
        title = '关于我';
        kind = 'about';
        data = { ...(input.data || {}), introduction: body, description: excerpt || input.data?.description || '' };
        if (input.data?.name) data.name = input.data.name;
      } else if (noteType === 'page') {
        excerpt = input.excerpt !== undefined ? String(input.excerpt) : (input.description !== undefined ? String(input.description) : excerpt);
        data = { title: title || '未命名页面', slug, description: excerpt, body, public: input.public === true };
        excerpt = data.description;
        if (!input.title) title = data.title;
      } else {
        const tagIdsNums = Array.isArray(input.data?.tag_ids) ? input.data.tag_ids : (Array.isArray(input.tagIdsNums) ? input.tagIdsNums : []);
        data = {
          title, slug, excerpt, body, kind, status, pinned: input.pinned === true,
          allow_comments: input.allowComments !== false,
          publish_at: publishAt, category_id: categoryId != null ? Number(categoryId) : null,
          library_book_id: libraryBookId != null ? Number(libraryBookId) : null, tag_ids: tagIdsNums,
          ...(input.data && typeof input.data === 'object' ? input.data : {}),
        };
        data.title = title; data.body = body; data.excerpt = excerpt; data.kind = kind;
      }

      const tasks = this.md.extractTasks(body) || [];
      const hasTodo = tasks.some((t) => !t.checked) ? 1 : 0;
      const preview = String(excerpt || this.md.markdownToPlainText(body) || '').replace(/\s+/g, ' ').slice(0, 160);
      const syncEnabled = remoteType ? 1 : 0;
      const dirty = remoteType && !fromSync ? 1 : (input.dirty !== undefined ? boolInt(input.dirty) : 0);

      this.db.run(
        `INSERT INTO notes(id,remote_type,remote_id,remote_version,base_json,data_json,note_type,kind,title,body,excerpt,preview,slug,status,publish_at,category_id,library_book_id,allow_comments,pinned,bookmarked,favorite,archived,trashed,trashed_at,locked,sync_enabled,pending_delete,has_todo,word_count,local_rev,dirty,conflict,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, remoteType, input.remoteId ?? null, input.remoteVersion || 0, JSON.stringify(input.baseData || {}), JSON.stringify(data),
        noteType, kind, title, body, excerpt, preview, slug, status, publishAt, categoryId != null ? String(categoryId) : null,
        libraryBookId != null ? String(libraryBookId) : null, input.allowComments === false ? 0 : 1, boolInt(input.pinned),
        boolInt(input.bookmarked), boolInt(input.favorite), boolInt(input.archived), boolInt(input.trashed), input.trashed ? now : null,
        boolInt(input.locked), syncEnabled, 0, hasTodo, countWords(body), 1, dirty, 0, input.createdAt || now, input.updatedAt || now,
      );
      this._setManualNotebooks(id, manualNbIds);
      if (Array.isArray(input.tagIds)) this._setNoteTagsInternal(id, input.tagIds);
      else if (Array.isArray(input.tags)) {
        const tids = input.tags.map((n) => this.ensureTagByName(n)?.id).filter(Boolean);
        this._setNoteTagsInternal(id, tids);
      }
      if (fromSync) {
        this.db.run('UPDATE notes SET dirty=?, local_rev=? WHERE id=?', input.dirty || 0, input.localRev || 1, id);
      } else if (remoteType) {
        this._queueNoteOutbox(this.db.get('SELECT * FROM notes WHERE id=?', id));
      }
      this._maybeSnapshotBeforeChange(this.db.get('SELECT * FROM notes WHERE id=?', id), 'create', true, { afterCreate: true });
      this.rebuildLinks(id);
      return this.serializeNote(this.db.get('SELECT * FROM notes WHERE id=?', id));
    });
  }

  _maybeSnapshotBeforeChange(row, source = 'local', force = false, { afterCreate = false } = {}) {
    const historyLimitRaw = Number(this.getSettings().historyLimit);
    const limit = historyLimitRaw === 0 ? 5000 : Math.min(Math.max(historyLimitRaw || 50, 1), 5000);
    if (afterCreate) {
      const snap = { title: row.title, body: row.body, excerpt: row.excerpt, slug: row.slug, tags: this._tagIdsForNote(row.id) };
      this.db.run('INSERT INTO note_history(note_id,title,body,snapshot_json,source,created_at) VALUES(?,?,?,?,?,?)',
        row.id, row.title, row.body, JSON.stringify(snap), source, nowIso());
      return;
    }
    const last = this.db.get('SELECT id, created_at FROM note_history WHERE note_id=? ORDER BY id DESC LIMIT 1', row.id);
    const elapsed = last?.created_at ? (Date.now() - Date.parse(last.created_at)) : Infinity;
    if (!force && last && elapsed < 60_000) return;
    const snap = { title: row.title, body: row.body, excerpt: row.excerpt, slug: row.slug, tags: this._tagIdsForNote(row.id) };
    this.db.run('INSERT INTO note_history(note_id,title,body,snapshot_json,source,created_at) VALUES(?,?,?,?,?,?)',
      row.id, row.title, row.body, JSON.stringify(snap), source, nowIso());
    this.db.run('DELETE FROM note_history WHERE note_id=? AND id NOT IN (SELECT id FROM note_history WHERE note_id=? ORDER BY id DESC LIMIT ?)',
      row.id, row.id, limit);
  }

  _tagIdsForNote(noteId) {
    return this.db.all('SELECT tag_id FROM note_tags WHERE note_id=?', noteId).map((r) => r.tag_id);
  }

  recordSnapshot(row, source = 'remote') {
    this._maybeSnapshotBeforeChange(row, source, true);
  }

  updateNote(id, patch = {}, { fromSync = false, publication = false } = {}) {
    return this.db.transaction(() => {
      const row = this.getNoteRow(id);
      if (!row) throw httpError(404, '笔记不存在');
      if (patch.expectedLocalRev !== undefined && patch.expectedLocalRev !== null && Number(patch.expectedLocalRev) !== row.local_rev) {
        throw httpError(409, '笔记已被其它窗口修改，请刷新后重试', { note: this.serializeNote(row) });
      }
      if (fromSync) return this._applySyncedNotePatch(row, patch);

      const isAbout = row.note_type === 'about' || row.remote_type === 'site';
      const isPage = row.note_type === 'page' || row.remote_type === 'page' || patch.page === true || patch.noteType === 'page';
      let title = row.title;
      let body = row.body;
      let excerpt = row.excerpt;
      let slug = row.slug;
      let kind = row.kind;
      let status = row.status;
      let publishAt = row.publish_at;
      let categoryId = row.category_id;
      let libraryBookId = row.library_book_id;
      let allowComments = row.allow_comments;
      let pinned = row.pinned;
      const data = { ...parseJson(row.data_json, {}) };
      let syncRelevant = false;

      if (patch.page === true || patch.noteType === 'page') {
        if (row.remote_type === null) {
          // Pure local converted to page -> blog page outbox
        }
      }
      let forcePage = patch.page === true || patch.noteType === 'page';

      if (patch.title !== undefined && !isAbout) { title = String(patch.title ?? ''); data.title = title; syncRelevant = true; }
      if (patch.body !== undefined) { body = String(patch.body ?? ''); data[isAbout ? 'introduction' : 'body'] = body; syncRelevant = true; }
      if (isAbout) { body = data.introduction !== undefined ? String(data.introduction) : body; title = '关于我'; }
      if (patch.excerpt !== undefined || patch.description !== undefined) {
        excerpt = String(patch.excerpt !== undefined ? patch.excerpt : patch.description ?? '');
        data[isPage ? 'description' : 'excerpt'] = excerpt;
        syncRelevant = true;
      }
      if (patch.slug !== undefined) { slug = String(patch.slug || ''); data.slug = slug; syncRelevant = true; }
      if (patch.kind !== undefined && !isAbout && !isPage) {
        if (patch.kind === 'reference') patch = { ...patch, kind:'article' };
        if (POST_KINDS.has(patch.kind)) { kind = patch.kind; data.kind = kind; syncRelevant = true; }
      }
      if (patch.status !== undefined && !isPage && !isAbout) {
        status = String(patch.status || 'draft'); data.status = status; syncRelevant = true;
      }
      if (patch.publishAt !== undefined || patch.publish_at !== undefined) {
        publishAt = patch.publishAt !== undefined ? patch.publishAt : patch.publish_at;
        publishAt = publishAt || null;
        data.publish_at = publishAt;
        syncRelevant = true;
      }
      const rawCat = patch.categoryId !== undefined ? patch.categoryId : (patch.category_id !== undefined ? patch.category_id : undefined);
      if (rawCat !== undefined && !isPage && !isAbout) {
        categoryId = normCategoryId(rawCat);
        data.category_id = categoryId != null ? Number(categoryId) : null;
        syncRelevant = true;
      }
      if (patch.libraryBookId !== undefined || patch.library_book_id !== undefined) {
        const v = patch.libraryBookId !== undefined ? patch.libraryBookId : patch.library_book_id;
        libraryBookId = v != null && v !== '' ? String(v) : null;
        data.library_book_id = libraryBookId != null ? Number(libraryBookId) : null;
        if (libraryBookId !== null && patch.kind === undefined && kind !== 'library') {
          kind = 'library';
          data.kind = kind;
        }
        syncRelevant = true;
      } else if (patch.kind !== undefined && kind !== 'library') {
        libraryBookId = null;
        data.library_book_id = null;
        syncRelevant = true;
      }
      if (kind !== 'library' && !isPage && !isAbout && (patch.libraryBookId === undefined && patch.library_book_id === undefined)) {
        libraryBookId = null;
        data.library_book_id = null;
      }
      if (patch.pinned !== undefined && !isPage && !isAbout) { pinned = boolInt(patch.pinned); data.pinned = patch.pinned ? true : false; syncRelevant = true; }
      if (patch.allowComments !== undefined && !isPage && !isAbout) { allowComments = boolInt(patch.allowComments); data.allow_comments = patch.allowComments ? true : false; syncRelevant = true; }
      if (patch.public !== undefined) { data.public = !!patch.public; syncRelevant = true; }
      if (patch.siteFields && typeof patch.siteFields === 'object') {
        if (!isAbout) throw httpError(400, '请在站点介绍中修改站点信息。');
        if (patch.expectedRemoteVersion !== undefined && Number(patch.expectedRemoteVersion) !== row.remote_version) {
          throw httpError(409, '博客站点设置已更新，请重新打开笔记信息后核对。');
        }
        for (const [k, v] of Object.entries(patch.siteFields)) {
          if (k === 'id' || k === 'introduction') continue;
          if (k === 'reading_category_id') {
            const key = v === null || v === '' ? null : String(v);
            if (key !== null && (!/^[1-9]\d*$/.test(key) || !Number.isSafeInteger(Number(key)) ||
              !this.db.get("SELECT 1 FROM remote_records WHERE type='category' AND remote_id=? AND deleted=0 AND pending_delete=0", key))) {
              throw httpError(422, '请选择已同步的阅读分类。');
            }
            data[k] = key === null ? null : Number(key);
            continue;
          }
          if (['navigation','social'].includes(k) && (!Array.isArray(v) || v.length > 15)) {
            throw httpError(422, '导航和社交链接需要使用 JSON 数组，每组最多 15 项。');
          }
          data[k] = deepClone(v);
        }
        if (patch.siteFields.description !== undefined && patch.excerpt === undefined) excerpt = String(patch.siteFields.description || '');
        syncRelevant = true;
      }

      // Local-only flags
      const bookmarked = patch.bookmarked !== undefined ? boolInt(patch.bookmarked) : row.bookmarked;
      const favorite = patch.favorite !== undefined ? boolInt(patch.favorite) : row.favorite;
      const archived = patch.archived !== undefined ? boolInt(patch.archived) : row.archived;
      const locked = patch.locked !== undefined ? boolInt(patch.locked) : row.locked;
      let lockHash = row.lock_hash;
      if (patch.lockPasscode) lockHash = this.hashPasscode(patch.lockPasscode).hash;
      let trashed = row.trashed;
      let trashedAt = row.trashed_at;
      if (patch.trashed === true) { trashed = 1; trashedAt = nowIso(); }
      else if (patch.trashed === false) { trashed = 0; trashedAt = null; }

      let remoteType = row.remote_type;
      let noteType = row.note_type;
      let syncEnabled = row.sync_enabled;
      let remoteId = row.remote_id;
      let dirty = row.dirty;
      let outboxAction = null;

      if (isAbout) {
        title = '关于我';
        kind = 'about';
        noteType = 'about';
        data.introduction = body;
        data.description = data.description !== undefined && patch.excerpt === undefined && !patch.siteFields?.description ? data.description : excerpt;
        if (patch.excerpt !== undefined) { excerpt = String(patch.excerpt); data.description = excerpt; }
      }
      if (forcePage && row.remote_type === null) {
        remoteType = 'page';
        noteType = 'page';
        kind = 'page';
        syncEnabled = 1;
        data.title = title || '未命名页面';
        if (!title) title = data.title;
        data.description = excerpt;
        data.body = body;
        data.public = patch.public === true ? true : (data.public === true);
        syncRelevant = true;
        outboxAction = 'upsert';
      } else if (patch.syncToBlog === true && remoteType === null) {
        remoteType = 'post';
        noteType = 'post';
        syncEnabled = 1;
        if (!POST_KINDS.has(kind)) kind = 'note';
        data.kind = kind;
        if (!['draft', 'published', 'scheduled'].includes(status)) { status = 'draft'; data.status = status; }
        syncRelevant = true;
        outboxAction = 'upsert';
      } else if (patch.syncToBlog === false) {
        if (remoteId === null || remoteId === undefined || remoteId === '') {
          outboxAction = 'cancel-create';
          remoteType = null;
          syncEnabled = 0;
          noteType = 'local';
          if (kind === 'page') kind = 'note';
          dirty = 0;
        }
      }

      if (syncRelevant && remoteType && outboxAction !== 'cancel-create') outboxAction = outboxAction || 'upsert';

      // History snapshot of pre-change state
      if (body !== row.body || title !== row.title) {
        this._maybeSnapshotBeforeChange(row, 'local', false);
      }

      const tasks = this.md.extractTasks(body) || [];
      const hasTodo = tasks.some((t) => !t.checked) ? 1 : 0;
      const preview = String(excerpt || this.md.markdownToPlainText(body) || '').replace(/\s+/g, ' ').slice(0, 160);
      const nextLocalRev = (row.local_rev || 1) + 1;
      const now = nowIso();

      this.db.run(
        `UPDATE notes SET remote_type=?, remote_id=?, note_type=?, kind=?, title=?, body=?, excerpt=?, preview=?, slug=?, status=?, publish_at=?, category_id=?, library_book_id=?, allow_comments=?, pinned=?, bookmarked=?, favorite=?, archived=?, trashed=?, trashed_at=?, locked=?, lock_hash=?, sync_enabled=?, pending_delete=0, has_todo=?, word_count=?, local_rev=?, data_json=?, updated_at=?, dirty=? WHERE id=?`,
        remoteType, remoteId, noteType, kind, title, body, excerpt, preview, slug, status, publishAt,
        categoryId != null ? String(categoryId) : null, libraryBookId, allowComments, pinned, bookmarked, favorite, archived,
        trashed, trashedAt, locked, lockHash, syncEnabled, hasTodo, countWords(body), nextLocalRev, JSON.stringify(data), now,
        outboxAction === 'upsert' || (remoteType && dirty) ? 1 : (outboxAction === 'cancel-create' ? 0 : dirty), row.id,
      );

      if (Array.isArray(patch.tagIds)) {
        this._setNoteTagsInternal(row.id, patch.tagIds);
        syncRelevant = true;
        if (remoteType) outboxAction = 'upsert';
      } else if (Array.isArray(patch.tags)) {
        const tids = patch.tags.map((n) => this.ensureTagByName(n)?.id).filter(Boolean);
        this._setNoteTagsInternal(row.id, tids);
        if (remoteType) { syncRelevant = true; outboxAction = 'upsert'; }
      }
      if (Array.isArray(patch.notebookIds)) this._setManualNotebooks(row.id, patch.notebookIds);
      else if (patch.notebookId !== undefined) this._setManualNotebooks(row.id, patch.notebookId ? [patch.notebookId] : []);

      if (outboxAction === 'cancel-create') {
        this.deleteOutbox(`note:${row.id}`);
      } else if (outboxAction === 'upsert' && remoteType && ['post', 'page', 'site'].includes(remoteType)) {
        this._queueNoteOutbox(this.db.get('SELECT * FROM notes WHERE id=?', row.id), {
          schedule: !publication && !(remoteType === 'post' && patch.holdForReview && ['published','scheduled'].includes(status)),
        });
        // Working revisions of public posts stay private, even through restart,
        // a background push or a manual full sync. Only the reviewed mutation can be sent.
        if (remoteType === 'post' && (publication || patch.holdForReview === true || status === 'trash')) {
          this.db.run('UPDATE sync_outbox SET review_required=? WHERE subject_key=?',
            boolInt(status === 'published' || status === 'scheduled'), 'note:' + row.id);
        }
      }

      const subjectKey = `note:${row.id}`;
      const existingConflict = this.db.get('SELECT * FROM conflicts WHERE subject_key=?', subjectKey);
      if (existingConflict) {
        if (existingConflict.code === 'VALIDATION_ERROR') {
          // User edited the note (likely fixing invalid field): clear validation error and allow push again
          this.db.run('DELETE FROM conflicts WHERE subject_key=?', subjectKey);
          const remain = this.db.get('SELECT COUNT(*) AS c FROM conflicts WHERE subject_key=?', subjectKey).c;
          this.db.run('UPDATE notes SET conflict=? WHERE id=?', remain > 0 ? 1 : 0, row.id);
          this.db.run('UPDATE sync_outbox SET blocked=0, next_retry_at=0, last_error=\'\' WHERE subject_key=?', subjectKey);
        } else {
          const freshNote = this.db.get('SELECT * FROM notes WHERE id=?', row.id);
          const localSnapshot = { ...parseJson(freshNote.data_json, {}), ...this.buildNotePayload(freshNote) };
          this.db.run('UPDATE conflicts SET local_json=? WHERE subject_key=?', JSON.stringify(localSnapshot), subjectKey);
          this.db.run('UPDATE notes SET conflict=1 WHERE id=?', row.id);
        }
      }

      if (patch.body !== undefined || patch.title !== undefined || patch.slug !== undefined) this.rebuildLinks(row.id);
      this.emitChange('note-updated');
      return this.serializeNote(this.db.get('SELECT * FROM notes WHERE id=?', row.id));
    });
  }

  _applySyncedNotePatch(row, patch) {
    // Used by sync engine to write remote metadata/fields without creating an upload.
    const fields = [];
    // Invalidate stale open editors when a pull replaces their text.
    if ((patch.body !== undefined && patch.body !== row.body) ||
        (patch.title !== undefined && patch.title !== row.title)) fields.push('local_rev=local_rev+1');
    const params = [];
    if (patch.kind === 'reference') patch = { ...patch, kind:'article' };
    const mapCols = {
      remoteType: 'remote_type', remoteId: 'remote_id', remoteVersion: 'remote_version', baseJson: 'base_json',
      dataJson: 'data_json', noteType: 'note_type', kind: 'kind', title: 'title', body: 'body', excerpt: 'excerpt',
      preview: 'preview', slug: 'slug', status: 'status', publishAt: 'publish_at', categoryId: 'category_id',
      libraryBookId: 'library_book_id', syncEnabled: 'sync_enabled', dirty: 'dirty', conflict: 'conflict',
      trashed: 'trashed', trashedAt: 'trashed_at', pendingDelete: 'pending_delete', wordCount: 'word_count', hasTodo: 'has_todo',
    };
    for (const [k, col] of Object.entries(mapCols)) {
      if (patch[k] !== undefined) { fields.push(`${col}=?`); params.push(patch[k]); }
    }
    fields.push('updated_at=?');
    params.push(patch.updatedAt || nowIso());
    params.push(row.id);
    this.db.run(`UPDATE notes SET ${fields.join(', ')} WHERE id=?`, ...params);
    if (patch.tagIds) this._setNoteTagsInternal(row.id, patch.tagIds, { updateDataTagIds: false });
    return this.db.get('SELECT * FROM notes WHERE id=?', row.id);
  }

  // Public sync-engine helper: clean overwrite preserving local-only columns
  writeCleanNote(rowOrId, patch, { tagIds, historySource = 'sync-overwrite', rebuildLinkIndex = true } = {}) {
    return this.db.transaction(() => {
      const row = typeof rowOrId === 'string' ? this.db.get('SELECT * FROM notes WHERE id=?', rowOrId) : rowOrId;
      if (!row) return null;
      const nextBody = patch.body !== undefined ? patch.body : row.body;
      const nextTitle = patch.title !== undefined ? patch.title : row.title;
      if ((nextBody !== row.body || nextTitle !== row.title) && historySource) {
        this._maybeSnapshotBeforeChange(row, historySource, true);
      }
      this._applySyncedNotePatch(row, { ...patch, updatedAt: patch.updatedAt || nowIso() });
      if (tagIds) this._setNoteTagsInternal(row.id, tagIds, { updateDataTagIds: false });
      if (rebuildLinkIndex) this.rebuildLinks(row.id);
      return this.db.get('SELECT * FROM notes WHERE id=?', row.id);
    });
  }

  touchNoteDataJsonFromSync(noteId, data) {
    const row = this.db.get('SELECT * FROM notes WHERE id=?', noteId);
    if (!row) return;
    const body = row.note_type === 'about' ? (data.introduction || '') : (row.note_type === 'page' ? (data.body || '') : (data.body || row.body));
    const excerpt = row.note_type === 'page' ? (data.description || '') : (row.note_type === 'about' ? (data.description || '') : (data.excerpt || row.excerpt));
    const title = row.note_type === 'about' ? '关于我' : (data.title !== undefined ? data.title : row.title);
    const categoryId = row.note_type !== 'page' && row.note_type !== 'about' && data.category_id != null ? String(data.category_id) : (row.note_type === 'post' ? null : row.category_id);
    const libraryBookId = row.note_type === 'post' ? (data.library_book_id != null ? String(data.library_book_id) : null) : null;
    this._applySyncedNotePatch(row, {
      dataJson: JSON.stringify(data),
      title, body, excerpt,
      slug: data.slug !== undefined ? String(data.slug || '') : row.slug,
      kind: row.note_type === 'page' ? 'page' : (row.note_type === 'about' ? 'about' : (data.kind || row.kind)),
      status: data.status || row.status,
      publishAt: data.publish_at || null,
      categoryId, libraryBookId,
      pinned: data.pinned !== undefined ? boolInt(data.pinned) : row.pinned,
      preview: String(excerpt || this.md.markdownToPlainText(body) || '').replace(/\s+/g, ' ').slice(0, 160),
      wordCount: countWords(body),
      hasTodo: (this.md.extractTasks(body) || []).some((t) => !t.checked) ? 1 : 0,
    });
    this.rebuildLinks(noteId);
  }

  deleteNoteLocal(id) {
    this.db.transaction(() => {
      this.db.run('DELETE FROM note_tags WHERE note_id=?', id);
      this.db.run('DELETE FROM note_notebooks WHERE note_id=?', id);
      this.db.run('DELETE FROM note_links WHERE source_note_id=?', id);
      this.db.run('DELETE FROM sync_outbox WHERE subject_key=?', `note:${id}`);
      this.db.run('DELETE FROM conflicts WHERE subject_key=?', `note:${id}`);
      this.db.run('DELETE FROM notes WHERE id=?', id);
    });
  }

  trashNote(id) {
    const row = this.getNoteRow(id);
    if (!row) throw httpError(404, '笔记不存在');
    if (row.remote_type === 'post' && row.remote_id) {
      return this.updateNote(row.id, { status: 'trash' });
    }
    this.db.run('UPDATE notes SET trashed=1, trashed_at=?, updated_at=? WHERE id=?', nowIso(), nowIso(), row.id);
    this.emitChange('note-trashed');
    return this.serializeNote(this.db.get('SELECT * FROM notes WHERE id=?', row.id));
  }

  restoreNote(id) {
    const row = this.getNoteRow(id);
    if (!row) throw httpError(404, '笔记不存在');
    if (row.status === 'trash' && row.remote_type === 'post') {
      return this.updateNote(row.id, { status: 'draft' });
    }
    this.db.run("UPDATE notes SET trashed=0, trashed_at=NULL, status=CASE WHEN status='trash' THEN 'draft' ELSE status END, pending_delete=0, updated_at=? WHERE id=?", nowIso(), row.id);
    this.emitChange('note-restored');
    return this.serializeNote(this.db.get('SELECT * FROM notes WHERE id=?', row.id));
  }

  deleteForever(id, confirm = false) {
    if (confirm !== true) throw httpError(400, '永久删除需要 confirm:true 确认');
    const row = this.getNoteRow(id);
    if (!row) throw httpError(404, '笔记不存在');
    if (row.remote_type && row.remote_id) {
      this.db.transaction(() => {
        const data = parseJson(row.data_json, {});
        this.db.run('INSERT INTO deleted_backups(id,origin_type,origin_remote_id,title,snapshot_json,created_at) VALUES(?,?,?,?,?,?)',
          uuid(), row.remote_type, row.remote_id, row.title, JSON.stringify({ data, body: row.body, title: row.title }), nowIso());
        this.db.run('UPDATE notes SET pending_delete=1, dirty=1, updated_at=? WHERE id=?', nowIso(), row.id);
        const cur = this.db.get('SELECT * FROM notes WHERE id=?', row.id);
        this._queueNoteOutbox(cur, { op: 'delete' });
        this.db.run('UPDATE sync_outbox SET review_required=0 WHERE subject_key=?', 'note:' + row.id);
      });
      this.emitChange('note-delete-queued');
      return { queued: true, note: this.serializeNote(this.db.get('SELECT * FROM notes WHERE id=?', row.id)) };
    }
    this.db.transaction(() => {
      this.db.run('INSERT INTO deleted_backups(id,origin_type,origin_remote_id,title,snapshot_json,created_at) VALUES(?,?,?,?,?,?)',
        uuid(), row.remote_type, row.remote_id, row.title, JSON.stringify({ data: parseJson(row.data_json, {}), body: row.body, title: row.title }), nowIso());
      this.deleteNoteLocal(row.id);
    });
    this.emitChange('note-deleted');
    return { deleted: true };
  }

  convertLocalToSync(id, { status, kind } = {}) {
    const row = this.getNoteRow(id);
    if (!row) throw httpError(404, '笔记不存在');
    const isPage = row.note_type === 'page';
    const nextStatus = status || 'draft';
    if (row.remote_type) {
      const queued = this.db.get('SELECT 1 FROM sync_outbox WHERE subject_key=?', `note:${row.id}`);
      if (!queued && (!row.remote_id || row.dirty)) this._queueNoteOutbox(row);
      return this.serializeNote(this.db.get('SELECT * FROM notes WHERE id=?', row.id));
    }
    const nextKind = isPage ? 'page' : (POST_KINDS.has(kind) ? kind : (POST_KINDS.has(row.kind) ? row.kind : 'note'));
    const data = parseJson(row.data_json, {});
    data.kind = nextKind;
    data.status = nextStatus;
    const cur = this.db.transaction(() => {
      this.db.run(
        "UPDATE notes SET remote_type=?, note_type=?, kind=?, sync_enabled=1, status=?, data_json=?, dirty=1, updated_at=? WHERE id=?",
        isPage ? 'page' : 'post', isPage ? 'page' : 'post', nextKind, nextStatus, JSON.stringify(data), nowIso(), row.id,
      );
      const fresh = this.db.get('SELECT * FROM notes WHERE id=?', row.id);
      this._queueNoteOutbox(fresh);
      return fresh;
    });
    this.emitChange('note-sync-enabled');
    return this.serializeNote(this.db.get('SELECT * FROM notes WHERE id=?', row.id));
  }

  detachNote(id) {
    const row = this.getNoteRow(id);
    if (!row) throw httpError(404, '笔记不存在');
    this.db.transaction(() => {
      this.deleteOutbox(`note:${row.id}`);
      this.db.run('DELETE FROM conflicts WHERE subject_key=?', `note:${row.id}`);
      const nextKind = postKind(row.kind);
      this.db.run(
        "UPDATE notes SET remote_type=NULL, remote_id=NULL, remote_version=0, sync_enabled=0, note_type='local', kind=?, base_json='{}', dirty=0, conflict=0, status=CASE WHEN status='trash' THEN 'draft' ELSE status END, updated_at=? WHERE id=?",
        nextKind, nowIso(), row.id,
      );
    });
    this.emitChange('note-detached');
    return this.serializeNote(this.db.get('SELECT * FROM notes WHERE id=?', row.id));
  }

  duplicateNote(id) {
    const row = this.getNoteRow(id);
    if (!row) throw httpError(404, '笔记不存在');
    return this.createNote({
      title: row.title,
      body: row.body,
      excerpt: row.excerpt,
      kind: POST_KINDS.has(row.kind) ? row.kind : 'note',
      notebookIds: this.db.all('SELECT notebook_id FROM note_notebooks WHERE note_id=?', row.id).map((r) => r.notebook_id),
      tagIds: this._tagIdsForNote(row.id),
      syncToBlog: false,
    });
  }

  batchNotes({ ids = [], action, value, confirm } = {}) {
    const failed = [];
    let okCount = 0;
    for (const id of Array.isArray(ids) ? ids : []) {
      try {
        const row = this.getNoteRow(id);
        if (!row) throw httpError(404, '笔记不存在');
        switch (action) {
          case 'pin': this.updateNote(row.id, { pinned: true }); break;
          case 'unpin': this.updateNote(row.id, { pinned: false }); break;
          case 'bookmark': this.updateNote(row.id, { bookmarked: true }); break;
          case 'unbookmark': this.updateNote(row.id, { bookmarked: false }); break;
          case 'favorite': this.updateNote(row.id, { favorite: true }); break;
          case 'unfavorite': this.updateNote(row.id, { favorite: false }); break;
          case 'archive': this.updateNote(row.id, { archived: true }); break;
          case 'unarchive': this.updateNote(row.id, { archived: false }); break;
          case 'trash': this.trashNote(row.id); break;
          case 'restore': this.restoreNote(row.id); break;
          case 'publish':
            if (row.status === 'trash' || row.trashed) throw new Error('回收站中的笔记请先恢复再发布');
            this.updateNote(row.id, { status: 'published' });
            break;
          case 'withdrawToDraft':
            if (row.status === 'trash') throw new Error('回收站中的笔记请先恢复');
            this.updateNote(row.id, { status: 'draft' });
            break;
          case 'schedule':
            if (!value || Number.isNaN(Date.parse(String(value)))) throw new Error('定时发布需要提供有效的 ISO 时间');
            this.updateNote(row.id, { publishAt: new Date(value).toISOString(), status: 'scheduled' });
            break;
          case 'addTag': {
            let tag = value ? this.db.get('SELECT * FROM tags WHERE id=? AND deleted=0', String(value)) : null;
            if (!tag && value) tag = this.ensureTagByName(String(value));
            if (!tag) throw new Error('标签不存在');
            const cur = this._tagIdsForNote(row.id);
            if (!cur.includes(tag.id)) this._setNoteTagsInternal(row.id, [...cur, tag.id]);
            this._afterTagMembershipChange(row);
            break;
          }
          case 'removeTag': {
            const cur = this._tagIdsForNote(row.id).filter((tid) => {
              if (String(tid) === String(value)) return false;
              const t = this.db.get('SELECT remote_id, name FROM tags WHERE id=?', tid);
              return !(t && (t.remote_id === String(value) || t.name === String(value)));
            });
            this._setNoteTagsInternal(row.id, cur);
            this._afterTagMembershipChange(row);
            break;
          }
          case 'setNotebook':
            if (value && !this.db.get('SELECT id FROM notebooks WHERE id=?', String(value))) {
              throw new Error('目标笔记本已移除，请重新选择');
            }
            this.db.transaction(() => this._setManualNotebooks(row.id, value ? [value] : []));
            break;
          case 'setCategory':
            this.updateNote(row.id, { categoryId: value || null });
            break;
          case 'enableSync':
            this.convertLocalToSync(row.id, { status: value });
            break;
          case 'deleteForever': {
            const r = this.deleteForever(row.id, confirm);
            okCount++;
            void r;
            continue;
          }
          default:
            throw new Error(`不支持的批量操作：${action}`);
        }
        okCount++;
      } catch (e) {
        failed.push({ id, message: e.message || '操作失败' });
      }
    }
    this.emitChange('batch');
    return { okCount, failed };
  }

  _afterTagMembershipChange(row) {
    if (row.remote_type) {
      this.db.run('UPDATE notes SET dirty=1, local_rev=local_rev+1, updated_at=? WHERE id=?', nowIso(), row.id);
      this._queueNoteOutbox(this.db.get('SELECT * FROM notes WHERE id=?', row.id));
    }
  }

  // ---------------- Todos & Links ----------------

  listTodos({ includeLocked = false } = {}) {
    const rows = this.db.all("SELECT * FROM notes WHERE trashed=0 AND status!='trash' AND pending_delete=0 AND (locked=0 OR ?=1) ORDER BY pinned DESC, updated_at DESC", includeLocked ? 1 : 0);
    const items = [];
    for (const r of rows) {
      const tasks = this.md.extractTasks(r.body || '') || [];
      for (const t of tasks) items.push({ noteId: r.id, noteTitle: r.title || '', localRev:r.local_rev, line: t.line, text: t.text, checked: !!t.checked });
    }
    return { items };
  }

  toggleTodo(noteId, line, checked, expectedRev) {
    const row = this.getNoteRow(noteId);
    if (!row) throw httpError(404, '笔记不存在');
    if (expectedRev!==undefined && row.local_rev!==Number(expectedRev)) throw httpError(409,'原笔记已变化，请刷新待办清单。');
    const lines = String(row.body || '').split('\n');
    const idx = Number(line);
    let target = Number.isInteger(idx) && idx >= 0 && idx < lines.length && /^\s*(?:[-*+]|\d+\.)\s+\[[ xX]\]/.test(lines[idx]) ? idx : -1;
    if (target === -1) {
      const tasks = this.md.extractTasks(row.body) || [];
      const nth = tasks.find((t) => t.line === idx);
      if (nth) target = nth.line;
    }
    if (target === -1) throw httpError(400, '未在指定行找到任务复选框');
    lines[target] = lines[target].replace(/^(\s*(?:[-*+]|\d+\.)\s+)\[([ xX])\]/, (_m, prefix) => `${prefix}[${checked ? 'x' : ' '}]`);
    let nextBody = lines.join('\n');
    // Optional moveCompletedTodos: move checked item to bottom of contiguous task block
    if (checked && this.getSettings().moveCompletedTodos) {
      const movedLine = lines[target];
      lines.splice(target, 1);
      let end = target;
      while (end < lines.length && /^\s*(?:[-*+]|\d+\.)\s+\[[ xX]\]/.test(lines[end])) end++;
      lines.splice(end, 0, movedLine);
      nextBody = lines.join('\n');
    }
    return this.updateNote(row.id, { body: nextBody, holdForReview: true });
  }

  _extractRawLinkTargets(text) {
    const out = [];
    const seen = new Set();
    const push = (target, linkText = '') => {
      const t = String(target || '').trim();
      if (!t) return;
      const key = `${t}::${linkText}`;
      if (!seen.has(key)) { seen.add(key); out.push({ target: t, text: linkText }); }
    };
    try {
      for (const l of (this.md.extractLinks(text) || [])) push(l.target, l.text);
    } catch { /* ignore */ }
    const wiki = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;
    let m;
    while ((m = wiki.exec(text))) push(m[1].trim(), (m[2] || m[1]).trim());
    const bareUpnote = /upnote:\/\/note\/[0-9a-fA-F-]{36}/g;
    while ((m = bareUpnote.exec(text))) push(m[0], '');
    return out;
  }

  rebuildLinks(noteId) {
    const row = this.db.get('SELECT * FROM notes WHERE id=?', noteId);
    if (!row) return;
    this.db.run('DELETE FROM note_links WHERE source_note_id=?', noteId);
    const data = parseJson(row.data_json, {});
    const base = parseJson(row.base_json, {});
    const remote = typeof base.body === 'string' ? base : (row.dirty ? {} : data);
    const sourceMatches = row.body === remote.body && row.slug === (remote.slug ?? row.slug);
    const canonicalPostLinks = row.remote_type === 'post' && sourceMatches
      && (Array.isArray(remote.outbound_slugs) || Array.isArray(remote.outbound_ids));

    // Keep each Markdown destination, even if that slug is not in the mirror yet.
    if (canonicalPostLinks && Array.isArray(remote.outbound_slugs)) {
      for (const slug of new Set(remote.outbound_slugs.filter((item) => typeof item === 'string' && item && !item.includes('/')))) {
        const target = this._findConfirmedPostSlug(slug);
        if (target?.id === noteId) continue;
        this.db.run(
          'INSERT INTO note_links(source_note_id,target_text,target_note_id,target_slug,target_kind,target_remote_id) VALUES(?,?,?,?,?,?)',
          noteId, target?.title || slug, target?.id || null, slug, 'post-slug', target?.remote_id || null,
        );
      }
    } else if (canonicalPostLinks) {
      // Older blogs provide IDs only.
      for (const targetRemoteId of new Set(remote.outbound_ids.map(String))) {
        if (!targetRemoteId || targetRemoteId === String(row.remote_id)) continue;
        const target = this.db.get("SELECT id, title FROM notes WHERE remote_type='post' AND remote_id=? LIMIT 1", targetRemoteId);
        if (target && target.id === noteId) continue;
        this.db.run('INSERT INTO note_links(source_note_id,target_text,target_note_id,target_slug,target_kind,target_remote_id) VALUES(?,?,?,?,?,?)',
          noteId, target?.title || targetRemoteId, target?.id || null, targetRemoteId, 'post', targetRemoteId);
      }
    }

    // Local provisional link resolution (skip code blocks and images)
    const cleanText = String(row.body || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/~~~[\s\S]*?~~~/g, ' ')
      .replace(/`[^`\n]*`/g, ' ');
    const candidates = [];
    const seenRaw = new Set();
    const mdLink = /(?<!!)\[[^\]]*\]\(\s*([^)\s]+)(?:\s+[^)]*)?\s*\)/g;
    let m;
    while ((m = mdLink.exec(cleanText))) {
      const target = m[1].replace(/^<|>$/g, '');
      if (!seenRaw.has(target)) {
        seenRaw.add(target);
        candidates.push({ target, label: target, markdownLink: true });
      }
    }
    const bareUpnote = /upnote:\/\/note\/[0-9a-fA-F-]{36}/g;
    while ((m = bareUpnote.exec(cleanText))) {
      if (!seenRaw.has(m[0])) { seenRaw.add(m[0]); candidates.push({ target: m[0], label: m[0] }); }
    }
    const wiki = /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;
    while ((m = wiki.exec(cleanText))) {
      if (!seenRaw.has(m[1])) { seenRaw.add(m[1]); candidates.push({ target: m[1].trim(), label: m[2] || m[1] }); }
    }

    const serverBase = String(this.getServerUrl() || '').replace(/\/+$/, '');
    const serverOrigin = safeOrigin(serverBase);
    const baseForRelative = `${serverBase}/post/${encodeURIComponent(row.slug || '_preview')}/`;
    const insertedKeys = new Set();
    for (const c of candidates) {
      let targetNoteId = null;
      let targetRemoteId = null;
      let slugKey = c.target;
      let kind = 'note';
      if (c.target.startsWith('upnote://note/')) {
        const id = c.target.slice('upnote://note/'.length).split(/[?#]/)[0];
        const t = this.db.get('SELECT id, remote_id FROM notes WHERE id=?', id);
        if (t) { targetNoteId = t.id; targetRemoteId = t.remote_id || null; }
        slugKey = id;
      } else if (!c.target.startsWith('attachment://') && !c.target.startsWith('mailto:') && !c.target.startsWith('#')) {
        try {
          const u = new URL(c.target, baseForRelative);
          if (serverOrigin && u.origin !== serverOrigin) continue;
          const postMatch = u.pathname.match(/^\/post\/([^/]+)\/?$/);
          const pageMatch = u.pathname.match(/^\/page\/([^/]+)\/?$/);
          if (postMatch) {
            if (c.markdownLink && canonicalPostLinks) continue;
            const slug = decodeURIComponentSafe(postMatch[1]);
            const t = this._findConfirmedPostSlug(slug);
            if (t) {
              targetNoteId = t.id;
              targetRemoteId = t.remote_id;
            }
            slugKey = slug;
            if (c.markdownLink) kind = 'post-slug';
          } else if (pageMatch) {
            const slug = decodeURIComponentSafe(pageMatch[1]);
            const t = this.db.get("SELECT id, remote_id FROM notes WHERE note_type='page' AND slug=? LIMIT 1", slug);
            if (t) { targetNoteId = t.id; targetRemoteId = t.remote_id || null; }
            slugKey = slug;
            kind = 'page';
          } else {
            // Fallback wiki/title resolution for non-blog-path bare names
            if (!/^[a-z]+:/i.test(c.target)) {
              const resolved = this._classifyLinkTarget(c.target);
              if (resolved) { targetNoteId = resolved.noteId; slugKey = resolved.slug; }
            }
          }
        } catch { continue; }
      }
      if (targetNoteId && targetNoteId === noteId) continue;
      const key = kind === 'post-slug' ? `blog-post:${slugKey}` : (targetNoteId || slugKey);
      if (insertedKeys.has(key)) continue;
      insertedKeys.add(key);
      this.db.run('INSERT INTO note_links(source_note_id,target_text,target_note_id,target_slug,target_kind,target_remote_id) VALUES(?,?,?,?,?,?)',
        noteId, c.label || slugKey, targetNoteId, slugKey, kind, targetRemoteId);
    }
  }

  relinkUnresolvedForRemoteNote(noteId, remoteId) {
    const target = this.db.get("SELECT * FROM notes WHERE id=? AND remote_type='post' AND remote_id=?", noteId, String(remoteId));
    if (!target) return;
    const slugs = JSON.stringify(this._confirmedPostSlugs(target));
    this.db.run(
      "UPDATE note_links SET target_note_id=? WHERE target_kind='post' AND target_remote_id=? AND target_note_id IS NULL AND source_note_id<>?",
      noteId, String(remoteId), noteId,
    );
    this.db.run(
      "UPDATE note_links SET target_note_id=NULL,target_remote_id=NULL WHERE target_kind='post-slug' AND target_note_id=? AND target_slug NOT IN (SELECT value FROM json_each(?))",
      noteId, slugs,
    );
    this.db.run(
      "UPDATE note_links SET target_note_id=?,target_remote_id=? WHERE target_kind='post-slug' AND source_note_id<>? AND target_slug IN (SELECT value FROM json_each(?))",
      noteId, String(remoteId), noteId, slugs,
    );
  }

  _confirmedPostSlugs(row) {
    const data = parseJson(row.data_json, {});
    const base = parseJson(row.base_json, {});
    const aliases = base.aliases ?? data.aliases;
    return [...new Set([base.slug ?? data.slug ?? row.slug, ...(Array.isArray(aliases) ? aliases : [])])]
      .filter((slug) => typeof slug === 'string' && slug !== '');
  }

  _findConfirmedPostSlug(slug) {
    return this.db.get(`
      SELECT n.id,n.remote_id,n.title FROM notes n
      WHERE n.remote_type='post' AND n.remote_id IS NOT NULL AND (
        COALESCE(json_extract(n.base_json,'$.slug'),json_extract(n.data_json,'$.slug'),n.slug)=?
        OR EXISTS (
          SELECT 1 FROM json_each(COALESCE(json_extract(n.base_json,'$.aliases'),json_extract(n.data_json,'$.aliases'),'[]'))
          WHERE value=?
        )
      ) ORDER BY n.remote_version DESC,n.id LIMIT 1
    `, slug, slug);
  }

  getGraph(scope = 'public') {
    const isPublicScope = scope !== 'all';
    const allRows = this.db.all("SELECT * FROM notes WHERE remote_type='post' AND trashed=0 AND status!='trash'");
    const nodeRows = allRows.filter((r) => !r.pending_delete && (isPublicScope ? this.isPublicPost(r) : true));
    const byId = new Map(nodeRows.map((row) => [row.id, row]));
    const byRemoteId = new Map(nodeRows.filter((row) => row.remote_id).map((row) => [String(row.remote_id), row]));
    const bySlug = new Map();
    for (const row of byRemoteId.values()) {
      for (const slug of this._confirmedPostSlugs(row)) {
        if (!bySlug.has(slug)) bySlug.set(slug, row);
      }
    }
    const catNameMap = new Map();
    for (const nb of this.db.all("SELECT remote_category_id, name FROM notebooks WHERE remote_category_id IS NOT NULL")) catNameMap.set(String(nb.remote_category_id), nb.name);
    for (const rec of this.db.all("SELECT remote_id, data_json FROM remote_records WHERE type='category' AND remote_id IS NOT NULL")) {
      if (!catNameMap.has(String(rec.remote_id))) catNameMap.set(String(rec.remote_id), parseJson(rec.data_json, {}).name || '');
    }
    const nodes = nodeRows.map((r) => {
      const catName = r.category_id ? (catNameMap.get(String(r.category_id)) || null) : null;
      const pub = this.isPublicPost(r);
      return {
        id: r.id, remoteId: r.remote_id || null, title: r.title || '', slug: r.slug || '', kind: r.kind || 'note',
        categoryName: catName, category: catName, categoryId: r.category_id || null,
        url: `/post/${r.slug || r.remote_id}/`, public: pub,
      };
    });
    const edgeMap = new Map();
    const indexed = this.db.all(`
      SELECT source_note_id,target_remote_id,target_slug,target_kind FROM note_links
      WHERE target_kind IN ('post','post-slug')
    `);
    for (const link of indexed) {
      const source = byId.get(link.source_note_id);
      const target = link.target_kind === 'post-slug' ? bySlug.get(link.target_slug)
        : byRemoteId.get(String(link.target_remote_id));
      if (!source || !target || source.id === target.id) continue;
      const key = `${source.id}->${target.id}`;
      if (edgeMap.has(key)) continue;
      edgeMap.set(key, {
        source: source.id, target: target.id,
        sourceRemoteId: source.remote_id || null,
        targetRemoteId: target.remote_id || null,
      });
    }
    const seriesOut = [];
    for (const s of this._homeToolsSeries()) {
      const ids = Array.isArray(s.post_ids) ? s.post_ids.map(String) : [];
      const chapters = [];
      for (const pid of ids) {
        const r = byRemoteId.get(pid);
        if (!r) continue;
        const pub = this.isPublicPost(r);
        if (isPublicScope && !pub) continue;
        chapters.push({ id: r.id, remoteId: r.remote_id, title: r.title || '', url: `/post/${r.slug || r.remote_id}/` });
      }
      if (isPublicScope && !chapters.length) continue;
      seriesOut.push({ slug: s.slug, name: s.name, title: s.name, intro: s.intro || '', chapters });
    }
    return { nodes, edges: [...edgeMap.values()], series: seriesOut, columns: seriesOut };
  }

  _classifyLinkTarget(rawTarget) {
    const target = String(rawTarget || '').trim();
    if (!target || target.startsWith('attachment://') || target.startsWith('mailto:') || target.startsWith('tel:') || target.startsWith('#') || target.startsWith('data:')) return null;
    if (target.startsWith('upnote://note/')) {
      const id = target.slice('upnote://note/'.length).split(/[?#]/)[0];
      return this.db.get('SELECT id FROM notes WHERE id=?', id) ? { noteId: id, slug: id, kind: 'note' } : { noteId: null, slug: id, kind: 'note' };
    }
    if (target.startsWith('upnote://resolve')) {
      try {
        const u = new URL(target);
        const inner = u.searchParams.get('target');
        if (inner) return this._classifyLinkTarget(inner);
      } catch { /* fall through */ }
    }
    let pathPart = target;
    if (/^https?:\/\//i.test(target)) {
      try {
        const u = new URL(target);
        let serverOrigin = '';
        try { serverOrigin = new URL(this.getServerUrl()).origin; } catch { /* ignore */ }
        if (serverOrigin && u.origin !== serverOrigin) return null;
        pathPart = u.pathname;
      } catch { return null; }
    }
    const postMatch = pathPart.match(/\/post\/([^/?#]+)/);
    if (postMatch) {
      const slug = decodeURIComponentSafe(postMatch[1]);
      const id = this._findNoteByPostSlug(slug);
      return { noteId: id, slug, kind: 'post' };
    }
    const pageMatch = pathPart.match(/\/page\/([^/?#]+)/);
    if (pageMatch) {
      const slug = decodeURIComponentSafe(pageMatch[1]);
      const row = this.db.get("SELECT id FROM notes WHERE note_type='page' AND slug=? LIMIT 1", slug);
      return { noteId: row?.id || null, slug, kind: 'page' };
    }
    if (target.startsWith('upnote://')) return null;
    const clean = target.split('#')[0].replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!clean) return null;
    if (this.db.get('SELECT id FROM notes WHERE id=?', clean)) return { noteId: clean, slug: clean, kind: 'note' };
    const slugRow = this.db.get('SELECT id FROM notes WHERE slug=? ORDER BY updated_at DESC LIMIT 1', clean)
      || this._findNoteByPostSlugRow(clean);
    if (slugRow) return { noteId: slugRow.id, slug: clean, kind: slugRow.note_type || 'note' };
    const byTitle = this.db.get("SELECT id, slug FROM notes WHERE title=? AND trashed=0 ORDER BY updated_at DESC LIMIT 1", clean);
    if (byTitle) return { noteId: byTitle.id, slug: byTitle.slug || clean, kind: 'note' };
    return { noteId: null, slug: clean, kind: 'note' };
  }

  _findNoteByPostSlugRow(slug) {
    const direct = this.db.get("SELECT id, note_type FROM notes WHERE (slug=? OR json_extract(data_json,'$.slug')=?) AND (remote_type='post' OR note_type='post') ORDER BY updated_at DESC LIMIT 1", slug, slug);
    if (direct) return direct;
    try {
      const alias = this.db.get("SELECT n.id, n.note_type FROM notes n, json_each(json_extract(n.data_json,'$.aliases')) je WHERE je.value=? AND n.remote_type='post' ORDER BY n.updated_at DESC LIMIT 1", slug);
      if (alias) return alias;
    } catch { /* fallback below */ }
    const allPosts = this.db.all("SELECT id, note_type, data_json FROM notes WHERE remote_type='post'");
    for (const p of allPosts) {
      const aliases = parseJson(p.data_json, {}).aliases;
      if (Array.isArray(aliases) && aliases.includes(slug)) return p;
    }
    return null;
  }

  _findNoteByPostSlug(slug) {
    return this._findNoteByPostSlugRow(slug)?.id || null;
  }

  linkSuggestions(q = '') {
    const like = `%${String(q || '').trim()}%`;
    return {
      items: this.db.all("SELECT id, title, slug, remote_id FROM notes WHERE (trashed=0 AND status!='trash') AND (title LIKE ? OR slug LIKE ?) ORDER BY updated_at DESC LIMIT 20", like, like)
        .map((r) => ({ id: r.id, title: r.title, slug: r.slug || '', remoteId: r.remote_id || null })),
    };
  }

  resolveLink(target) {
    const r = this._classifyLinkTarget(target);
    return r?.noteId || null;
  }

  // ---------------- Remote Records ----------------

  serializeRecord(r) {
    return {
      id: r.id,
      type: r.type,
      remoteId: r.remote_id || null,
      remoteVersion: r.remote_version || 0,
      data: parseJson(r.data_json, {}),
      dirty: !!r.dirty,
      deleted: !!r.deleted,
      localRev: r.local_rev || 1,
      pendingDelete: !!r.pending_delete,
      updatedAt: r.updated_at,
      createdAt: r.created_at,
    };
  }

  listRecords({ type, limit = 500, offset = 0 } = {}) {
    let where = 'deleted=0 AND pending_delete=0';
    const params = [];
    if (type) { where += ' AND type=?'; params.push(String(type)); }
    const total = this.db.get(`SELECT COUNT(*) AS c FROM remote_records WHERE ${where}`, ...params).c;
    const rows = this.db.all(`SELECT * FROM remote_records WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
      ...params, Math.min(Math.max(Number(limit) || 500, 1), 5000), Math.max(Number(offset) || 0, 0));
    return { items: rows.map((r) => this.serializeRecord(r)), total };
  }

  _createCategoryRecord({ name, slug = '' }) {
    const id = uuid();
    const now = nowIso();
    const data = { name, slug: slug || '' };
    this.db.run(
      `INSERT INTO remote_records(id,type,remote_id,remote_version,data_json,base_json,dirty,deleted,local_rev,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      id, 'category', null, 0, JSON.stringify(data), '{}', 1, 0, 1, now, now,
    );
    this.upsertOutbox({
      subjectKey: `record:${id}`, subjectKind: 'record', type: 'category', remoteId: null,
      baseVersion: 0, op: 'upsert', payload: data, localRev: 1, clientKey: id,
    });
    return this.db.get('SELECT * FROM remote_records WHERE id=?', id);
  }

  createRecord({ type, data = {}, syncNow = false } = {}, { schedule = true } = {}) {
    if (!type || typeof type !== 'string') throw httpError(400, '记录类型不能为空');
    if (['post', 'page', 'site'].includes(type)) {
      if (type === 'site') throw httpError(400, '站点配置请通过“关于我”笔记修改');
      throw httpError(400, '文章和独立页面请通过 /notes 创建');
    }
    if (type === 'tag') {
      const tag = this.createTag({ name: data.name || '', slug: data.slug, syncRemote: true });
      return tag;
    }
    if (type === 'home_tools') {
      const existing = this.db.get("SELECT * FROM remote_records WHERE type='home_tools' AND deleted=0 LIMIT 1");
      if (existing) return this.updateRecord(existing.id, { data: { ...parseJson(existing.data_json, {}), ...data } });
    }
    return this.db.transaction(() => {
      const id = uuid();
      const now = nowIso();
      this.db.run(
        `INSERT INTO remote_records(id,type,remote_id,remote_version,data_json,base_json,dirty,deleted,local_rev,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        id, type, null, 0, JSON.stringify(data || {}), '{}', 1, 0, 1, now, now,
      );
      this.upsertOutbox({
        subjectKey: `record:${id}`, subjectKind: 'record', type, remoteId: null, baseVersion: 0,
        op: 'upsert', payload: data, localRev: 1, clientKey: id, schedule,
      });
      if (type === 'category') this.ensureCategoryNotebook(null, data, { categoryRecordId: id });
      const row = this.db.get('SELECT * FROM remote_records WHERE id=?', id);
      this.emitChange('record-created');
      void syncNow;
      return this.serializeRecord(row);
    });
  }

  updateRecord(id, patch = {}, { internal = false, fromSync = false } = {}) {
    const row = this.db.get('SELECT * FROM remote_records WHERE id=?', id) ||
      (patch.type === 'tag' ? null : null);
    if (!row) {
      // tag compatibility
      if (patch.type === 'tag' || this.db.get('SELECT id FROM tags WHERE id=?', id)) return this.updateTag(id, patch.data ? { ...patch.data } : patch);
      throw httpError(404, '记录不存在');
    }
    if (row.type === 'tag') return this.updateTag(row.id, { ...(patch.data || patch) });
    const merged = { ...parseJson(row.data_json, {}), ...(patch.data && typeof patch.data === 'object' ? patch.data : stripMeta(patch)) };
    const now = nowIso();
    this.db.run('UPDATE remote_records SET data_json=?, local_rev=local_rev+1, dirty=1, updated_at=? WHERE id=?',
      JSON.stringify(merged), now, row.id);
    const cur = this.db.get('SELECT * FROM remote_records WHERE id=?', row.id);
    this.upsertOutbox({
      subjectKey: `record:${row.id}`, subjectKind: 'record', type: row.type, remoteId: row.remote_id,
      baseVersion: row.remote_version || 0, op: 'upsert', payload: merged, localRev: cur.local_rev, clientKey: row.id,
    });
    if (row.type === 'category') {
      this.ensureCategoryNotebook(cur.remote_id, merged, { categoryRecordId: row.id });
      if (cur.remote_id) {
        this.db.run("UPDATE notebooks SET name=?, slug=? WHERE remote_category_id=? AND source='category'",
          String(merged.name || cur.data_json.name || ''), String(merged.slug || ''), cur.remote_id);
      }
    }
    this.emitChange('record-updated');
    void internal; void fromSync;
    return this.serializeRecord(cur);
  }

  deleteRecord(id, { confirm } = {}) {
    const row = this.db.get('SELECT * FROM remote_records WHERE id=?', id);
    if (!row) throw httpError(404, '记录不存在');
    if (row.remote_id && ['site_presentation','navigation','home_tools','version'].includes(row.type)) {
      throw httpError(400, '博客不支持删除这类记录。');
    }
    if (!row.remote_id) {
      this.db.transaction(() => {
        this.db.run('DELETE FROM remote_records WHERE id=?', id);
        this.deleteOutbox(`record:${id}`);
        if (row.type === 'category') {
          this.db.run("UPDATE notebooks SET source='local', remote_category_id=NULL, category_record_id=NULL WHERE category_record_id=?", id);
          const nb = this.db.get('SELECT * FROM notebooks WHERE category_record_id=?', id);
          void nb;
        }
      });
      return { ok: true, queued: false };
    }
    if (confirm !== true) throw httpError(400, '删除远端记录需要 confirm:true');
    this.db.transaction(() => {
      this.db.run('UPDATE remote_records SET pending_delete=1, dirty=1, updated_at=? WHERE id=?', nowIso(), id);
      this.upsertOutbox({
        subjectKey: `record:${id}`, subjectKind: 'record', type: row.type, remoteId: row.remote_id,
        baseVersion: row.remote_version || 0, op: 'delete', payload: {}, localRev: row.local_rev, clientKey: row.id,
        preserveBase: false,
      });
    });
    return { ok: true, queued: true };
  }

  // ---------------- History ----------------

  getNoteHistory(id) {
    const row = this.getNoteRow(id);
    if (!row) throw httpError(404, '笔记不存在');
    const local = this.db.all('SELECT id, note_id, title, body, created_at, source FROM note_history WHERE note_id=? ORDER BY id DESC', row.id)
      .map((r) => ({
        id: r.id, noteId: r.note_id, title: r.title, createdAt: r.created_at, source: r.source,
        preview: String(r.body || '').replace(/\s+/g, ' ').slice(0, 120),
      }));
    const remote = [];
    if (row.remote_id) {
      const versions = this.db.all("SELECT * FROM remote_records WHERE type='version' AND deleted=0 AND CAST(json_extract(data_json,'$.post_id') AS TEXT)=? ORDER BY json_extract(data_json,'$.created') DESC, remote_version DESC", String(row.remote_id));
      for (const v of versions) {
        const data = parseJson(v.data_json, {});
        remote.push({
          id: v.id, remoteId: v.remote_id, postId: data.post_id, created: data.created || v.created_at,
          data, snapshot: data.snapshot || {},
        });
      }
    }
    return { local, remote };
  }

  getHistoryEntry(historyId) {
    const r = this.db.get('SELECT * FROM note_history WHERE id=?', Number(historyId));
    if (!r) throw httpError(404, '历史版本不存在');
    const note = this.db.get('SELECT body FROM notes WHERE id=?', r.note_id);
    const diff = diffLineList(note?.body || '', r.body || '', 1000);
    return { id: r.id, noteId: r.note_id, title: r.title, body: r.body, createdAt: r.created_at, diff };
  }

  restoreHistory(historyId) {
    const r = this.db.get('SELECT * FROM note_history WHERE id=?', Number(historyId));
    if (!r) throw httpError(404, '历史版本不存在');
    const row = this.db.get('SELECT * FROM notes WHERE id=?', r.note_id);
    if (!row) throw httpError(404, '笔记不存在');
    const snap = parseJson(r.snapshot_json, {});
    this._maybeSnapshotBeforeChange(row, 'before-restore', true);
    const patch = { title: r.title, body: r.body, holdForReview: true };
    if (row.note_type === 'about') { delete patch.title; patch.siteFields = {}; }
    const curTagIds = this._tagIdsForNote(row.id);
    const tagIds = Array.isArray(snap.tags) && snap.tags.length ? snap.tags.filter((tid) => this.db.get('SELECT id FROM tags WHERE id=?', tid)) : curTagIds;
    patch.tagIds = tagIds;
    return this.updateNote(row.id, patch);
  }

  restoreRemoteVersion(noteId, recordId) {
    const row = this.getNoteRow(noteId);
    if (!row) throw httpError(404, '笔记不存在');
    const rec = this.db.get("SELECT * FROM remote_records WHERE id=? AND type='version'", String(recordId))
      || this.db.get("SELECT * FROM remote_records WHERE remote_id=? AND type='version'", String(recordId));
    if (!rec) throw httpError(404, '远端版本快照不存在');
    const snap = parseJson(rec.data_json, {}).snapshot || {};
    this._maybeSnapshotBeforeChange(row, 'before-restore', true);
    const patch = {
      holdForReview: true,
      title: snap.title !== undefined ? snap.title : row.title,
      body: snap.body !== undefined ? snap.body : row.body,
      excerpt: snap.excerpt !== undefined ? snap.excerpt : row.excerpt,
      slug: snap.slug !== undefined ? snap.slug : row.slug,
    };
    if (Array.isArray(snap.tags)) {
      // snapshot.tags can be numeric remote tag IDs or names
      const localIds = [];
      for (const t of snap.tags) {
        const tag = this.db.get('SELECT id FROM tags WHERE remote_id=?', String(t)) || this.ensureTagByName(String(t));
        if (tag) localIds.push(tag.id);
      }
      patch.tagIds = localIds;
    }
    return this.updateNote(row.id, patch);
  }

  // ---------------- Conflicts ----------------

  hasConflict(subjectKey) {
    return !!this.db.get('SELECT id FROM conflicts WHERE subject_key=?', subjectKey);
  }

  upsertConflict({ subjectKey, subjectKind, type, title, base, local, remote, remoteVersion, remoteItem, code, message }) {
    const existing = this.db.get('SELECT * FROM conflicts WHERE subject_key=?', subjectKey);
    const finalCode = code || existing?.code || 'VERSION_CONFLICT';
    const finalMessage = message !== undefined ? String(message ?? '') : (existing?.message || '');
    const baseJson = base !== undefined && (base !== null && Object.keys(base).length > 0 || !existing)
      ? JSON.stringify(base ?? {})
      : (existing?.base_json || JSON.stringify(base ?? {}));
    const localJson = local !== undefined
      ? JSON.stringify(local)
      : (existing?.local_json || '{}');
    const remoteJson = remote !== undefined
      ? JSON.stringify(remote)
      : (existing ? existing.remote_json : 'null');
    const finalRemoteVersion = remoteVersion !== undefined && remoteVersion !== null
      ? (Number(remoteVersion) || 0)
      : (existing?.remote_version || 0);
    const remoteItemJson = remoteItem !== undefined && remoteItem !== null
      ? JSON.stringify(remoteItem)
      : (existing?.remote_item_json || null);
    if (existing) {
      this.db.run(`UPDATE conflicts SET title=?, base_json=?, local_json=?, remote_json=?, remote_version=?, remote_item_json=?, code=?, message=? WHERE subject_key=?`,
        title ?? existing.title, baseJson, localJson, remoteJson, finalRemoteVersion, remoteItemJson, finalCode, finalMessage, subjectKey);
      if (existing.subject_kind === 'note') {
        const nid = subjectKey.slice(subjectKey.indexOf(':') + 1);
        this.db.run('UPDATE notes SET conflict=1 WHERE id=?', nid);
      }
      return existing.id;
    }
    const id = uuid();
    this.db.run(
      `INSERT INTO conflicts(id,subject_key,subject_kind,type,title,base_json,local_json,remote_json,remote_version,remote_item_json,code,message,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, subjectKey, subjectKind, type, title || '', baseJson, localJson,
      remoteJson, finalRemoteVersion, remoteItemJson, finalCode, finalMessage, nowIso(),
    );
    if (subjectKind === 'note') {
      const nid = subjectKey.slice(subjectKey.indexOf(':') + 1);
      this.db.run('UPDATE notes SET conflict=1 WHERE id=?', nid);
    }
    return id;
  }

  listConflicts() {
    const items = this.db.all('SELECT * FROM conflicts ORDER BY created_at DESC, rowid DESC').map((r) => ({
      id: r.id,
      subjectKey: r.subject_key,
      subjectKind: r.subject_kind,
      noteId: r.subject_kind === 'note' ? r.subject_key.slice(r.subject_key.indexOf(':') + 1) : null,
      type: r.code === 'NOT_FOUND' ? 'not-found' : r.type,
      entityType: r.type,
      code: r.code || 'VERSION_CONFLICT',
      message: r.message || '',
      title: r.title,
      base: parseJson(r.base_json, {}),
      local: parseJson(r.local_json, {}),
      remote: r.remote_json ? parseJson(r.remote_json, null) : null,
      remoteVersion: r.remote_version || 0,
      createdAt: r.created_at,
    }));
    const recentResolved = this.db.all('SELECT * FROM conflict_log ORDER BY created_at DESC LIMIT 20').map((r) => {
      const pNote = r.preserved_note_id ? this.db.get('SELECT title FROM notes WHERE id=?', r.preserved_note_id) : null;
      const l = parseJson(r.local_json, {});
      const rm = parseJson(r.remote_json, {});
      return {
        id: r.id,
        subjectKey: r.subject_key,
        title: r.title || '',
        strategy: r.strategy,
        preservedNoteId: r.preserved_note_id || null,
        preservedNoteTitle: pNote?.title || null,
        createdAt: r.created_at,
        summary: {
          localPreview: String(l.body || l.introduction || '').replace(/\s+/g, ' ').slice(0, 120),
          remotePreview: String(rm.body || rm.introduction || '').replace(/\s+/g, ' ').slice(0, 120),
        },
      };
    });
    return { items, recentResolved };
  }

  // ---------------- Attachments ----------------

  saveAttachment({ name, mime, data, noteId = null }) {
    if (!data || !data.length) throw httpError(400, '附件内容为空');
    if (data.length > 50 * 1024 * 1024) throw httpError(413, '附件大小不能超过 50MB');
    const id = uuid();
    const safeName = safeFilename(name, 'file');
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    const filePath = path.join(this.dataDir, 'attachments', id);
    fs.writeFileSync(filePath, data);
    const now = nowIso();
    this.db.run('INSERT INTO attachments(id,name,mime,size,sha256,path,note_id,remote_drive_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      id, safeName, mime || 'application/octet-stream', data.length, sha256, filePath, noteId, null, now);
    return {
      attachment: this.serializeAttachment(this.db.get('SELECT * FROM attachments WHERE id=?', id)),
      markdown: mime?.startsWith('image/') ? `![${safeName}](attachment://${id})` : `[${safeName}](attachment://${id})`,
    };
  }

  serializeAttachment(r) {
    return {
      id: r.id, name: r.name, mime: r.mime, size: r.size || 0, sha256: r.sha256 || '',
      remoteDriveId: r.remote_drive_id || null, noteId: r.note_id || null, createdAt: r.created_at,
      url: `/local-api/attachments/${r.id}/raw`,
    };
  }

  getAttachment(id) {
    return this.db.get('SELECT * FROM attachments WHERE id=?', id);
  }

  readAttachmentFile(row) {
    const root = path.resolve(this.dataDir, 'attachments');
    const resolved = path.resolve(row.path || path.join(root, row.id));
    if (resolved !== path.join(root, row.id) && !resolved.startsWith(root + path.sep)) {
      throw httpError(403, '非法附件路径');
    }
    return fs.readFileSync(resolved);
  }

  listAttachments() {
    return { items: this.db.all('SELECT * FROM attachments ORDER BY created_at DESC').map((r) => this.serializeAttachment(r)) };
  }

  deleteAttachment(id) {
    const row = this.getAttachment(id);
    if (!row) throw httpError(404, '附件不存在');
    const root = path.resolve(this.dataDir, 'attachments');
    const resolved = path.resolve(row.path || path.join(root, row.id));
    if (resolved.startsWith(root + path.sep)) {
      try { fs.unlinkSync(resolved); } catch { /* ignore */ }
    }
    this.db.run('DELETE FROM attachments WHERE id=?', id);
    return { ok: true };
  }

  // ---------------- Templates ----------------

  listTemplates() {
    return this.db.all('SELECT * FROM templates ORDER BY builtin DESC, created_at').map((r) => ({
      id: r.id, name: r.name, title: r.title, body: r.body, kind: r.kind, syncToBlog: !!r.sync_to_blog, builtin: !!r.builtin,
    }));
  }

  createTemplate(input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw httpError(400, '模板名称不能为空');
    const id = uuid();
    const now = nowIso();
    this.db.run('INSERT INTO templates(id,name,title,body,kind,sync_to_blog,builtin,created_at,updated_at) VALUES(?,?,?,?,?,?,0,?,?)',
      id, name, input.title || '', input.body || '', postKind(input.kind), boolInt(input.syncToBlog), now, now);
    return this.listTemplates().find((t) => t.id === id);
  }

  updateTemplate(id, patch = {}) {
    const r = this.db.get('SELECT * FROM templates WHERE id=?', id);
    if (!r) throw httpError(404, '模板不存在');
    this.db.run('UPDATE templates SET name=?, title=?, body=?, kind=?, sync_to_blog=?, updated_at=? WHERE id=?',
      patch.name !== undefined ? String(patch.name) : r.name,
      patch.title !== undefined ? patch.title : r.title,
      patch.body !== undefined ? patch.body : r.body,
      patch.kind !== undefined ? postKind(patch.kind) : r.kind,
      patch.syncToBlog !== undefined ? boolInt(patch.syncToBlog) : r.sync_to_blog, nowIso(), id);
    return this.listTemplates().find((t) => t.id === id);
  }

  deleteTemplate(id) {
    this.db.run('DELETE FROM templates WHERE id=? AND builtin=0', id);
    return { ok: true };
  }

  // ---------------- Backup & Restore ----------------

  createBackup() {
    const dir = path.join(this.dataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const now = new Date();
    const stamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const baseName = `backup-${stamp}-${crypto.randomBytes(2).toString('hex')}`;
    const attachments = this.db.all('SELECT * FROM attachments').map((r) => {
      let dataBase64 = null;
      let skippedData = false;
      try {
        if (r.size <= 2 * 1024 * 1024) {
          dataBase64 = this.readAttachmentFile(r).toString('base64');
        } else skippedData = true;
      } catch { skippedData = true; }
      return { ...r, dataBase64, skippedData };
    });
    const payload = {
      app: 'upnote-local-backup',
      personalTasks: readTasks(this.db).items,
      version: 1,
      createdAt: now.toISOString(),
      spaces: this.db.all('SELECT * FROM spaces'),
      notebooks: this.db.all('SELECT * FROM notebooks'),
      tags: this.db.all('SELECT * FROM tags'),
      noteTags: this.db.all('SELECT * FROM note_tags'),
      noteNotebooks: this.db.all('SELECT * FROM note_notebooks'),
      notes: this.db.all('SELECT * FROM notes'),
      remoteRecords: this.db.all('SELECT * FROM remote_records'),
      attachments,
      history: this.db.all('SELECT * FROM note_history'),
    };
    const jsonPath = path.join(dir, `${baseName}.json`);
    const dbPath = path.join(dir, `${baseName}.db`);
    fs.writeFileSync(jsonPath, JSON.stringify(payload), 'utf8');
    const escaped = dbPath.replace(/'/g, "''");
    try { this.db.exec(`VACUUM INTO '${escaped}'`); } catch (e) { console.warn('VACUUM INTO skipped:', e.message); }

    // Keep newest 10 backup groups
    const jsonFiles = fs.readdirSync(dir).filter((f) => f.startsWith('backup-') && f.endsWith('.json')).sort().reverse();
    for (const extra of jsonFiles.slice(10)) {
      try { fs.unlinkSync(path.join(dir, extra)); } catch { /* ignore */ }
      try { fs.unlinkSync(path.join(dir, extra.slice(0, -5) + '.db')); } catch { /* ignore */ }
    }
    return { files: [jsonPath, ...(fs.existsSync(dbPath) ? [dbPath] : [])], createdAt: payload.createdAt };
  }

  listBackups() {
    const dir = path.join(this.dataDir, 'backups');
    if (!fs.existsSync(dir)) return { items: [] };
    const items = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((name) => {
      const st = fs.statSync(path.join(dir, name));
      return { name, size: st.size, createdAt: st.mtime.toISOString() };
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { items };
  }

  resolveBackupPath(name) {
    if (!name || typeof name !== 'string' || name !== path.basename(name) || !name.endsWith('.json')) {
      throw httpError(400, '备份文件名不合法');
    }
    const dir = path.resolve(this.dataDir, 'backups');
    const full = path.resolve(dir, name);
    if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) throw httpError(404, '备份文件不存在');
    return full;
  }

  restoreBackupFile(name, mode = 'merge') {
    const full = this.resolveBackupPath(name);
    const backup = parseJson(fs.readFileSync(full, 'utf8'), null);
    if (!backup || !Array.isArray(backup.notes)) throw httpError(400, '备份文件格式无效');
    this.createBackup();
    return this.restoreBackupObject(backup, mode);
  }

  restoreBackupObject(backup, mode = 'merge') {
    if (mode !== 'replace' && mode !== 'merge') throw httpError(400, '恢复模式必须是 merge 或 replace');
    const summary = { imported: [], count: 0, skipped: [] };
    this.db.transaction(() => {
      if (mode === 'replace') {
        for (const t of ['note_tags', 'note_notebooks', 'note_links', 'note_history', 'notes', 'notebooks', 'spaces', 'tags', 'remote_records', 'sync_outbox', 'conflicts', 'action_queue', 'deleted_backups']) {
          this.db.run(`DELETE FROM ${t}`);
        }
        this.db.setState('initializedSnapshot', '');
        this.db.setState('cursor', '0');
      }
      if (Array.isArray(backup.personalTasks)) {
        const old = readTasks(this.db);
        const restored = normalizeTasks(backup.personalTasks);
        const items = mode==='replace' ? restored : mergeTasks([],old.items,restored);
        // Restored data must never silently publish tasks to a paired account.
        if (!old.enabled || mode==='replace' || items.length!==old.items.length) {
          this.db.setSetting('personal_tasks',{items,base:[],enabled:false,owner:'',lastSync:'',error:'',rev:old.rev+1});
        }
      }
      const spaceMap = new Map();
      for (const s of backup.spaces || []) {
        const existing = this.db.get('SELECT id FROM spaces WHERE id=?', s.id) || this.db.get('SELECT id FROM spaces WHERE name=?', s.name);
        if (existing) { spaceMap.set(s.id, existing.id); continue; }
        this.db.run('INSERT INTO spaces(id,name,icon,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?)',
          s.id, s.name, s.icon || '', s.sort_order || 0, s.created_at || nowIso(), s.updated_at || nowIso());
        spaceMap.set(s.id, s.id);
      }
      const nbMap = new Map();
      for (const n of backup.notebooks || []) {
        if (this.db.get('SELECT id FROM notebooks WHERE id=?', n.id)) { nbMap.set(n.id, n.id); continue; }
        let id = n.id;
        if (mode === 'merge' && this.db.get('SELECT id FROM notebooks WHERE id=?', id)) id = uuid();
        const spaceId = spaceMap.get(n.space_id) || this.getDefaultSpaceId();
        const parentId = n.parent_id && nbMap.get(n.parent_id) ? nbMap.get(n.parent_id) : null;
        this.db.run(
          `INSERT OR IGNORE INTO notebooks(id,space_id,parent_id,name,slug,color,icon,sort_order,collapsed,hidden,source,remote_category_id,category_record_id,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          id, spaceId, parentId, n.name, n.slug || '', n.color || '', n.icon || '', n.sort_order || 0, n.collapsed || 0, n.hidden || 0,
          'local', null, null, n.created_at || nowIso(), n.updated_at || nowIso(),
        );
        nbMap.set(n.id, id);
      }
      const tagMap = new Map();
      for (const t of backup.tags || []) {
        let existing = this.db.get('SELECT id FROM tags WHERE id=?', t.id);
        if (!existing && t.name) existing = this.db.get('SELECT id FROM tags WHERE name=? AND deleted=0', t.name);
        if (existing) { tagMap.set(t.id, existing.id); continue; }
        if (t.deleted) continue;
        this.db.run(`INSERT OR IGNORE INTO tags(id,name,slug,data_json,local_only,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?)`, t.id, t.name, t.slug || '', JSON.stringify({ name: t.name, slug: t.slug || '' }),
          t.remote_id || t.local_only ? 1 : 0, t.created_at || nowIso(), t.updated_at || nowIso());
        tagMap.set(t.id, t.id);
      }
      if (backup.remoteRecords?.length) {
        summary.skipped.push({ name: '博客配置与远端记录', reason: '保留在备份文件中，正在使用的博客镜像由同步重新生成' });
      }
      const backupCategoryNotebooks = new Map((backup.notebooks || [])
        .filter(n => n.remote_category_id).map(n => [String(n.remote_category_id), nbMap.get(n.id)]));
      const noteIdMap = new Map();
      for (const n of backup.notes || []) {
        const targetId = mode === 'replace' ? n.id : uuid();
        const data = JSON.stringify({ title: n.title || '', body: n.body || '' });
        this.db.run(
          `INSERT INTO notes(id,remote_type,remote_id,remote_version,base_json,data_json,note_type,kind,title,body,excerpt,preview,slug,status,publish_at,category_id,library_book_id,allow_comments,pinned,bookmarked,favorite,archived,trashed,trashed_at,locked,sync_enabled,pending_delete,has_todo,word_count,local_rev,dirty,conflict,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          targetId, null, null, 0, '{}', data, 'local', postKind(n.kind),
          n.title || '', n.body || '', n.excerpt || '', n.preview || '', '', 'draft', null, null, null,
          n.allow_comments ?? 1, 0, n.bookmarked || 0, n.favorite || 0, n.archived || 0,
          n.trashed || n.status === 'trash' ? 1 : 0, n.trashed_at || null, n.locked || 0,
          0, 0, n.has_todo || 0, n.word_count || 0, 1, 0, 0, n.created_at || nowIso(), n.updated_at || nowIso(),
        );
        const categoryNotebook = backupCategoryNotebooks.get(String(n.category_id));
        if (categoryNotebook) this._setManualNotebooks(targetId, [categoryNotebook]);
        noteIdMap.set(n.id, targetId);
        summary.imported.push({ id: targetId, title: n.title || '' });
        summary.count++;
      }
      for (const nt of backup.noteTags || []) {
        const nid = noteIdMap.get(nt.note_id);
        const tid = tagMap.get(nt.tag_id) || nt.tag_id;
        if (nid && this.db.get('SELECT id FROM tags WHERE id=?', tid)) {
          this.db.run('INSERT OR IGNORE INTO note_tags(note_id,tag_id) VALUES(?,?)', nid, tid);
        }
      }
      for (const nn of backup.noteNotebooks || []) {
        const nid = noteIdMap.get(nn.note_id);
        const nbid = nbMap.get(nn.notebook_id) || nn.notebook_id;
        if (nid && nbid && this.db.get('SELECT id FROM notebooks WHERE id=?', nbid)) {
          this.db.run('INSERT OR IGNORE INTO note_notebooks(note_id,notebook_id,is_primary,manual) VALUES(?,?,?,?)', nid, nbid, nn.is_primary || 0, nn.manual ?? 1);
        }
      }
      for (const h of backup.history || []) {
        const nid = noteIdMap.get(h.note_id);
        if (nid) this.db.run('INSERT INTO note_history(note_id,title,body,snapshot_json,source,created_at) VALUES(?,?,?,?,?,?)',
          nid, h.title || '', h.body || '', h.snapshot_json || '{}', h.source || 'restore', h.created_at || nowIso());
      }
      for (const a of backup.attachments || []) {
        if (!/^[a-z0-9_-]{1,100}$/i.test(String(a.id || ''))) {
          summary.skipped.push({ name: a.name, reason: '附件标识无效' });
          continue;
        }
        if (this.db.get('SELECT id FROM attachments WHERE id=?', a.id)) continue;
        if (a.dataBase64) {
          const data = Buffer.from(a.dataBase64, 'base64');
          const p = path.join(this.dataDir, 'attachments', a.id);
          try {
            fs.writeFileSync(p, data);
            this.db.run('INSERT INTO attachments(id,name,mime,size,sha256,path,note_id,remote_drive_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
              a.id, a.name, a.mime, a.size, a.sha256, p, noteIdMap.get(a.note_id) || null, null, a.created_at || nowIso());
          } catch { summary.skipped.push({ name: a.name, reason: '附件写入失败' }); }
        } else {
          summary.skipped.push({ name: a.name, reason: '大附件超过 2MB 未内嵌在 JSON 备份中' });
        }
      }
    });
    this.emitChange('backup-restored');
    return { ok: true, ...summary };
  }

  drainOutboxForEntity(subjectKey) {
    return this.db.get('SELECT * FROM sync_outbox WHERE subject_key=?', subjectKey);
  }
}

function dataBoolDefault() {
  return true;
}

function stripMeta(obj) {
  const out = { ...obj };
  delete out.id; delete out.type; delete out.remoteId; delete out.data;
  return out;
}

function decodeURIComponentSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

function safeOrigin(urlStr) {
  try { return new URL(urlStr).origin; } catch { return ''; }
}

export async function createRepository(options = {}) {
  const repo = new Repository(options);
  await repo.init();
  return repo;
}
