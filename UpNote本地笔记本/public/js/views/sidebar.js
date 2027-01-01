import { escapeHtml } from '../utils.js';
import { icon, tool } from '../icons.js';
import { RECORD_TYPES } from '../state.js';

const symbols = {
  all: 'files', local: 'hard-drive', bookmarked: 'bookmark', favorites: 'star', archived: 'archive',
  trash: 'trash-2', blog: 'globe', pinned: 'pin', syncPending: 'refresh-cw', category: 'book',
  status: 'clock-3', reading: 'book-open', kind: 'file-text',
};
function navItem(view, label, count, active, value = '') {
  const badge = count != null ? `<span class="nav-count">${escapeHtml(count)}</span>` : '';
  return `<button type="button" class="nav-item ${active ? 'is-active' : ''}" data-action="set-view" data-view="${view}" data-value="${escapeHtml(value)}" data-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
    ${icon(symbols[view] || 'folder-closed')}<span>${escapeHtml(label)}</span>${badge}</button>`;
}

// 同一视图可对应多个笔记本，选中状态还需匹配当前筛选值。
function isActiveView(state, view, value = null) {
  return state.activePanel === 'notes' && state.view === view && String(state.value ?? '') === String(value ?? '');
}

function buildTree(notebooks) {
  const byId = new Map(notebooks.map((n) => [n.id, n]));
  const children = new Map();
  for (const n of notebooks) {
    const pid = n.parentId && byId.has(n.parentId) ? n.parentId : null;
    if (!children.has(pid || '__root__')) children.set(pid || '__root__', []);
    children.get(pid || '__root__').push(n);
  }
  for (const list of children.values()) {
    list.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || String(a.name).localeCompare(String(b.name), 'zh-CN'));
  }
  return { children, roots: children.get('__root__') || [] };
}

function renderNotebookNodes(list, children, state, depth = 0) {
  return list.map((nb) => {
    const kids = (children.get(nb.id) || []).filter((k) => !k.hidden);
    const hasKids = kids.length > 0;
    const active = isActiveView(state, 'notebook', nb.id);
    const menuOpen = state.sidebarMenu && state.sidebarMenu.kind === 'notebook' && state.sidebarMenu.id === nb.id;
    return `<div class="tree-node-wrap" data-node-id="${escapeHtml(nb.id)}">
      <div class="tree-node ${active ? 'is-active' : ''}" style="--depth:${depth}" data-depth="${depth}">
        <button type="button" class="tree-caret" data-action="toggle-notebook" data-id="${escapeHtml(nb.id)}" title="展开/折叠" aria-label="展开或折叠">${hasKids ? icon(nb.collapsed ? 'chevron-right' : 'chevron-down', 12) : ''}</button>
        <button type="button" class="tree-label" data-action="set-view" data-view="notebook" data-value="${escapeHtml(nb.id)}" data-label="${escapeHtml(nb.name)}" title="${escapeHtml(nb.name)}">
          ${icon(/旅|游|行程/.test(nb.name)?'feather':/读|书|摘录/.test(nb.name)?'book-open':/项目|开发|编程/.test(nb.name)?'code':'book',18)}
          <span class="tree-name">${escapeHtml(nb.name)}</span>
          ${nb.noteCount !== undefined ? `<span class="nav-count">${escapeHtml(nb.noteCount)}</span>` : ''}
        </button>
        <button type="button" class="icon-btn tree-more" data-action="notebook-menu" data-id="${escapeHtml(nb.id)}" aria-label="笔记本菜单">⋯</button>
      </div>
      ${menuOpen ? renderNotebookMenu(nb, state) : ''}
      ${hasKids && !nb.collapsed ? `<div class="tree-children">${renderNotebookNodes(kids, children, state, depth + 1)}</div>` : ''}
    </div>`;
  }).join('');
}

function renderNotebookMenu(nb, state) {
  const spaceOpts = state.spaces.map((s) => `<option value="${escapeHtml(s.id)}" ${s.id === nb.spaceId ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('');
  return `<div class="inline-menu notebook-menu" role="menu">
    <button type="button" data-action="nb-new-child" data-id="${escapeHtml(nb.id)}">新建子笔记本（纯本地）</button>
    <button type="button" data-action="nb-new-blog-cat-child" data-id="${escapeHtml(nb.id)}">新建博客分类子项</button>
    <button type="button" data-action="nb-rename" data-id="${escapeHtml(nb.id)}">重命名</button>
    <label class="menu-row-label">修改颜色 <input type="color" value="${escapeHtml(/^#[0-9a-fA-F]{6}$/.test(nb.color || '') ? nb.color : '#7a8699')}" data-change="notebook-color" data-id="${escapeHtml(nb.id)}"></label>
    <label class="menu-row-label">移入空间 <select data-change="notebook-space" data-id="${escapeHtml(nb.id)}"><option value="">默认空间</option>${spaceOpts}</select></label>
    <button type="button" data-action="nb-toggle-hidden" data-id="${escapeHtml(nb.id)}">${nb.hidden ? '取消隐藏' : '隐藏笔记本'}</button>
    <button type="button" class="danger-text" data-action="nb-delete" data-id="${escapeHtml(nb.id)}">删除本地笔记本（不删笔记）</button>
    ${nb.source === 'category' || nb.remoteCategoryId ? `<button type="button" class="btn-link danger-text" data-action="nb-delete-blog-cat" data-id="${escapeHtml(nb.id)}">同时删除博客分类（保留文章）</button>` : ''}
  </div>`;
}

export function renderOrganizer(state) {
  const spaces = state.spaces || [];
  const notebooks = state.notebooks.filter(nb => nb.source !== 'category' &&
    (!state.spaceId || !nb.spaceId || nb.spaceId === state.spaceId));
  const activeTree = buildTree(notebooks.filter(nb => !nb.hidden));
  const hidden = notebooks.filter(nb => nb.hidden);
  return `<section class="panel-card">
    <div class="organize-title">
      <h3>空间</h3>
      <button class="btn btn-sm" data-action="open-space-manage">管理空间</button>
    </div>
    <label class="field-label">筛选笔记本
      <select data-role="space-select">
        <option value="">全部空间</option>
        ${spaces.map(sp => `<option value="${escapeHtml(sp.id)}" ${state.spaceId === sp.id ? 'selected' : ''}>${escapeHtml(sp.name)}</option>`).join('')}
      </select>
    </label>
  </section>
  <div class="organize-groups">
    <section class="panel-card">
      <div class="organize-title">
        <h3>笔记本</h3>
        <button class="btn btn-sm" data-action="new-notebook">新建笔记本</button>
      </div>
      ${renderNotebookNodes(activeTree.roots, activeTree.children, state) || '<p class="muted">当前空间尚无笔记本</p>'}
      ${hidden.length ? `<details open><summary>已隐藏 · ${hidden.length}</summary>${renderNotebookNodes(hidden, new Map(), state)}</details>` : ''}
    </section>
  </div>`;
}

export function renderSidebar(state) {
  const c = state.counts || {};
  const syncConflicts = Math.max(Number(state.sync.errorCount || 0), Number(state.sync.conflictCount || 0), Number(c.conflicts || 0));
  const syncPending = c.queuedNotes ?? 0;
  const localNotebooks = state.notebooks.filter((nb) => nb.source !== 'category');
  const activeVisible = localNotebooks.filter((nb) => !nb.hidden && (!state.spaceId || !nb.spaceId || nb.spaceId === state.spaceId));
  const hiddenNotebooks = localNotebooks.filter((nb) => nb.hidden);
  const activeTree = buildTree(activeVisible);
  const hiddenTree = buildTree(hiddenNotebooks);
  const categories = state.notebooks.filter((nb) => nb.source === 'category' || nb.remoteCategoryId);
  const spaceOptions = `<option value="">全部空间</option>${state.spaces.map(s => `<option value="${escapeHtml(s.id)}" ${state.spaceId === s.id ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}`;
  const item = (key,label,n,value='') => navItem(key,label,n,isActiveView(state,key,value),value);
  const panel = (name,label,symbol,n) => `<button class="nav-item ${state.activePanel === name ? 'is-active' : ''}" data-action="open-panel" data-panel="${name}">${icon(symbol)}<span>${label}</span>${n != null ? `<span class="nav-count">${escapeHtml(n)}</span>` : ''}</button>`;
  const section = (name, title, content, action = '') => `<section class="sidebar-section">
    <div class="section-head"><button class="section-toggle" aria-expanded="${!state.uiCollapsed[name]}" data-action="toggle-collapsible" data-target="${name}">${title}${icon('chevron-down',13)}</button>${action}</div>
    ${state.uiCollapsed[name] ? '' : `<div class="section-items">${content}</div>`}</section>`;
  return `
    <div class="side-head">
      <button class="brand" data-action="go-home" title="全部笔记"><img src="/mark.svg" alt="">AlexNote</button>
      ${tool('open-sticky','sticky-note','悬浮速记')}
      ${tool('open-command','search','快速跳转  Ctrl+K')}
    </div>
    <div class="sidebar-scroll">
      <div class="primary">
        ${item('all','全部笔记',c.all)}
        ${item('local','仅在本地',c.local)}
        ${item('bookmarked','快速访问',c.bookmarked)}
        ${item('favorites','我的收藏',c.favorites)}
        ${panel('todos','待办事项','list-checks',c.todo)}
        ${item('archived','归档')}
        ${item('trash','回收站',c.trash)}
      </div>
      ${section('folders','笔记本',`
        <div class="space-row"><label>${icon('folders')}<select data-role="space-select" aria-label="选择空间">${spaceOptions}</select></label>
          ${tool('open-new-space','folder-plus','新建空间')}${tool('open-space-manage','ellipsis','管理空间')}</div>
        <div class="notebook-tree">${activeTree.roots.length ? renderNotebookNodes(activeTree.roots,activeTree.children,state) : '<button class="empty-add" data-action="new-notebook">创建第一个笔记本</button>'}</div>
        ${hiddenNotebooks.length ? `<details><summary>已隐藏 · ${hiddenNotebooks.length}</summary>${renderNotebookNodes(hiddenTree.roots,hiddenTree.children,state)}</details>` : ''}
      `,tool('new-notebook','plus','新建笔记本'))}
      ${section('blog','我的博客',`
        ${item('blog','全部博客内容',c.blog)}
        ${item('kind','文章',c.articles,'article')}
        ${item('kind','博客笔记',c.notes,'note')}

        ${item('kind','馆藏文章',c.library,'library')}
        ${item('kind','独立页面',c.pages,'page')}
        ${item('reading','阅读栏目')}
        ${panel('libraryBrowse','图书馆','library',c.books)}
        ${panel('seriesBrowse','专栏目录','book-open')}
        ${panel('graph','知识图谱','network')}
        <button class="nav-item" data-action="open-about">${icon('feather')}关于我</button>
        ${item('pinned','公开置顶',c.pinned)}
        ${item('status','草稿箱',c.draft,'draft')}
        ${item('status','定时发布',c.scheduled,'scheduled')}
        ${item('status','已发布',c.published,'published')}
        <details><summary>博客分类 · ${categories.length}</summary>
          ${item('uncategorized','未分类文章')}
          ${categories.map(nb => item('category',nb.name,nb.noteCount,nb.remoteCategoryId || nb.id)).join('')}
        </details>
        ${c.review ? item('review','待提交修改',c.review) : ''}
        ${item('syncPending','待同步',syncPending)}
        ${panel('conflicts','上传报错', 'circle-alert',syncConflicts)}
        ${section('blogMirror','博客管理',RECORD_TYPES.map(rt => `<button class="nav-item" data-action="open-records" data-type="${rt.type}">${rt.label}</button>`).join('')+panel('onlineTools','在线后台','arrow-up-right'))}
      `,tool('new-blog-note','square-pen','新建博客草稿'))}
      ${section('tools','工具',`
        ${panel('templates','模板库','layout-template')}
        ${panel('attachments','附件库','paperclip')}
        ${panel('importExport','导入与导出','import')}
        ${panel('backup','备份与恢复','database-backup')}
        <button class="nav-item" data-action="open-password-lock">${icon('key-round')}密码锁设置</button>
        ${panel('syncSettings','同步与配对','cloud')}
        ${panel('help','使用帮助','circle-help')}
      `,tool('open-folder','folder-open','打开 Markdown 文件夹'))}
    </div>
    <div class="sidebar-footer"></div>`;
}
