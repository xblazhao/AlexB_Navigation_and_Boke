import { escapeHtml, formatDate, formatTime, countWords, readingMinutes, lineDiff } from '../utils.js';
import { renderMarkdownSafe, cleanAndPrepareHtml, enhancePreviewDom, wrapSelection, prefixLines, insertBlock } from '../markdown-ui.js';
import { blogKindLabel, blogStatusLabel } from '../state.js';

import { icon, tool } from '../icons.js';
const formats = { h1:'heading-1', h2:'heading-2', h3:'heading-3', strike:'strikethrough', highlight:'highlighter', codeblock:'code-xml', ul:'list', ol:'list-ordered', task:'square-check', 'internal-link':'link-2', image:'image', table:'table-2', hr:'minus', details:'list-collapse', datetime:'calendar-days' };

const TOOLBAR_ITEMS = [
  ['h1', 'H1', '一级标题'], ['h2', 'H2', '二级标题'], ['h3', 'H3', '三级标题'],
  ['sep'],
  ['bold', 'B', '加粗 (Ctrl+B)'], ['italic', 'I', '斜体 (Ctrl+I)'], ['strike', 'S', '删除线'], ['highlight', '高亮', '高亮 ==文字=='], ['code', '</>', '行内代码 (Ctrl+`)'], ['codeblock', '{ }', '代码块'],
  ['sep'],
  ['quote', '❝', '引用'], ['ul', '• 列表', '无序列表'], ['ol', '1. 列表', '有序列表'], ['task', '☑ 任务', '任务列表'],
  ['sep'],
  ['link', '链接', '外部链接 (Ctrl+K)'], ['internal-link', '[[笔记]]', '内部笔记链接'], ['image', '图片/附件', '上传图片或附件'], ['table', '表格', '插入表格'], ['hr', '—', '分割线'], ['details', '折叠块', '可折叠区块'], ['datetime', '日期', '插入当前日期时间'],
];

function createPanelElements(container) {
  container.innerHTML = `
    <div id="ed-banners" class="editor-banners"></div>
    <article id="ed-preview-pane" class="preview-pane" hidden>
      <h1 class="note-heading"></h1>
      <div id="ed-preview" class="markdown-body"></div>
    </article>
    <section id="ed-info-drawer" class="info-drawer" hidden></section>`;
  return {
    banners: container.querySelector('#ed-banners'),
    previewPane: container.querySelector('#ed-preview-pane'),
    preview: container.querySelector('#ed-preview'),
    title: container.querySelector('.note-heading'),
    drawer: container.querySelector('#ed-info-drawer'),
  };
}

function createBrowserElements(container) {
  container.innerHTML = `
    <div class="editor-empty" id="ed-empty">
      <div class="empty-hero">
        <img class="empty-art" src="/lake.svg" alt="">
        <h2>从一篇笔记开始</h2>
        <p class="muted">用 Markdown 写作，内容自动保存在这台电脑上。</p>
        <div class="empty-actions">
          <button class="btn btn-primary" data-action="new-note">${icon('square-pen')} 新建笔记</button>
          <button class="btn" data-action="open-panel" data-panel="importExport">导入文件</button>
        </div>
      </div>
    </div>
    <div class="note-lock-card" id="ed-note-locked" hidden>
      <h3 id="ed-locked-title">此笔记已加锁</h3>
      <p class="muted">输入本机密码锁密码解锁当前会话（30 分钟内有效）。</p>
      <form data-form="unlock-note" class="lock-form">
        <input type="password" name="passcode" required autocomplete="off" placeholder="输入解锁密码" aria-label="解锁密码">
        <button type="submit" class="btn btn-primary">解锁笔记</button>
      </form>
    </div>
    <div class="editor-shell" id="ed-shell" hidden>
      <div id="ed-header" class="editor-header"></div>
      <div id="ed-banners" class="editor-banners"></div>
      <div id="ed-column-nav" class="column-nav" hidden></div>
      <div id="ed-toolbar" class="editor-toolbar" role="toolbar" aria-label="Markdown 工具栏">
        ${TOOLBAR_ITEMS.map((it) => it[0] === 'sep'
          ? '<span class="toolbar-sep"></span>'
          : `<button type="button" class="toolbar-btn" data-action="ed-format" data-fmt="${it[0]}" aria-label="${it[2]}" title="${it[2]}">${icon(formats[it[0]] || it[0],16)}</button>`).join('')}
      </div>
      <div class="editor-main" id="ed-main">
        <div class="editor-pane" id="ed-editor-pane">
          <textarea id="editor-input" class="editor-textarea" placeholder="开始写作，输入 [[ 链接笔记…" aria-label="Markdown 正文编辑器"></textarea>
          <div id="link-suggest-box" class="link-suggest-box" hidden></div>
        </div>
        <div class="preview-pane" id="ed-preview-pane"><div id="ed-preview" class="markdown-body"></div></div>
        <aside class="info-drawer" id="ed-info-drawer" aria-label="笔记信息抽屉" hidden></aside>
      </div>
      <div class="editor-statusbar" id="ed-statusbar"></div>
    </div>
    <input type="file" id="ed-file-input" multiple hidden>`;

  return {
    empty: container.querySelector('#ed-empty'),
    locked: container.querySelector('#ed-note-locked'),
    lockedTitle: container.querySelector('#ed-locked-title'),
    shell: container.querySelector('#ed-shell'),
    header: container.querySelector('#ed-header'),
    banners: container.querySelector('#ed-banners'),
    columnNav: container.querySelector('#ed-column-nav'),
    toolbar: container.querySelector('#ed-toolbar'),
    main: container.querySelector('#ed-main'),
    editorPane: container.querySelector('#ed-editor-pane'),
    textarea: container.querySelector('#editor-input'),
    suggest: container.querySelector('#link-suggest-box'),
    previewPane: container.querySelector('#ed-preview-pane'),
    preview: container.querySelector('#ed-preview'),
    drawer: container.querySelector('#ed-info-drawer'),
    statusbar: container.querySelector('#ed-statusbar'),
    fileInput: container.querySelector('#ed-file-input'),
  };
}

export function createEditorView(container, callbacks, panelOnly = false) {
  const el = panelOnly ? createPanelElements(container) : createBrowserElements(container);
  let loadedNoteId = null;
  let lastPreviewBody = null;
  let previewTimer = null;
  let lastTypewriterRun = 0;

  if (!panelOnly) {
    el.textarea.addEventListener('input', () => {
      callbacks.onBodyInput(el.textarea.value);
      schedulePreview();
      maybeTypewriter();
    });
    el.textarea.addEventListener('keydown', (e) => {
      callbacks.onEditorKeydown(e);
    });
    el.textarea.addEventListener('paste', (e) => callbacks.onPaste(e));
    el.textarea.addEventListener('drop', (e) => callbacks.onDrop(e));
    el.textarea.addEventListener('scroll', () => callbacks.onEditorScroll(el.textarea));
    el.textarea.addEventListener('click', () => { saveSelection(); callbacks.onEditorCaretMove?.(); });
    el.textarea.addEventListener('keyup', (e) => {
      saveSelection();
      callbacks.onEditorCaretMove?.(e);
      maybeTypewriter();
    });
    el.textarea.addEventListener('blur', () => setTimeout(saveSelection, 10));
    el.fileInput.addEventListener('change', () => {
      const files = Array.from(el.fileInput.files || []);
      el.fileInput.value = '';
      if (files.length) callbacks.onUploadFiles(files);
    });
  }

  let savedSelection = { start: 0, end: 0 };
  function saveSelection() {
    if (panelOnly) return;
    savedSelection = { start: el.textarea.selectionStart, end: el.textarea.selectionEnd };
  }

  function maybeTypewriter() {
    if (!document.body.classList.contains('typewriter-mode')) return;
    const now = Date.now();
    if (now - lastTypewriterRun < 60) return;
    lastTypewriterRun = now;
    scrollCursorToMiddle();
  }

  function scrollCursorToMiddle() {
    const ta = el.textarea;
    const cs = getComputedStyle(ta);
    let lh = parseFloat(cs.lineHeight);
    if (!Number.isFinite(lh) || lh <= 0) lh = (parseFloat(cs.fontSize) || 15) * 1.65;
    const lineIndex = ta.value.slice(0, ta.selectionStart).split('\n').length - 1;
    const target = lineIndex * lh - ta.clientHeight / 2 + lh;
    try { ta.scrollTo({ top: Math.max(0, target), behavior: 'smooth' }); } catch (_) { ta.scrollTop = Math.max(0, target); }
  }

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => renderPreview(callbacks.getState()), 120);
  }

  function renderPreview(state) {
    const body = panelOnly ? state.draft.body || '' : el.textarea.value || '';
    lastPreviewBody = body;
    const result = renderMarkdownSafe(body);
    const prepared = cleanAndPrepareHtml(result.html || '', result.headings || [], {
      note: state.current,
      sourceUrl: state.sync.sourceUrl || state.sync.serverUrl || state.blogMeta?.serverUrl,
    });
    el.preview.innerHTML = prepared.html || '<p class="muted">（预览为空）</p>';
    enhancePreviewDom(el.preview);
    const domHeadings = Array.from(el.preview.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    const headings = domHeadings.map((h, i) => ({ level: Number(h.tagName[1]), text: h.textContent || '', id: h.id || `heading-${i}`, index: i }));
    state.headings = headings;
    renderStatusbar(state);
    if (state.infoOpen && state.infoTab === 'outline') renderDrawer(state);
  }

  function isAboutNote(note) {
    return note && (note.remoteType === 'site' || note.noteType === 'about' || note.kind === 'about');
  }

  function isPageNote(note) {
    return note && (note.remoteType === 'page' || note.noteType === 'page');
  }

  function renderHeader(state) {
    if (panelOnly) return;
    const note = state.current;
    const draft = state.draft;
    const mode = state.editorMode;
    const about = isAboutNote(note);
    const serverUrl = state.sync.serverUrl || state.boot?.sync?.serverUrl || 'http://wv3m3q.ccwu.cc:23232';
    const onlinePost = note && note.status === 'published' && !note.dirty && note.remoteType === 'post' && note.remoteId && (note.slug || draft.slug);
    const slug = encodeURIComponent(draft.slug || note?.slug || '');
    const inTrash = note && (note.trashed || note.status === 'trash');

    el.header.innerHTML = `
      <div class="editor-header-actions">
        ${tool('toggle-focus',state.focusMode ? 'minimize' : 'maximize',state.focusMode ? '退出专注模式  Esc' : '专注写作')}
        <div class="segmented mode-switch" role="group" aria-label="编辑模式">
          ${[['edit','编辑'],['split','分屏'],['preview','预览']].map(([key,label]) => `<button type="button" class="${mode === key ? 'is-active' : ''}" aria-pressed="${mode === key}" data-action="set-editor-mode" data-mode="${key}">${label}</button>`).join('')}
        </div>
        <span class="statusbar-grow"></span>
        ${!inTrash && !about && !isPageNote(note) ? `<button type="button" class="sync-link" data-action="note-sync" title="上传到博客   Ctrl+Shift+P">${icon('cloud',15)} ${note.remoteType ? '发布设置' : '上传到博客'}</button>` : ''}
        ${tool('note-toggle','star',note.favorite ? '取消收藏' : '收藏','data-field="favorite" aria-pressed="'+!!note.favorite+'"')}
        ${tool('note-toggle','bookmark',note.bookmarked ? '移出快速访问' : '加入快速访问','data-field="bookmarked" aria-pressed="'+!!note.bookmarked+'"')}
        ${tool('toggle-info','info','笔记信息、目录与历史','aria-pressed="'+state.infoOpen+'"')}
        <div class="dropdown-anchor">
          ${tool('toggle-editor-more','ellipsis','更多笔记操作')}
          ${state.moreMenuOpen ? `<div class="dropdown-menu editor-more-menu">
            <button type="button" data-action="note-toggle" data-field="favorite">${note.favorite ? '取消本地收藏' : '本地收藏'}</button>
            <button type="button" data-action="note-toggle" data-field="bookmarked">${note.bookmarked ? '移出快速访问' : '加入快速访问（书签）'}</button>

            <button type="button" data-action="note-lock-toggle">${note.locked ? '取消此篇密码锁' : '给此篇加密码锁'}</button>
            <button type="button" data-action="note-duplicate">复制副本（纯本地）</button>
            <button type="button" data-action="note-archive">${note.archived ? '取消归档' : '归档（本地，不影响博客发布）'}</button>
            <button type="button" data-action="open-notebook-picker">加入 / 移出本地笔记本</button>
            <div class="dropdown-sep"></div>

            ${note.remoteType === 'post' ? '<button type="button" data-action="note-detach">脱离博客，转为纯本地副本</button>' : ''}

            ${onlinePost ? `<a href="${escapeHtml(serverUrl)}/post/${slug}/" target="_blank" rel="noopener noreferrer" class="menu-link">查看线上文章 ↗</a>` : ''}
            ${note.remoteType === 'post' && note.remoteId && !slug ? '<button type="button" data-action="precheck-note">草稿尚未发布：查看发布预检</button>' : ''}
            <button type="button" data-action="export-current-note">导出本篇（MD / PDF / DOCX…）</button>
            <div class="dropdown-sep"></div>
            ${inTrash ? `<button type="button" data-action="card-restore" data-id="${escapeHtml(note.id)}">从回收站恢复</button><button type="button" class="danger-text" data-action="card-delete-forever" data-id="${escapeHtml(note.id)}">彻底删除</button>` : `<button type="button" class="danger-text" data-action="note-trash">移入回收站</button>`}
          </div>` : ''}
        </div>
      </div>
      <div class="editor-header-main">
        <input type="text" class="editor-title-input" data-role="editor-title" value="${escapeHtml(draft.title || '')}" placeholder="无标题" aria-label="笔记标题" ${about ? 'readonly' : ''}>
        <div class="byline">
          <time>${escapeHtml(note.updatedAt ? formatDate(note.updatedAt).slice(0,16) : '')}</time>
          <button data-action="open-notebook-picker">${icon('book',14)} ${escapeHtml(state.notebooks.find(n => draft.notebookIds?.includes(n.id))?.name || note.categoryName || '添加到笔记本')}</button>

        </div>
      </div>`;

    const titleInput = el.header.querySelector('[data-role="editor-title"]');
    titleInput.addEventListener('input', () => callbacks.onTitleInput(titleInput.value));
  }

  function saveStateText(state) {
    if (state.saving) return '保存中…';
    if (state.revConflict) return '保存冲突：另一窗口已修改';
    if (state.dirtyLocal) return '有未保存输入…';
    if (state.lastSavedAt) return `已保存`;
    return state.current?.dirty ? '本地已保存' : '已保存';
  }

  function getColumns(state) {
    return state.detail?.columns || state.current?.columns || [];
  }

  function renderColumnNav(state) {
    const cols = getColumns(state);
    if (!cols.length) { el.columnNav.hidden = true; el.columnNav.innerHTML = ''; return; }
    let active = cols.find((c) => c.slug === state.activeColumnSlug) || cols[0];
    if (!active) { el.columnNav.hidden = true; return; }
    state.activeColumnSlug = active.slug;
    const prev = active.previous || null;
    const next = active.next || null;
    el.columnNav.hidden = false;
    el.columnNav.innerHTML = `
      <div class="column-nav-inner">
        ${cols.length > 1
          ? `<select data-role="column-select" class="column-select" aria-label="切换专栏">${cols.map((c) => `<option value="${escapeHtml(c.slug)}" ${c.slug === active.slug ? 'selected' : ''}>专栏：${escapeHtml(c.name)}</option>`).join('')}</select>`
          : `<span class="column-badge">专栏</span>`}
        <div class="column-prev-next">
          <button type="button" class="column-nav-btn" data-action="column-step" data-direction="prev" ${prev ? '' : 'disabled'} title="${prev ? escapeHtml(prev.title) : '已是第一篇'}">← 上一篇：${prev ? escapeHtml(prev.title || '未命名') : '没有了'}</button>
          <span class="column-pos">《${escapeHtml(active.name)}》· 第 ${escapeHtml(active.position ?? '—')} / ${escapeHtml(active.total ?? '—')} 篇</span>
          <button type="button" class="column-nav-btn" data-action="column-step" data-direction="next" ${next ? '' : 'disabled'} title="${next ? escapeHtml(next.title) : '已是最后一篇'}">下一篇：${next ? escapeHtml(next.title || '未命名') : '没有了'} →</button>
        </div>
        <button type="button" class="icon-btn" data-action="open-series-column" data-slug="${escapeHtml(active.slug)}" data-name="${escapeHtml(active.name)}" title="打开专栏完整目录">目录</button>
      </div>`;
  }

  function renderBanners(state) {
    const note = state.current;
    let html = '';
    if (note && note.conflict) {
      html += `<div class="conflict-banner" role="alert"><span>此笔记有未解决的上传报错或同步不一致。本地修改已完整保留在本机，不会自动覆盖线上；请查看博客返回的具体原因。</span><button type="button" class="btn btn-xs" data-action="open-note-conflicts" data-id="${escapeHtml(note.id)}">查看报错原因</button></div>`;
    }
    if (state.revConflict) {
      html += `<div class="conflict-banner" role="alert"><span>保存提示：${escapeHtml(state.revConflict.message || '此笔记已在另一窗口更新')}。你的输入尚未丢失。</span><div class="inline-actions"><button type="button" class="btn btn-xs" data-action="rev-reload">加载最新版本</button><button type="button" class="btn btn-xs btn-danger-outline" data-action="rev-overwrite">保留我的内容覆盖</button></div></div>`;
    }
    if (state.remoteUpdateNotice) {
      html += `<div class="notice-banner"><span>此笔记在其他设备或窗口有更新（你正在编辑，未自动覆盖）。</span><button type="button" class="btn btn-xs" data-action="ed-reload-remote">加载最新版本</button></div>`;
    }
    el.banners.innerHTML = html;
  }

  function renderStatusbar(state) {
    if (panelOnly) return;
    if (!state.current) return;
    const body = el.textarea.value || '';
    const words = countWords(body);
    const mins = readingMinutes(words);
    const ta = el.textarea;
    const line = ta.value.slice(0, ta.selectionStart).split('\n').length;
    const col = ta.selectionStart - ta.value.lastIndexOf('\n', Math.max(0, ta.selectionStart - 1));
    const note = state.current;
    const syncText = note.conflict ? '上传冲突' : note.reviewRequired ? '待提交' : note.dirty ? '待同步' : note.remoteType === 'post' ? blogStatusLabel(note.status,state) : note.remoteType ? '博客' : '仅本地';
    el.statusbar.innerHTML = `
      <span class="save-state" id="ed-save-state">${icon(state.dirtyLocal || state.saving ? 'clock-3' : 'check-check',15)}${escapeHtml(saveStateText(state))}</span>
      <button class="sync-link" data-action="${note.conflict ? 'open-upload-errors' : note.remoteType ? 'toggle-info' : 'note-sync'}" title="${note.remoteType ? '查看博客属性' : '上传到博客'}">${icon(note.remoteType ? 'cloud' : 'hard-drive',14)} ${escapeHtml(syncText)}</button>
      <span class="statusbar-grow"></span>
      <span title="${body.length} 字符 · 第 ${line} 行，第 ${col} 列">${words} 字</span>
      <span class="reading-time">阅读 ${mins} 分钟</span>`;
  }

  function applyLayout(state) {
    if (panelOnly) {
      el.previewPane.hidden = state.infoOpen;
      el.drawer.hidden = !state.infoOpen;
      return;
    }
    const mode = state.editorMode || 'split';
    const previewOnly = mode === 'preview';
    const editOnly = mode === 'edit';
    el.editorPane.hidden = previewOnly;
    el.previewPane.hidden = editOnly;
    el.editorPane.classList.toggle('is-split', mode === 'split');
    el.previewPane.classList.toggle('is-split', mode === 'split');
    el.toolbar.style.display = previewOnly ? 'none' : '';
    el.drawer.hidden = !state.infoOpen;
  }

  function renderDrawer(state) {
    if (!state.infoOpen || !state.current) { el.drawer.hidden = true; return; }
    el.drawer.hidden = false;
    const note = state.current;
    const page = isPageNote(note);
    const about = isAboutNote(note);
    const post = note.remoteType === 'post' && !page;
    const tabs = [
      ['props', '属性'], ...(!panelOnly ? [['outline', `大纲${state.headings?.length ? `(${state.headings.length})` : ''}`]] : []),
      ['links', '链接'], ['history', '历史'],
      ...(note.remoteType === 'post' && note.remoteId ? [['comments', `评论${state.detail?.comments?.length ? `(${state.detail.comments.length})` : ''}`]] : []),
    ];
    let content = '';
    if (state.infoTab === 'props') content = renderPropsTab(state, { page, about, post });
    else if (state.infoTab === 'outline') content = renderOutlineTab(state);
    else if (state.infoTab === 'links') content = renderLinksTab(state, note);
    else if (state.infoTab === 'history') content = renderHistoryTab(state, note);
    else if (state.infoTab === 'comments') content = renderCommentsTab(state);

    el.drawer.innerHTML = `
      <div class="drawer-tabs" role="tablist">
        ${panelOnly ? '' : tool('toggle-info','x','关闭信息栏')}
        ${tabs.map(([k, label]) => `<button type="button" class="drawer-tab ${state.infoTab === k ? 'is-active' : ''}" data-action="set-info-tab" data-tab="${k}">${escapeHtml(label)}</button>`).join('')}
      </div>
      <div class="drawer-body">${content}${state.infoTab === 'history' ? '<p class="muted small history-local-tip">提示：选择‘采用博客版本更新本地’覆盖本地前，当前本地版本会自动保存到本地历史，可随时找回。</p>' : ''}</div>`;
  }

  function renderPropsTab(state, { page, about, post }) {
    const note = state.current;
    const draft = state.draft;
    const localNotebooks = state.notebooks.filter((nb) => nb.source !== 'category');
    const nbIds = new Set((draft.notebookIds || []).map(String));


    if (about) {
      const sf = note.siteFields || note.data || {};
      const readingId = String(sf.reading_category_id ?? '');
      const categories = state.notebooks.filter(nb => nb.source === 'category' && nb.remoteCategoryId);
      const missing = readingId && !categories.some(nb => String(nb.remoteCategoryId) === readingId);
      const readonly = state.capabilities?.loaded && !state.capabilities.superuser && !state.capabilities.canEditSite;
      const navVal = typeof sf.navigation === 'string' ? sf.navigation : JSON.stringify(sf.navigation ?? note.navigation ?? [], null, 2);
      const socVal = typeof sf.social === 'string' ? sf.social : JSON.stringify(sf.social ?? note.social ?? [], null, 2);
      return `<section class="prop-section">
        <label class="field-label">阅读栏目绑定的博客分类
          <select data-site-field="reading_category_id" ${readonly ? 'disabled' : ''}>
            <option value="">不绑定</option>
            ${missing ? `<option selected disabled value="${escapeHtml(readingId)}">原分类未同步，保留现有设置</option>` : ''}
            ${categories.map(nb => `<option value="${escapeHtml(nb.remoteCategoryId)}" ${String(nb.remoteCategoryId)===readingId ? 'selected':''}>${escapeHtml(nb.name)}</option>`).join('')}
          </select>
        </label>
        <p class="muted small">保存并同步后，该分类下公开的文章和笔记会出现在博客阅读栏目，馆藏文章不受影响。</p>
        <fieldset class="plain-fieldset" ${readonly ? 'disabled' : ''}>
          <label class="field-label">站点名称 <input type="text" data-site-field="name" maxlength="28" value="${escapeHtml(sf.name ?? '')}" placeholder="${escapeHtml(note.siteName || '')}"></label>
          <label class="field-label">作者署名 <input type="text" data-site-field="author" maxlength="50" value="${escapeHtml(sf.author ?? '')}"></label>
          <label class="field-label">站点简介 <textarea rows="2" data-site-field="description" maxlength="220">${escapeHtml(sf.description ?? '')}</textarea></label>
          <label class="field-label">导航配置（JSON 数组）<textarea rows="4" data-site-field="navigation">${escapeHtml(navVal === '[]' ? '' : navVal)}</textarea></label>
          <label class="field-label">社交链接（JSON 数组）<textarea rows="3" data-site-field="social">${escapeHtml(socVal === '[]' ? '' : socVal)}</textarea></label>
          <label class="field-label">页脚 <input type="text" data-site-field="footer" maxlength="130" value="${escapeHtml(sf.footer ?? '')}"></label>
        </fieldset>
        ${readonly ? '<p class="muted">当前账号只能查看站点设置。</p>' : '<button type="button" class="btn btn-sm btn-primary" data-action="save-site-fields">保存站点设置</button>'}
        ${renderPropsCommon(state, { page, about, localNotebooks, nbIds })}
      </section>`;
    }

    return `<section class="prop-section">
      ${renderPropsCommon(state, { page, about, localNotebooks, nbIds })}
    </section>`;
  }

  function renderAttributionBlock(state) {
    const note = state.current;
    const draft = state.draft;
    const cols = getColumns(state);
    const series = cols.length ? cols : (note.series || []);
    const book = state.libraryBooks.find((b) => String(b.remoteId ?? b.data?.id) === String(draft.libraryBookId ?? note.libraryBookId ?? ''));
    const catName = note.categoryName || state.notebooks.find((nb) => String(nb.remoteCategoryId) === String(draft.categoryId))?.name;
    const readingMap = { planned: '待读', reading: '在读', finished: '已读' };
    return `<div class="prop-block attribution-block">
      <div class="prop-block-title">博客归属与关联</div>
      <div class="attr-row"><span class="attr-key">博客类型</span><span>${escapeHtml(blogKindLabel(draft.kind || note.kind, state))}（<code>${escapeHtml(draft.kind || note.kind || 'note')}</code>）</span></div>
      <div class="attr-row"><span class="attr-key">博客分类</span><span>${escapeHtml(catName || '未分类')}</span></div>
      ${draft.libraryBookId ? `<div class="attr-row"><span class="attr-key">所属书目</span><span>${escapeHtml(book ? (book.data?.title || '未命名书目') : `书目 #${draft.libraryBookId}`)}${book?.data?.reading_status ? ` · ${escapeHtml(readingMap[book.data.reading_status] || book.data.reading_status)}` : ''}
        ${draft.libraryBookId ? `<button type="button" class="link-btn small" data-action="open-book-shelf" data-book-id="${escapeHtml(draft.libraryBookId)}" data-book-title="${escapeHtml(book?.data?.title || '')}">去书架</button>` : ''}</span></div>` : ''}
      <div class="attr-row"><span class="attr-key">所属专栏</span><span>${series.length ? `<div class="chip-cloud">${series.map((s) => `<button type="button" class="tag-chip clickable" data-action="open-series-column" data-slug="${escapeHtml(s.slug)}" data-name="${escapeHtml(s.name)}" title="打开该专栏章节顺序">${escapeHtml(s.name || s.slug)}${s.position ? ` (${s.position})` : ''}</button>`).join('')}</div>` : '<span class="muted small">不属于任何专栏</span>'}</span></div>
    </div>`;
  }

  function renderPropsCommon(state, { page, about, localNotebooks, nbIds }) {
    const note = state.current;
    const draft = state.draft;
    let html = page || about ? '' : renderAttributionBlock(state);
    if (!page && !about && !note.trashed && note.status !== 'trash') {
      const label = note.remoteType ? '发布设置' : '上传到博客';
      html += '<button type="button" class="btn btn-sm full-width" data-action="note-sync">' + label + '</button>';
      if (note.excerpt) html += '<p class="muted small">' + escapeHtml(note.excerpt) + '</p>';
    }
    if (page) {
      html += `<label class="field-label">页面 slug <input type="text" data-prop="slug" value="${escapeHtml(draft.slug || '')}" placeholder="留空自动生成"></label>
        <label class="field-label">页面描述 description <textarea rows="3" data-prop="excerpt">${escapeHtml(draft.excerpt || '')}</textarea></label>
        <label class="check-row"><input type="checkbox" data-prop="public" ${draft.public !== false ? 'checked' : ''}> 公开页面（关闭则仅登录用户可见）</label>`;
    }
    if (!panelOnly) html += `<div class="prop-block"><div class="prop-block-title">附加本地笔记本（不覆盖博客分类）</div>
      <div class="checkbox-list scroll-box-sm">
        ${localNotebooks.map((nb) => `<label class="check-row"><input type="checkbox" data-prop-array="notebookIds" value="${escapeHtml(nb.id)}" ${nbIds.has(String(nb.id)) ? 'checked' : ''}> ${escapeHtml(nb.name)}</label>`).join('') || '<span class="muted small">暂无本地笔记本</span>'}
      </div></div>`;
    if (!page && !about) html += `<div class="prop-block">
        <button type="button" class="btn btn-sm full-width" data-action="precheck-note">提交到博客做在线预检</button>
        ${renderPrecheckResults(state)}
      </div>`;
    return html;
  }

  function renderPrecheckResults(state) {
    if (!state.precheckIssues) return '';
    if (!state.precheckIssues.length) return '<p class="ok-text small">预检未发现问题。</p>';
    return `<ul class="issue-list">${state.precheckIssues.map((i) => `<li class="small">${escapeHtml(i.field ? `${i.field}：` : '')}${escapeHtml(i.message || i)}</li>`).join('')}</ul>`;
  }

  function renderOutlineTab(state) {
    const hs = state.headings || [];
    if (!hs.length) return '<p class="muted small pad">正文暂无 Markdown 标题（# 标题）。</p>';
    return `<div class="outline-list">${hs.map((h) => `<button type="button" class="outline-item lvl-${h.level}" data-action="scroll-heading" data-index="${h.index}" title="点击滚动到该标题">${escapeHtml(h.text)}</button>`).join('')}</div>`;
  }

  function renderLinksTab(state, note) {
    const bl = state.detail?.backlinks || [];
    const out = state.detail?.outgoing || [];
    const cols = getColumns(state);
    return `
      <p class="muted small">站内文章链接与历史别名（slug）解析与博客知识图谱一致。</p>
      ${cols.length ? `<div class="prop-block"><h4>专栏链接</h4>${cols.map((c) => `<button type="button" class="list-link-card" data-action="open-series-column" data-slug="${escapeHtml(c.slug)}" data-name="${escapeHtml(c.name)}"><strong>专栏《${escapeHtml(c.name)}》</strong><span class="muted small">第 ${escapeHtml(c.position)} / ${escapeHtml(c.total)} 篇 · /series/${escapeHtml(c.slug)}/</span></button>`).join('')}</div>` : ''}
      <div class="prop-block">
        <button type="button" class="btn btn-sm full-width" data-action="open-link-picker">插入内部笔记链接…</button>
      </div>
      <div class="prop-block">
        <h4>反向链接 backlinks（${bl.length}）</h4>
        ${bl.length ? bl.map((b) => `<button type="button" class="list-link-card" data-action="open-linked-note" data-id="${escapeHtml(b.id)}"><strong>${escapeHtml(b.title || '无标题')}</strong><span class="muted small">${escapeHtml((b.preview || '').slice(0, 60))}</span></button>`).join('') : '<p class="muted small">暂无其它本地笔记链接到本篇。</p>'}
      </div>
      <div class="prop-block">
        <h4>正文指向的链接 outgoing（${out.length}）</h4>
        ${out.length ? out.map((o) => `<button type="button" class="list-link-card" data-action="open-linked-note" data-id="${escapeHtml(o.id)}"><strong>${escapeHtml(o.title || o.slug || '链接')}</strong>${o.slug ? `<span class="muted small">/post/${escapeHtml(o.slug)}/</span>` : ''}</button>`).join('') : '<p class="muted small">正文暂未发现可解析的内部链接。</p>'}
      </div>
      ${note.remoteType === 'post' && note.remoteId ? `<div class="prop-block">
        <h4>博客限时预览链接</h4>
        <p class="muted small">草稿未公开时可生成限时预览链接（令牌仅在生成时返回）。</p>
        <label class="field-label">有效期
          <select data-role="preview-duration">
            <option value="900" ${state.previewDuration === 900 ? 'selected' : ''}>15 分钟（900 秒）</option>
            <option value="3600" ${state.previewDuration === 3600 ? 'selected' : ''}>1 小时（3600 秒）</option>
            <option value="86400" ${state.previewDuration === 86400 ? 'selected' : ''}>24 小时（86400 秒）</option>
          </select></label>
        <div class="inline-actions">
          <button type="button" class="btn btn-sm btn-primary" data-action="share-preview-create">生成预览链接</button>
          <button type="button" class="btn btn-sm" data-action="share-preview-refresh-list">已有预览列表</button>
        </div>
        ${state.sharePreviews ? `<div class="preview-list-box">${state.sharePreviews.map((p) => `<div class="preview-row"><span class="small">过期：${escapeHtml(formatDate(p.expires || p.expiresAt))}</span><button type="button" class="btn btn-xs" data-action="share-preview-revoke" data-id="${escapeHtml(p.id)}">撤销</button></div>`).join('') || '<p class="muted small">暂无有效预览</p>'}</div>` : ''}
      </div>` : ''}`;
  }

  function renderHistoryTab(state, note) {
    const hd = state.historyData;
    let html = `<div class="segmented full-width">
      <button type="button" class="${state.historyTab === 'local' ? 'is-active' : ''}" data-action="history-tab" data-hist="local">本地历史</button>
      <button type="button" class="${state.historyTab === 'remote' ? 'is-active' : ''}" data-action="history-tab" data-hist="remote">博客版本</button>
    </div>`;
    if (state.historyLoading) html += '<p class="muted small pad">正在加载历史版本…</p>';
    if (state.viewingHistory) {
      const vh = state.viewingHistory;
      html += `<div class="history-viewer">
        <div class="section-head"><strong>${escapeHtml(vh.title)}</strong><button type="button" class="icon-btn" data-action="close-history-view">×</button></div>
        ${vh.diff ? `<pre class="diff-view">${vh.diff.map((d) => `<div class="diff-${d.type}">${d.type === 'add' ? '+ ' : d.type === 'del' ? '- ' : '  '}${escapeHtml(d.text)}</div>`).join('')}</pre>` : `<pre class="body-preview-pre">${escapeHtml(vh.body || '')}</pre>`}
        ${vh.restoreId ? `<button type="button" class="btn btn-sm btn-primary full-width" data-action="restore-history" data-id="${escapeHtml(vh.restoreId)}">恢复此版本</button>` : ''}
        ${vh.remoteRecordId ? `<button type="button" class="btn btn-sm btn-primary full-width" data-action="restore-remote-version" data-record-id="${escapeHtml(vh.remoteRecordId)}" data-remote-version-id="${escapeHtml(vh.remoteVersionId || '')}">恢复此博客版本（保留当前发布状态）</button>` : ''}
      </div>`;
    }
    if (state.historyTab === 'local') {
      const items = hd?.local || [];
      html += `<div class="history-list">${items.length ? items.map((h) => `<div class="history-item">
        <div class="small"><strong>${escapeHtml(formatDate(h.createdAt))}</strong> · ${escapeHtml(h.source || '快照')}</div>
        <div class="muted small text-ellipsis">${escapeHtml(h.preview || h.title || '')}</div>
        <div class="inline-actions">
          <button type="button" class="btn btn-xs" data-action="view-history" data-id="${escapeHtml(h.id)}">查看差异</button>
          <button type="button" class="btn btn-xs" data-action="restore-history" data-id="${escapeHtml(h.id)}">恢复</button>
        </div>
      </div>`).join('') : (!state.historyLoading ? '<p class="muted small pad">暂无本地历史快照。</p>' : '')}</div>`;
    } else {
      const items = hd?.remote || [];
      html += `<div class="history-list">${items.length ? items.map((r, idx) => {
        const snap = r.snapshot || r.data?.snapshot || {};
        return `<div class="history-item">
          <div class="small"><strong>${escapeHtml(formatDate(r.created || r.data?.created))}</strong></div>
          <div class="muted small text-ellipsis">${escapeHtml(snap.title || r.title || `远端版本 #${r.remoteId || ''}`)}</div>
          <div class="inline-actions">
            <button type="button" class="btn btn-xs" data-action="view-remote-version" data-index="${idx}">对比正文</button>
            <button type="button" class="btn btn-xs" data-action="restore-remote-version" data-record-id="${escapeHtml(r.id || r.remoteRecordId || '')}" data-remote-version-id="${escapeHtml(r.remoteId || '')}">恢复</button>
          </div>
        </div>`;
      }).join('') : (!state.historyLoading ? '<p class="muted small pad">暂无博客版本记录（同步后显示）。</p>' : '')}</div>`;
    }
    return html;
  }

  function renderCommentsTab(state) {
    const comments = state.detail?.comments || [];
    if (!comments.length) return '<p class="muted small pad">暂无评论，或尚未同步评论数据。</p>';
    return `<div class="comment-mini-list">
      <button type="button" class="btn btn-sm full-width" data-action="open-comment-admin">打开评论审核台（完整审核 / 撤回 / 删除）</button>
      ${comments.map((raw) => {
        const c = raw.data && typeof raw.data === 'object' ? { ...raw.data } : raw;
        const cid = c.id ?? raw.remoteId ?? raw.id;
        const postId = c.post_id ?? state.current.remoteId;
        return `<div class="comment-mini-item">
          <div class="small"><strong>${escapeHtml(c.name || '匿名')}</strong> · <span class="badge">${escapeHtml(c.status || '')}</span>${c.withdrawn ? ' <span class="muted small">已撤回</span>' : ''}</div>
          <p class="small comment-body-text">${escapeHtml(c.body || '')}</p>
          <div class="muted small">${escapeHtml(formatDate(c.created))} ${c.parent_id ? `· 回复 #${escapeHtml(c.parent_id)}` : ''}</div>
          <button type="button" class="btn btn-xs" data-action="note-comment-reply" data-comment-id="${escapeHtml(cid)}" data-post-id="${escapeHtml(postId)}">回复</button>
        </div>`;
      }).join('')}
    </div>`;
  }

  function renderLinkSuggest(state) {
    const ls = state.linkSuggest;
    if (!ls || !ls.open) { el.suggest.hidden = true; return; }
    el.suggest.hidden = false;
    const lh = parseFloat(getComputedStyle(el.textarea).lineHeight) || 24;
    const line = el.textarea.value.slice(0, ls.start).split('\n').length - 1;
    const top = Math.min(Math.max(8, line * lh + 24 - el.textarea.scrollTop), Math.max(8, el.textarea.clientHeight - 220));
    el.suggest.style.top = `${Math.max(8, top)}px`;
    el.suggest.innerHTML = `
      <div class="suggest-head small muted">内部链接：${ls.query ? `“${escapeHtml(ls.query)}”` : '输入关键词筛选'}</div>
      ${ls.items.length ? ls.items.map((it, i) => `<button type="button" class="suggest-item ${i === ls.active ? 'is-active' : ''}" data-action="pick-link-suggest" data-index="${i}"><strong>${escapeHtml(it.title || '无标题')}</strong><span class="muted small">${it.slug ? `/post/${escapeHtml(it.slug)}/` : ''}</span></button>`).join('') : '<div class="suggest-empty small muted">无匹配笔记（继续输入或按 Esc 关闭）</div>'}
      <div class="suggest-foot small muted">↑↓ 选择 · Enter 插入 · Esc 关闭</div>`;
  }

  function render(state, { reloadNote = false, updatePreview = true } = {}) {
    if (panelOnly) {
      if (!state.current || state.noteLocked) return;
      applyLayout(state);
      renderBanners(state);
      if (state.infoOpen) renderDrawer(state);
      else {
        el.title.textContent = state.draft.title || '无标题';
        if (updatePreview || reloadNote) renderPreview(state);
      }
      return;
    }
    if (!state.current || !state.currentId) {
      el.empty.hidden = false;
      el.shell.hidden = true;
      el.locked.hidden = true;
      loadedNoteId = null;
      return;
    }
    el.empty.hidden = true;
    if (state.noteLocked) {
      el.shell.hidden = true;
      el.locked.hidden = false;
      el.columnNav.hidden = true;
      el.lockedTitle.textContent = `笔记「${state.current.title || '已锁定笔记'}」已加锁`;
      loadedNoteId = null;
      return;
    }
    el.locked.hidden = true;
    el.shell.hidden = false;

    const changedId = loadedNoteId !== state.currentId;
    const switched = changedId || reloadNote;
    if (switched) {
      loadedNoteId = state.currentId;
      lastPreviewBody = null;
      if (changedId) {
        el.textarea.scrollTop = el.previewPane.scrollTop = 0;
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
          el.main.animate([{ opacity: .45, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 170, easing: 'ease-out' });
      }
      el.textarea.value = state.draft.body ?? '';
      el.textarea.spellcheck = state.settings.spellcheck !== false && state.settings.spellcheck !== undefined;
    } else {
      if (el.textarea.value !== state.draft.body && (state.draftExternalUpdate || document.activeElement !== el.textarea && state.syncDraftToDom)) {
        el.textarea.value = state.draft.body || '';
      }
      el.textarea.spellcheck = Boolean(state.settings.spellcheck);
    }
    state.draftExternalUpdate = false;
    state.syncDraftToDom = false;

    renderHeader(state);
    renderBanners(state);
    renderColumnNav(state);
    applyLayout(state);
    if (switched || updatePreview || (state.editorMode !== 'edit' && lastPreviewBody !== el.textarea.value)) renderPreview(state);
    else renderStatusbar(state);
    renderDrawer(state);
    renderLinkSuggest(state);
  }

  function applyFormat(fmt) {
    const ta = el.textarea;
    ta.focus();
    switch (fmt) {
      case 'h1': prefixLines(ta, '# '); break;
      case 'h2': prefixLines(ta, '## '); break;
      case 'h3': prefixLines(ta, '### '); break;
      case 'bold': wrapSelection(ta, '**', '**', '加粗文字'); break;
      case 'italic': wrapSelection(ta, '*', '*', '斜体文字'); break;
      case 'strike': wrapSelection(ta, '~~', '~~', '删除线'); break;
      case 'highlight': wrapSelection(ta, '==', '==', '高亮文字'); break;
      case 'code': wrapSelection(ta, '`', '`', 'code'); break;
      case 'codeblock': wrapSelection(ta, '```\n', '\n```', '// 代码'); break;
      case 'quote': prefixLines(ta, '> '); break;
      case 'ul': prefixLines(ta, '- '); break;
      case 'ol': prefixLines(ta, '1. ', true); break;
      case 'task': prefixLines(ta, '- [ ] '); break;
      case 'link': wrapSelection(ta, '[', '](https://)', '链接文字'); break;
      case 'internal-link': insertTextAtCursor('[[', 0); break;
      case 'image': el.fileInput.click(); return;
      case 'table': insertBlock(ta, '| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |\n'); break;
      case 'hr': insertBlock(ta, '---\n'); break;
      case 'details': wrapSelection(ta, ':::details 折叠标题\n', '\n:::', '折叠内容'); break;
      case 'datetime': insertTextAtCursor(formatDate(new Date().toISOString())); break;
      default: break;
    }
    if (fmt === 'internal-link') {
      callbacks.onCaretTriggerLink?.();
    }
    saveSelection();
    callbacks.onBodyInput(ta.value);
    renderPreview(callbacks.getState());
    maybeTypewriter();
  }

  function insertTextAtCursor(text, selectBack = 0) {
    const ta = el.textarea;
    ta.focus();
    const start = ta.selectionStart; const end = ta.selectionEnd;
    ta.setRangeText(text, start, end, 'end');
    const pos = start + text.length - selectBack;
    ta.setSelectionRange(Math.max(start, pos), Math.max(start, pos));
    saveSelection();
  }

  function insertAtSavedSelection(text) {
    const ta = el.textarea;
    const start = Math.min(savedSelection.start, ta.value.length);
    const end = Math.min(savedSelection.end, ta.value.length);
    ta.focus();
    ta.setRangeText(text, start, end, 'end');
    ta.setSelectionRange(start + text.length, start + text.length);
    saveSelection();
  }

  return {
    el,
    render,
    renderPreview,
    renderHeader,
    renderBanners,
    renderColumnNav,
    renderStatusbar,
    renderDrawer,
    renderLinkSuggest,
    applyLayout,
    applyFormat,
    insertTextAtCursor,
    insertAtSavedSelection,
    saveSelection,
    getSavedSelection: () => ({ ...savedSelection }),
    scrollCursorToMiddle,
    focusTextarea: () => el.textarea.focus(),
    updateSaveText: (state) => {
      renderStatusbar(state);
    },
    scrollToHeading(index) {
      const hs = el.preview.querySelectorAll('h1, h2, h3, h4, h5, h6');
      const target = hs[index];
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    openFilePicker: () => el.fileInput.click(),
    handleEnter: () => false,
  };
}
