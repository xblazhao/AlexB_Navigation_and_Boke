import { parseJson } from './util.js';

export const POST_KINDS = new Set(['article', 'note', 'library']);

// Old notebooks and blogs used an extra post kind. Keep IDs and content intact.
export function postKind(kind) {
  if (kind === 'reference') return 'article';
  return POST_KINDS.has(kind) ? kind : 'note';
}
const statuses = new Set(['draft', 'published', 'scheduled']);
const fields = ['kind', 'status', 'categoryId', 'libraryBookId', 'publishAt', 'excerpt', 'slug', 'pinned', 'allowComments'];

function fail(message, status = 422, code = 'VALIDATION_ERROR', extra = {}) {
  throw Object.assign(new Error(message), { status, code, ...extra });
}

export function hasLocalLinks(markdown) {
  const prose = String(markdown || '')
    .replace(/^ {0,3}(\x60\x60\x60|~~~)[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm, '')
    .replace(/\x60[^\n\x60]*\x60/g, '');
  return /(?:\]\(\s*<?|^\s*\[[^\]\n]+\]:\s*<?|(?:href|src)\s*=\s*["']|<)(?:attachment|file|upnote):\/\//im.test(prose);
}

function validId(id) {
  return (typeof id === 'number' || typeof id === 'string') && /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id));
}

// Only blog-assigned IDs may be sent. Newly created local categories can still have a UUID.
export function publicationTargets(repo) {
  const categories = [], books = [];
  const rows = repo.db.all("SELECT type,remote_id,data_json FROM remote_records WHERE type IN ('category','library_book') AND deleted=0 AND pending_delete=0 AND remote_id IS NOT NULL");
  for (const row of rows) {
    if (!validId(row.remote_id)) continue;
    const data = parseJson(row.data_json, {});
    const category = row.type === 'category';
    const name = String(category ? data.name || '' : data.title || '').trim();
    if (!name) continue;
    (category ? categories : books).push({ id: String(row.remote_id), name, detail: String(category ? data.slug || '' : data.author || '') });
  }
  for (const group of [categories, books]) group.sort((a,b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id));
  return { categories, books, readingCategoryId: repo.getReadingCategoryId() || null };
}

function target(repo, type, value, label) {
  if (value === null || value === '') return null;
  if (!validId(value) || !repo.db.get('SELECT 1 FROM remote_records WHERE type=? AND remote_id=? AND deleted=0 AND pending_delete=0', type, String(value))) {
    fail('所选' + label + '已删除或尚未同步，请刷新后重新选择。');
  }
  return String(value);
}

function validateText(value, limit, label) {
  if (typeof value !== 'string' || Array.from(value).length > limit) fail(label + '最多 ' + limit + ' 个字符。');
}

export function authoringRequest(input) {
  return fields.some((field) => Object.hasOwn(input, field)) || Object.hasOwn(input, 'expectedLocalRev');
}

export function preparePostUpload(repo, id, input, caps = {}) {
  return repo.db.transaction(() => {
    const row = repo.getNoteRow(id);
    if (!row) fail('笔记不存在。', 404, 'NOT_FOUND');
    if (row.remote_type && row.remote_type !== 'post' || !['local', 'post'].includes(row.note_type)) {
      fail('独立页面和站点介绍不能作为文章提交。');
    }
    if (row.trashed || row.pending_delete || row.status === 'trash') fail('请先从回收站恢复这篇内容。');
    const conflict = repo.db.get('SELECT * FROM conflicts WHERE subject_key=?', 'note:' + id);
    if (conflict && conflict.code !== 'VALIDATION_ERROR') {
      fail(conflict.message || '请先处理同步冲突。', 409, conflict.code, {
        conflictId: conflict.id, note: repo.serializeNote(row), remote: parseJson(conflict.remote_json, null),
      });
    }
    if ((input.expectedLocalRev !== undefined && Number(input.expectedLocalRev) !== row.local_rev) ||
        (input.expectedRemoteVersion !== undefined && Number(input.expectedRemoteVersion) !== row.remote_version)) {
      fail('这篇内容已有新版本，请刷新后核对再提交。', 409, 'STALE_PUBLICATION', { note: repo.serializeNote(row) });
    }
    const kind = input.kind === undefined ? row.kind : input.kind;
    const status = input.status === undefined ? (row.remote_type ? row.status : 'draft') : input.status;
    if (!POST_KINDS.has(kind)) fail('请选择文章、博客笔记或馆藏。');
    if (!statuses.has(status)) fail('请选择存草稿、立即发布或定时发布。');
    if (caps.loaded && !caps.superuser) {
      const canAdd = caps.canAddPosts ?? caps.canEditPosts;
      if (!(row.remote_id ? caps.canEditPosts : canAdd)) fail(row.remote_id ? '当前账号没有修改文章的权限。' : '当前账号没有新增文章的权限。', 403, 'FORBIDDEN');
      if (status !== 'draft' && !caps.canPublish) fail('当前账号没有发布权限，请先保存为草稿。', 403, 'FORBIDDEN');
    }
    const categoryId = target(repo, 'category', input.categoryId === undefined ? row.category_id : input.categoryId, '分类');
    if (kind !== 'library' && input.libraryBookId != null && input.libraryBookId !== '') fail('只有馆藏文章可以关联书目。');
    const libraryBookId = kind === 'library' ?
      target(repo, 'library_book', input.libraryBookId === undefined ? row.library_book_id : input.libraryBookId, '书目') : null;
    if (!row.title.trim()) fail('请先填写标题。');
    validateText(row.title, 140, '标题');
    validateText(row.body, 200000, '正文');
    if (status !== 'draft' && !row.body.trim()) fail('正文为空，请补充内容或先存为草稿。');
    if (hasLocalLinks(row.body)) fail('正文有只能在本机打开的附件或链接，请换成博客可访问的地址后再提交。');
    const excerpt = input.excerpt === undefined ? row.excerpt : input.excerpt;
    let slug = input.slug === undefined ? row.slug : input.slug;
    validateText(excerpt, 300, '摘要');
    validateText(slug, 100, '链接别名');
    slug = slug.trim();
    if (slug && !/^[\p{L}\p{M}\p{N}\p{Pc}\u200c\u200d-]+$/u.test(slug)) fail('链接别名只能含文字、数字、下划线或连字符。');
    const retryingCreate = row.remote_type === 'post' && !row.remote_id && row.slug === slug &&
      repo.db.get("SELECT 1 FROM sync_outbox WHERE subject_key=? AND op='upsert' AND remote_id IS NULL", 'note:' + id);
    if (slug && !retryingCreate && repo.db.get("SELECT 1 FROM notes WHERE remote_type='post' AND id<>? AND slug=? AND pending_delete=0", id, slug)) {
      fail('链接别名已被其他文章使用，请更换或留空。');
    }
    for (const key of ['pinned', 'allowComments']) {
      if (input[key] !== undefined && typeof input[key] !== 'boolean') fail('请检查置顶和评论设置。');
    }
    let publishAt = null;
    if (status === 'scheduled') {
      const time = input.publishAt === undefined ? row.publish_at : input.publishAt;
      if (typeof time !== 'string' || !/(Z|[+-]\d\d:\d\d)$/i.test(time) || !(Date.parse(time) > Date.now())) {
        fail('定时发布需要填写未来的日期与时间。');
      }
      publishAt = new Date(time).toISOString();
    } else if (status === 'published' && row.remote_id) {
      const confirmed = parseJson(row.base_json, {});
      const originalDate = confirmed.publish_at || row.publish_at;
      if ((confirmed.status || row.status) === 'published' && originalDate && Date.parse(originalDate) <= Date.now()) publishAt = originalDate;
    }
    const metadata = { kind, status, categoryId, libraryBookId, publishAt, slug, excerpt,
      pinned: input.pinned ?? !!row.pinned, allowComments: input.allowComments ?? row.allow_comments !== 0 };
    const current = repo.serializeNote(row);
    // Preserve the idempotency key on retries. A clean no-op must not create a blog revision.
    if (row.remote_type && !conflict && fields.every(k => current[k] === metadata[k]) &&
        (!row.dirty || repo.db.get('SELECT 1 FROM sync_outbox WHERE subject_key=?', 'note:' + id))) return current;
    return repo.updateNote(id, { ...metadata, syncToBlog: true, expectedLocalRev: row.local_rev }, { publication: true });
  });
}
