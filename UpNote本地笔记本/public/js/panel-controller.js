import { api, downloadExport, rawFileRequest } from './api.js';
import { escapeHtml, formatDate, formatSize, copyText, downloadBlob, uid } from './utils.js';
import { RECORD_SCHEMAS } from './views/records.js';

export async function ensurePostOptions(ctx, force = false) {
  const state = ctx.state;
  if (!force && state.postOptionsLoadedAt && Date.now() - state.postOptionsLoadedAt < 20000) return state.postOptions || [];
  try {
    const notes = [];
    for (;;) {
      const res = await api('/notes', { query: { view: 'blog', limit: 500, offset: notes.length, sort: 'updated_desc' } });
      if (!res.items?.length) break;
      notes.push(...res.items);
      if (notes.length >= (res.total ?? notes.length)) break;
    }
    state.postOptions = notes.filter((n) => n.remoteType === 'post' && n.remoteId !== null && n.remoteId !== undefined)
      .map((n) => ({ id: n.id, remoteId: n.remoteId, title: n.title || '无标题' }));
    state.postOptionsLoadedAt = Date.now();
  } catch (_) { /* keep cached */ }
  return state.postOptions || [];
}

export async function loadRecords(ctx, { keepDraft = false } = {}) {
  const state = ctx.state;
  const type = state.recordType;
  state.rec.type = type;
  state.rec.loading = true;
  state.rec.error = '';
  ctx.renderPanel({ preserve: false });
  try {
    // 本地服务一次只返回一页记录。用已经收到的条数作为下一页起点，避免列表超过一页时漏掉后面的项。
    const records = [];
    for (;;) {
      const res = await api('/records', { query: { type, limit: 500, offset: records.length } });
      if (state.recordType !== type) return;
      const page = res.items || [];
      records.push(...page);
      if (page.length === 0 || records.length >= (res.total ?? records.length)) break;
    }
    state.rec.items = records;
    state.rec.total = records.length;
    if (type === 'home_tools' && (!keepDraft || !state.rec.homeDraft)) {
      const first = state.rec.items[0];
      state.rec.homeDraft = first ? JSON.parse(JSON.stringify(first.data || {})) : null;
    }
    if (['home_tools', 'comment', 'reader_progress', 'project'].includes(type)) {
      await ensurePostOptions(ctx, true);
    }
  } catch (err) {
    if (state.recordType !== type) return;
    state.rec.error = `加载记录失败：${err.message}`;
    state.rec.items = [];
  } finally {
    if (state.recordType === type) {
      state.rec.loading = false;
      if (state.activePanel === 'records') ctx.renderPanel({ preserve: true });
    }
  }
}

function getRecordById(state, id) {
  return (state.rec.items || []).find((r) => r.id === id);
}

function readRecordForm(form, type, editing) {
  const rec = editing?.record;
  const original = rec ? (rec.data || {}) : {};
  if (form.dataset.jsonMode === '1' || type === 'version' || type === 'editor_draft' || (type === 'navigation')) {
    if (type === 'version' || type === 'editor_draft') return null;
    const raw = form.elements.namedItem('__json')?.value || '{}';
    let parsed;
    try { parsed = JSON.parse(raw); } catch (err) { throw new Error(`JSON 格式错误：${err.message}`); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('data 必须是 JSON 对象（{ ... }）');
    return { ...original, ...parsed };
  }
  const schema = RECORD_SCHEMAS[type];
  const data = { ...original };
  if (schema) {
    for (const f of schema.fields) {
      const el = form.elements.namedItem(f.name);
      if (!el) continue;
      if (f.type === 'checkbox') data[f.name] = Boolean(el.checked);
      else if (f.type === 'number') data[f.name] = el.value === '' ? 0 : Number(el.value);
      else data[f.name] = el.value;
    }
  }
  if (type === 'redirect' && (!data.target.startsWith('/') || data.target.startsWith('//'))) {
    throw new Error('请输入以 / 开头的完整站内路径。');
  }
  if (type === 'site_presentation' && data.title_template &&
      (!data.title_template.includes('{title}') || !data.title_template.includes('{site}'))) {
    throw new Error('页面标题模板需要同时包含 {title} 和 {site}。');
  }
  if (data.order !== undefined && ['link','project'].includes(type) && (!Number.isSafeInteger(data.order) || data.order<0)) {
    throw new Error('排序需要填写非负整数。');
  }
  return data;
}

async function resolveActionOffline(ctx, payload, label) {
  const res = await api('/online-action', { method: 'POST', body: { ...payload, queueIfOffline: true } });
  if (res?.queued) ctx.showToast(`${label}已排队，联网后执行`);
  return res;
}

async function resolveConflictByStrategy(ctx, id, strategy, data, fallbackNoteId = '') {
  const state = ctx.state;
  try {
    const res = await api(`/conflicts/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: { strategy, ...(data !== undefined ? { data } : {}) },
    });
    if (!res || res.ok === false || res.pending === true) {
      throw Object.assign(new Error(res?.message || '处理请求尚未完成或仍与博客存在不一致，请稍后在列表中确认。'), { status: res?.pending ? 202 : 409, data: res || null });
    }
    ctx.showToast('已处理完成', 'success');
    await Promise.allSettled([
      ctx.bootstrap({ keepSelection: true }),
      ctx.loadConflicts(),
      ctx.loadNotes({ silent: true }),
    ]);
    if (state.activePanel === 'conflicts') ctx.renderPanel({ preserve: true });
    return true;
  } catch (err) {
    const code = err.data?.code || (err.status === 422 ? 'VALIDATION_ERROR' : err.status === 403 ? 'FORBIDDEN' : err.status === 503 ? 'OFFLINE' : '');
    ctx.showUploadErrorModal({
      message: err.data?.message || err.message || '处理上传报错时发生未知错误',
      code,
      status: err.status || 0,
      conflictId: err.data?.conflictId || id,
      noteId: err.data?.noteId || err.data?.note?.id || fallbackNoteId || '',
    });
    await ctx.loadConflicts();
    await ctx.refreshMeta();
    if (state.activePanel === 'conflicts') ctx.renderPanel({ preserve: true });
    return true;
  }
}

export async function handlePanelAction(action, el, ctx) {
  const state = ctx.state;
  const id = el.dataset.id;

  switch (action) {
    // Todo
    case 'refresh-todos': await ctx.loadTodos(); return true;
    case 'todo-open-note': await ctx.openNote(id); return true;

    // Conflicts
    case 'refresh-conflicts': await ctx.loadConflicts(); return true;
    case 'conflict-open-edit-note': {
      if (id) await ctx.openNoteForEdit(id);
      return true;
    }
    case 'conflict-retry-upload': {
      if (id && ctx.uploadNoteWithFeedback) await ctx.uploadNoteWithFeedback(id);
      return true;
    }
    case 'conflict-strategy': {
      const strategy = el.dataset.strategy;
      const item = (state.conflicts || []).find((x) => String(x.id) === String(id));
      const fallbackNoteId = item?.noteId || (String(item?.subjectKey || '').startsWith('note:') ? String(item.subjectKey).slice(5) : '');
      if (strategy === 'local' && !confirm('确定用本地当前内容覆盖博客上的这篇文章吗？博客旧版本会保留在博客历史版本中。若博客此刻又有新修改，会再次报错。')) return true;
      if (strategy === 'remote' && !confirm('确定用博客当前内容更新本地这篇笔记吗？你当前的本地版本会先自动存入本地历史，之后可在历史页找回。')) return true;
      if (strategy === 'reupload' && !confirm('将在博客新建一篇草稿，不会恢复或影响已删除的原文章。')) return true;
      if (strategy === 'deleteLocal' && !confirm('将断开该笔记与原博客文章的同步关联，本地文字完整保留为纯本地笔记。')) return true;
      return resolveConflictByStrategy(ctx, id, strategy, undefined, fallbackNoteId);
    }
    case 'conflict-merged': {
      const ta = document.querySelector(`[data-merge-body="${CSS.escape(id)}"]`);
      const body = ta ? ta.value : '';
      const item = (state.conflicts || []).find((x) => String(x.id) === String(id));
      const fallbackNoteId = item?.noteId || (String(item?.subjectKey || '').startsWith('note:') ? String(item.subjectKey).slice(5) : '');
      return resolveConflictByStrategy(ctx, id, 'merged', { body }, fallbackNoteId);
    }

    // Templates
    case 'refresh-templates': await ctx.loadTemplates(true); return true;
    case 'template-new': state.tplEditing = { name: '', title: '', body: '', kind: 'note', syncToBlog: false }; ctx.renderPanel(); return true;
    case 'template-edit': {
      const t = (state.templates || []).find((x) => x.id === id);
      if (t) { state.tplEditing = { ...t }; ctx.renderPanel(); }
      return true;
    }
    case 'template-cancel': state.tplEditing = null; ctx.renderPanel(); return true;
    case 'template-use': {
      const t = (state.templates || []).find((x) => x.id === id);
      if (t) { await ctx.createFromTemplate(t); }
      return true;
    }
    case 'template-delete': {
      if (!confirm('确定删除此模板吗？（不会删除已创建的笔记）')) return true;
      try {
        await api(`/templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
        ctx.showToast('模板已删除', 'success');
        await ctx.loadTemplates(true);
      } catch (err) { ctx.showToast(`删除模板失败：${err.message}`, 'error'); }
      return true;
    }

    // Import / Export
    case 'import-pick-files': {
      const input = document.querySelector('#import-file-input');
      if (input) input.click();
      return true;
    }
    case 'import-show-imported': {
      const ids = (state.importResult?.imported || []).map((x) => x.id).filter(Boolean);
      if (ids.length === 1) { await ctx.openNote(ids[0]); return true; }
      state.selectedIds = new Set(ids);
      state.batchMode = true;
      ctx.setView('all', null, '全部笔记（导入项已勾选）');
      ctx.showToast(`已将 ${ids.length} 篇导入笔记加入多选，可点“导出选中”`, 'info');
      return true;
    }
    case 'copy-text': {
      const ok = await copyText(el.dataset.text || '');
      ctx.showToast(ok ? '已复制到剪贴板' : '复制失败，请手动全选复制', ok ? 'success' : 'error');
      return true;
    }

    // Records generic
    case 'records-refresh': await loadRecords(ctx, { keepDraft: action !== 'records-refresh' }); return true;
    case 'records-new': {
      const type = state.recordType;
      state.rec.editing = { id: null, record: null, isCommentNew: type === 'comment' };
      ctx.renderPanel();
      return true;
    }
    case 'records-edit': {
      const rec = getRecordById(state, id);
      if (rec) { state.rec.editing = { id: rec.id, record: rec }; ctx.renderPanel(); }
      return true;
    }
    case 'records-cancel-edit': state.rec.editing = null; ctx.renderPanel(); return true;
    case 'records-delete': {
      const rec = getRecordById(state, id);
      if (!rec) return true;
      const warn = state.recordType === 'comment'
        ? '永久删除此评论会连同它的所有回复一起从博客删除。确定继续吗？'
        : state.recordType === 'drive_file'
          ? '永久删除网盘文件会同时删除远端磁盘文件且不可恢复。确定继续吗？'
          : state.recordType === 'library_book' && rec.remoteId
            ? '此操作会删除博客上的书目、关联电子书和阅读进度。馆藏文章会保留并解除关联。确定继续吗？'
          : '确定删除此记录吗？远端记录将排队执行删除操作。';
      if (!confirm(warn)) return true;
      await api(`/records/${encodeURIComponent(rec.id)}/delete`, { method: 'POST', body: { confirm: true } });
      ctx.showToast('删除请求已处理', 'success');
      await ctx.refreshMeta();
      await loadRecords(ctx, { keepDraft: true });
      return true;
    }
    case 'project-sync': {
      try {
        el.disabled = true;
        ctx.showToast('正在同步 GitHub 项目数据…');
        await api('/online-action', { method: 'POST', body: { action: 'projectSync', id: Number(el.dataset.remoteId) } });
        ctx.showToast('GitHub 项目数据已同步', 'success');
        await loadRecords(ctx, { keepDraft: true });
      } catch (err) { ctx.showToast(`GitHub 同步失败（需联网）：${err.message}`, 'error'); }
      return true;
    }

    // Home tools
    case 'home-init': {
      const defaultData = {
        links: [], search_mode: 'all', default_engine: 'baidu', layout: 'A', rotation: 'manual', modules: [], series: [],
      };
      const created = await api('/records', { method: 'POST', body: { type: 'home_tools', data: defaultData } });
      state.rec.homeDraft = JSON.parse(JSON.stringify(created.data || defaultData));
      ctx.showToast('已初始化本地首页工具配置（待同步到博客）', 'success');
      await loadRecords(ctx, { keepDraft: true });
      return true;
    }
    case 'home-tab': state.rec.homeTab = el.dataset.tab; ctx.renderPanel({ preserve: true }); return true;
    case 'home-add-series': {
      const d = state.rec.homeDraft;
      if (!d) return true;
      if (!Array.isArray(d.series)) d.series = [];
      d.series.push({ name: '新专栏', slug: `series-${Date.now().toString(36)}`, intro: '', post_ids: [] });
      ctx.renderPanel();
      return true;
    }
    case 'home-move-series': {
      const arr = state.rec.homeDraft?.series || [];
      const i = Number(el.dataset.index); const j = i + Number(el.dataset.dir);
      if (j >= 0 && j < arr.length) { [arr[i], arr[j]] = [arr[j], arr[i]]; ctx.renderPanel(); }
      return true;
    }
    case 'home-del-series': {
      const arr = state.rec.homeDraft?.series || [];
      const i = Number(el.dataset.index);
      if (arr[i] && confirm(`删除专栏「${arr[i].name}」？（只删除专栏编排，不删除文章本身）`)) { arr.splice(i, 1); ctx.renderPanel(); }
      return true;
    }
    case 'home-add-chapter': {
      const si = Number(el.dataset.si);
      const sel = document.querySelector(`[data-chapter-select="${si}"]`);
      const numInput = document.querySelector(`[data-chapter-id="${si}"]`);
      const raw = (sel && sel.value) ? sel.value : (numInput ? numInput.value : '');
      const pid = Number(raw);
      if (!Number.isInteger(pid) || pid <= 0) { ctx.showToast('请选择或输入有效的博客文章数字 ID', 'error'); return true; }
      const series = state.rec.homeDraft?.series?.[si];
      if (series) {
        if (!Array.isArray(series.post_ids)) series.post_ids = [];
        if (series.post_ids.map(Number).includes(pid) && !confirm('此文章已在该专栏章节中，仍要再次添加吗？')) return true;
        series.post_ids.push(pid);
        ctx.renderPanel();
      }
      return true;
    }
    case 'home-move-chapter': {
      const arr = state.rec.homeDraft?.series?.[Number(el.dataset.si)]?.post_ids;
      const i = Number(el.dataset.ci); const j = i + Number(el.dataset.dir);
      if (arr && j >= 0 && j < arr.length) { [arr[i], arr[j]] = [arr[j], arr[i]]; ctx.renderPanel(); }
      return true;
    }
    case 'home-del-chapter': {
      const arr = state.rec.homeDraft?.series?.[Number(el.dataset.si)]?.post_ids;
      const i = Number(el.dataset.ci);
      if (arr) { arr.splice(i, 1); ctx.renderPanel(); }
      return true;
    }
    case 'home-add-link': {
      const d = state.rec.homeDraft;
      if (!d) return true;
      if (!Array.isArray(d.links)) d.links = [];
      if (d.links.length >= 30) { ctx.showToast('首页快捷链接最多 30 项', 'error'); return true; }
      d.links.push({ label: '新链接', url: 'https://', group: '', members: false, health: '' });
      ctx.renderPanel();
      return true;
    }
    case 'home-move-link': {
      const arr = state.rec.homeDraft?.links || [];
      const i = Number(el.dataset.index); const j = i + Number(el.dataset.dir);
      if (j >= 0 && j < arr.length) { [arr[i], arr[j]] = [arr[j], arr[i]]; ctx.renderPanel(); }
      return true;
    }
    case 'home-del-link': {
      const arr = state.rec.homeDraft?.links || [];
      arr.splice(Number(el.dataset.index), 1);
      ctx.renderPanel();
      return true;
    }
    case 'home-save': {
      const d = state.rec.homeDraft;
      if (!d) return true;
      for (const s of (d.series || [])) {
        if (!s.slug || !/^[a-z0-9-]+$/.test(s.slug)) {
          ctx.showToast(`专栏「${s.name || ''}」的 slug 不合法：只允许小写字母、数字和连字符（[a-z0-9-]+）`, 'error', 6000);
          return true;
        }
        s.post_ids = (s.post_ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
      }
      const existing = state.rec.items[0];
      const merged = { ...(existing?.data || {}), ...d };
      if (existing) await api(`/records/${encodeURIComponent(existing.id)}`, { method: 'PUT', body: { data: merged } });
      else await api('/records', { method: 'POST', body: { type: 'home_tools', data: merged } });
      ctx.showToast('首页工具与专栏配置已保存到本地并加入同步队列', 'success');
      await ctx.refreshMeta();
      await loadRecords(ctx, { keepDraft: true });
      return true;
    }

    // Comments
    case 'comment-filter-tab': state.rec.commentTab = el.dataset.status; state.rec.statusFilter = 'all'; ctx.renderPanel(); return true;
    case 'comment-set-status': {
      const rec = getRecordById(state, id);
      if (!rec) return true;
      const data = { ...(rec.data || {}), status: el.dataset.status };
      // 乐观更新后重新拉取
      rec.data = data;
      ctx.renderPanel();
      await api(`/records/${encodeURIComponent(rec.id)}`, { method: 'PUT', body: { data } });
      ctx.showToast('审核状态已保存并排队同步', 'success');
      await loadRecords(ctx, { keepDraft: true });
      return true;
    }
    case 'comment-reply': {
      const rec = getRecordById(state, id);
      const ta = document.querySelector(`[data-reply-input="${CSS.escape(id)}"]`);
      const body = (ta?.value || '').trim();
      if (!rec || !body) { ctx.showToast('请输入回复正文', 'error'); return true; }
      const cid = Number(rec.remoteId || rec.data?.id);
      if (!cid) { ctx.showToast('该评论尚无远端 ID，请等待同步后再回复', 'error'); return true; }
      el.disabled = true;
      try {
        await resolveActionOffline(ctx, { action: 'commentReply', commentId: cid, body }, '评论回复');
        if (ta) { ta.value = ''; delete ta.dataset.panelEdited; }
        ctx.showToast('回复已提交', 'success');
        if (state.desktopPanel) await loadRecords(ctx, { keepDraft: true });
        else setTimeout(() => loadRecords(ctx, { keepDraft: true }), 800);
      } catch (err) { ctx.showToast(`回复失败：${err.message}`, 'error'); el.disabled = false; }
      return true;
    }
    case 'comment-withdraw': {
      const rec = getRecordById(state, id);
      if (!rec) return true;
      if (!confirm('确定撤回你本人发布的这条评论吗？')) return true;
      try {
        await resolveActionOffline(ctx, { action: 'commentWithdraw', postId: Number(rec.data?.post_id), commentId: Number(rec.remoteId || rec.data?.id) }, '撤回评论');
        await loadRecords(ctx, { keepDraft: true });
      } catch (err) { ctx.showToast(`撤回失败（仅本人评论可撤回）：${err.message}`, 'error'); }
      return true;
    }
    case 'open-post-by-remote': {
      const rid = el.dataset.remoteId;
      const found = (state.postOptions || []).find((p) => String(p.remoteId) === String(rid));
      if (found) { await ctx.openNote(found.id); return true; }
      try {
        const res = await api('/notes', { query: { q: '', view: 'all', limit: 1000 } });
        const note = (res.items || []).find((n) => String(n.remoteId) === String(rid) && n.remoteType === 'post');
        if (note) await ctx.openNote(note.id);
        else ctx.showToast('本地尚未找到该文章镜像，请先同步或检查远端 ID', 'info');
      } catch (err) { ctx.showToast(err.message, 'error'); }
      return true;
    }

    // Reader progress
    case 'reader-tab': state.rec.readerTab = el.dataset.tab; ctx.renderPanel(); return true;
    case 'reader-cancel': {
      if (!confirm('确定取消此条读者状态记录吗？（同步到博客对应收藏/稍后读移除）')) return true;
      await api(`/records/${encodeURIComponent(id)}/delete`, { method: 'POST', body: { confirm: true } });
      await loadRecords(ctx, { keepDraft: true });
      return true;
    }

    // Drive files
    case 'drive-pick-file': document.querySelector('#drive-file-input')?.click(); return true;
    case 'drive-cache': {
      el.disabled = true;
      try {
        const res = await api(`/drive/${encodeURIComponent(el.dataset.remoteId)}/cache`, { method: 'POST', body: {} });
        ctx.showToast(`已下载到本地附件：${res.attachment?.name || ''}（可在“附件库”查看）`, 'success', 5000);
      } catch (err) { ctx.showToast(`下载缓存失败：${err.message}`, 'error'); }
      return true;
    }
    case 'drive-share': {
      const revoke = el.dataset.revoke === '1';
      try {
        el.disabled = true;
        const res = await api('/online-action', { method: 'POST', body: { action: 'driveShare', id: Number(el.dataset.remoteId), revoke } });
        if (revoke) ctx.showToast('已撤销该文件分享', 'success');
        else if (res.shareUrl) {
          state.rec.shareLinks[id] = res.shareUrl;
          await copyText(res.shareUrl);
          ctx.showToast('已生成 7 天分享链接并复制到剪贴板', 'success');
        } else ctx.showToast('分享状态已更新', 'success');
        await loadRecords(ctx, { keepDraft: true });
      } catch (err) { ctx.showToast(`网盘分享操作失败：${err.message}`, 'error'); }
      return true;
    }

    // Attachments
    case 'refresh-attachments': await ctx.loadAttachments(); return true;
    case 'att-pick-upload': document.querySelector('#att-upload-input')?.click(); return true;
    case 'att-open-raw': {
      const href = `/local-api/attachments/${encodeURIComponent(id)}/raw`;
      if (!state.desktopPanel) window.open(href, '_blank', 'noopener');
      else {
        const file = state.attachments.find(item => item.id === id);
        if (file?.mime?.startsWith('image/') && file.mime !== 'image/svg+xml') {
          state.modal = { type: 'image', src: href, title: file.name };
          ctx.renderModal();
        } else {
          const link = document.createElement('a');
          link.href = href;
          link.download = file?.name || '附件';
          link.click();
        }
      }
      return true;
    }
    case 'att-insert-current': {
      const isImage = (el.dataset.mime || '').startsWith('image/');
      const md = isImage ? `![${el.dataset.name}](attachment://${id})` : `[${el.dataset.name}](attachment://${id})`;
      if (!state.currentId) { ctx.showToast('当前没有打开笔记。请先在编辑器中打开一篇笔记再插入，或直接复制 Markdown。', 'info'); return true; }
      ctx.insertIntoEditor(md);
      ctx.setViewKeepNote();
      ctx.showToast('已插入到当前笔记正文（将自动保存）', 'success');
      return true;
    }
    case 'att-copy-markdown': {
      const isImage = (el.dataset.mime || '').startsWith('image/');
      const md = isImage ? `![${el.dataset.name}](attachment://${id})` : `[${el.dataset.name}](attachment://${id})`;
      await copyText(md);
      ctx.showToast('已复制附件 Markdown 代码', 'success');
      return true;
    }
    case 'att-upload-drive': {
      el.disabled = true;
      try {
        const res = await api(`/attachments/${encodeURIComponent(id)}/upload-drive`, { method: 'POST', body: { share: true } });
        if (res.shareUrl) {
          await copyText(res.shareUrl);
          ctx.showInfoModal('附件已上传到博客网盘', `<p>远端网盘 ID：<code>${escapeHtml(res.remoteDriveId || '')}</code></p><p>7 天分享链接（已复制）：</p><input class="mono-input" style="width:100%" readonly value="${escapeHtml(res.shareUrl)}">`);
        } else ctx.showToast(`已上传到博客网盘（ID ${res.remoteDriveId || ''}）`, 'success');
        await ctx.loadAttachments();
      } catch (err) { ctx.showToast(`上传到网盘失败（附件仍保留在本机）：${err.message}`, 'error', 6000); }
      return true;
    }
    case 'att-delete': {
      if (!confirm('确定删除此本地附件文件吗？正文中的旧链接不会自动移除。')) return true;
      await api(`/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' });
      ctx.showToast('附件已删除', 'success');
      await ctx.loadAttachments();
      return true;
    }

    // Sync settings
    case 'sync-now': await ctx.syncNow(); return true;
    case 'refresh-sync-status': await ctx.refreshSyncStatus(); ctx.renderPanel({ preserve: true }); return true;
    case 'sync-unpair': {
      if (!confirm('解除配对只删除本机的登录令牌和同步连接，绝不会删除任何本地笔记。确定解除配对吗？')) return true;
      await api('/sync/unpair', { method: 'POST', body: {} });
      ctx.showToast('已解除配对（本地笔记完整保留）', 'success');
      await ctx.bootstrap({ keepSelection: true });
      ctx.renderPanel();
      return true;
    }

    // Backup & lock
    case 'backup-now': {
      el.disabled = true;
      ctx.showToast('正在生成全量本地备份…');
      try {
        const res = await api('/backup', { method: 'POST', body: {} });
        state.backupResult = `备份完成（${formatDate(res.createdAt || new Date())}）：${(res.files || []).length} 个备份文件已生成。`;
        await ctx.loadBackups();
      } catch (err) { ctx.showToast(`备份失败：${err.message}`, 'error'); }
      return true;
    }
    case 'refresh-backups': await ctx.loadBackups(); return true;
    case 'backup-restore': {
      const name = el.dataset.name; const mode = el.dataset.mode;
      if (mode === 'merge') {
        if (!confirm(`以“合并恢复”模式从备份「${name}」恢复？备份中的数据会合并进当前本地库。恢复前会自动再做一次安全备份。`)) return true;
      } else {
        if (!confirm(`警告：将以“覆盖本地库”模式用备份「${name}」覆盖当前本地数据库！（不会直接改动线上博客，但本地未同步改动可能被覆盖）确定吗？`)) return true;
        if (!confirm('请再次确认：覆盖本地库前系统会自动备份当前库。确定继续执行覆盖恢复吗？')) return true;
      }
      try {
        await api('/backup/restore', { method: 'POST', body: { name, mode, confirm: true } });
        ctx.showToast('备份恢复完成，正在重新加载本地数据…', 'success');
        await ctx.bootstrap({ keepSelection: false });
        await ctx.loadBackups();
        await ctx.loadNotes({ autoOpenFirst: true });
        ctx.renderPanel();
      } catch (err) { ctx.showToast(`恢复失败：${err.message}`, 'error', 6000); }
      return true;
    }
    case 'lock-now': {
      try {
        await api('/lock/lock', { method: 'POST', body: {} });
        ctx.showLockScreen();
      } catch (err) { ctx.showToast(`锁定失败（请确认已设置密码）：${err.message}`, 'error'); }
      return true;
    }

    // Share preview actions
    case 'share-preview-copy': {
      await copyText(el.dataset.url || '');
      ctx.showToast('预览链接已复制', 'success');
      return true;
    }
    case 'share-preview-insert': {
      const url = el.dataset.url;
      ctx.insertIntoEditor(`\n\n限时预览链接：${url}`);
      ctx.closeModal();
      ctx.setViewKeepNote();
      ctx.showToast('已插入到正文末尾', 'success');
      return true;
    }
    case 'share-preview-revoke': {
      if (!state.current?.remoteId || !confirm('确定撤销此预览链接吗？撤销后链接立即失效。')) return true;
      await api('/online-action', { method: 'POST', body: { action: 'sharePreviewRevoke', postId: Number(state.current.remoteId), id: el.dataset.id } });
      ctx.showToast('预览链接已撤销', 'success');
      await ctx.loadSharePreviews();
      if (state.modal?.type === 'share-preview') { state.modal.previews = state.sharePreviews || []; ctx.renderModal(); }
      ctx.renderDrawer?.();
      return true;
    }

    // Blog-centric browse panels
    case 'refresh-library-browse': await ctx.loadLibraryBrowse(); return true;
    case 'open-book-shelf': ctx.openBookShelf(el.dataset.bookId, el.dataset.bookTitle || ''); return true;
    case 'refresh-series-browse': await ctx.loadSeriesBrowse(); return true;
    case 'edit-series-layout': await ctx.openRecordsType('home_tools'); return true;
    case 'read-series': ctx.openSeriesView(el.dataset.slug, el.dataset.name || el.dataset.slug, el.dataset.intro || ''); return true;
    case 'series-subscribe': {
      const slug = el.dataset.slug;
      const subscribe = el.dataset.subscribe === '1';
      const rec = (state.seriesBrowse.progressItems || []).find((r) => r.data?.item === `series:${slug}`);
      const data = { ...(rec?.data || {}), item: `series:${slug}`, payload: subscribe, changed: Date.now() };
      if (rec) await api(`/records/${encodeURIComponent(rec.id)}`, { method: 'PUT', body: { data } });
      else await api('/records', { method: 'POST', body: { type: 'reader_progress', data: { item: `series:${slug}`, payload: subscribe } } });
      ctx.showToast(subscribe ? '已订阅该专栏（联网后同步到博客）' : '已取消订阅（联网后同步到博客）', 'success');
      await ctx.loadSeriesBrowse();
      return true;
    }
    case 'graph-scope': state.graph.scope = el.dataset.scope || 'public'; await ctx.loadGraph(); return true;
    case 'graph-refresh': await ctx.loadGraph(); return true;

    default:
      return false;
  }
}

export async function handlePanelSubmit(formName, form, submitter, ctx) {
  const state = ctx.state;
  switch (formName) {
    case 'record-save': {
      const type = state.recordType;
      if (type === 'comment') {
        const postId = Number(form.elements.namedItem('post_id').value);
        const parentId = Number(form.elements.namedItem('parent_id').value || 0);
        const body = form.elements.namedItem('body').value.trim();
        const name = form.elements.namedItem('name').value.trim();
        if (!postId || !body) { ctx.showToast('请填写文章 ID 和评论正文', 'error'); return true; }
        const data = { post_id: postId, body, status: 'pending' };
        if (parentId > 0) data.parent_id = parentId;
        if (name) data.name = name;
        await api('/records', { method: 'POST', body: { type: 'comment', data } });
        ctx.showToast('评论已保存本地并排队同步（默认待审核）', 'success');
      } else {
        const id = form.dataset.recordId;
        const data = readRecordForm(form, type, state.rec.editing);
        if (data === null) { ctx.showToast('该类型只读不可修改', 'info'); return true; }
        if (type === 'redirect' && !data.old_slug) throw new Error('请填写旧 slug');
        if (id) await api(`/records/${encodeURIComponent(id)}`, { method: 'PUT', body: { data } });
        else await api('/records', { method: 'POST', body: { type, data } });
        ctx.showToast(id ? '记录已保存并加入同步队列' : '已新建记录并加入同步队列（联网后自动同步到博客）', 'success');
      }
      state.rec.editing = null;
      await ctx.refreshMeta();
      await loadRecords(ctx, { keepDraft: false });
      return true;
    }
    case 'reader-new': {
      const kind = form.elements.namedItem('kind').value;
      let itemKey; let payload = true;
      if (kind === 'series') {
        const slug = form.elements.namedItem('seriesSlug').value.trim();
        if (!slug) throw new Error('请填写专栏 slug');
        itemKey = `series:${slug}`;
        payload = Boolean(form.elements.namedItem('payloadBool').checked);
      } else {
        const postId = Number(form.elements.namedItem('postId').value);
        if (!postId) throw new Error('请填写文章 ID');
        itemKey = `${kind}:${postId}`;
        if (kind === 'read') payload = { progress: Number(form.elements.namedItem('progress').value || 0) };
      }
      await api('/records', { method: 'POST', body: { type: 'reader_progress', data: { item: itemKey, payload, changed: Date.now() } } });
      ctx.showToast('读者状态已保存并排队同步', 'success');
      await loadRecords(ctx, { keepDraft: true });
      return true;
    }
    case 'reader-update-payload': {
      const recId = form.dataset.recordId;
      const rec = getRecordById(state, recId);
      const progress = Number(form.elements.namedItem('progress').value || 0);
      const old = rec?.data?.payload;
      const payload = (old && typeof old === 'object') ? { ...old, progress } : progress;
      await api(`/records/${encodeURIComponent(recId)}`, { method: 'PUT', body: { data: { ...(rec?.data || {}), payload, changed: Date.now() } } });
      ctx.showToast('阅读进度已更新', 'success');
      await loadRecords(ctx, { keepDraft: true });
      return true;
    }
    case 'template-save': {
      const id = form.dataset.templateId;
      const body = {
        name: form.elements.namedItem('name').value.trim(),
        title: form.elements.namedItem('title').value.trim(),
        kind: form.elements.namedItem('kind').value,
        syncToBlog: Boolean(form.elements.namedItem('syncToBlog').checked),
        body: form.elements.namedItem('body').value,
      };
      if (!body.name) throw new Error('请填写模板名称');
      if (id) await api(`/templates/${encodeURIComponent(id)}`, { method: 'PUT', body });
      else await api('/templates', { method: 'POST', body });
      state.tplEditing = null;
      ctx.showToast('模板已保存', 'success');
      await ctx.loadTemplates(true);
      return true;
    }
    case 'export-run': {
      const scope = form.elements.namedItem('scope').value;
      const format = form.elements.namedItem('format').value;
      const mode = submitter?.value || 'download';
      const payload = {
        format,
        combine: format === 'zip' ? false : Boolean(form.elements.namedItem('combine').checked),
        includeMetadata: Boolean(form.elements.namedItem('includeMetadata').checked),
        includeAttachments: Boolean(form.elements.namedItem('includeAttachments').checked),
      };
      if (scope === 'current') {
        if (!state.currentId) throw new Error('当前没有打开的笔记');
        payload.noteIds = [state.currentId];
      } else if (scope === 'selected') {
        if (!state.selectedIds.size) throw new Error('请先勾选笔记');
        payload.noteIds = Array.from(state.selectedIds);
      } else if (scope === 'notebook') {
        const nb = form.elements.namedItem('notebookId').value;
        if (!nb) throw new Error('请选择要导出的笔记本');
        payload.notebookId = nb;
      } else if (scope === 'view') {
        payload.view = state.clientFilter ? 'all' : state.view;
        if (state.blogOnly) payload.blogOnly = true;
        if (state.desktopPanel) payload.sort = state.view === 'series' ? 'series' :
          ['book', 'library'].includes(state.view) ? 'book_default' : state.sort;
        if (state.value !== null && state.value !== undefined && state.value !== '') payload.value = state.value;
        if (state.q) payload.q = state.q;
      } else {
        payload.view = 'all';
      }
      state.exportLoading = true;
      ctx.renderPanel();
      try {
        if (mode === 'folder') {
          payload.saveToFolder = true;
          const outDir = form.elements.namedItem('outputDir').value.trim();
          if (outDir) payload.outputDir = outDir;
          const res = await api('/export', { method: 'POST', body: payload });
          state.exportResultText = `已保存 ${res.count ?? 0} 个文件到目录：${res.directory}\n${(res.files || []).slice(0, 12).join('\n')}`;
          ctx.showToast(`导出完成：已保存到 ${res.directory}`, 'success', 6000);
        } else {
          const fname = await downloadExport(payload);
          state.exportResultText = `已生成并开始下载文件：${fname}`;
          ctx.showToast(`已开始下载：${fname}`, 'success');
        }
      } finally {
        state.exportLoading = false;
        if (state.activePanel === 'importExport') ctx.renderPanel();
      }
      return true;
    }
    case 'clip-save': {
      const url = form.elements.namedItem('url').value.trim();
      const title = form.elements.namedItem('title').value.trim();
      const selection = form.elements.namedItem('selection').value.trim();
      const notebookId = form.elements.namedItem('notebookId').value || undefined;
      const btn = form.querySelector('button[type="submit"]');
      if (btn) { btn.disabled = true; btn.textContent = '正在抓取 / 保存…'; }
      try {
        const body = { url, notebookId };
        if (title) body.title = title;
        if (selection) body.selection = selection;
        const note = await api('/clip', { method: 'POST', body });
        state.clipPrefill = { url: '', title: '', selection: '' };
        if (location.search.includes('clipUrl')) history.replaceState({}, '', location.pathname);
        ctx.showToast('网页剪藏已保存为纯本地笔记（不会自动发博客）', 'success');
        await ctx.bootstrap({ keepSelection: false });
        await ctx.openNote(note.id, { skipFlush: true });
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '抓取并保存为本地笔记'; }
      }
      return true;
    }
    case 'sync-pair-password': {
      const serverUrl = form.elements.namedItem('serverUrl').value.trim().replace(/\/$/, '');
      const username = form.elements.namedItem('username').value.trim();
      const password = form.elements.namedItem('password').value;
      const code = form.elements.namedItem('code').value.trim();
      const passInput = form.elements.namedItem('password');
      passInput.value = ''; // 立即清空页面上的密码字段，不落 localStorage
      ctx.showToast('正在登录博客并换取同步令牌（首次全量同步可能需要一些时间）…');
      await api('/sync/pair', { method: 'POST', body: { serverUrl, username, password, ...(code ? { code } : {}) } });
      ctx.showToast('配对成功！已保存加密令牌并开始同步', 'success', 6000);
      await ctx.bootstrap({ keepSelection: true });
      ctx.renderPanel();
      return true;
    }
    case 'sync-pair-token': {
      const serverUrl = form.elements.namedItem('serverUrl').value.trim().replace(/\/$/, '');
      const token = form.elements.namedItem('token').value.trim();
      await api('/sync/pair', { method: 'POST', body: { serverUrl, token } });
      form.elements.namedItem('token').value = '';
      ctx.showToast('令牌配对成功，开始同步', 'success');
      await ctx.bootstrap({ keepSelection: true });
      ctx.renderPanel();
      return true;
    }
    case 'sync-settings-save': {
      const serverUrl = form.elements.namedItem('serverUrl').value.trim().replace(/\/$/, '');
      const autoSync = Boolean(form.elements.namedItem('autoSync').checked);
      try {
        await api('/sync/settings', { method: 'PUT', body: { serverUrl, autoSync } });
      } catch (err) {
        if (err.status === 404) await api('/settings', { method: 'PUT', body: { serverUrl, autoSync } });
        else throw err;
      }
      ctx.showToast('同步设置已保存', 'success');
      await ctx.refreshSyncStatus();
      ctx.renderPanel();
      return true;
    }
    case 'lock-setup': {
      const currentPasscode = form.elements.namedItem('currentPasscode').value;
      const passcode = form.elements.namedItem('passcode').value;
      const passcode2 = form.elements.namedItem('passcode2').value;
      if (passcode.length < 4) throw new Error('密码至少 4 位');
      if (passcode !== passcode2) throw new Error('两次输入的新密码不一致');
      await api('/lock/setup', { method: 'POST', body: { passcode, ...(currentPasscode ? { currentPasscode } : {}) } });
      form.reset();
      ctx.showToast('密码已设置 / 更新成功', 'success');
      await ctx.loadLockStatus();
      ctx.renderPanel();
      return true;
    }
    case 'lock-enable': {
      const enabled = form.elements.namedItem('enabled').value === '1';
      const passcode = form.elements.namedItem('passcode').value;
      await api('/lock/enable', { method: 'POST', body: { enabled, passcode } });
      form.reset();
      ctx.showToast(enabled ? '已启用应用启动锁' : '已关闭应用启动锁', 'success');
      await ctx.loadLockStatus();
      ctx.renderPanel();
      return true;
    }
    default:
      return false;
  }
}

function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

export async function importFiles(fileList, ctx) {
  const files = Array.from(fileList || []);
  if (!files.length || stateBusy(ctx)) return;
  ctx.state.importing = true;
  ctx.state.importResult = null;
  ctx.renderPanel();
  let importedCount = 0; const imported = []; const skipped = [];
  try {
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      ctx.state.importProgress = `${i + 1} / ${files.length}：${file.name}`;
      ctx.renderPanel();
      try {
        const contentBase64 = await readAsBase64(file);
        const res = await api('/import', {
          method: 'POST',
          body: {
            filename: file.name,
            contentBase64,
            format: 'auto',
            notebookId: ctx.state.importNotebookId || undefined,
            syncEnabled: false,
          },
        });
        const list = res.imported || [];
        importedCount += (res.count ?? list.length ?? 0);
        imported.push(...list);
        for (const s of (res.skipped || [])) skipped.push(s);
      } catch (err) {
        skipped.push({ name: file.name, reason: err.message || String(err) });
      }
    }
    ctx.state.importResult = { count: importedCount, imported, skipped };
    ctx.showToast(`导入完成：成功 ${importedCount} 篇，跳过 ${skipped.length} 项（全部默认仅保存在本地）`, skipped.length ? 'info' : 'success', 6000);
    await ctx.refreshMeta();
  } finally {
    ctx.state.importing = false;
    ctx.state.importProgress = '';
    if (ctx.state.activePanel === 'importExport') ctx.renderPanel();
    if (ctx.state.activePanel === 'notes') await ctx.loadNotes({ silent: true });
  }
}

function stateBusy(ctx) { return Boolean(ctx.state.importing); }

export async function handleFileInputChange(el, ctx) {
  if (el.id === 'import-file-input') {
    const files = Array.from(el.files || []);
    el.value = '';
    await importFiles(files, ctx);
    return true;
  }
  if (el.id === 'att-upload-input') {
    const files = Array.from(el.files || []);
    el.value = '';
    for (const file of files) {
      try {
        await rawFileRequest(`/attachments?name=${encodeURIComponent(file.name)}`, file);
      } catch (err) { ctx.showToast(`上传附件 ${file.name} 失败：${err.message}`, 'error'); }
    }
    await ctx.loadAttachments();
    if (files.length) ctx.showToast(`已上传 ${files.length} 个附件到本地附件库`, 'success');
    return true;
  }
  if (el.id === 'drive-file-input') {
    const files = Array.from(el.files || []);
    el.value = '';
    if (!files.length) return true;
    ctx.state.rec.driveUploadStatus = `准备上传 ${files.length} 个文件到网盘…`;
    ctx.renderPanel();
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      ctx.state.rec.driveUploadStatus = `（${i + 1}/${files.length}）正在保存本地附件并上传「${f.name}」…`;
      ctx.renderPanel({ preserve: true });
      try {
        const attRes = await rawFileRequest(`/attachments?name=${encodeURIComponent(f.name)}`, f);
        const attId = attRes.attachment?.id;
        await api(`/attachments/${encodeURIComponent(attId)}/upload-drive`, { method: 'POST', body: { share: false } });
      } catch (err) {
        ctx.showToast(`文件「${f.name}」上传网盘中断（本地附件已保留）：${err.message}`, 'error', 7000);
      }
    }
    ctx.state.rec.driveUploadStatus = `本次网盘上传流程结束（${files.length} 个文件）。`;
    await loadRecords(ctx, { keepDraft: true });
    ctx.showToast('网盘上传流程已执行完毕（失败的文件仍保留在本地附件库）', 'info');
    return true;
  }
  if (el.id === 'pairing-file-input') {
    const file = el.files?.[0];
    el.value = '';
    if (!file) return true;
    try {
      const text = await file.text();
      const pairing = JSON.parse(text);
      if (!pairing || typeof pairing !== 'object' || !pairing.token) throw new Error('配对文件缺少 token 字段');
      const serverUrl = String(pairing.serverUrl || ctx.state.sync.serverUrl || 'http://wv3m3q.ccwu.cc:23232').replace(/\/$/, '');
      ctx.showToast('正在导入配对文件并验证令牌…');
      await api('/sync/pair', { method: 'POST', body: { serverUrl, token: pairing.token, pairing } });
      ctx.showToast('配对文件导入成功，开始同步！', 'success');
      await ctx.bootstrap({ keepSelection: true });
      ctx.renderPanel();
    } catch (err) {
      ctx.showToast(`导入配对文件失败：${err.message}`, 'error', 6000);
    }
    return true;
  }
  return false;
}
