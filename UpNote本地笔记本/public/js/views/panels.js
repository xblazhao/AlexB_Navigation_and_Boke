import { escapeHtml, formatDate, formatSize, uploadErrorCodeMeta } from '../utils.js';
import { personalTasks } from './tasks.js';

const KIND_OPTIONS = [['note', '笔记'], ['article', '文章'], ['library', '馆藏']];

export function renderActivePanel(state) {
  switch (state.activePanel) {
    case 'todos': return renderTodosPanel(state);
    case 'conflicts': return renderConflictsPanel(state);
    case 'templates': return renderTemplatesPanel(state);
    case 'importExport': return renderImportExportPanel(state);
    case 'attachments': return renderAttachmentsPanel(state);
    case 'syncSettings': return renderSyncSettingsPanel(state);
    case 'settings': return renderSettingsPanel(state);
    case 'backup': return renderBackupPanel(state);
    case 'onlineTools': return renderOnlineToolsPanel(state);
    case 'help': return renderHelpPanel(state);
    case 'libraryBrowse': return renderLibraryBrowsePanel(state);
    case 'seriesBrowse': return renderSeriesBrowsePanel(state);
    case 'graph': return renderGraphPanel(state);
    default: return '';
  }
}

function panelHeader(title, desc, actionsHtml = '') {
  return `<div class="panel-header"><div><h2>${escapeHtml(title)}</h2><p class="muted small">${escapeHtml(desc || '')}</p></div><div class="inline-actions">${actionsHtml}</div></div>`;
}

function renderTodosPanel(state) {
  const groups = new Map();
  for (const t of state.todos || []) {
    if (!state.todoShowCompleted && t.checked) continue;
    if (!groups.has(t.noteId)) groups.set(t.noteId, { noteId: t.noteId, title: t.noteTitle || '未命名笔记', items: [] });
    groups.get(t.noteId).items.push(t);
  }
  const incompleteCount = (state.todos || []).filter((t) => !t.checked).length;
  const markdown = `${panelHeader('笔记中的任务', '勾选后会写回原笔记。这里的内容不会加入独立待办清单。', `
    <label class="check-row small"><input type="checkbox" data-role="todo-show-completed" ${state.todoShowCompleted ? 'checked' : ''}> 显示已完成</label>
    `)}
    ${state.todosLoading ? '<div class="loading-state">正在汇总待办事项…</div>' : ''}
    <div class="todo-groups">
      ${!groups.size && !state.todosLoading ? '<div class="empty-state"><p>没有匹配的待办任务。</p><p class="muted small">在任意笔记中使用任务列表语法即可聚合到这里。</p><pre class="code-hint">- [ ] 写周报\n- [x] 已完成事项</pre></div>' : ''}
      ${Array.from(groups.values()).map((g) => `<section class="todo-group-card">
        <div class="todo-group-head"><button type="button" class="link-btn strong" data-action="todo-open-note" data-id="${escapeHtml(g.noteId)}">${escapeHtml(g.title)}</button><span class="muted small">${g.items.length} 项</span></div>
        ${g.items.map((t) => `<label class="todo-item-row ${t.checked ? 'is-done' : ''}">
          <input type="checkbox" data-todo-check="1" data-note-id="${escapeHtml(t.noteId)}" data-rev="${t.localRev}" data-line="${escapeHtml(t.line)}" ${t.checked ? 'checked' : ''}>
          <span>${escapeHtml(t.text || '')}</span>
        </label>`).join('')}
      </section>`).join('')}
    </div>`;
  return personalTasks(state, markdown, incompleteCount);
}

function conflictSideBlock(label, obj, { isRemote = false, missingText = '' } = {}) {
  const hasContent = obj && typeof obj === 'object' && Object.keys(obj).length > 0
    && !(isRemote && obj.deleted && obj.title === undefined && obj.body === undefined && obj.data === undefined);
  if (!hasContent) {
    return `<div class="conflict-side"><h4>${escapeHtml(label)}</h4><p class="muted small">${escapeHtml(missingText || (isRemote ? '博客端无此记录（可能已删除或尚未创建）' : '本机暂无对应对象快照'))}</p></div>`;
  }
  const src = obj.data && typeof obj.data === 'object' && obj.body === undefined && obj.title === undefined ? obj.data : obj;
  const bodyRaw = src.body;
  const isNoteLike = bodyRaw !== undefined || src.slug !== undefined || src.kind !== undefined || src.remoteId !== undefined;
  const bodyText = typeof bodyRaw === 'string' ? bodyRaw : JSON.stringify(bodyRaw ?? src, null, 2);
  return `<div class="conflict-side"><h4>${escapeHtml(label)}</h4>
    <div class="small"><strong>标题：</strong>${escapeHtml(src.title ?? cTitleFallback(obj))}</div>
    <div class="small muted">slug：<span class="mono">${escapeHtml(src.slug ?? '—')}</span>${src.status ? ` · 状态：${escapeHtml(src.status)}` : ''}</div>
    ${src.deleted ? '<p class="warn-text small">远端已标记删除（deleted=true）</p>' : ''}
    <pre class="conflict-body-pre">${escapeHtml(isNoteLike || typeof bodyRaw === 'string' ? bodyText : JSON.stringify(src, null, 2))}</pre>
  </div>`;
}

function cTitleFallback(obj) { return obj?.title ?? '—'; }

function conflictItemNoteId(c) {
  if (c.noteId) return String(c.noteId);
  const sk = String(c.subjectKey || '');
  return sk.startsWith('note:') ? sk.slice(5) : '';
}

function renderConflictsPanel(state) {
  const items = state.conflicts || [];
  const recent = state.recentResolved || [];
  const strategyText = (r) => {
    const s = r.strategy || r.resolution || r.action || '';
    const map = {
      'user-force-local': '以本地覆盖博客上传（用户确认）',
      'user-chose-remote': '采用博客版本更新本地（本地旧版已存历史）',
      'user-reupload-new-draft': '另发为新博客草稿（用户确认）',
      'user-merged': '按合并后的正文上传到博客（用户确认）',
      'user-detach-local': '保留在本地并解除同步（用户确认）',
      local: '以本地内容覆盖博客上传',
      remote: '采用博客版本更新本地',
      merged: '按合并后的正文上传',
      reupload: '另发为新博客草稿',
      deleteLocal: '保留在本地并解除同步',
    };
    return map[s] || (s ? String(s) : (r.message || '已处理'));
  };
  const desc = '本地修改始终先保存在本机，同步不会自动覆盖本地。上传到博客时若与博客版本不一致或不符合博客规则，会主动报错并保留双方内容，由你选择如何处理。';
  return `${panelHeader('上传报错与冲突处理', desc, `<button type="button" class="btn btn-sm" data-action="open-sync-failed">上传未成功笔记</button><button type="button" class="btn btn-sm" data-action="refresh-conflicts">刷新列表</button>`)}
    ${state.conflictsLoading ? '<div class="loading-state">正在加载未解决的上传报错…</div>' : ''}
    ${!items.length && !state.conflictsLoading ? '<div class="empty-state"><p>当前没有未解决的上传报错。</p><p class="muted small">本地修改均已保存在本机；若上传到博客与线上不一致或未通过规则校验，会在这里列出完整原因供你处理。</p></div>' : ''}
    <div class="conflict-list">
      ${items.map((c) => {
        const code = c.code || (c.type === 'remote_deleted' || c.type === 'not_found' ? 'NOT_FOUND' : 'VERSION_CONFLICT');
        const meta = uploadErrorCodeMeta(code, { context: 'panel' });
        const localObj = c.local || c.localData || {};
        const remoteObj = c.remote || c.remoteData || null;
        const localBody = typeof localObj?.body === 'string' ? localObj.body : '';
        const noteId = conflictItemNoteId(c);
        const focus = state.conflictFocusId;
        const focused = focus !== null && focus !== undefined && focus !== ''
          && (String(focus) === String(c.id) || (c.noteId && String(focus) === String(c.noteId)));
        let actionsHtml = '';
        if (code === 'VALIDATION_ERROR' || code === 'FORBIDDEN') {
          actionsHtml = `
            <p class="muted small conflict-code-tip">请根据上方博客原因修改本地字段（或检查权限）。修改保存后系统会自动重新上传；也可修改后立即点击重试。</p>
            <div class="conflict-actions-row">
              ${noteId ? `<button type="button" class="btn btn-sm btn-primary" data-action="conflict-open-edit-note" data-id="${escapeHtml(noteId)}">打开本地笔记修改</button>` : ''}
              ${noteId ? `<button type="button" class="btn btn-sm" data-action="conflict-retry-upload" data-id="${escapeHtml(noteId)}">重试上传</button>` : ''}
            </div>
            <details class="base-details"><summary>特殊情况下手动强制尝试</summary>
              <div class="conflict-actions-row"><button type="button" class="btn btn-xs btn-danger-outline" data-action="conflict-strategy" data-id="${escapeHtml(c.id)}" data-strategy="local">直接以本地内容覆盖尝试</button></div>
            </details>`;
        } else if (code === 'NOT_FOUND') {
          actionsHtml = `
            <div class="conflict-actions-row">
              <button type="button" class="btn btn-sm btn-primary" data-action="conflict-strategy" data-id="${escapeHtml(c.id)}" data-strategy="reupload">作为新博客草稿重新上传</button>
              <button type="button" class="btn btn-sm" data-action="conflict-strategy" data-id="${escapeHtml(c.id)}" data-strategy="deleteLocal">保留在本地并解除同步</button>
            </div>`;
        } else {
          actionsHtml = `
            <div class="conflict-actions-row">
              <button type="button" class="btn btn-sm btn-primary" data-action="conflict-strategy" data-id="${escapeHtml(c.id)}" data-strategy="local">以本地覆盖博客上传</button>
              <button type="button" class="btn btn-sm" data-action="conflict-strategy" data-id="${escapeHtml(c.id)}" data-strategy="remote">采用博客版本更新本地</button>
            </div>
            <div class="conflict-merge-box">
              <label class="field-label small">合并后的正文（确认无误后上传到博客）</label>
              <textarea class="merge-textarea" rows="8" data-merge-body="${escapeHtml(c.id)}">${escapeHtml(localBody)}</textarea>
              <div class="conflict-actions-row"><button type="button" class="btn btn-sm" data-action="conflict-merged" data-id="${escapeHtml(c.id)}">合并后上传</button></div>
            </div>`;
        }
        return `<article class="conflict-card ${focused ? 'is-highlighted' : ''}" id="conflict-card-${escapeHtml(c.id)}" data-conflict-id="${escapeHtml(c.id)}">
          <div class="section-head">
            <div><strong>${escapeHtml(c.title || localObj.title || remoteObj?.title || '未命名对象')}</strong> <span class="badge upload-error-badge ${escapeHtml(meta.cls)}">${escapeHtml(meta.label)}</span> <span class="badge">${escapeHtml(c.type || c.subjectKey || '')}</span></div>
            <span class="muted small">${escapeHtml(formatDate(c.createdAt))}</span>
          </div>
          ${c.message ? `<p class="conflict-error-message">${escapeHtml(c.message)}</p>` : ''}
          <div class="conflict-compare-grid">
            ${conflictSideBlock('本地待上传版本（保留在本机）', localObj, { missingText: '本机暂无对应正文快照' })}
            ${conflictSideBlock('博客当前版本', remoteObj, { isRemote: true, missingText: '博客端无此记录（可能已删除或尚未创建）' })}
          </div>
          ${c.base ? `<details class="base-details"><summary>查看共同基准版本 base（参考）</summary><pre class="conflict-body-pre">${escapeHtml(JSON.stringify(c.base, null, 2))}</pre></details>` : ''}
          ${actionsHtml}
          ${noteId ? `<div class="conflict-footer-links"><button type="button" class="btn btn-xs" data-action="open-linked-note" data-id="${escapeHtml(noteId)}">打开本地笔记</button></div>` : ''}
        </article>`;
      }).join('')}
    </div>
    <section class="recent-resolved-section">
      <h3>最近已处理的记录（用户主动选择）</h3>
      <p class="muted small">共 ${recent.length} 条。这里只记录由你主动选择处理方式的记录；若选择了覆盖或更新本地，失败原因会立即报错而不会标记为成功。</p>
      <div class="records-list">
        ${recent.map((r) => `<div class="record-card">
          <div class="record-card-main">
            <strong>${escapeHtml(r.title || r.noteTitle || '未命名对象')}</strong>
            <div class="small">${escapeHtml(strategyText(r))}</div>
            <div class="muted small">${escapeHtml(formatDate(r.createdAt || r.resolvedAt || r.time))}</div>
          </div>
          <div class="record-card-actions">
            ${r.preservedNoteId ? `<button type="button" class="btn btn-xs btn-primary" data-action="open-linked-note" data-id="${escapeHtml(r.preservedNoteId)}">打开保留笔记（${escapeHtml(r.preservedNoteTitle || '本地版本')}）</button>` : ''}
          </div>
        </div>`).join('') || '<div class="panel-card muted small">暂无用户主动处理的历史记录。</div>'}
      </div>
    </section>`;
}

function renderTemplatesPanel(state) {
  return `${panelHeader('模板库', '用模板创建的笔记先保存在本机。写好后可在编辑器内上传。', `<button type="button" class="btn btn-sm" data-action="refresh-templates">刷新</button><button type="button" class="btn btn-sm btn-primary" data-action="template-new">+ 新建模板</button>`)}
    ${state.tplEditing ? `<form data-form="template-save" class="record-edit-form card-box" data-template-id="${escapeHtml(state.tplEditing.id || '')}">
      <h3>${state.tplEditing.id ? '编辑模板' : '新建模板'}</h3>
      <label class="field-label">模板名称 name <input type="text" name="name" required value="${escapeHtml(state.tplEditing.name || '')}"></label>
      <label class="field-label">默认笔记标题 title <input type="text" name="title" value="${escapeHtml(state.tplEditing.title || '')}"></label>
      <label class="field-label">笔记类型 kind <select name="kind">${KIND_OPTIONS.map(([v, l]) => `<option value="${v}" ${state.tplEditing.kind === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="check-row"><input type="checkbox" name="syncToBlog" ${state.tplEditing.syncToBlog ? 'checked' : ''}> 新建后打开发布设置</label>
      <label class="field-label">模板正文 body（Markdown）<textarea name="body" rows="12" class="mono-textarea">${escapeHtml(state.tplEditing.body || '')}</textarea></label>
      <div class="inline-actions"><button type="submit" class="btn btn-primary">保存模板</button><button type="button" class="btn" data-action="template-cancel">取消</button></div>
    </form>` : ''}
    <div class="template-grid">
      ${state.templates.map((t) => `<article class="template-card">
        <div class="section-head"><strong>${escapeHtml(t.name || '未命名模板')}</strong>${t.builtin ? '<span class="badge">内置</span>' : ''}</div>
        <div class="small muted">类型：${escapeHtml(t.kind || 'note')} · ${t.syncToBlog ? '写作时打开发布设置' : '新建为纯本地笔记'} · 默认标题：${escapeHtml(t.title || '—')}</div>
        <pre class="template-preview">${escapeHtml((t.body || '').slice(0, 360))}</pre>
        <div class="inline-actions">
          <button type="button" class="btn btn-xs btn-primary" data-action="template-use" data-id="${escapeHtml(t.id)}">用此模板新建</button>
          <button type="button" class="btn btn-xs" data-action="template-edit" data-id="${escapeHtml(t.id)}">编辑</button>
          <button type="button" class="btn btn-xs btn-danger-outline" data-action="template-delete" data-id="${escapeHtml(t.id)}">删除</button>
        </div>
      </article>`).join('') || '<p class="muted pad">暂无模板。</p>'}
    </div>`;
}

function notebookSelectOptions(state, selected) {
  return `<option value="">（不指定笔记本）</option>${state.notebooks.filter((n) => n.source !== 'category').map((nb) => `<option value="${escapeHtml(nb.id)}" ${selected === nb.id ? 'selected' : ''}>${escapeHtml(nb.name)}</option>`).join('')}`;
}

export function buildBookmarklet(state) {
  const port = (state.appInfo && state.appInfo.port) || location.port || 27345;
  return 'javascript:(()=>{const u=location.href,t=document.title,s=window.getSelection().toString();location.href="http://127.0.0.1:' + port + '/?clipUrl="+encodeURIComponent(u)+"&clipTitle="+encodeURIComponent(t)+"&clipSel="+encodeURIComponent(s.slice(0,4000));})()';
}

function renderImportExportPanel(state) {
  const formats = [
    ['md', 'Markdown (.md)'], ['pdf', 'PDF'], ['docx', 'Word (.docx)'], ['html', 'HTML'], ['txt', '纯文本 (.txt)'], ['zip', 'ZIP 完整归档'],
  ];
  const bookmarklet = state.desktopPanel ? null : buildBookmarklet(state);
  const selected = !state.exportCurrent && state.selectedIds.size > 0;
  const supportsView = !['libraryCatalog','seriesCatalog'].includes(state.view);
  const current = state.currentId && (state.exportCurrent || (!selected && !supportsView));
  return `
    ${panelHeader('导入 / 导出与网页剪藏', '导出全部离线可用（支持 Markdown、PDF、Word 等）；导入与剪藏默认只存本地，绝不自动发到博客。', '')}
    <div class="import-export-grid">
      <section class="panel-card export-card">
        <h3>导出笔记</h3>
        <form data-form="export-run" class="stack-form">
          <label class="field-label">导出范围
            <select name="scope">
              <option value="current" ${current ? 'selected' : ''} ${state.currentId ? '' : 'disabled'}>当前笔记</option>
              <option value="selected" ${selected ? 'selected' : ''} ${state.selectedIds.size ? '' : 'disabled'}>选中的笔记（${state.selectedIds.size} 篇）</option>
              ${supportsView ? `<option value="view" ${current || selected ? '' : 'selected'}>当前筛选列表（${escapeHtml(state.viewLabel)}）</option>` : ''}
              <option value="notebook">指定笔记本</option>
              <option value="all">全部笔记</option>
            </select></label>
          <label class="field-label">指定笔记本（范围选 notebook 时生效）<select name="notebookId">${notebookSelectOptions(state, state.value)}</select></label>
          <label class="field-label">导出格式
            <select name="format">${formats.map(([v, l]) => `<option value="${v}" ${v === 'md' ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="check-row"><input type="checkbox" name="combine"> 多篇合并为一个文件（combine；ZIP 格式忽略此项）</label>
          <label class="check-row"><input type="checkbox" name="includeMetadata" checked> 包含元数据 frontmatter（标题/分类/日期等）</label>
          <label class="check-row"><input type="checkbox" name="includeAttachments" checked> 包含本地附件（导出到 Files/ 目录或嵌入文档）</label>
          <label class="field-label">保存到文件夹路径（可选，绝对路径；留空用默认“导出/时间戳”目录）<input type="text" name="outputDir" placeholder="例如 D:\\Notes\\Export"></label>
          <div class="inline-actions">
            <button type="submit" name="mode" value="download" class="btn btn-primary" ${state.exportLoading ? 'disabled' : ''}>${state.exportLoading ? '正在导出…' : '下载导出文件'}</button>
            <button type="submit" name="mode" value="folder" class="btn" ${state.exportLoading ? 'disabled' : ''}>保存到本地文件夹</button>
          </div>
        </form>
        ${state.exportResultText ? `<div class="result-box small">${escapeHtml(state.exportResultText)}</div>` : ''}
      </section>

      <section class="panel-card import-card">
        <h3>导入本地文件</h3>
        <p class="muted small">支持 .md / .markdown / .txt / .html / .htm / .doc / .docx / .zip（多 md 压缩包）/ .enex（Evernote）/ .json（本软件备份）。</p>
        <div class="import-drop-zone" data-import-drop="1" data-action="import-pick-files">
          <strong>点击选择文件</strong> 或将文件拖拽到此处（可多选）
          <input type="file" id="import-file-input" multiple accept=".md,.markdown,.txt,.html,.htm,.doc,.docx,.zip,.enex,.json" hidden>
        </div>
        <label class="field-label">导入到本地笔记本（可选）
          <select data-role="import-notebook">${notebookSelectOptions(state, state.importNotebookId)}</select></label>
        <p class="notice-small">导入的笔记默认只保存在本地（remoteType=null），不会自动发布到博客；如需发布，打开笔记后点击“同步到博客”。</p>
        ${state.importing ? `<div class="loading-state">正在导入：${escapeHtml(state.importProgress || '')}</div>` : ''}
        ${state.importResult ? `<div class="result-box">
          <strong>上次导入完成：成功 ${escapeHtml(state.importResult.count ?? state.importResult.imported?.length ?? 0)} 篇</strong>
          ${(state.importResult.skipped || []).length ? `<ul class="small">${state.importResult.skipped.map((s) => `<li>${escapeHtml(s.name || '')}：${escapeHtml(s.reason || '')}</li>`).join('')}</ul>` : ''}
          <button type="button" class="btn btn-xs" data-action="import-show-imported">查看导入笔记</button>
        </div>` : ''}
      </section>

      <section class="panel-card clip-card">
        <h3>网页剪藏</h3>
        <p class="muted small">粘贴网址抓取正文（离线或内网页面可粘贴选区正文直接保存），生成带来源链接的纯本地笔记。</p>
        <form data-form="clip-save" class="stack-form">
          <label class="field-label">网页 URL <input type="url" name="url" required value="${escapeHtml(state.clipPrefill.url || '')}" placeholder="https://example.com/article"></label>
          <label class="field-label">标题（可选）<input type="text" name="title" value="${escapeHtml(state.clipPrefill.title || '')}" placeholder="留空自动取网页标题"></label>
          <label class="field-label">选区 / 正文文本（可选；粘贴后优先使用，不再抓取）<textarea name="selection" rows="4">${escapeHtml(state.clipPrefill.selection || '')}</textarea></label>
          <label class="field-label">保存到笔记本<select name="notebookId">${notebookSelectOptions(state, state.importNotebookId)}</select></label>
          <button type="submit" class="btn btn-primary">抓取并保存为本地笔记</button>
        </form>
        ${bookmarklet ? `<details class="bookmarklet-box">
          <summary>浏览器书签栏剪藏工具（手动复制下方代码新建书签）</summary>
          <p class="muted small">在浏览器书签栏右键“添加书签”，网址栏粘贴下面这段代码。浏览网页时点击该书签，会自动跳到本地剪藏页并预填网址与选区。</p>
          <div class="inline-form"><input type="text" readonly value="${escapeHtml(bookmarklet)}" class="mono-input"><button type="button" class="btn btn-xs" data-action="copy-text" data-text="${escapeHtml(bookmarklet)}">复制</button></div>
        </details>` : ''}
      </section>
    </div>`;
}

function renderAttachmentsPanel(state) {
  return `${panelHeader('本地附件库', '附件保存在本机并可在 Markdown 中通过 attachment:// 引用；可显式上传到博客网盘换取远端文件 ID 或分享链接。', `
    <button type="button" class="btn btn-sm" data-action="refresh-attachments">刷新</button>
    <button type="button" class="btn btn-sm btn-primary" data-action="att-pick-upload">上传新附件</button>`)}
    <input type="file" id="att-upload-input" multiple hidden>
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>文件名</th><th>类型 / 大小</th><th>关联笔记</th><th>博客网盘</th><th>操作</th></tr></thead>
        <tbody>
          ${state.attachments.map((a) => `<tr>
            <td><strong>${escapeHtml(a.name)}</strong><div class="muted small mono">attachment://${escapeHtml(a.id)}</div></td>
            <td class="small">${escapeHtml(a.mime || '')}<br>${escapeHtml(formatSize(a.size))}</td>
            <td>${a.noteId ? `<button type="button" class="link-btn" data-action="open-linked-note" data-id="${escapeHtml(a.noteId)}">打开关联笔记</button>` : '<span class="muted small">—</span>'}</td>
            <td>${a.remoteDriveId ? `<span class="badge">已传网盘 #${escapeHtml(a.remoteDriveId)}</span>` : '<span class="muted small">仅本地</span>'}</td>
            <td class="table-actions">
              <button type="button" class="btn btn-xs" data-action="att-open-raw" data-id="${escapeHtml(a.id)}">预览/下载</button>
              <button type="button" class="btn btn-xs" data-action="att-insert-current" data-id="${escapeHtml(a.id)}" data-name="${escapeHtml(a.name)}" data-mime="${escapeHtml(a.mime || '')}">插入当前笔记</button>
              <button type="button" class="btn btn-xs" data-action="att-copy-markdown" data-id="${escapeHtml(a.id)}" data-name="${escapeHtml(a.name)}" data-mime="${escapeHtml(a.mime || '')}">复制 Markdown</button>
              <button type="button" class="btn btn-xs" data-action="att-upload-drive" data-id="${escapeHtml(a.id)}">上传到博客网盘</button>
              <button type="button" class="btn btn-xs btn-danger-outline" data-action="att-delete" data-id="${escapeHtml(a.id)}">删除附件</button>
            </td>
          </tr>`).join('') || '<tr><td colspan="5" class="muted pad">暂无附件。</td></tr>'}
        </tbody>
      </table>
    </div>`;
}

function renderSyncSettingsPanel(state) {
  const s = state.sync || {};
  const coverage = state.syncCoverage;
  const unconfirmed = (state.syncActionResults || []).filter(row => row.result?.unconfirmed);
  const noteCount = (kind) => coverage?.notes?.filter(row => row.kind === kind).reduce((total, row) => total + row.count, 0) || 0;
  const recordCount = (type) => coverage?.records?.find(row => row.type === type)?.count || 0;
  const serverUrl = s.serverUrl || state.appInfo.defaultServerUrl || 'http://wv3m3q.ccwu.cc:23232';
  const serverBase = serverUrl.replace(/\/$/, '');
  const stateLabels = { offline: '离线·本地可用', idle: '空闲（在线待命）', syncing: '同步中…', error: '同步异常', conflict: '存在冲突', synced: '已同步' };
  return `${panelHeader('博客同步', '', `<button type="button" class="btn btn-sm" data-action="refresh-sync-status">刷新状态</button>`)}
    <div class="settings-grid sync-settings-grid" data-paired="${s.configured ? 'yes' : 'no'}">
      <section class="panel-card sync-overview">
        <h3>当前同步状态</h3>
        <dl class="kv-list">
          <dt>配对状态</dt><dd>${s.configured ? '<span class="badge ok-badge">已配对</span>' : '<span class="badge">未配对</span>'}</dd>
          <dt>博客地址</dt><dd class="mono">${escapeHtml(serverUrl)}</dd>
          <dt>本机设备</dt><dd>${escapeHtml(s.deviceName || '—')}</dd>
          <dt>当前状态</dt><dd>${escapeHtml(stateLabels[s.state] || s.state || '—')}</dd>
          <dt>最后同步时间</dt><dd>${escapeHtml(formatDate(s.lastSyncAt))}</dd>
          <dt>最后核对时间</dt><dd>${escapeHtml(formatDate(s.lastRecheckAt))}</dd>
          <dt>待同步数</dt><dd>${escapeHtml(Math.max(0, (s.pendingCount || 0) - (s.reviewCount || 0)))}${s.actionPending ? `（在线动作排队 ${escapeHtml(s.actionPending)}）` : ''}</dd>
          ${s.reviewCount ? `<dt>待作者确认</dt><dd>${escapeHtml(s.reviewCount)} 篇，请在编辑器中提交修改</dd>` : ''}
          <dt>待处理冲突</dt><dd>${escapeHtml(s.errorCount ?? s.conflictCount ?? 0)}</dd>
          ${s.message || s.lastError ? `<dt>最近消息</dt><dd class="wrap-text">${escapeHtml(s.message || s.lastError)}</dd>` : ''}
        </dl>
        <div class="inline-actions wrap">
          <button type="button" class="btn btn-primary" data-action="sync-now" ${s.configured && !s.rechecking ? '' : 'disabled'}>立即同步</button>
          <button type="button" class="btn" data-action="sync-recheck" ${!s.configured || s.rechecking || state.syncRecheckBusy ? 'disabled' : ''}>${s.rechecking || state.syncRecheckBusy ? '正在核对…' : '重新核对博客内容'}</button>
          ${s.conflictCount ? '<button class="btn" data-action="open-upload-errors">查看冲突</button>' : ''}
        </div>
        <details class="sync-details" data-sync-section="device">
          <summary>设备详情</summary>
          <dl class="kv-list">
            <dt>设备 ID</dt><dd class="mono">${escapeHtml(s.deviceId || '—')}</dd>
            <dt>同步游标</dt><dd class="mono">${escapeHtml(String(s.cursor ?? '—'))}</dd>
            <dt>凭据保护</dt><dd>${escapeHtml(s.protection || '—')}</dd>
          </dl>
        </details>
      </section>

      ${coverage ? `<section class="panel-card sync-coverage">
        <h3>本机已同步内容</h3>
        <dl class="kv-list">
          <dt>文章 / 笔记</dt><dd>${noteCount('article')} / ${noteCount('note')}</dd>
          <dt>馆藏文章 / 书目</dt><dd>${noteCount('library')} / ${recordCount('library_book')}</dd>
          <dt>独立页面 / 关于我</dt><dd>${noteCount('page')} / ${noteCount('about')}</dd>
          <dt>分类 / 专栏</dt><dd>${recordCount('category')} / ${escapeHtml(coverage.seriesCount)}</dd>
          ${coverage.missingChapterReferences ? `<dt>本机不可见的专栏章节</dt><dd>${escapeHtml(coverage.missingChapterReferences)}</dd>` : ''}
        </dl>
      </section>` : ''}

      ${unconfirmed.length ? `<section class="panel-card">
        <h3>待核对的在线操作</h3>
        ${unconfirmed.map(row => `<details>
          <summary>${escapeHtml(row.action === 'commentReply' ? '评论回复' : '博客操作')} · ${escapeHtml(formatDate(row.createdAt))}</summary>
          <p>${escapeHtml(row.message)}</p>
          ${row.result.draft ? `<textarea class="full-width" rows="3" readonly aria-label="本地保留的回复正文">${escapeHtml(row.result.draft)}</textarea>` : ''}
        </details>`).join('')}
      </section>` : ''}

      <section class="panel-card pairing-options">
        <details data-sync-section="pair" ${!s.configured ? 'open' : ''}>
        <summary>${s.configured ? '重新配对或解除配对' : '连接博客'}</summary>
        <p><a href="${escapeHtml(serverBase)}/admin/blog/notebook-sync/" target="_blank" rel="noopener noreferrer">打开博客配对管理页 ↗</a></p>
        <h3>账号登录</h3>
        <form data-form="sync-pair-password" class="stack-form">
          <label class="field-label">博客地址<input type="text" name="serverUrl" value="${escapeHtml(serverUrl)}"></label>
          <label class="field-label">工作人员账号<input type="text" name="username" required autocomplete="username"></label>
          <label class="field-label">密码<input type="password" name="password" required autocomplete="off"></label>
          <label class="field-label">动态验证码（已开启两步验证时填写）<input type="text" name="code" inputmode="numeric" autocomplete="off"></label>
          <button type="submit" class="btn btn-primary">登录并配对</button>
        </form>

        <h3 class="mt">使用令牌配对</h3>
        <form data-form="sync-pair-token" class="stack-form">
          <label class="field-label">博客地址<input type="text" name="serverUrl" value="${escapeHtml(serverUrl)}"></label>
          <label class="field-label">同步令牌<input type="password" name="token" required autocomplete="off" placeholder="abn_…"></label>
          <button type="submit" class="btn">使用令牌配对</button>
        </form>

        <h3 class="mt">导入配对文件</h3>
        <p class="muted small">选择博客后台“本地笔记本同步”页面下载的 <code>upnote-pairing.json</code>。</p>
        <input type="file" id="pairing-file-input" accept=".json,application/json">
        ${s.configured ? '<p><button type="button" class="btn btn-danger-outline" data-action="sync-unpair">解除配对</button></p>' : ''}
        </details>
      </section>

      <section class="panel-card sync-preferences">
        <h3>同步设置</h3>
        <form data-form="sync-settings-save" class="stack-form">
          <label class="field-label">服务器地址
            <input type="text" name="serverUrl" value="${escapeHtml(serverUrl)}"></label>
          <p class="muted small">博客迁移到新地址后，请用同一账号在新地址重新配对。本机待同步内容会保留。</p>
          <label class="check-row"><input type="checkbox" name="autoSync" ${s.autoSync !== false && state.settings.autoSync !== false ? 'checked' : ''}> 开启自动同步</label>
          <button type="submit" class="btn btn-primary">保存同步设置</button>
        </form>
      </section>
    </div>`;
}

function renderSettingsPanel(state) {
  const s = state.settings || {};
  return `${panelHeader('应用与编辑器设置', '修改立即生效并保存到本地设置文件，所有打开的窗口共享。', `<button type="button" class="btn btn-sm" data-action="open-panel" data-panel="syncSettings">前往同步设置</button>`)}
    <div class="panel-card">
      <h3>本地 Markdown 文件</h3>
      <p class="small">普通笔记保存在 data/Markdown。修改已关联博客的外部文件时会保留为本地副本。加锁笔记不生成明文文件。</p>
      <button class="btn" data-action="open-folder">打开 Markdown 文件夹</button>
    </div>
    <div class="panel-card settings-card">
      <div class="settings-form two-col">
        <label class="field-label">外观主题
          <select data-setting="theme">
            ${[['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']].map(([v, l]) => `<option value="${v}" ${s.theme === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></label>
        <label class="field-label">正文字号（${escapeHtml(s.fontSize || 15)}px）
          <input type="range" min="13" max="20" step="1" data-setting="fontSize" value="${escapeHtml(s.fontSize || 15)}"></label>
        <label class="field-label">默认编辑器模式
          <select data-setting="editorMode">
            ${[['edit', '纯编辑'], ['split', '分屏'], ['preview', '纯预览']].map(([v, l]) => `<option value="${v}" ${s.editorMode === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></label>
        <label class="field-label">编辑区宽度
          <select data-setting="pageWidth">
            ${[['normal', '标准'], ['wide', '宽版'], ['full', '全宽']].map(([v, l]) => `<option value="${v}" ${s.pageWidth === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></label>
        <label class="field-label">本地历史保留数（0 为不限）
          <input type="number" min="0" max="1000" data-setting="historyLimit" value="${escapeHtml(s.historyLimit ?? 50)}"></label>
        <label class="field-label">默认列表排序
          <select data-setting="sort">
            ${[['updated_desc', '按更新时间（新→旧）'], ['updated_asc', '按更新时间（旧→新）'], ['created_desc', '按创建时间（新→旧）'], ['title_asc', '按标题排序']].map(([v, l]) => `<option value="${v}" ${s.sort === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></label>
        <label class="check-row"><input type="checkbox" data-setting="typewriter" ${s.typewriter ? 'checked' : ''}> 打字机模式（输入时让光标行保持居中）</label>
        <label class="check-row"><input type="checkbox" data-setting="focusModeDefault" ${s.focusModeDefault ? 'checked' : ''}> 启动时默认开启专注模式</label>
        <label class="check-row"><input type="checkbox" data-setting="spellcheck" ${s.spellcheck ? 'checked' : ''}> 开启拼写检查 spellcheck</label>
        <label class="check-row"><input type="checkbox" data-setting="moveCompletedTodos" ${s.moveCompletedTodos ? 'checked' : ''}> 勾选完成后将任务移到列表底部 moveCompletedTodos</label>
      </div>
    </div>`;
}

function renderBackupPanel(state) {
  const ls = state.lockStatus || {};
  return `${panelHeader('备份与恢复 / 密码锁', '本地数据自动每日备份一次并保留最近 10 份，也可随时手动备份。恢复只作用于本地数据库，不会直接改动线上博客。', `<button type="button" class="btn btn-sm" data-action="refresh-backups">刷新列表</button><button type="button" class="btn btn-sm btn-primary" data-action="backup-now">立即备份</button>`)}
    <div class="settings-grid">
      <section class="panel-card">
        <h3>本地备份列表</h3>
        <p class="muted small">备份保存在 <code>data/backups/</code>。从 JSON 恢复的笔记是本地副本。博客目录和后台记录由当前已配对的博客重新拉取，恢复前会生成 SQLite 快照。</p>
        ${state.backupsLoading ? '<div class="loading-state">加载中…</div>' : ''}
        ${state.backupResult ? `<div class="result-box small">${escapeHtml(state.backupResult)}</div>` : ''}
        <div class="backup-list">
          ${(state.backups || []).map((b) => `<div class="backup-row">
            <div><strong>${escapeHtml(b.name)}</strong><div class="muted small">${escapeHtml(formatSize(b.size))} · ${escapeHtml(formatDate(b.createdAt))}</div></div>
            <div class="inline-actions">
              <button type="button" class="btn btn-xs" data-action="backup-restore" data-name="${escapeHtml(b.name)}" data-mode="merge">合并恢复</button>
              <button type="button" class="btn btn-xs btn-danger-outline" data-action="backup-restore" data-name="${escapeHtml(b.name)}" data-mode="replace">覆盖本地库恢复</button>
            </div>
          </div>`).join('') || '<p class="muted small">暂无备份记录。</p>'}
        </div>
      </section>

      <section class="panel-card" id="password-lock-section">
        <h3>密码锁与应用启动锁</h3>
        <p class="muted small">当前状态：启用启动锁 = <strong>${ls.enabled ? '是' : '否'}</strong>；当前会话已解锁 = <strong>${ls.unlocked === false ? '否' : '是'}</strong>。应用锁是本机隐私保护（30 分钟滑动会话），不是磁盘文件加密。</p>
        <form data-form="lock-setup" class="stack-form">
          <h4>首次设置 / 修改密码</h4>
          <label class="field-label">当前密码（首次设置可留空）<input type="password" name="currentPasscode" autocomplete="off"></label>
          <label class="field-label">新密码（至少 4 位）<input type="password" name="passcode" required minlength="4" autocomplete="off"></label>
          <label class="field-label">确认新密码 <input type="password" name="passcode2" required minlength="4" autocomplete="off"></label>
          <button type="submit" class="btn btn-primary">保存密码</button>
        </form>
        <hr class="sep-line">
        <form data-form="lock-enable" class="stack-form">
          <h4>应用启动锁开关</h4>
          <label class="field-label">选择操作
            <select name="enabled">
              <option value="1" ${ls.enabled ? 'selected' : ''}>启用启动锁（每次启动需解锁）</option>
              <option value="0" ${!ls.enabled ? 'selected' : ''}>关闭启动锁</option>
            </select></label>
          <label class="field-label">当前密码 passcode（启用或验证身份时填写）<input type="password" name="passcode" autocomplete="off"></label>
          <div class="inline-actions"><button type="submit" class="btn">保存开关</button><button type="button" class="btn btn-danger-outline" data-action="lock-now">立即锁定应用</button></div>
        </form>
      </section>
    </div>`;
}

function renderOnlineToolsPanel(state) {
  const s = state.sync || {};
  const base = (s.serverUrl || state.appInfo.defaultServerUrl || 'http://wv3m3q.ccwu.cc:23232').replace(/\/$/, '');
  const links = [
    ['/admin/', '博客写作工作台 / 管理后台首页', '文章管理、在线写作与后台总览'],
    ['/admin/auth/', '用户与角色权限管理', '账号角色、模型权限分配（安全边界保留在服务端）'],
    ['/admin/password_change/', '修改登录密码 / 密码重置', '不复制密码哈希到本地'],
    ['/admin/blog/notebook-sync/', '本地笔记本配对与令牌管理', '签发/撤销 Bearer 同步令牌、查看在线设备'],
    ['/admin/library/upload/', '上传电子书', '在博客后台上传电子书。已有书目请在书目管理中选择对应的记录。'],
    ['/admin/operations/presentation/', '站点外观与展示配置', '站点公告/SEO 也可在本地“站点公告与 SEO”镜像编辑'],
    ['/account/center/', '用户中心与登录设备', '个人资料、TOTP 两步验证、登录设备撤销'],
    ['/account/subscriptions/', '订阅与通知设置', '邮件订阅、通知投递偏好'],
    ['/admin/operations/audit/', '安全与操作审计日志', '审计日志只读查询，保留在博客后台'],
    ['/admin/operations/backup/', '整站灾难备份与恢复演练', '整站数据库级恢复安全边界保留在服务端；本地库恢复请用“备份与恢复”'],
  ];
  return `${panelHeader('在线后台工具', `需要在默认浏览器中登录博客工作人员账号（${escapeHtml(base)}）。不适合离线编辑的权限、秘密与安全边界操作统一在博客后台完成。`, '')}
    <div class="link-cards-grid">
      ${links.map(([path, title, desc]) => `<a class="tool-link-card" href="${escapeHtml(base + path)}" target="_blank" rel="noopener noreferrer">
        <strong>${escapeHtml(title)} ↗</strong><span class="muted small">${escapeHtml(desc)}</span><span class="mono small muted">${escapeHtml(path)}</span>
      </a>`).join('')}
    </div>`;
}

function renderHelpPanel(state) {
  if (state.desktopPanel) {
    return `<div class="help-grid">
      <section class="panel-card"><h3>笔记与文档</h3>
        <p>点击「新建笔记」在本机写作。拖入 Markdown 文件会直接编辑原文件，点「存入笔记本」创建独立副本。</p>
        <p>在笔记列表里按住 Ctrl 或 Shift 单击可多选。通过「操作」进行批量整理和导出。</p>
        <p>点右上角的工具图标管理空间、附件、导入与导出。点「返回笔记」或按 Esc 回到原文。</p>
      </section>
      <section class="panel-card"><h3>博客同步</h3>
        <p>在编辑器点「上传到博客」，选择文章、笔记或馆藏，再选择博客分类。可以存草稿、公开发布或定时发布。</p>
        <p>博客草稿跟随同步设置。已发布和定时文章的改动会保存在本机，需要点击「提交修改」并确认后才会更新博客。</p>
        <p>点击「博客管理」展开分类、书目、专栏和评论等管理入口。遇到同步冲突时，可通过工具菜单核对两个版本。</p>
      </section>
      <section class="panel-card"><h3>快捷键</h3><table class="data-table shortcuts-table">
        <tr><td>Ctrl + N / Ctrl + O</td><td>新建笔记 / 打开文件</td></tr>
        <tr><td>Ctrl + S / Ctrl + Shift + S</td><td>保存 / 另存为</td></tr>
        <tr><td>Ctrl + L / Ctrl + F</td><td>搜索列表 / 查找正文</td></tr>
        <tr><td>Ctrl + B / Ctrl + I / Ctrl + K</td><td>粗体 / 斜体 / 链接</td></tr>
        <tr><td>Ctrl + P / Ctrl + Shift + O</td><td>预览 / 大纲</td></tr>
        <tr><td>Ctrl + Shift + P</td><td>打开或关闭发布设置</td></tr>
        <tr><td>Ctrl + /</td><td>即时排版与源码切换</td></tr>
        <tr><td>F8</td><td>专注模式</td></tr>
      </table></section>
    </div>`;
  }
  return `${panelHeader('使用帮助', 'UpNote 风格本地优先笔记本 —— 完全离线可用，联网后选择性双向同步。', '')}
    <div class="help-grid">
      <section class="panel-card"><h3>离线优先与同步边界</h3>
        <ul class="help-list">
          <li>新建笔记只保存在本机。写好后可点「上传到博客」选择内容类型、分类和发布方式。</li>
          <li>已上传的草稿、页面和站点介绍跟随同步设置。已发布或定时文章的正文改动需要在编辑器确认提交。</li>
          <li>未配对或离线时，编辑、搜索、历史、模板、导入导出和备份仍可使用。</li>
        </ul>
      </section>
      <section class="panel-card"><h3>回收站、归档、置顶与冲突</h3>
        <ul class="help-list">
          <li><strong>回收站</strong>：本地删除进本地回收站（trashed）；博客文章移入回收站会同步 <code>status='trash'</code>。彻底删除本地笔记不可恢复；远端彻底删除会从博客永久移除（需确认）。</li>
          <li><strong>归档</strong>：仅本地整理属性，不影响博客文章发布状态。</li>
          <li><strong>置顶</strong>：<code>pinned</code> 对应博客公开置顶；本地不想公开的标记请用“快速访问/书签”或“本地收藏”。</li>
          <li><strong>上传报错与处理</strong>：本地修改始终先保存在本机。上传若与线上版本不一致或未通过博客规则校验会主动报错，可对比后选择以本地覆盖博客上传、采用博客版本更新本地（旧版自动存本地历史）或合并后上传；博客端已删除时可另发新草稿或保留在本地并解除同步。</li>
        </ul>
      </section>
      <section class="panel-card"><h3>导入、导出与剪藏</h3>
        <ul class="help-list">
          <li>导出支持 Markdown（.md）、PDF、Word（.docx）、HTML、TXT、ZIP 归档；多篇可分文件打包 ZIP 或合并为一个文件。</li>
          <li>导出可下载到浏览器默认下载目录，也可保存到本机指定文件夹（附件放 Files/ 目录或嵌入文档）。</li>
          <li>导入支持 MD/TXT/HTML/DOC/DOCX/ENEX/ZIP/备份 JSON，默认全部为纯本地笔记。</li>
          <li>网页剪藏可粘贴 URL 抓取，或把书签栏工具拖到书签栏后一键剪藏网页选区。</li>
        </ul>
      </section>
      <section class="panel-card"><h3>快捷键</h3>
        <table class="data-table shortcuts-table">
          <tr><td><code>Ctrl/Cmd + K</code></td><td>全局快速跳转 / 命令面板（编辑器内为插入链接）</td></tr>
          <tr><td><code>Ctrl/Cmd + S</code></td><td>立即保存当前笔记</td></tr>
          <tr><td><code>Ctrl/Cmd + B</code></td><td>加粗（编辑器内）</td></tr>
          <tr><td><code>Ctrl/Cmd + I</code></td><td>斜体（编辑器内）</td></tr>
          <tr><td><code>Ctrl/Cmd + \`</code></td><td>行内代码（编辑器内）</td></tr>
          <tr><td><code>[[</code></td><td>输入双左方括号弹出内部笔记链接补全</td></tr>
          <tr><td><code>Tab</code></td><td>插入两空格缩进</td></tr>
          <tr><td><code>Enter</code></td><td>列表/任务行自动延续前缀，空列表项回车退出列表</td></tr>
          <tr><td><code>Esc</code></td><td>关闭弹窗/补全框，或退出专注模式</td></tr>
        </table>
      </section>
    </div>`;
}

const READING_STATUS_TEXT = { planned: '待读', reading: '在读', finished: '已读' };

export function renderLibraryBrowsePanel(state) {
  const lb = state.libraryBrowse || { books: [], articles: [], loading: false };
  const counts = new Map();
  for (const article of lb.articles || []) {
    if (!article.libraryBookId) continue;
    const id = String(article.libraryBookId);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return `${panelHeader('图书馆 / 馆藏书架', '与博客图书馆对应的书目列表。点击一本书进入该书馆藏正文列表（按博客顺序展示），正文关联书目会自动归类为馆藏文章。', `
    <button type="button" class="btn btn-sm" data-action="set-view" data-view="kind" data-value="library" data-label="全部馆藏文章">全部馆藏文章</button>
    <button type="button" class="btn btn-sm" data-action="refresh-library-browse">刷新书架</button>
    <button type="button" class="btn btn-sm btn-primary" data-action="open-records" data-type="library_book">管理书目</button>`)}
    ${lb.error ? `<div class="conflict-banner">${escapeHtml(lb.error)}</div>` : ''}
    ${lb.loading ? '<div class="loading-state">正在加载书目与馆藏正文…</div>' : ''}
    <div class="book-shelf-grid">
      ${(lb.books || []).map((rec) => {
        const b = rec.data || {};
        const rid = rec.remoteId ?? b.id;
        const count = counts.get(String(rid)) || 0;
        return `<article class="book-card">
          <div class="book-card-head"><strong>${escapeHtml(b.title || '未命名书目')}</strong><span class="badge">${escapeHtml(READING_STATUS_TEXT[b.reading_status] || b.reading_status || '待读')}</span></div>
          <div class="muted small">作者：${escapeHtml(b.author || '—')}</div>
          ${b.recommendation ? `<p class="small book-rec">${escapeHtml(b.recommendation)}</p>` : ''}
          <div class="muted small">馆藏正文篇数：${count} 篇 ${rec.dirty ? '<span class="badge badge-dirty">书目待同步</span>' : ''}</div>
          <div class="inline-actions mt-sm">
            ${rid !== undefined && rid !== null ? `<button type="button" class="btn btn-sm btn-primary" data-action="open-book-shelf" data-book-id="${escapeHtml(rid)}" data-book-title="${escapeHtml(b.title || '')}">进入书架（${count} 篇）</button>` : '<span class="muted small">书目尚未同步远端 ID</span>'}
            <button type="button" class="btn btn-xs" data-action="open-records" data-type="library_book">编辑书目</button>
          </div>
        </article>`;
      }).join('') || (!lb.loading ? '<div class="panel-card"><p>暂无语义书目（library_book）。</p><p class="muted small">如果已配对博客，请先联网同步拉取书目；或在“博客镜像与管理 → 书目 / 图书馆”中新建书目。</p><button type="button" class="btn btn-sm" data-action="sync-now">立即联网同步</button></div>' : '')}
    </div>`;
}

export function renderSeriesBrowsePanel(state) {
  const sb = state.seriesBrowse || { series: [], progressItems: [] };
  const progressMap = new Map();
  for (const rec of (sb.progressItems || [])) {
    const item = rec.data?.item;
    if (typeof item === 'string' && item.startsWith('series:')) {
      const slug = item.slice('series:'.length);
      const payload = rec.data?.payload;
      const active = payload === true || payload === 'true' || payload === 1;
      progressMap.set(slug, active && rec.data?.payload !== false && rec.data?.payload !== 0);
    }
  }
  return `${panelHeader('专栏目录（Series）', '专栏来自博客首页工具配置 home_tools.series。可在此订阅/取消订阅专栏，或按博客章节顺序阅读专栏内全部章节。', `
    <button type="button" class="btn btn-sm" data-action="refresh-series-browse">刷新专栏</button>
    <button type="button" class="btn btn-sm btn-primary" data-action="edit-series-layout">编辑专栏编排</button>`)}
    ${sb.error ? `<div class="conflict-banner">${escapeHtml(sb.error)}</div>` : ''}
    ${sb.loading ? '<div class="loading-state">正在加载专栏目录与订阅状态…</div>' : ''}
    <p class="muted small">订阅状态同步自博客读者状态（reader_progress 的 series:slug）；服务端按博客公开专栏规则处理。</p>
    <div class="series-browse-grid">
      ${(sb.series || []).map((s) => {
        const subscribed = progressMap.get(s.slug) || false;
        const count = Array.isArray(s.post_ids) ? s.post_ids.length : 0;
        return `<article class="series-browse-card">
          <div class="book-card-head"><strong>${escapeHtml(s.name || s.slug)}</strong><span class="badge ${subscribed ? 'ok-badge' : ''}">${subscribed ? '已订阅' : '未订阅'}</span></div>
          <div class="muted small mono">slug: ${escapeHtml(s.slug)} · 章节数 ${count}</div>
          <p class="small">${escapeHtml(s.intro || '（暂无简介）')}</p>
          <div class="inline-actions">
            <button type="button" class="btn btn-sm btn-primary" data-action="read-series" data-slug="${escapeHtml(s.slug)}" data-name="${escapeHtml(s.name || s.slug)}" data-intro="${escapeHtml(s.intro || '')}">按章节顺序阅读</button>
            <button type="button" class="btn btn-sm" data-action="series-subscribe" data-slug="${escapeHtml(s.slug)}" data-subscribe="${subscribed ? '0' : '1'}">${subscribed ? '取消订阅' : '订阅专栏'}</button>
          </div>
        </article>`;
      }).join('') || (!sb.loading ? '<div class="panel-card"><p>暂无专栏。</p><p class="muted small">可点击右上角“编辑专栏编排”新增专栏，或先联网同步 home_tools。</p></div>' : '')}
    </div>`;
}

const GRAPH_KIND_COLORS = {
  article: '#2f6fed', note: '#6a5acd', library: '#c07818', page: '#7c5cc4', about: '#d04b6a',
};

export function computeGraphPositions(nodes, edges) {
  const n = nodes.length;
  const w = 1000; const h = 680; const cx = w / 2; const cy = h / 2;
  if (!n) return [];
  const pos = nodes.map((node, i) => {
    const angle = (i / n) * Math.PI * 2;
    const r = 200 + (i % 5) * 22;
    return { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) };
  });
  const indexOf = new Map(nodes.map((nd, i) => [String(nd.id), i]));
  const links = (edges || []).map((e) => [indexOf.get(String(e.source)), indexOf.get(String(e.target))]).filter(([a, b]) => a !== undefined && b !== undefined && a !== b);
  const iterations = n > 320 ? 25 : 110;
  const k = Math.sqrt((w * h) / Math.max(n, 1)) * 0.85;
  const doFull = n <= 320;
  for (let it = 0; it < iterations; it += 1) {
    const disp = pos.map(() => ({ x: 0, y: 0 }));
    if (doFull) {
      for (let i = 0; i < n; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          let dx = pos[i].x - pos[j].x; let dy = pos[i].y - pos[j].y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 1) { dx = (i - j) * 0.5 + 0.7; dy = 0.5; d2 = dx * dx + dy * dy; }
          const d = Math.sqrt(d2);
          const rep = (k * k) / d * 0.6;
          const fx = (dx / d) * rep; const fy = (dy / d) * rep;
          disp[i].x += fx; disp[i].y += fy;
          disp[j].x -= fx; disp[j].y -= fy;
        }
      }
    }
    for (const [a, b] of links) {
      const dx = pos[a].x - pos[b].x; const dy = pos[a].y - pos[b].y;
      const d = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const att = (d * d) / (k * 1.4) * 0.04;
      const fx = (dx / d) * att; const fy = (dy / d) * att;
      disp[a].x -= fx; disp[a].y -= fy;
      disp[b].x += fx; disp[b].y += fy;
    }
    const temp = 18 * (1 - it / iterations) + 2;
    for (let i = 0; i < n; i += 1) {
      pos[i].x += (cx - pos[i].x) * 0.012 + disp[i].x * 0.25;
      pos[i].y += (cy - pos[i].y) * 0.012 + disp[i].y * 0.25;
    }
    // Clamp to viewBox bounds
    for (let i = 0; i < n; i += 1) {
      pos[i].x = Math.min(w - 70, Math.max(70, pos[i].x));
      pos[i].y = Math.min(h - 40, Math.max(40, pos[i].y));
    }
    void temp;
  }
  return pos;
}

function renderGraphPanel(state) {
  const g = state.graph || { scope: 'public', nodes: [], edges: [] };
  const nodes = g.nodes || [];
  const edges = g.edges || [];
  const key = JSON.stringify([g.scope, nodes.map((node) => node.id), edges.map((edge) => [edge.source, edge.target])]);
  if (g.layoutKey !== key || !g.positions || g.positions.length !== nodes.length) {
    g.positions = computeGraphPositions(nodes, edges);
    g.layoutKey = key;
  }
  const pos = g.positions;
  const idxMap = new Map(nodes.map((nd, i) => [String(nd.id), i]));
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const focusNode = nodeById.get(g.selectedId);
  const relations = new Map();
  for (const edge of edges) {
    if (edge.source === focusNode?.id && nodeById.has(edge.target)) {
      relations.set(edge.target, relations.has(edge.target) ? '双向引用' : '引用');
    } else if (edge.target === focusNode?.id && nodeById.has(edge.source)) {
      relations.set(edge.source, relations.has(edge.source) ? '双向引用' : '被引用');
    }
  }
  const term = String(g.term || '').trim().toLowerCase();
  const matches = term ? nodes.filter((node) =>
    `${node.title || ''} ${node.categoryName || ''}`.toLowerCase().includes(term)) : [];
  const lines = [];
  for (const e of edges) {
    const a = idxMap.get(String(e.source)); const b = idxMap.get(String(e.target));
    if (a === undefined || b === undefined) continue;
    lines.push(`<line x1="${pos[a].x.toFixed(1)}" y1="${pos[a].y.toFixed(1)}" x2="${pos[b].x.toFixed(1)}" y2="${pos[b].y.toFixed(1)}" class="graph-edge" marker-end="url(#graph-arrow)"></line>`);
  }
  const circles = nodes.map((nd, i) => {
    const color = GRAPH_KIND_COLORS[nd.kind] || '#4f7cac';
    const label = String(nd.title || '无标题').slice(0, 12);
    const selected = focusNode?.id === nd.id;
    return `<g class="graph-node" data-action="graph-select-node" data-id="${escapeHtml(nd.id)}" tabindex="0" role="button" aria-label="查看 ${escapeHtml(nd.title || '')} 的关联" aria-pressed="${selected}">
      <title>${escapeHtml(nd.title || '')}${nd.categoryName ? ` · ${escapeHtml(nd.categoryName)}` : ''}</title>
      <circle cx="${pos[i].x.toFixed(1)}" cy="${pos[i].y.toFixed(1)}" r="${selected ? 12 : 9}" fill="${color}"></circle>
      <text x="${(pos[i].x + 12).toFixed(1)}" y="${(pos[i].y + 4).toFixed(1)}" class="graph-node-label">${escapeHtml(label)}</text>
    </g>`;
  }).join('');

  const finder = `<div class="inline-actions">
    <input type="search" data-role="graph-search" data-preserve="graph-search" aria-label="查找图谱文章" placeholder="查找文章" value="${escapeHtml(g.term || '')}">
    ${term && !matches.length ? '<span class="muted small">未找到匹配的文章</span>' : ''}
    ${matches.slice(0, 12).map((node) => `<button type="button" class="btn btn-xs" data-action="graph-select-node" data-id="${escapeHtml(node.id)}">${escapeHtml(node.title || '无标题')}</button>`).join('')}
    ${matches.length > 12 ? '<span class="muted small">继续输入以缩小结果</span>' : ''}
  </div>`;
  const relationList = focusNode ? `<section class="panel-card mt-sm">
    <div class="inline-actions">
      <strong>${escapeHtml(focusNode.title || '无标题')}</strong>
      <button type="button" class="btn btn-sm btn-primary" data-action="graph-open-node" data-id="${escapeHtml(focusNode.id)}">${g.desktopHandoff ? '在笔记本打开' : '打开正文'}</button>
    </div>
    ${relations.size ? `<ul>${[...relations].map(([id, relation]) =>
      `<li><span class="muted">${relation}</span> · <button type="button" class="link-btn" data-action="graph-select-node" data-id="${escapeHtml(id)}">${escapeHtml(nodeById.get(id).title || '无标题')}</button></li>`).join('')}</ul>`
      : '<p class="muted small">这篇文章暂无引用或反向引用。</p>'}
  </section>` : '';

  return `${panelHeader('知识关系图谱', '选择文章查看引用关系，可打开本地正文。', `
    <div class="segmented">
      <button type="button" class="${g.scope === 'public' ? 'is-active' : ''}" data-action="graph-scope" data-scope="public">博客公开关系（与 /map/ 一致）</button>
      <button type="button" class="${g.scope === 'all' ? 'is-active' : ''}" data-action="graph-scope" data-scope="all">全部博客文章（含草稿）</button>
    </div>
    <button type="button" class="btn btn-sm" data-action="graph-refresh">刷新图谱</button>`)}
    ${nodes.length ? finder + relationList : ''}
    <div class="graph-legend">
      ${[['article', '文章'], ['note', '博客笔记'], ['library', '馆藏']].map(([k, label]) => `<span class="legend-item"><span class="legend-dot" style="background:${GRAPH_KIND_COLORS[k]}"></span>${label}</span>`).join('')}
      <span class="muted small" style="margin-left:auto">${nodes.length} 个节点 · ${edges.length} 条有向链接</span>
    </div>
    ${g.error ? `<div class="conflict-banner">${escapeHtml(g.error)}</div>` : ''}
    ${g.loading ? '<div class="loading-state">正在计算图谱布局…</div>' : ''}
    <div class="graph-canvas-wrap">
      ${!nodes.length && !g.loading ? '<div class="empty-state">当前范围内暂无可绘制的笔记节点（同步博客内容后再查看）。</div>' : ''}
      <svg id="knowledge-graph-svg" class="graph-svg" viewBox="0 0 1000 680" xmlns="http://www.w3.org/2000/svg">
        <defs><marker id="graph-arrow" viewBox="0 0 10 10" refX="14" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#8b95a5"></path></marker></defs>
        ${lines.join('')}
        ${circles}
      </svg>
    </div>`;
}
