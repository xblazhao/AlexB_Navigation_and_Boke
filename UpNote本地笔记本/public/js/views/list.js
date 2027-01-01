import { escapeHtml, formatDate } from '../utils.js';
import { icon, tool } from '../icons.js';
import { kindLabel, statusLabel, blogStatusLabel } from '../state.js';

function cardHtml(note, state) {
  const selected = state.currentId === note.id;
  const checked = state.selectedIds.has(note.id);
  const inTrash = state.view === 'trash' || note.trashed || note.status === 'trash';
  // 远端文章只显示服务端已确认的状态，本机修改尚未同步时仍可能处于草稿。
  const status = note.remoteType === 'post' ? (note.confirmedStatus ? blogStatusLabel(note.confirmedStatus, state) : '待确认') : statusLabel(note);
  const date = formatDate(note.updatedAt);
  const time = date.slice(0,10) === formatDate(new Date().toISOString()).slice(0,10) ? date.slice(11,16) : date.slice(5,10).replace('-','/');
  const label = note.remoteType ? kindLabel(note,state) + ' · ' + status : '本地';
  return `<article class="note-card ${selected ? 'is-selected' : ''}" data-action="open-note" data-id="${escapeHtml(note.id)}" tabindex="0" aria-selected="${selected}">
    <div class="note-card-top">
      ${state.batchMode ? `<label class="note-check"><input type="checkbox" data-select-note="${escapeHtml(note.id)}" ${checked ? 'checked' : ''} aria-label="选择 ${escapeHtml(note.title || '无标题')}"></label>` : ''}
      ${note.locked ? icon('lock-keyhole',14) : ''}${note.pinned ? icon('pin',14) : ''}
      <strong class="note-card-title">${escapeHtml(note.title || '无标题')}</strong>
      ${note.favorite ? icon('star',14) : ''}${note.bookmarked ? icon('bookmark',14) : ''}
    </div>
    <p class="note-card-preview">${note.locked ? '笔记已锁定' : escapeHtml((note.preview || note.excerpt || '暂无正文').slice(0,140))}</p>
    <div class="note-card-meta">
      <time title="${escapeHtml(date)}">${escapeHtml(time)}</time>
      <span>${icon(note.remoteType ? 'cloud' : 'hard-drive',13)}${escapeHtml(label)}</span>
      ${note.conflict ? '<b class="danger-text">冲突</b>' : note.reviewRequired ? '<b class="warn-text">待提交</b>' : note.dirty ? '<b class="warn-text">待同步</b>' : ''}
    </div>
    ${inTrash ? `<div class="note-card-quick-actions">
      <button type="button" class="btn btn-xs" data-action="card-restore" data-id="${escapeHtml(note.id)}">恢复</button>
      <button type="button" class="btn btn-xs btn-danger-outline" data-action="card-delete-forever" data-id="${escapeHtml(note.id)}">彻底删除</button>
    </div>` : ''}
  </article>`;
}

export function renderNoteList(state) {
  const totalSelected = state.selectedIds.size;
  const inTrash = state.view === 'trash';
  const allPageSelected = state.notes.length > 0 && state.notes.every((n) => state.selectedIds.has(n.id));
  const isSeriesView = state.view === 'series';
  const sortOpts = [
    ['updated_desc', '按更新时间（新→旧）'],
    ['updated_asc', '按更新时间（旧→新）'],
    ['created_desc', '按创建时间（新→旧）'],
    ['title_asc', '按标题排序'],
  ].map(([v, l]) => `<option value="${v}" ${state.sort === v ? 'selected' : ''}>${l}</option>`).join('');

  let topBanner = '';
  if (state.view === 'reading') {
    topBanner = `<div class="context-banner">${state.blogMeta?.readingCategoryId ? '阅读栏目收录绑定分类下的文章和笔记，馆藏文章单独展示。' : '尚未绑定阅读分类。可在「关于我」的笔记信息中设置。'}</div>`;
  } else if (isSeriesView) {
    topBanner = `<div class="context-banner series-banner">
      <div>${escapeHtml(state.seriesIntro ? `${state.seriesIntro} · ` : '')}当前按博客专栏章节顺序排列（含草稿章节并标注发布状态）；公开页面仅展示已到发布时间的公开章节。</div>
      <label class="check-row small"><input type="checkbox" data-role="series-public-only" ${state.seriesPublicOnly ? 'checked' : ''}> 只看公开章节（publicOnly=1）</label>
      <button type="button" class="link-btn small" data-action="open-series-browse">返回专栏目录</button>
    </div>`;
  } else if (state.view === 'book') {
    topBanner = `<div class="context-banner">书架视图：按博客馆藏顺序展示该书馆藏正文。<button type="button" class="link-btn small" data-action="open-library-browse">返回书架</button></div>`;
  }

  return `
    <div class="list-header">
      <div class="list-title-row">
        <h2 class="list-title">${escapeHtml(state.viewLabel || '全部笔记')}</h2>
        <span class="list-count">${escapeHtml(state.total)}</span>
        <label class="tool sort" title="排序">${icon('arrow-down-wide-narrow')}
          <select data-role="list-sort" data-preserve="list-sort" aria-label="排序方式" ${isSeriesView || state.view==='book' ? 'disabled' : ''}>${sortOpts}</select>
        </label>
        <label class="tool" title="多选笔记">${icon('list-checks')}<input type="checkbox" data-role="batch-mode" aria-label="多选" ${state.batchMode ? 'checked' : ''}></label>
        ${tool('refresh-list','refresh-cw','刷新列表')}
      </div>
      <div class="list-search-row">
        <label class="search-box">${icon('search',16)}<input type="search" class="list-search-input" data-role="note-search" data-preserve="note-search" placeholder="搜索笔记" value="${escapeHtml(state.q)}" aria-label="搜索笔记" title="支持 kind:、is:todo 和短语"></label>
        <div class="dropdown-anchor compose">
          ${tool('new-note','square-pen','新建本地笔记  Ctrl+N')}
          ${tool('toggle-new-menu','chevron-down','更多新建方式')}
          ${state.newMenuOpen ? `<div class="dropdown-menu new-menu">
            <button type="button" data-action="new-note">新建本地笔记</button>
            <button type="button" data-action="new-blog-note">新建博客草稿</button>

            <button type="button" data-action="new-page-note">新建独立页面</button>
            <div class="dropdown-sep"></div>
            <div class="dropdown-label">从模板新建</div>
            ${(state.templates || []).slice(0, 12).map((t) => `<button type="button" data-action="new-from-template" data-id="${escapeHtml(t.id)}">${escapeHtml(t.name || t.title || '未命名模板')}</button>`).join('') || '<div class="muted small pad">模板加载中或暂无模板</div>'}
            <div class="dropdown-sep"></div>
            <button type="button" data-action="open-panel" data-panel="templates">管理模板库…</button>
          </div>` : ''}
        </div>
      </div>
      ${state.view !== 'all' ? `<button class="clear-filter" data-action="set-view" data-view="all" data-label="全部笔记">清除筛选 ${icon('x',12)}</button>` : ''}
      ${(state.batchMode || totalSelected > 0) ? `<div class="batch-bar">
        <div class="batch-bar-row">
          <span>已选 <strong>${totalSelected}</strong> 项</span>
          <button type="button" class="link-btn" data-action="batch-select-all">${allPageSelected ? '取消本页全选' : '全选本页'}</button>
          <button type="button" class="link-btn" data-action="batch-clear">清空</button>
        </div>
        <div class="batch-actions">
          ${inTrash ? `
            <button type="button" class="btn btn-xs" data-action="batch-op" data-op="restore">恢复</button>
            <button type="button" class="btn btn-xs btn-danger-outline" data-action="batch-op" data-op="deleteForever">彻底删除</button>
          ` : `
            <button type="button" class="btn btn-xs" data-action="batch-op" data-op="pin">置顶</button>
            <button type="button" class="btn btn-xs" data-action="batch-op" data-op="unpin">取消置顶</button>
            <button type="button" class="btn btn-xs" data-action="batch-op" data-op="bookmark">加书签</button>

            <button type="button" class="btn btn-xs" data-action="batch-op" data-op="setNotebook">移入笔记本</button>
            <button type="button" class="btn btn-xs" data-action="batch-op" data-op="archive">归档</button>
            <button type="button" class="btn btn-xs" data-action="batch-op" data-op="export">导出选中</button>
            <button type="button" class="btn btn-xs btn-danger-outline" data-action="batch-op" data-op="trash">移入回收站</button>
          `}
        </div>
      </div>` : ''}
    </div>

    ${topBanner}
    ${state.listNotice ? `<div class="notice-bar">${escapeHtml(state.listNotice)}</div>` : ''}
    <div class="note-list-scroll">
      ${state.notesLoading ? '<div class="loading-state">正在加载笔记列表…</div>' : ''}
      ${!state.notesLoading && state.notes.length === 0 ? `<div class="empty-state">
        ${icon('inbox',32)}<p>${state.q ? '没有找到匹配的笔记' : '这里还没有笔记'}</p>
        ${state.listNotice ? `<p class="muted small">${escapeHtml(state.listNotice)}</p>` : ''}
        <button type="button" class="link-btn" data-action="new-note">新建本地笔记</button>
      </div>` : ''}
      ${state.notes.map((n) => cardHtml(n, state)).join('')}
    </div>
    ${state.total > state.limit ? `<div class="list-pager">
      <button type="button" class="btn btn-xs" data-action="list-page" data-offset="${Math.max(0, state.offset - state.limit)}" ${state.offset === 0 ? 'disabled' : ''}>上一页</button>
      <span class="small muted">${state.offset + 1}-${Math.min(state.total, state.offset + state.limit)} / ${state.total}</span>
      <button type="button" class="btn btn-xs" data-action="list-page" data-offset="${state.offset + state.limit}" ${state.offset + state.limit >= state.total ? 'disabled' : ''}>下一页</button>
    </div>` : ''}`;
}
