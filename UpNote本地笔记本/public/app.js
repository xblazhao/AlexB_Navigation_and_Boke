import { api, ApiError, downloadExport, rawFileRequest, setAppLockHandler } from './js/api.js';
import {
  escapeHtml, formatDate, formatTime, toLocalDatetimeInput, fromLocalDatetimeInput,
  copyText, debounce, preserveFocus, setPath, lineDiff, uid,
} from './js/utils.js';
import { icon, tool } from './js/icons.js';
import { state } from './js/state.js';
import { handleEditorEnter } from './js/markdown-ui.js';
import { isDesktopPanel, sendToDesktop, startDesktopPanel, panelTheme, notifyLock,
  markSaved, pendingDraft, protectDraft, trackAction } from './js/desktop-panel.js';
import { renderSidebar, renderOrganizer } from './js/views/sidebar.js';
import { renderNoteList } from './js/views/list.js';
import { createEditorView } from './js/views/editor.js';
import { renderRecordsPanel } from './js/views/records.js';
import { renderActivePanel } from './js/views/panels.js';
import { renderModal } from './js/views/modals.js';
import {
  handlePanelAction, handlePanelSubmit, handleFileInputChange, importFiles, loadRecords,
} from './js/panel-controller.js';
import { openStickyWindow } from './js/sticky.js';

const dom = {
  topbar: document.querySelector('#topbar'),
  syncAlertBanner: document.querySelector('#sync-alert-banner'),
  sidebar: document.querySelector('#sidebar'),
  noteList: document.querySelector('#note-list-pane'),
  editorView: document.querySelector(isDesktopPanel ? '#note-detail' : '#editor-view'),
  panelView: document.querySelector('#panel-view'),
  modalRoot: document.querySelector('#modal-root'),
  toastRoot: document.querySelector('#toast-root'),
  lockScreen: document.querySelector('#lock-screen'),
};

// ---- Module-local runtime variables ----
let editSeq = 0;
let dirtyLocal = false;
let saving = false;
let saveTimer = null;
let savePromise = null;
let saveAgain = false;
let historyLoadSeq = 0;
let linkSuggestSeq = 0;
let commandSearchSeq = 0;
let linkPickerSeq = 0;
let modalSubmitHandler = null;
let modalSubmitting = false;
let eventSource = null;
let lastModalType = '';
let lockScreenMode = 'unlock';
let lastUploadErrToastMsg = '';
let lastUploadErrToastAt = 0;
let lastScrolledFocusKey = '';
let noteUploadInFlight = null;
const nonCatNotebookSet = () => new Set(state.notebooks.filter((nb) => nb.source !== 'category').map((nb) => String(nb.id)));

// ---- Toast / modal helpers ----
export function showToast(message, type = 'info', duration = 3800) {
  const box = document.createElement('div');
  box.className = `toast ${type === 'error' ? 'toast-error' : type === 'success' ? 'toast-success' : ''}`;
  const text = document.createElement('span');
  text.textContent = String(message ?? '');
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.addEventListener('click', () => box.remove());
  box.append(text, close);
  dom.toastRoot.appendChild(box);
  while (dom.toastRoot.children.length > 5) dom.toastRoot.firstElementChild?.remove();
  setTimeout(() => { if (box.isConnected) box.remove(); }, duration);
}

export function openFormModal({ title, description = '', fields = [], submitLabel = '确定', onSubmit }) {
  modalSubmitHandler = onSubmit;
  modalSubmitting = false;
  state.modal = { type: 'form', title, description, fields, submitLabel };
  renderModalRoot(true);
}

export function closeModal() {
  if (!state.modal) return;
  state.modal = null;
  modalSubmitHandler = null;
  dom.modalRoot.innerHTML = '';
  lastModalType = '';
}

function showInfoModal(title, htmlBody, wide = false) {
  state.modal = { type: 'info', title, htmlBody, wide };
  renderModalRoot(true);
}

function renderModalRoot(forceFocus = false) {
  if (!state.modal) { dom.modalRoot.innerHTML = ''; lastModalType = ''; return; }
  preserveFocus(dom.modalRoot, () => { dom.modalRoot.innerHTML = renderModal(state); });
  const typeChanged = lastModalType !== state.modal.type;
  lastModalType = state.modal.type;
  if (forceFocus || typeChanged || !dom.modalRoot.contains(document.activeElement)) {
    const card = dom.modalRoot.querySelector('.modal-card');
    const target = card?.querySelector('[data-role="command-input"], [data-role="link-picker-input"]')
      || card?.querySelector('input:not([type="checkbox"]):not([type="hidden"]), textarea, select');
    if (target) {
      try {
        target.focus({ preventScroll: true });
        if (typeof target.setSelectionRange === 'function' && target.type !== 'number') target.setSelectionRange(target.value.length, target.value.length);
      } catch (_) { /* ignore */ }
    }
  }
}

function openPromptSingle(title, name, label, initial, onSubmit, extra = {}) {
  openFormModal({
    title,
    fields: [{ name, label, type: 'text', value: initial ?? '', required: true, ...extra }],
    onSubmit: async (v) => onSubmit(v[name]),
  });
}

// ---- Theme & chrome ----
function applySettings() {
  const s = state.settings || {};
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = panelTheme() || (s.theme === 'system' || !s.theme ? (prefersDark ? 'dark' : 'light') : s.theme);
  document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  document.body.classList.toggle('theme-dark', theme === 'dark');
  document.documentElement.style.setProperty('--editor-font-size', `${s.fontSize || 15}px`);
  document.body.classList.toggle('typewriter-mode', Boolean(s.typewriter));
  document.body.classList.remove('page-width-normal', 'page-width-wide', 'page-width-full');
  document.body.classList.add(`page-width-${s.pageWidth || 'normal'}`);
  document.body.classList.toggle('focus-mode', Boolean(state.focusMode));
  if (editor?.el?.textarea) editor.el.textarea.spellcheck = Boolean(s.spellcheck);
}

function applyPanelChrome() {
  const isNotes = state.activePanel === 'notes';
  document.body.dataset.panelWide = isNotes ? 'false' : 'true';
  document.body.dataset.mobilePane = state.mobilePane || 'list';
  dom.editorView.hidden = !isNotes;
  dom.panelView.hidden = isNotes;
}

function syncUploadErrorCount() {
  const s = state.sync || {};
  return Math.max(Number(s.errorCount || 0), Number(s.conflictCount || 0));
}

function computeSyncPill() {
  const s = state.sync || {};
  const errN = syncUploadErrorCount();
  if (errN > 0) return { label: `上传报错 ${errN}`, cls: 'state-conflict state-error has-upload-errors', action: 'open-upload-errors' };
  if (!s.configured) return { label: '连接博客', cls: 'state-offline', dot: '' };
  if (s.state === 'syncing') return { label: '同步中…', cls: 'state-syncing' };
  if (s.state === 'conflict') return { label: '同步不一致', cls: 'state-conflict', action: 'open-upload-errors' };
  if (s.state === 'error') return { label: '同步异常', cls: 'state-error' };
  if (s.pendingCount > 0) return { label: `待同步 ${s.pendingCount}`, cls: s.online ? 'state-online' : 'state-offline' };
  if (s.state === 'offline' || !s.online && !s.lastSyncAt) return { label: '离线·本地可用', cls: 'state-offline' };
  if (s.state === 'synced' || s.lastSyncAt) return { label: `已同步 ${formatTime(s.lastSyncAt)}`, cls: 'state-synced' };
  return { label: s.online ? '在线待命' : '离线·本地可用', cls: s.online ? 'state-online' : 'state-offline' };
}

function renderSyncAlertBanner() {
  if (!dom.syncAlertBanner) return;
  const s = state.sync || {};
  const errN = syncUploadErrorCount();
  if (errN > 0) {
    dom.syncAlertBanner.innerHTML = `<div class="sync-error-bar" role="alert">
      <span class="sync-error-bar-text">有 ${escapeHtml(errN)} 篇内容未能上传到博客（本地修改已保留，未覆盖线上）</span>
      <span class="sync-error-bar-actions">
        <button type="button" class="btn btn-xs btn-danger-outline" data-action="open-upload-errors">查看原因与处理</button>
        <button type="button" class="btn btn-xs" data-action="retry-unblocked-sync">重试未阻塞项</button>
      </span>
    </div>`;
    return;
  }
  dom.syncAlertBanner.innerHTML = '';
}

async function retryUnblockedSync() {
  try {
    await api('/sync/now', { method: 'POST', body: {} });
    showToast('已触发重试未阻塞项（存在报错的笔记仍需先处理原因）', 'info');
  } catch (err) {
    showToast(`重试触发失败：${err.message}`, 'error', 5000);
  }
  await refreshSyncStatus();
  if (state.activePanel === 'conflicts') await loadConflicts();
}

function renderTopbar() {
  renderSyncAlertBanner();
  if (state.appInfo?.markdown?.error) dom.syncAlertBanner.insertAdjacentHTML('beforeend', `<div class="sync-error-bar" role="alert">${escapeHtml(state.appInfo.markdown.error)}</div>`);
  if (isDesktopPanel) return;
  const sp = computeSyncPill();
  const paired = state.sync.configured;
  const glyph = sp.action ? 'circle-alert' : !paired ? 'cloud' : state.sync.online ? 'cloud-check' : 'cloud-off';
  dom.topbar.innerHTML = `
    <div class="sync-line">
      <button class="sync-pill ${sp.cls}" data-action="${sp.action || 'open-sync-settings'}" title="${escapeHtml(state.sync.message || '同步与配对')}">${icon(glyph)} ${escapeHtml(sp.label)}</button>
      ${paired ? tool('sync-now','refresh-cw','立即同步') : ''}
    </div>
    <div class="foot-tools">
      ${tool('open-panel','settings','设置','data-panel="settings"')}
      ${tool('open-panel','import','导入与导出','data-panel="importExport"')}
      ${tool('lock-app-top','lock-keyhole','立即锁定')}
      ${tool('cycle-theme',state.settings.theme === 'system' ? 'monitor' : state.settings.theme === 'light' ? 'sun' : 'moon','切换浅色、深色或跟随系统')}
    </div>`;
}

function renderSidebarPane() {
  if (isDesktopPanel) {
    if (state.activePanel === 'organize') renderPanel({ preserve: true });
    return;
  }
  const y = dom.sidebar.querySelector('.sidebar-scroll')?.scrollTop || 0;
  const expanded = Array.from(dom.sidebar.querySelectorAll('details[open] summary'), n => n.textContent);
  dom.sidebar.innerHTML = renderSidebar(state);
  dom.sidebar.querySelector('.sidebar-footer').append(dom.topbar);
  for (const d of dom.sidebar.querySelectorAll('details')) d.open = expanded.includes(d.querySelector('summary').textContent);
  dom.sidebar.querySelector('.sidebar-scroll').scrollTop = y;
}

function renderListPane() {
  if (isDesktopPanel) return;
  const y = dom.noteList.querySelector('.note-list-scroll')?.scrollTop || 0;
  preserveFocus(dom.noteList, () => { dom.noteList.innerHTML = renderNoteList(state); });
  dom.noteList.querySelector('.note-list-scroll').scrollTop = y;
}

function renderPanel(opts = {}) {
  if (state.activePanel === 'notes') return;
  const expanded = opts.preserve && state.activePanel === 'syncSettings'
    ? [...dom.panelView.querySelectorAll('details[data-sync-section][open]')].map(el => el.dataset.syncSection) : [];
  const html = state.activePanel === 'records' ? renderRecordsPanel(state)
    : state.activePanel === 'organize' ? renderOrganizer(state) : renderActivePanel(state);
  if (opts.preserve) preserveFocus(dom.panelView, () => { dom.panelView.innerHTML = html; });
  else dom.panelView.innerHTML = html;
  if (expanded.length) {
    for (const el of dom.panelView.querySelectorAll('details[data-sync-section]')) {
      if (expanded.includes(el.dataset.syncSection)) el.open = true;
    }
  }
  if (state.activePanel === 'conflicts' && state.conflictFocusId) {
    const focusKey = String(state.conflictFocusId);
    const matchedItem = (state.conflicts || []).find((c) => String(c.id) === focusKey)
      || (state.conflicts || []).find((c) => c.noteId && String(c.noteId) === focusKey);
    const targetCardId = matchedItem ? String(matchedItem.id) : focusKey;
    const target = Array.from(dom.panelView.querySelectorAll('.conflict-card[data-conflict-id]')).find((el) => el.dataset.conflictId === targetCardId);
    if (target && lastScrolledFocusKey !== `${focusKey}:${target.dataset.conflictId}`) {
      lastScrolledFocusKey = `${focusKey}:${target.dataset.conflictId}`;
      target.scrollIntoView({ block: 'center' });
    }
  }
}

function renderEditor(opts = {}) {
  editor.render(state, opts);
}

function renderDrawerPreservingScroll() {
  const body = editor.el.drawer.querySelector('.drawer-body');
  const top = body ? body.scrollTop : 0;
  editor.renderDrawer(state);
  const next = editor.el.drawer.querySelector('.drawer-body');
  if (next) next.scrollTop = top;
}

// ---- Editor instance ----
const editor = createEditorView(dom.editorView, {
  getState: () => state,
  onBodyInput(value) {
    if (!state.currentId || state.noteLocked) return;
    state.draft.body = value;
    editSeq += 1;
    dirtyLocal = true;
    state.dirtyLocal = true;
    scheduleSave(450);
    editor.updateSaveText(state);
    checkLinkTrigger();
  },
  onTitleInput(value) {
    if (!state.currentId || state.noteLocked) return;
    state.draft.title = value;
    editSeq += 1;
    dirtyLocal = true;
    state.dirtyLocal = true;
    scheduleSave(450);
    editor.updateSaveText(state);
  },
  onEditorKeydown(e) {
    handleTextareaKeydown(e);
  },
  onPaste(e) {
    const files = Array.from(e.clipboardData?.files || []);
    if (files.length) {
      e.preventDefault();
      uploadFilesIntoEditor(files);
    }
  },
  onDrop(e) {
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length) {
      e.preventDefault();
      uploadFilesIntoEditor(files);
    }
  },
  onUploadFiles(files) { uploadFilesIntoEditor(files); },
  onEditorScroll(ta) {
    if (state.editorMode !== 'split' || ta.dataset.syncingScroll === '1') return;
    // 轻量比例滚动同步：仅当预览非用户当前悬停滚动时平滑跟随
    if (!state.syncScrollEnabled) return;
    const maxA = ta.scrollHeight - ta.clientHeight;
    const ratio = maxA > 0 ? ta.scrollTop / maxA : 0;
    editor.el.previewPane.scrollTop = ratio * Math.max(0, editor.el.previewPane.scrollHeight - editor.el.previewPane.clientHeight);
  },
  onCaretTriggerLink() { checkLinkTrigger(); },
  onEditorCaretMove() {
    if (state.linkSuggest.open) checkLinkTrigger(true);
    editor.renderStatusbar(state);
  },
}, isDesktopPanel);

editor.el.preview.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (a && a.hasAttribute('data-internal-link')) {
    e.preventDefault();
    resolveAndOpenLink(a.getAttribute('data-internal-link'));
    return;
  }
  if (a && a.hasAttribute('data-blog-link')) {
    e.preventDefault();
    const path = a.getAttribute('data-blog-link');
    const base = (state.sync.sourceUrl || state.sync.serverUrl || state.blogMeta?.serverUrl || state.appInfo.defaultServerUrl || '').replace(/\/$/, '');
    const fullUrl = path.startsWith('http') ? path : `${base}${path}`;
    if (e.altKey || e.ctrlKey || e.metaKey) { window.open(fullUrl, '_blank', 'noopener'); return; }
    resolveAndOpenLink(path, fullUrl);
    return;
  }
  const img = e.target.closest('img');
  if (img && img.src) {
    state.modal = { type: 'image', src: img.src, title: img.alt || '图片预览' };
    renderModalRoot(true);
  }
});

editor.el.preview.addEventListener('change', trackAction(async (e) => {
  const cb = e.target.closest('input[type="checkbox"][data-task-line]');
  if (!cb || !state.currentId) return;
  try {
    await toggleTodo(state.currentId, Number(cb.dataset.taskLine), cb.checked);
  } catch (err) {
    cb.checked = !cb.checked;
    showToast(`任务状态更新失败：${err.message}`, 'error');
  }
}));

async function resolveAndOpenLink(target, fallbackExternalUrl = '') {
  try {
    const res = await api('/links/resolve', { method: 'POST', body: { target } });
    if (res && res.noteId) { await openNote(res.noteId); return; }
  } catch (_) { /* try fallback */ }
  if (String(target).startsWith('upnote://note/')) {
    const uuidPart = String(target).slice('upnote://note/'.length);
    if (uuidPart) {
      try { await openNote(uuidPart); return; } catch (_) { /* ignore */ }
    }
  }
  if (fallbackExternalUrl) window.open(fallbackExternalUrl, '_blank', 'noopener');
  else showToast('未找到对应本地笔记（可能尚未同步到本机）', 'info');
}

// ---- Bootstrap & metadata ----
async function bootstrap({ keepSelection = true } = {}) {
  try {
    const data = await api('/bootstrap');
    if (data && data.locked) { showLockScreen(); return false; }
    state.boot = data;
    state.spaces = data.spaces || [];
    state.notebooks = data.notebooks || [];
    state.tags = data.tags || [];
    state.counts = data.counts || {};
    state.sync = data.sync || state.sync;
    state.capabilities = data.capabilities || {};
    state.appInfo = data.app || state.appInfo;
    state.blogMeta = data.blogMeta || {};
    state.settings = { ...state.settings, ...(data.settings || {}) };
    if (!state.ready) {
      state.editorMode = state.settings.editorMode || 'split';
      state.sort = state.settings.sort || 'updated_desc';
      state.focusMode = !isDesktopPanel && Boolean(state.settings.focusModeDefault);
      state.infoOpen = false;
    }
    state.ready = true;
    applySettings();
    applyPanelChrome();
    renderTopbar();
    renderSidebarPane();
    renderListPane();
    if (!eventSource) initEvents();
    if (isDesktopPanel) return true;
    loadTemplates(false);
    ensureLibraryBooks();

    // URL clip bookmarklet prefill
    const params = new URLSearchParams(location.search);
    if (params.get('clipUrl')) {
      state.clipPrefill = { url: params.get('clipUrl') || '', title: params.get('clipTitle') || '', selection: params.get('clipSel') || '' };
      state.activePanel = 'importExport';
      applyPanelChrome();
      renderPanel();
    }

    await loadNotes({ autoOpenFirst: !keepSelection || !state.currentId, silent: false });
    if (keepSelection && state.currentId) {
      // Refresh open note softly only if no unsaved input
      if (!dirtyLocal && !saving) await reloadCurrentNoteSoft(true);
    }
    return true;
  } catch (err) {
    if (err.status === 423) { showLockScreen(); return false; }
    if (isDesktopPanel) throw err;
    showToast(`初始化失败：${err.message}`, 'error', 8000);
    dom.topbar.innerHTML = `<span class="brand">UpNote 本地笔记本</span><span class="warn-text small">本地服务未就绪：${escapeHtml(err.message)}</span><button type="button" class="btn btn-sm" data-action="retry-bootstrap">重试连接</button>`;
    return false;
  }
}

async function refreshMeta() {
  try {
    const data = await api('/bootstrap');
    if (!data || data.locked) return;
    state.spaces = data.spaces || state.spaces;
    state.notebooks = data.notebooks || state.notebooks;
    state.tags = data.tags || state.tags;
    state.counts = data.counts || state.counts;
    state.appInfo = data.app || state.appInfo;
    state.capabilities = data.capabilities || state.capabilities;
    state.blogMeta = data.blogMeta || state.blogMeta || {};
    state.sync = { ...state.sync, ...(data.sync || {}) };
    renderTopbar();
    renderSidebarPane();
  } catch (_) { /* background refresh */ }
}

async function refreshSyncStatus() {
  try {
    const settingsOpen = state.activePanel === 'syncSettings';
    const [s, coverage, actions] = await Promise.all([
      api('/sync/status'),
      settingsOpen ? api('/sync/coverage').catch(() => null) : null,
      settingsOpen ? api('/action-results', { query: { limit: 20 } }).catch(() => null) : null,
    ]);
    state.sync = { ...state.sync, ...s };
    if (coverage) state.syncCoverage = coverage;
    if (actions) state.syncActionResults = actions.items || [];
    renderTopbar();
  } catch (_) { /* fall back to sync settings */ }
}

async function recheckBlog() {
  if (state.syncRecheckBusy) return;
  const previous = state.sync.lastRecheckAt;
  state.syncRecheckBusy = true;
  if (state.activePanel === 'syncSettings') renderPanel({ preserve: true });
  try {
    const result = await api('/sync/recheck', { method: 'POST', body: {} });
    state.sync = { ...state.sync, ...result };
    if (result.pending) {
      showToast('正在重新核对博客内容。可以继续在本机写作。');
    } else if (result.lastRecheckAt && result.lastRecheckAt !== previous) {
      showToast('博客内容核对完成');
    } else {
      showToast(result.lastError || result.message || '未能完成核对', 'error');
    }
  } finally {
    state.syncRecheckBusy = false;
    await refreshSyncStatus();
    if (state.activePanel === 'syncSettings') renderPanel({ preserve: true });
  }
}

async function syncNow() {
  try {
    state.sync.state = 'syncing';
    renderTopbar();
    await api('/sync/now', { method: 'POST', body: {} });
    showToast('已触发立即同步（先推本地修改，再拉博客更新）');
    const start = Date.now();
    const poll = async () => {
      try {
        const s = await api('/sync/status');
        state.sync = { ...state.sync, ...s };
        renderTopbar();
        if (s.state === 'syncing' && Date.now() - start < 15000) setTimeout(poll, 900);
        else {
          await refreshMeta();
          if (state.activePanel === 'notes') await loadNotes({ silent: true });
          if (state.activePanel === 'conflicts') await loadConflicts();
          if (state.activePanel === 'syncSettings') renderPanel({ preserve: true });
        }
      } catch (_) { renderTopbar(); }
    };
    setTimeout(poll, 700);
  } catch (err) {
    showToast(`启动同步失败：${err.message}`, 'error');
    await refreshSyncStatus();
  }
}

// ---- Notes list & views ----
async function loadNotes({ autoOpenFirst = false, silent = false } = {}) {
  const seq = ++loadNotesSeq;
  if (!silent) { state.notesLoading = true; renderListPane(); }
  try {
    let items = []; let total = 0;
    if (state.view === 'conflictCopiesEmpty') {
      items = []; total = 0;
    } else if (state.view === 'syncPending' && state.uploadFailedView) {
      const res = await api('/notes', { query: { view: 'syncPending', limit: 500 } }).catch(() => ({ items: [] }));
      items = (res.items || []).filter((n) => n.dirty || n.conflict);
      total = items.length;
      if (!items.length) {
        const allRes = await api('/notes', { query: { view: 'all', limit: 1000 } }).catch(() => ({ items: [] }));
        const dirtyAll = (allRes.items || []).filter((n) => n.dirty || n.conflict);
        items = dirtyAll;
        total = dirtyAll.length;
      }
    } else {
      const isArchived = state.view === 'archived';
      const limit = isArchived ? 1000 : state.limit;
      const query = {
        view: state.view,
        excludeReview: state.view==='syncPending' ? '1' : undefined,
        blogOnly: ['kind', 'status', 'reading', 'category', 'pinned', 'book', 'library', 'series'].includes(state.view)
          ? '1' : undefined,
        value: state.value !== null && state.value !== undefined ? state.value : '',
        q: state.q || undefined,
        sort: state.view === 'series' ? 'series' : (state.view === 'book' ? undefined : state.sort),
        limit,
        offset: isArchived ? 0 : state.offset,
      };
      if (state.view === 'series' && state.seriesPublicOnly) query.publicOnly = '1';
      try {
        const res = await api('/notes', { query });
        items = res.items || [];
        total = res.total ?? items.length;
        if (res.seriesMeta && state.view === 'series') {
          state.seriesIntro = res.seriesMeta.intro || state.seriesIntro || '';
          if (res.seriesMeta.name) state.viewLabel = `专栏：${res.seriesMeta.name}`;
        }
      } catch (err) {
        // 兼容回退：归档 / page
        if (state.view === 'archived') {
          const res = await api('/notes', { query: { view: 'all', limit: 1000, q: state.q || undefined } });
          const all = (res.items || []).filter((n) => n.archived);
          items = all; total = all.length;
        } else if (state.view === 'kind' && state.value === 'page') {
          const res = await api('/notes', { query: { view: 'all', limit: 1000 } });
          items = (res.items || []).filter((n) => n.noteType === 'page' || n.remoteType === 'page');
          total = items.length;
        } else throw err;
      }
      if (isArchived && state.clientFilter !== 'archivedServer') {
        const anyArchivedFlag = items.some((n) => n.archived);
        if (!anyArchivedFlag) items = items.filter((n) => n.archived);
        total = items.length;
        state.listNotice = '归档视图：优先使用后端归档筛选并核对 archived 标记。';
      }
    }
    if (seq !== loadNotesSeq) return;
    state.notes = items;
    state.total = total;
    state.notesLoading = false;
    renderListPane();
    if (!isDesktopPanel && autoOpenFirst && items.length && !items.some(n => n.id === state.currentId)) {
      const pane = state.mobilePane;
      await openNote(items[0].id);
      if (window.innerWidth <= 960) { state.mobilePane = pane; applyPanelChrome(); }
    } else if (!isDesktopPanel && autoOpenFirst && !items.length && !dirtyLocal && !saving) {
      state.currentId = null; state.current = null; renderEditor();
    }
  } catch (err) {
    if (seq !== loadNotesSeq) return;
    state.notesLoading = false;
    showToast(`加载笔记列表失败：${err.message}`, 'error');
    renderListPane();
  }
}
let loadNotesSeq = 0;

function defaultLabelForView(view, value) {
  if (view === 'all') return '全部笔记';
  if (view === 'local') return '纯本地笔记';
  if (view === 'trash') return '回收站';
  if (view === 'archived') return '归档笔记';
  return state.viewLabel || '笔记列表';
}

function setView(view, value = '', label = '', opts = {}) {
  if (isDesktopPanel) return sendToDesktop('view', {
    view, value: String(value ?? ''), label: label || defaultLabelForView(view, value),
    selectedIds: state.batchMode ? [...state.selectedIds] : [],
  });
  state.activePanel = 'notes';
  state.conflictCopyView = Boolean(opts.conflictCopyView);
  state.uploadFailedView = Boolean(opts.uploadFailedView);
  state.view = view;
  state.value = value === undefined || value === null ? '' : value;
  state.viewLabel = label || defaultLabelForView(view, value);
  state.clientFilter = opts.clientFilter || null;
  state.offset = 0;
  state.listNotice = opts.listNotice || '';


  if (view !== 'series') { state.seriesPublicOnly = false; state.seriesIntro = ''; }
  else state.seriesIntro = opts.intro || '';
  state.newMenuOpen = false;
  state.sidebarMenu = false || null;
  if (window.innerWidth <= 960) state.mobilePane = 'list';
  applyPanelChrome();
  renderSidebarPane();
  state.q = '';
  state.batchMode = false;
  state.selectedIds.clear();
  dom.noteList.querySelector('.note-list-scroll')?.scrollTo(0,0);
  loadNotes({ autoOpenFirst: true });
}

function setViewKeepNote() {
  if (isDesktopPanel) return;
  state.activePanel = 'notes';
  applyPanelChrome();
  renderSidebarPane();
  renderEditor({ updatePreview: true });
}

function openBookShelf(bookId, bookTitle) {
  state.activePanel = 'notes';
  setView('book', String(bookId ?? ''), `书目：${bookTitle || `#${bookId}`}`, {
    listNotice: `按博客馆藏顺序展示《${bookTitle || ''}》下的正文。`,
  });
}

function openSeriesView(slug, name, intro = '') {
  state.seriesPublicOnly = false;
  setView('series', String(slug || ''), `专栏：${name || slug}`, { intro });
}

async function readCatalogPages(path, query) {
  const items = [];
  const limit = 250;
  for (let offset = 0; ; offset += limit) {
    const response = await api(path, { query: { ...query, limit, offset } });
    const page = response.items || [];
    items.push(...page);
    if (page.length < limit || items.length >= response.total) return items;
  }
}

async function loadLibraryBrowse({ silent = false } = {}) {
  const lb = state.libraryBrowse;
  const request = (lb.request || 0) + 1;
  lb.request = request;
  lb.loading = !silent;
  if (!silent) renderPanel();
  try {
    const [books, articles] = await Promise.all([
      readCatalogPages('/records', { type: 'library_book' }),
      readCatalogPages('/notes', { view: 'library', blogOnly: '1' }),
    ]);
    if (request === lb.request) Object.assign(lb, { books, articles, error: '' });
  } catch (err) {
    if (request === lb.request) lb.error = err.message;
  } finally {
    if (request === lb.request) {
      lb.loading = false;
      if (state.activePanel === 'libraryBrowse') renderPanel({ preserve: true });
    }
  }
}

async function loadSeriesBrowse({ silent = false } = {}) {
  const sb = state.seriesBrowse;
  const request = (sb.request || 0) + 1;
  sb.request = request;
  sb.loading = !silent;
  if (!silent) renderPanel();
  try {
    const [homeRes, progress] = await Promise.all([
      api('/records', { query: { type: 'home_tools', limit: 10 } }),
      readCatalogPages('/records', { type: 'reader_progress' }),
    ]);
    if (request !== sb.request) return;
    const profiles = homeRes.items || [];
    const homeRec = profiles.find((rec) => String(rec.remoteId) === '1') || profiles[0];
    sb.homeRecord = homeRec || null;
    sb.series = Array.isArray(homeRec?.data?.series) ? homeRec.data.series : [];
    sb.progressItems = progress.filter((rec) => !rec.deleted);
    sb.error = '';
  } catch (err) {
    if (request === sb.request) sb.error = err.message;
  } finally {
    if (request === sb.request) {
      sb.loading = false;
      if (state.activePanel === 'seriesBrowse') renderPanel({ preserve: true });
    }
  }
}

async function loadGraph({ silent = false } = {}) {
  const g = state.graph;
  const request = (g.request || 0) + 1;
  g.request = request;
  g.loading = !silent;
  if (!silent) renderPanel();
  try {
    const res = await api('/graph', { query: { scope: g.scope || 'public' } });
    if (request !== g.request) return;
    g.raw = res;
    g.nodes = res.nodes || [];
    g.edges = res.edges || [];
    if (!g.nodes.some((node) => node.id === g.selectedId)) g.selectedId = g.nodes[0]?.id || null;
    g.error = '';
  } catch (err) {
    if (request === g.request) g.error = `加载关系图谱失败：${err.message}`;
  } finally {
    if (request === g.request) {
      g.loading = false;
      if (state.activePanel === 'graph') renderPanel({ preserve: true });
    }
  }
}

function selectGraphNode(id) {
  if (!state.graph.nodes.some((node) => node.id === id)) return;
  const action = document.activeElement?.dataset?.action;
  state.graph.selectedId = id;
  renderPanel({ preserve: true });
  if (action === 'graph-select-node') {
    [...dom.panelView.querySelectorAll('[data-action="graph-select-node"]')]
      .find((control) => control.dataset.id === id && control.classList.contains('graph-node'))
      ?.focus({ preventScroll: true });
  }
}

async function openRecordsType(type) {
  if (isDesktopPanel) return sendToDesktop('openPanel', { panel: 'records', recordType: type });
  state.recordType = type;
  state.rec.openedType = type;
  state.rec.editing = null;
  state.rec.filterText = '';
  state.rec.statusFilter = 'all';
  state.rec.error = '';
  state.activePanel = 'records';
  if (window.innerWidth <= 960) state.mobilePane = 'edit';
  applyPanelChrome();
  renderSidebarPane();
  renderPanel();
  await loadRecords(panelCtx);
}

// ---- Note detail & save ----
function populateDraftFromNote(note) {
  const localSet = nonCatNotebookSet();
  state.draft = {
    title: note.title || '',
    body: note.body || '',
    kind: note.kind || 'note',
    status: note.status || 'draft',
    publishAt: note.publishAt || null,
    slug: note.slug || '',
    excerpt: note.excerpt || '',
    categoryId: note.categoryId || '',
    libraryBookId: note.libraryBookId || null,
    tagIds: (note.tagIds || []).map(String),
    notebookIds: (note.notebookIds || []).map(String).filter((id) => localSet.has(id)),
    pinned: Boolean(note.pinned),
    allowComments: note.allowComments !== false,
    public: note.public !== false,
  };
  editSeq = 0;
  state.lastSavedEditSeq = 0;
  dirtyLocal = false;
  state.dirtyLocal = false;
  state.lastSavedAt = note.updatedAt || null;
}

async function openNote(id, { skipFlush = false, force = false } = {}) {
  if (!id) return;
  if (isDesktopPanel) return sendToDesktop('openNote', { id });
  if (!skipFlush) await flushSave();
  if (state.currentId === id && state.current && !force) {
    state.activePanel = 'notes';
    applyPanelChrome();
    renderEditor({ updatePreview: true });
    if (window.innerWidth <= 960) { state.mobilePane = 'edit'; document.body.dataset.mobilePane = 'edit'; }
    return;
  }
  clearTimeout(saveTimer);
  state.activePanel = 'notes';
  state.currentId = id;
  state.current = { id, title: '加载中…' };
  state.draft = { title: '', body: '', tagIds: [], notebookIds: [] };
  state.detail = { backlinks: [], outgoing: [], comments: [], columns: [] };
  state.noteLocked = false;
  state.revConflict = null;
  state.remoteUpdateNotice = false;
  state.viewingHistory = null;
  state.historyData = null;
  state.precheckIssues = null;
  state.sharePreviews = null;
  state.moreMenuOpen = false;
  state.linkSuggest.open = false;
  state.activeColumnSlug = '';
  dirtyLocal = false; saving = false;
  if (window.innerWidth <= 960) { state.mobilePane = 'edit'; }
  applyPanelChrome();
  renderSidebarPane();
  renderListPane();
  renderEditor({ reloadNote: true, updatePreview: false });

  try {
    const detail = await api(`/notes/${encodeURIComponent(id)}`);
    if (state.currentId !== id) return;
    state.current = detail.note || detail;
    state.detail = {
      backlinks: detail.backlinks || [],
      outgoing: detail.outgoing || [],
      comments: detail.comments || [],
      columns: detail.columns || detail.note?.columns || [],
    };
    if (detail.locked || (detail.note && detail.note.locked && detail.note.body === undefined)) {
      state.noteLocked = true;
      renderEditor({ reloadNote: true });
      renderListPane();
      return;
    }
    state.noteLocked = false;
    populateDraftFromNote(state.current);
    renderEditor({ reloadNote: true, updatePreview: true });
    renderListPane();
    ensureLibraryBooks();
    loadHistory();
  } catch (err) {
    if (state.currentId !== id) return;
    state.current = null;
    renderEditor();
    showToast(`打开笔记失败：${err.message}`, 'error');
  }
}

async function reloadCurrentNoteSoft(reloadEditorIfClean = true) {
  const noteId = state.currentId;
  if (!noteId || state.noteLocked) return;
  try {
    const detail = await api(`/notes/${encodeURIComponent(noteId)}`);
    if (state.currentId !== noteId || detail.locked || pendingDraft(state)) return;
    const incomingRev = Number(detail.note?.localRev || 0);
    const localRev = Number(state.current?.localRev || 0);
    if (incomingRev < localRev) return;
    if (dirtyLocal || saving) {
      if (incomingRev > localRev) { state.remoteUpdateNotice = true; editor.renderBanners(state); }
      return;
    }
    if (incomingRev === localRev && detail.note?.remoteVersion === state.current?.remoteVersion &&
        detail.note?.dirty === state.current?.dirty && detail.note?.conflict === state.current?.conflict &&
        detail.note?.body === state.draft.body && detail.note?.title === state.draft.title && !state.infoOpen) {
      editor.renderStatusbar(state);
      return;
    }
    state.detail = { backlinks: detail.backlinks || [], outgoing: detail.outgoing || [], comments: detail.comments || [], columns: detail.columns || detail.note?.columns || [] };
    state.current = detail.note;
    if (incomingRev > localRev || reloadEditorIfClean) {
      if (isDesktopPanel) {
        if (state.activePanel === 'notes') {
          populateDraftFromNote(state.current);
          renderEditor({ reloadNote: true });
        }
        return;
      }
      const ta = editor.el.textarea;
      const scroll = [ta.scrollTop, editor.el.previewPane.scrollTop];
      const hadFocus = document.activeElement === ta;
      const sel = hadFocus ? [ta.selectionStart, ta.selectionEnd] : null;
      populateDraftFromNote(state.current);
      renderEditor({ reloadNote: true, updatePreview: true });
      ta.scrollTop = scroll[0]; editor.el.previewPane.scrollTop = scroll[1];
      if (hadFocus && sel) {
        ta.focus({ preventScroll: true });
        const max = ta.value.length;
        ta.setSelectionRange(Math.min(sel[0], max), Math.min(sel[1], max));
      }
      renderDrawerPreservingScroll();
    }
  } catch (_) { /* ignore background reload errors */ }
}

function scheduleSave(delay = 450) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveCurrent(); }, delay);
}

async function flushSave() {
  clearTimeout(saveTimer);
  while (saving || dirtyLocal) {
    if (state.revConflict || !(await (saving ? savePromise : saveCurrent({ force: true })))) {
      throw new Error('当前笔记尚未保存，请先处理保存错误。');
    }
    clearTimeout(saveTimer);
  }
}

async function saveCurrent({ force = false, expectedRevOverride } = {}) {
  clearTimeout(saveTimer);
  const noteId = state.currentId;
  if (!noteId || state.noteLocked) return null;
  if (!force && !dirtyLocal) return null;
  if (saving) {
    saveAgain = true;
    return savePromise;
  }
  saving = true; state.saving = true;
  editor.updateSaveText(state);
  const seqAtSave = editSeq;
  const title = state.draft.title;
  const body = state.draft.body;
  const expectedRev = expectedRevOverride !== undefined ? expectedRevOverride : state.current?.localRev;
  const payload = { title, body };
  if (expectedRev !== undefined && expectedRev !== null) payload.expectedLocalRev = expectedRev;

  savePromise = (async () => {
    try {
      const updated = await api(`/notes/${encodeURIComponent(noteId)}`, { method: 'PUT', body: payload });
      state.lastSavedEditSeq = seqAtSave;
      if (state.currentId === noteId) {
        state.revConflict = null; state.remoteUpdateNotice = false;
        state.current = { ...state.current, ...updated };
        // 只在本地没有继续输入时回填响应文本；否则只更新元数据，绝不覆盖光标处内容
        if (editSeq === seqAtSave) {
          state.draft.body = updated.body ?? state.draft.body;
          state.draft.title = updated.title ?? state.draft.title;
          dirtyLocal = false; state.dirtyLocal = false;
        }
        state.current.localRev = updated.localRev ?? state.current.localRev;
        state.draft.tagIds = (updated.tagIds || state.draft.tagIds).map(String);
        state.lastSavedAt = new Date().toISOString();
      }
      const idx = state.notes.findIndex((n) => n.id === noteId);
      if (idx >= 0) {
        state.notes[idx] = { ...state.notes[idx], ...updated, title: editSeq === seqAtSave ? updated.title : state.notes[idx].title, preview: editSeq === seqAtSave ? (updated.preview || updated.excerpt || body.slice(0, 100)) : state.notes[idx].preview };
        renderListPane();
      }
      return updated;
    } catch (err) {
      if (err.status === 409 && err.data?.note) {
        state.revConflict = { message: err.message || '此笔记已在另一窗口更新', note: err.data.note };
        if (state.currentId === noteId) { editor.renderBanners(state); editor.updateSaveText(state); }
      } else {
        showToast(`保存失败：${err.message}`, 'error', 5000);
      }
      return null;
    } finally {
      saving = false; state.saving = false;
      editor.updateSaveText(state);
      const stillDirty = dirtyLocal && editSeq > seqAtSave;
      if ((saveAgain || stillDirty) && state.currentId === noteId && !state.revConflict) {
        saveAgain = false;
        scheduleSave(450);
      } else saveAgain = false;
    }
  })();
  return savePromise;
}

async function saveProps(patch) {
  const noteId = state.currentId;
  if (!noteId || state.noteLocked) return;
  if (patch.status === 'scheduled' || (!patch.status && patch.publishAt !== undefined && state.draft.status === 'scheduled')) {
    const pAt = patch.publishAt !== undefined ? patch.publishAt : state.draft.publishAt;
    if (!pAt) { showToast('选择定时发布时必须设置发布时间 publishAt', 'error'); renderDrawerPreservingScroll(); return; }
  }
  if (patch.status && state.draft.status === 'trash' && (patch.status === 'published' || patch.status === 'scheduled')) {
    showToast('回收站文章不能直接发布，请先把状态改为草稿 draft', 'error');
    renderDrawerPreservingScroll();
    return;
  }
  await flushSave();
  if (state.currentId !== noteId) return;
  const prevDraft = { ...state.draft };
  Object.assign(state.draft, patch);
  try {
    const body = { ...patch, expectedLocalRev: state.current?.localRev };
    const updated = await api(`/notes/${encodeURIComponent(noteId)}`, { method: 'PUT', body });
    if (state.currentId !== noteId) return;
    state.current = { ...state.current, ...updated };
    for (const [k, v] of Object.entries(patch)) {
      if (updated[k] !== undefined && !(dirtyLocal && (k === 'title' || k === 'body'))) state.draft[k] = updated[k];
      else state.draft[k] = v;
    }
    if (updated.tagIds) state.draft.tagIds = updated.tagIds.map(String);
    if (updated.libraryBookId !== undefined) state.draft.libraryBookId = updated.libraryBookId;
    state.lastSavedAt = new Date().toISOString();
    const idx = state.notes.findIndex((n) => n.id === noteId);
    if (idx >= 0) state.notes[idx] = { ...state.notes[idx], ...updated };
    renderListPane();
    renderDrawerPreservingScroll();
    if (patch.status !== undefined || patch.kind !== undefined || patch.slug !== undefined) loadNotes({ silent: true });
  } catch (err) {
    for (const key of Object.keys(patch)) state.draft[key] = prevDraft[key];
    showToast(`属性保存失败：${err.message}`, 'error', 5000);
    renderDrawerPreservingScroll();
  }
}

async function createVariant(type) {
  await flushSave();
  let note;
  try {
    if (type === 'local' || type === 'blog') {
      const kind = type === 'blog' ? 'article' : state.view === 'kind' && ['article','note','library'].includes(state.value) ?
        state.value : ['book','library'].includes(state.view) ? 'library' : ['category','blog','reading','status'].includes(state.view) ? 'article' : 'note';
      note = await api('/notes', { method: 'POST', body: {
        title: '', body: '', kind, syncToBlog: false, notebookId: state.view === 'notebook' ? state.value : undefined,
        categoryId: state.view === 'category' ? state.value : state.view === 'reading' ? state.blogMeta?.readingCategoryId : undefined,
        libraryBookId: kind==='library' && state.view==='book' ? state.value : undefined,
      } });
    } else if (type === 'page') {
      note = await api('/notes', { method: 'POST', body: { title: '未命名页面', body: '', noteType: 'page', page: true, kind: 'page', public: false, syncToBlog: true } });
      if (note.remoteType !== 'page' && note.noteType !== 'page') {
        try {
          const rec = await api('/records', { method: 'POST', body: { type: 'page', data: { title: '未命名页面', slug: '', description: '', body: '', public: false } } });
          showToast('已通过通用记录创建独立页面（已排队同步）', 'success');
          await openRecordsType('page');
          state.rec.editing = { id: rec.id, record: rec };
          renderPanel();
          return;
        } catch (e2) {
          showToast(`创建独立页面未返回 page 类型，兼容创建也未成功：${e2.message}`, 'error', 7000);
          return;
        }
      } else showToast('已创建独立页面（博客同步草稿，默认私有）', 'success');
    }
  } catch (err) {
    showToast(`新建笔记失败：${err.message}`, 'error');
    return;
  }
  if (note && note.id) {
    if (isDesktopPanel) return sendToDesktop('openNote', { id: note.id });
    state.view = 'all'; state.value = ''; state.viewLabel = '全部笔记'; state.clientFilter = null;
    state.q = ''; state.offset = 0;
    if (state.editorMode === 'preview') state.editorMode = 'edit';
    await refreshMeta();
    await openNote(note.id);
    await loadNotes({ silent: true });
    dom.noteList.querySelector('.note-list-scroll')?.scrollTo(0,0);
    const input = editor.el.header.querySelector('[data-role="editor-title"]');
    input?.focus(); input?.select();
  }
}

async function createFromTemplate(t) {
  await flushSave();
  try {
    const date = toLocalDatetimeInput(new Date()).slice(0, 10);
    const expand = value => value.replace(/\$\{date\}|\{\{date\}\}/g, date);
    const note = await api('/notes', {
      method: 'POST',
      body: {
        title: expand(t.title || t.name || '模板笔记'),
        body: expand(t.body || ''),
        kind: t.kind || 'note',
        syncToBlog: false,
      },
    });
    state.tplEditing = null;
    if (isDesktopPanel) return sendToDesktop('openNote', { id: note.id, showPublication:!!t.syncToBlog });
    state.activePanel = 'notes';
    state.view = 'all'; state.viewLabel = '全部笔记'; state.value = '';
    applyPanelChrome();
    await refreshMeta();
    await openNote(note.id, { skipFlush: true });
    await loadNotes({ silent: true });
    if (t.syncToBlog) await noteSyncToBlog();
  } catch (err) { showToast(`使用模板新建失败：${err.message}`, 'error'); }
}

// ---- Note actions ----
async function toggleNoteField(field, valueOverride) {
  if (!state.current) return;
  const next = valueOverride !== undefined ? valueOverride : !Boolean(state.current[field] ?? state.draft[field]);
  await saveProps({ [field]: next });
  renderHeaderAndLayoutSoft();
}

function renderHeaderAndLayoutSoft() {
  editor.renderHeader(state);
  editor.applyLayout(state);
}

function showUploadErrorModal(info = {}) {
  const rawCode = info.code || '';
  const code = rawCode || (info.status === 503 || info.status === 0 ? 'OFFLINE' : info.status === 422 ? 'VALIDATION_ERROR' : info.status === 403 ? 'FORBIDDEN' : info.status === 409 ? 'VERSION_CONFLICT' : '');
  state.modal = {
    type: 'uploadError',
    title: '上传未成功（本地内容已完整保留）',
    message: String(info.message || '上传到博客时未成功，请查看差异详情。'),
    code,
    status: info.status || 0,
    conflictId: info.conflictId || '',
    noteId: info.noteId || state.currentId || '',
  };
  renderModalRoot(true);
}

async function openNoteForEdit(noteId) {
  if (!noteId) return;
  if (isDesktopPanel) return openNote(noteId);
  state.infoOpen = true;
  state.infoTab = 'props';
  await openNote(noteId);
  state.infoOpen = true;
  state.infoTab = 'props';
  applyPanelChrome();
  renderHeaderAndLayoutSoft();
  editor.renderDrawer(state);
  renderSidebarPane();
}

async function finishConfirmedNoteUpload(note, noteId) {
  if (state.currentId === noteId) {
    state.current = { ...state.current, ...note };
    if (!dirtyLocal && !saving) populateDraftFromNote(state.current);
    renderEditor({ updatePreview: false });
  }
  showToast('已上传到博客', 'success');
  await Promise.allSettled([refreshMeta(), refreshSyncStatus()]);
  if (state.activePanel === 'notes') await loadNotes({ silent: true });
}

async function findUploadErrorForNote(noteId, hintError = null) {
  try {
    const res = await api('/conflicts');
    const items = res.items || [];
    const hit = items.find((it) => (hintError?.id && String(it.id) === String(hintError.id)))
      || items.find((it) => (it.noteId && String(it.noteId) === String(noteId)) || String(it.subjectKey || '') === `note:${noteId}`);
    if (hit) return hit;
  } catch (_) { /* ignore */ }
  return hintError || null;
}

async function performNoteUpload(noteId, submission = null) {
  if (!noteId) return false;
  await flushSave();
  if (state.revConflict) {
    showToast('当前笔记存在未解决的本地多窗口编辑冲突，请先处理上方提示后再上传', 'error', 6500);
    return false;
  }
  let res;
  try {
    res = await api('/notes/' + encodeURIComponent(noteId) + '/upload?wait=1', { method: 'POST', body: { ...submission, wait: true } });
  } catch (err) {
    await refreshSyncStatus();
    if (err.status === 423) return false;
    if (submission && !err.data?.note && !err.data?.conflictId) throw err;
    showUploadErrorModal({
      message: err.data?.message || err.message || '上传到博客失败',
      code: err.data?.code || '',
      status: err.status || 0,
      conflictId: err.data?.conflictId || '',
      noteId: err.data?.note?.id || err.data?.noteId || noteId,
    });
    return false;
  }

  const directNote = res?.note && typeof res.note === 'object' ? res.note : res;
  if (res && !res.pending && directNote && directNote.remoteId && directNote.dirty === false) {
    await finishConfirmedNoteUpload(directNote, noteId);
    return true;
  }

  // HTTP 202 或仍 dirty：轮询最多约 15 秒直到干净或出现该篇报错
  const start = Date.now();
  while (Date.now() - start < 15000) {
    await new Promise((resolve) => setTimeout(resolve, 800));
    try {
      const st = await api('/sync/status');
      state.sync = { ...state.sync, ...st };
      renderTopbar();
      const errs = Array.isArray(st.uploadErrors) ? st.uploadErrors : [];
      const matchedErr = errs.find((e) => (e.noteId && String(e.noteId) === String(noteId)) || String(e.subjectKey || '') === `note:${noteId}`);
      if (matchedErr) {
        const full = await findUploadErrorForNote(noteId, matchedErr);
        showUploadErrorModal({
          message: full?.message || matchedErr.message || '上传到博客未成功',
          code: full?.code || matchedErr.code || '',
          conflictId: full?.id || matchedErr.id || '',
          noteId,
          status: 0,
        });
        return false;
      }
      if (st.state === 'error' && Number(st.errorCount || 0) > 0) {
        const detailItem = await findUploadErrorForNote(noteId, null);
        if (detailItem) {
          showUploadErrorModal({
            message: detailItem.message || st.message || '上传到博客未成功',
            code: detailItem.code || '',
            conflictId: detailItem.id || '',
            noteId,
          });
          return false;
        }
      }
      const detail = await api(`/notes/${encodeURIComponent(noteId)}`).catch(() => null);
      const n = detail ? (detail.note || detail) : null;
      if (n && n.remoteId && n.dirty === false) {
        await finishConfirmedNoteUpload(n, noteId);
        return true;
      }
    } catch (_) { /* 网络瞬断时继续轮询到超时 */ }
  }
  showUploadErrorModal({
    message: (state.sync?.state === 'error' && state.sync?.message) ? state.sync.message : '等待上传完成超时（约 15 秒）：该笔记尚未确认上传成功。本地修改已完整保留在本机，请查看上传报错列表或稍后重试。',
    code: '',
    status: 0,
    noteId,
  });
  return false;
}

async function uploadNoteWithFeedback(noteId, submission = null) {
  if (!noteId) return false;
  if (noteUploadInFlight) return noteUploadInFlight;
  noteUploadInFlight = performNoteUpload(noteId, submission).finally(() => { noteUploadInFlight = null; });
  return noteUploadInFlight;
}

async function noteSyncToBlog() {
  const id = state.currentId;
  if (!id || !state.current || state.current.trashed || state.noteLocked) return;
  if (isDesktopPanel) return sendToDesktop('publish', { id });
  await flushSave();
  if (state.revConflict || dirtyLocal) throw new Error('请先保存正文并核对笔记版本。');
  const { categories, books, configured } = await api('/publication');
  if (id !== state.currentId) return;
  if (!configured) return openPanel('syncSettings');
  const note = state.current;
  const options = (records, selected, empty) => [
    ['', empty],
    ...(selected && !records.some(r => r.id === String(selected)) ? [[selected, '已失效，请重新选择']] : []),
    ...records.map(r => [r.id, r.name]),
  ];
  const defaultDate = toLocalDatetimeInput(note.status === 'scheduled' ? note.publishAt : new Date(Date.now() + 3600000));
  openFormModal({
    title: '发布到博客',
    description: '草稿仅作者可见。公开发布会直接更新博客，定时发布使用本机时间。',
    fields: [
      { name:'kind', label:'内容类型', type:'select', value:note.kind, options:[['article','文章'],['note','博客笔记'],['library','馆藏']] },
      { name:'categoryId', label:'博客分类', type:'select', value:note.categoryId || '', options:options(categories,note.categoryId,'未分类') },
      { name:'libraryBookId', label:'关联书目', type:'select', value:note.libraryBookId || '', options:options(books,note.libraryBookId,'暂不关联书目') },
      { name:'status', label:'发布方式', type:'select', value:note.remoteType ? note.status : 'draft', options:[['draft','存草稿'],['published','公开发布'],['scheduled','定时发布']] },
      { name:'publishAt', label:'发布时间', type:'datetime-local', value:defaultDate },
      { name:'excerpt', label:'摘要', type:'textarea', rows:2, value:note.excerpt },
      { name:'slug', label:'链接别名', placeholder:'留空自动生成或沿用原链接', value:note.slug },
      { name:'allowComments', label:'允许读者评论', type:'checkbox', value:note.allowComments!==false },
      { name:'pinned', label:'在博客置顶', type:'checkbox', value:!!note.pinned },
    ],
    submitLabel:'上传草稿',
    onSubmit: async values => {
      if (id !== state.currentId) throw new Error('当前笔记已改变，请重新打开发布设置。');
      if (values.kind !== 'library') values.libraryBookId = null;
      values.publishAt = values.status === 'scheduled'
        ? (note.status === 'scheduled' && values.publishAt === defaultDate ? note.publishAt : fromLocalDatetimeInput(values.publishAt))
        : null;
      return uploadNoteWithFeedback(id, { ...values, expectedLocalRev:note.localRev, expectedRemoteVersion:note.remoteVersion });
    },
  });
  const form = dom.modalRoot.querySelector('form');
  const update = () => {
    const {kind, status, libraryBookId, publishAt} = form.elements;
    libraryBookId.closest('label').hidden = kind.value !== 'library';
    publishAt.closest('label').hidden = status.value !== 'scheduled';
    form.querySelector('[type=submit]').textContent = status.value === 'published' ? (note.confirmedStatus === 'published' ? '更新博客' : '立即发布')
      : status.value === 'scheduled' ? '确认定时发布' : note.confirmedStatus === 'published' ? '撤回为草稿' :
        note.confirmedStatus === 'scheduled' ? '取消定时并存草稿' : '保存博客草稿';
  };
  form.addEventListener('change', update);
  update();
}

async function detachCurrentNote() {
  if (!state.currentId) return;
  if (!confirm('脱离博客后，此笔记会转为纯本地副本，之后本地修改与线上博客文章不再互相覆盖（原博客文章保留）。确定继续吗？')) return;
  await flushSave();
  try {
    const updated = await api(`/notes/${encodeURIComponent(state.currentId)}/detach`, { method: 'POST', body: {} });
    state.current = { ...state.current, ...updated };
    showToast('已脱离博客，转为纯本地笔记', 'success');
    await refreshMeta();
    renderEditor({ updatePreview: true });
    loadNotes({ silent: true });
  } catch (err) { showToast(err.message, 'error'); }
}

async function batchRequest(ids, action, value, confirmFlag = false) {
  return api('/notes/batch', { method: 'POST', body: { ids, action, ...(value !== undefined ? { value } : {}), confirm: confirmFlag } });
}

async function handleBatchOp(op) {
  const ids = Array.from(state.selectedIds);
  if (!ids.length) { showToast('请先勾选要批量操作的笔记', 'info'); return; }
  try {
    if (op === 'export') {
      openFormModal({
        title: `导出选中的 ${ids.length} 篇笔记`,
        fields: [
          { name: 'format', label: '导出格式', type: 'select', value: 'md', options: [['md', 'Markdown (.md)'], ['pdf', 'PDF'], ['docx', 'Word (.docx)'], ['html', 'HTML'], ['txt', '纯文本 (.txt)'], ['zip', 'ZIP 完整归档']] },
          { name: 'combine', label: '合并为一个文件（多篇且非 zip 时）', type: 'checkbox', value: false },
        ],
        submitLabel: '下载导出文件',
        onSubmit: async (v) => {
          await downloadExport({ format: v.format, noteIds: ids, combine: v.format === 'zip' ? false : Boolean(v.combine) });
          showToast('已开始下载选中笔记导出文件', 'success');
        },
      });
      return;
    }
    if (op === 'setNotebook') {
      openFormModal({
        title: `移动 ${ids.length} 篇笔记到本地笔记本`,
        fields: [{ name: 'nbId', label: '目标笔记本', type: 'select', options: state.notebooks.filter((n) => n.source !== 'category').map((n) => [n.id, n.name]) }],
        onSubmit: async (v) => {
          if (!v.nbId) throw new Error('请选择笔记本');
          await batchRequest(ids, 'setNotebook', v.nbId);
          showToast('已批量移入笔记本', 'success');
          await afterBatchDone();
        },
      });
      return;
    }
    if (op === 'deleteForever') {
      if (!confirm(`警告：本地笔记彻底删除不可恢复；远端文章彻底删除会从博客永久移除。确定彻底删除选中的 ${ids.length} 篇笔记吗？`)) return;
      const res = await batchRequest(ids, 'deleteForever', undefined, true);
      if (ids.includes(state.currentId)) { state.currentId = null; state.current = null; renderEditor(); }
      showToast(`已提交彻底删除（成功 ${res.okCount ?? ids.length} 项）`, 'success');
      await afterBatchDone();
      return;
    }
    const mapLabel = { pin: '置顶', unpin: '取消置顶', bookmark: '加书签', trash: '移入回收站', restore: '恢复', archive: '归档', publish: '发布', favorite: '收藏' };
    const res = await batchRequest(ids, op);
    showToast(`批量${mapLabel[op] || op}完成（成功 ${res.okCount ?? ids.length} 项${res.failed?.length ? `，失败 ${res.failed.length}` : ''}）`, 'success');
    await afterBatchDone();
  } catch (err) { showToast(`批量操作失败：${err.message}`, 'error'); }
}

async function afterBatchDone() {
  state.selectedIds.clear();
  state.batchMode = false;
  await refreshMeta();
  await loadNotes({ silent: true });
  if (state.currentId) {
    const still = state.notes.find((n) => n.id === state.currentId);
    if (!still && state.view === 'trash') { /* 保留编辑器方便恢复 */ }
    else if (state.view !== 'trash' && (state.activePanel === 'notes')) reloadCurrentNoteSoft(false);
  }
}

async function toggleTodo(noteId, line, checked, expectedLocalRev) {
  if (noteId === state.currentId) await flushSave();
  const res = await api('/todos/toggle', { method: 'POST', body: { noteId, line, checked, expectedLocalRev } });
  const note = res.note || res;
  if (note && note.id && note.body !== undefined) {
    const idx = state.notes.findIndex((n) => n.id === note.id);
    if (idx >= 0) state.notes[idx] = { ...state.notes[idx], ...note };
    if (state.currentId === noteId && !dirtyLocal && !saving) {
      const ta = editor.el.textarea;
      state.current = { ...state.current, ...note };
      state.draft.body = note.body;
      if (ta) ta.value = note.body;
      editSeq += 1;
      dirtyLocal = false; state.dirtyLocal = false;
      state.lastSavedAt = new Date().toISOString();
      editor.renderPreview(state);
      editor.updateSaveText(state);
    }
  }
  renderListPane();
  if (state.activePanel === 'todos') await loadTodos();
  return note;
}

// ---- Attachments & links ----
async function uploadFilesIntoEditor(files) {
  if (!state.currentId) { showToast('请先打开或新建一篇笔记再插入附件', 'info'); return; }
  const textParts = [];
  for (const file of files) {
    try {
      const res = await rawFileRequest(`/attachments?name=${encodeURIComponent(file.name)}&noteId=${encodeURIComponent(state.currentId)}`, file);
      textParts.push(res.markdown || `[${file.name}](attachment://${res.attachment.id})`);
    } catch (err) { showToast(`附件 ${file.name} 上传失败：${err.message}`, 'error'); }
  }
  if (textParts.length) {
    const insert = textParts.join('\n') + '\n';
    insertIntoEditor(insert);
    editor.renderPreview(state);
    if (state.activePanel === 'attachments') loadAttachments();
  }
}

function insertIntoEditor(text) {
  if (!state.currentId) return;
  if (isDesktopPanel) return sendToDesktop('insert', { id: state.currentId, text });
  const ta = editor.el.textarea;
  ta.focus();
  if (text.startsWith('\n')) {
    ta.setRangeText(text, ta.value.length, ta.value.length, 'end');
  } else {
    ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
  }
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  editor.saveSelection();
}

function checkLinkTrigger(fromMove = false) {
  const ta = editor.el.textarea;
  if (document.activeElement !== ta && !fromMove && !state.linkSuggest.open) return;
  const pos = ta.selectionStart;
  const before = ta.value.slice(0, pos);
  const m = before.match(/\[\[([^\[\]\n]{0,80})$/);
  if (!m) {
    if (state.linkSuggest.open) { state.linkSuggest.open = false; editor.renderLinkSuggest(state); }
    return;
  }
  const query = m[1];
  state.linkSuggest = { open: true, query, items: state.linkSuggest.items || [], active: 0, start: pos - m[0].length };
  editor.renderLinkSuggest(state);
  debounceFetchLinkSuggest(query);
}

const debounceFetchLinkSuggest = debounce(async (query) => {
  if (!state.linkSuggest.open || state.linkSuggest.query !== query) return;
  const seq = ++linkSuggestSeq;
  try {
    const res = await api('/link-suggestions', { query: { q: query } });
    if (seq !== linkSuggestSeq || !state.linkSuggest.open) return;
    state.linkSuggest.items = res.items || [];
    if (state.linkSuggest.active >= state.linkSuggest.items.length) state.linkSuggest.active = 0;
    editor.renderLinkSuggest(state);
  } catch (_) { /* ignore */ }
}, 110);

function insertSuggestedNote(item) {
  if (!item) return;
  const ta = editor.el.textarea;
  const start = state.linkSuggest.start;
  const end = ta.selectionStart;
  const title = String(item.title || '无标题').replace(/[\[\]]/g, ' ');
  const text = `[${title}](upnote://note/${item.id})`;
  ta.setRangeText(text, start, end, 'end');
  ta.focus();
  const pos = start + text.length;
  ta.setSelectionRange(pos, pos);
  state.linkSuggest.open = false;
  editor.renderLinkSuggest(state);
  editor.saveSelection();
  editor.el.textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

function insertLinkById(id, title) {
  const ta = editor.el.textarea;
  const t = String(title || '无标题').replace(/[\[\]]/g, ' ');
  const text = `[${t}](upnote://note/${id})`;
  if (isDesktopPanel) return insertIntoEditor(text);
  const saved = editor.getSavedSelection();
  ta.setRangeText(text, saved.start, saved.end, 'end');
  ta.setSelectionRange(saved.start + text.length, saved.start + text.length);
  editor.saveSelection();
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

async function openLinkPickerModal() {
  editor.saveSelection();
  const sel = window.getSelection();
  void sel;
  // Save current cursor if editor not focused but user clicked info button: use last saved selection
  state.modal = { type: 'link-picker', query: '', items: [] };
  renderModalRoot(true);
  fetchLinkPickerItems('');
}

async function fetchLinkPickerItems(q) {
  const seq = ++linkPickerSeq;
  try {
    const res = await api('/link-suggestions', { query: { q } });
    if (seq !== linkPickerSeq || state.modal?.type !== 'link-picker') return;
    state.modal.items = res.items || [];
    renderModalRoot(false);
  } catch (_) { /* ignore */ }
}

const debounceLinkPicker = debounce((q) => fetchLinkPickerItems(q), 140);

// ---- Keyboard ----
function handleTextareaKeydown(e) {
  const ta = editor.el.textarea;
  const ls = state.linkSuggest;
  if (ls.open) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (ls.items.length) ls.active = (ls.active + 1) % ls.items.length;
      editor.renderLinkSuggest(state);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (ls.items.length) ls.active = (ls.active - 1 + ls.items.length) % ls.items.length;
      editor.renderLinkSuggest(state);
      return;
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      if (ls.items[ls.active]) { e.preventDefault(); insertSuggestedNote(ls.items[ls.active]); return; }
      ls.open = false; editor.renderLinkSuggest(state);
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ls.open = false; editor.renderLinkSuggest(state); return; }
  }

  if (e.key === 'Tab') {
    e.preventDefault();
    ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
    editor.saveSelection();
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (handleEditorEnter(ta, e)) {
      editor.saveSelection();
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
}

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const active = document.activeElement;

  if (e.isComposing || !dom.lockScreen.hidden) return;
  if (!state.modal && mod && e.shiftKey && e.key.toLowerCase() === 'p' &&
      state.current && (!state.current.remoteType || state.current.remoteType === 'post')) {
    e.preventDefault();
    noteSyncToBlog().catch(err => showToast(err.message,'error'));
    return;
  }
  if (isDesktopPanel && mod) {
    const shortcut = !state.modal && !e.altKey && !e.shiftKey && ({
      n: 'newNote', o: 'openFile', l: 'search', p: state.desktopPanel === 'preview' ? 'back' : null,
    })[e.key.toLowerCase()];
    if (shortcut) {
      e.preventDefault();
      sendToDesktop(shortcut);
      return;
    }
    if (e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (active?.form && active.form.dataset.form !== 'export-run') active.form.requestSubmit();
      else if (active?.matches('[data-prop],[data-setting]')) active.blur();
    }
    return;
  }
  if (!state.modal && mod && e.key.toLowerCase() === 'n') {
    e.preventDefault(); createVariant('local').catch(err => showToast(err.message,'error')); return;
  }
  if (e.key === 'Enter' && active?.matches('[data-role="editor-title"]') && state.editorMode !== 'preview') {
    e.preventDefault(); editor.focusTextarea(); return;
  }
  if (e.key === 'Enter' && active?.matches('.note-card')) { active.click(); return; }
  if (active?.matches('.graph-node') && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    selectGraphNode(active.dataset.id);
    return;
  }
  if (state.modal?.type === 'command') {
    const items = state.modal.items || [];
    if (e.key === 'ArrowDown') { e.preventDefault(); state.modal.activeIndex = items.length ? (state.modal.activeIndex + 1) % items.length : 0; renderModalRoot(false); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); state.modal.activeIndex = items.length ? (state.modal.activeIndex - 1 + items.length) % items.length : 0; renderModalRoot(false); return; }
    if (e.key === 'Enter') { e.preventDefault(); runCommandItem(state.modal.activeIndex); return; }
  } else if (state.modal?.type === 'link-picker') {
    if (e.key === 'Enter' && active?.dataset.role === 'link-picker-input' && state.modal.items?.[0]) {
      e.preventDefault(); chooseLinkPickerItem(state.modal.items[0]); return;
    }
  }

  if (e.key === 'Escape') {
    if (!dom.lockScreen.hidden) return;
    if (state.modal) {
      if (dom.modalRoot.querySelector('[data-panel-edited]') && !protectDraft(state)) return;
      closeModal();
      return;
    }
    if (state.linkSuggest.open) { state.linkSuggest.open = false; editor.renderLinkSuggest(state); return; }
    if (state.moreMenuOpen || state.newMenuOpen || state.sidebarMenu) {
      state.moreMenuOpen = false; state.newMenuOpen = false; state.sidebarMenu = null;
      editor.renderHeader(state); renderListPane(); renderSidebarPane();
      return;
    }
    if (isDesktopPanel) {
      if (active?.matches('[type=search]') && active.value) return;
      e.preventDefault();
      sendToDesktop('back');
      return;
    }
    if (state.focusMode) toggleFocusMode(false);
    else if (state.infoOpen) { state.infoOpen = false; renderHeaderAndLayoutSoft(); }
    return;
  }

  if (mod && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (active === editor.el.textarea && !dom.editorView.hidden) editor.applyFormat('link');
    else if (state.modal?.type === 'command') closeModal();
    else openCommandPalette();
    return;
  }
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (state.currentId && !state.noteLocked) {
      saveCurrent({ force: true }).then((r) => { if (r) showToast('已立即保存到本地', 'success', 1800); });
    }
    return;
  }
  if (active === editor.el.textarea && !dom.editorView.hidden && mod) {
    const k = e.key.toLowerCase();
    if (k === 'b') { e.preventDefault(); editor.applyFormat('bold'); }
    else if (k === 'i') { e.preventDefault(); editor.applyFormat('italic'); }
    else if (e.key === '`') { e.preventDefault(); editor.applyFormat('code'); }
  }
  if (active?.dataset.role === 'note-search' && e.key === 'Enter') {
    e.preventDefault();
    debounceSearch.cancel();
    state.q = active.value;
    state.offset = 0;
    loadNotes();
  }
});

const debounceSearch = debounce(() => {
  state.offset = 0;
  loadNotes();
}, 300);

// ---- Command palette ----
function staticCommands() {
  return [
    { title: '新建纯本地笔记', subtitle: '创建只存本机、不上传博客的笔记', hint: '本地', run: () => createVariant('local') },
    { title: '新建文章草稿', subtitle: '写好后可选择博客分类并提交', run: () => createVariant('blog') },
    { title: '新建独立页面', subtitle: '博客 page（默认私有）', run: () => createVariant('page') },
    { title: '立即同步', subtitle: '先推本地修改再拉博客更新', run: () => syncNow() },
    { title: '打开上传报错与冲突处理', subtitle: '查看上传失败原因与差异，选择如何处理', run: () => openPanel('conflicts') },
    { title: '打开待办事项', subtitle: '管理个人待办和笔记中的任务', run: () => openPanel('todos') },
    { title: '打开专栏目录 / 书架 / 图谱', subtitle: '博客专栏 Series 目录', run: () => openPanel('seriesBrowse') },
    { title: '打开知识关系图谱', subtitle: '查看文章之间链接关系', run: () => openPanel('graph') },
    { title: '导出当前笔记', subtitle: 'Markdown / PDF / Word / HTML…', run: () => exportCurrentModal() },
    { title: '打开导入 / 导出与网页剪藏', subtitle: '导入 MD/DOCX/ENEX 等，导出 PDF/DOCX/MD', run: () => openPanel('importExport') },
    { title: '打开专注模式 / 退出专注模式', subtitle: '隐藏左右侧栏专心写作', run: () => toggleFocusMode() },
    { title: '打开悬浮速记窗', subtitle: '置顶小窗随时记录想法', run: () => openSticky() },
    { title: '切换浅色 / 深色主题', subtitle: '在浅色与深色间切换', run: () => cycleTheme(true) },
    { title: '同步设置与配对', subtitle: '服务器地址、账号密码/令牌配对', run: () => openPanel('syncSettings') },
    { title: '备份与密码锁设置', subtitle: '立即备份、恢复、应用锁', run: () => openPanel('backup') },
    { title: '打开设置', subtitle: '主题、字号、打字机、默认编辑器模式', run: () => openPanel('settings') },
    { title: '锁定应用', subtitle: '立即锁定本机会话', run: () => lockAppNow() },
  ];
}

async function openCommandPalette() {
  state.modal = { type: 'command', query: '', activeIndex: 0, items: [] };
  refreshCommandItems();
  renderModalRoot(true);
}

const debounceCommandSearch = debounce(() => refreshCommandItems(), 120);

async function refreshCommandItems() {
  const m = state.modal;
  if (!m || m.type !== 'command') return;
  const q = (m.query || '').trim().toLowerCase();
  const cmds = staticCommands().filter((c) => !q || `${c.title} ${c.subtitle}`.toLowerCase().includes(q)).map((c) => ({ ...c }));
  let notes = [];
    if (q) {
    notes = state.notes.filter((n) => (n.title || '').toLowerCase().includes(q))
      .map((n) => ({ _id: n.id, title: n.title || '无标题', subtitle: `笔记 · ${n.categoryName || n.kind || '本地'}`, hint: '打开', run: () => openNote(n.id) }));
    const seq = ++commandSearchSeq;
    try {
      const res = await api('/notes', { query: { q: m.query.trim(), limit: 10, view: 'all' } });
      if (seq !== commandSearchSeq || state.modal !== m) return;
      const merged = [...notes];
      const knownIds = new Set(notes.map((n) => n._id));
      for (const n of (res.items || [])) {
        if (!knownIds.has(n.id)) merged.push({ _id: n.id, title: n.title || '无标题', subtitle: `笔记 · ${n.categoryName || n.kind || ''}`, hint: '打开', run: () => openNote(n.id) });
      }
      m.items = [...merged.slice(0, 12), ...cmds.slice(0, 8)];
    } catch (_) { m.items = [...notes.slice(0, 10), ...cmds]; }
  } else {
    m.items = [...state.notes.slice(0, 8).map((n) => ({ title: n.title || '无标题', subtitle: '最近打开列表中的笔记', hint: '笔记', run: () => openNote(n.id) })), ...cmds.slice(0, 12)];
  }
  if (m.type === 'command') {
    m.activeIndex = Math.min(m.activeIndex || 0, Math.max(0, m.items.length - 1));
    renderModalRoot(false);
  }
}

function runCommandItem(index) {
  const item = state.modal?.items?.[index];
  if (!item) return;
  closeModal();
  Promise.resolve(item.run()).catch((err) => showToast(err.message || String(err), 'error'));
}

async function chooseLinkPickerItem(item) {
  closeModal();
  insertLinkById(item.id, item.title);
  editor.renderPreview(state);
}

function exportCurrentModal() {
  if (!state.currentId) { showToast('请先打开一篇笔记', 'info'); return; }
  openFormModal({
    title: `导出「${state.draft.title || '未命名'}」`,
    fields: [
      { name: 'format', label: '导出格式', type: 'select', value: 'md', options: [['md', 'Markdown (.md)'], ['pdf', 'PDF'], ['docx', 'Word (.docx)'], ['html', 'HTML'], ['txt', '纯文本 (.txt)']] },
      { name: 'saveToFolder', label: '保存到本地默认导出文件夹（不勾选则直接浏览器下载）', type: 'checkbox', value: false },
    ],
    onSubmit: async (v) => {
      if (v.saveToFolder) {
        const res = await api('/export', { method: 'POST', body: { format: v.format, noteIds: [state.currentId], saveToFolder: true, combine: false } });
        showToast(`已导出到 ${res.directory}（${res.count} 个文件）`, 'success', 6000);
      } else {
        const fname = await downloadExport({ format: v.format, noteIds: [state.currentId], combine: true });
        showToast(`已开始下载：${fname}`, 'success');
      }
    },
  });
}

// ---- Panels & data loaders ----
async function openPanel(panel) {
  if (isDesktopPanel) {
    if (panel === 'notes') return sendToDesktop('back');
    if (panel === 'libraryBrowse') return setView('libraryCatalog', '', '图书馆');
    if (panel === 'seriesBrowse') return setView('seriesCatalog', '', '文章专栏');
    return sendToDesktop('openPanel', { panel });
  }
  await showPanel(panel);
}

async function showPanel(panel) {
  if (state.activePanel === 'notes' && panel !== 'notes') await flushSave();
  state.moreMenuOpen = false; state.newMenuOpen = false; state.sidebarMenu = null;
  state.activePanel = panel;
  if (window.innerWidth <= 960 && panel !== 'notes') state.mobilePane = 'edit';
  applyPanelChrome();
  renderSidebarPane();
  renderTopbar();

  if (panel === 'notes') { renderEditor({ updatePreview: true }); return; }
  renderPanel();
  switch (panel) {
    case 'todos': await loadTodos(); break;
    case 'conflicts': await loadConflicts(); break;
    case 'templates': await loadTemplates(true); break;
    case 'attachments': await loadAttachments(); break;
    case 'syncSettings': await refreshSyncStatus(); renderPanel({ preserve: true }); break;
    case 'backup': await Promise.all([loadBackups(), loadLockStatus()]); renderPanel({ preserve: true }); break;
    case 'libraryBrowse': await loadLibraryBrowse(); break;
    case 'seriesBrowse': await loadSeriesBrowse(); break;
    case 'graph': await loadGraph(); break;
    case 'records': if (state.recordType) await loadRecords(panelCtx); break;
    default: break;
  }
}

let todoRequest = 0;
async function changeTask(op,id,fields,rev=state.taskList?.rev) {
  if(state.taskSaving)throw Error('正在保存上一项修改，请稍候。');
  state.taskSaving=true;
  try {
    const expected=rev===state.taskList?.rev ? state.taskList.items.find(item=>item.id===id) : undefined;
    const list=await api('/todos/personal',{method:'POST',body:{op,id,fields,rev,expected}});
    todoRequest++;
    state.todosLoading=false;
    state.taskList=list;
    if(op==='add'){
      state.taskFilter='all';
      state.taskInput=null;
      markSaved(dom.panelView);
    }
    if(state.activePanel==='todos')renderPanel();
    if(op==='add')dom.panelView.querySelector('[name=text]')?.focus();
  } catch(err) { await loadTodos(); throw err; }
  finally {state.taskSaving=false;}
}

async function loadTodos() {
  const request=++todoRequest;
  state.todosLoading = true;
  if (state.activePanel === 'todos' && !state.taskList) renderPanel();
  try {
    const res = await api('/todos');
    if(request!==todoRequest)return;
    state.todos = res.items || [];
    state.taskList=res.personal;
  } catch (err) { showToast(`加载待办失败：${err.message}`, 'error'); } finally {
    state.todosLoading = false;
    if (request===todoRequest && state.activePanel === 'todos') renderPanel({ preserve: true });
  }
}

async function loadConflicts() {
  state.conflictsLoading = true;
  if (state.activePanel === 'conflicts') renderPanel();
  try {
    const res = await api('/conflicts');
    state.conflicts = res.items || [];
    state.recentResolved = res.recentResolved || res.recent || [];
  } catch (err) { showToast(`加载上传报错列表失败：${err.message}`, 'error'); } finally {
    state.conflictsLoading = false;
    if (state.activePanel === 'conflicts') renderPanel({ preserve: true });
  }
}

async function loadTemplates(force = false) {
  if (state.templatesLoading) return;
  if (state.templates.length && !force) return;
  state.templatesLoading = true;
  try {
    const res = await api('/templates');
    state.templates = Array.isArray(res) ? res : (res.items || []);
  } catch (_) { /* templates optional */ } finally {
    state.templatesLoading = false;
    if (state.activePanel === 'templates') renderPanel({ preserve: true });
  }
}

async function loadAttachments() {
  state.attachmentsLoading = true;
  if (state.activePanel === 'attachments') renderPanel({ preserve: true });
  try {
    const res = await api('/attachments');
    state.attachments = res.items || [];
  } catch (err) { showToast(`加载附件失败：${err.message}`, 'error'); } finally {
    state.attachmentsLoading = false;
    if (state.activePanel === 'attachments') renderPanel({ preserve: true });
  }
}

async function loadBackups() {
  state.backupsLoading = true;
  try {
    const res = await api('/backups');
    state.backups = res.items || [];
  } catch (err) { showToast(`获取备份列表失败：${err.message}`, 'error'); } finally {
    state.backupsLoading = false;
    if (state.activePanel === 'backup') renderPanel({ preserve: true });
  }
}

async function loadLockStatus() {
  try { state.lockStatus = await api('/lock/status'); } catch (_) { /* ignore */ }
}

async function ensureLibraryBooks() {
  try {
    const res = await api('/records', { query: { type: 'library_book', limit: 500 } });
    state.libraryBooks = res.items || [];
    if (state.infoOpen && state.infoTab === 'props' && state.currentId && !editor.el.drawer.contains(document.activeElement)) {
      renderDrawerPreservingScroll();
    }
  } catch (_) { /* offline or not synced */ }
}

async function loadHistory() {
  const noteId = state.currentId;
  if (!noteId || state.noteLocked) return;
  const seq = ++historyLoadSeq;
  state.historyLoading = true;
  if (state.infoOpen && state.infoTab === 'history') renderDrawerPreservingScroll();
  try {
    const res = await api(`/notes/${encodeURIComponent(noteId)}/history`);
    if (seq !== historyLoadSeq || state.currentId !== noteId) return;
    state.historyData = { local: res.local || [], remote: res.remote || [] };
  } catch (_) { state.historyData = { local: [], remote: [] }; } finally {
    if (seq === historyLoadSeq) state.historyLoading = false;
    if (state.currentId === noteId && state.infoOpen && state.infoTab === 'history') renderDrawerPreservingScroll();
  }
}

async function loadSharePreviews() {
  if (!state.current?.remoteId) return;
  try {
    const res = await api('/online-action', { method: 'POST', body: { action: 'sharePreviewList', postId: Number(state.current.remoteId) } });
    state.sharePreviews = res.items || [];
  } catch (err) { showToast(`获取预览列表失败（需联网）：${err.message}`, 'error'); }
}

// ---- Info drawer property & site actions ----
function collectSiteFields() {
  const out = {};
  editor.el.drawer.querySelectorAll('[data-site-field]').forEach((input) => {
    const key = input.dataset.siteField;
    let val = input.value;
    if (key === 'reading_category_id') {
      if (input.disabled || val === String(state.current?.data?.reading_category_id ?? '')) return;
      val = val === '' ? null : val;
    }
    if (key === 'navigation' || key === 'social') {
      try { val = val.trim() ? JSON.parse(val) : []; } catch (_) { throw new Error('导航和社交链接需要填写有效的 JSON 数组。'); }
      if (!Array.isArray(val)) throw new Error('导航和社交链接需要填写 JSON 数组。');
    }
    out[key] = val;
  });
  return out;
}

async function saveSiteFields() {
  if (!state.currentId) return;
  try {
    const siteFields = collectSiteFields();
    const updated = await api(`/notes/${encodeURIComponent(state.currentId)}`, {
      method: 'PUT',
      body: { siteFields, expectedLocalRev: state.current.localRev, expectedRemoteVersion: state.current.remoteVersion },
    });
    state.current = { ...state.current, ...updated };
    markSaved(editor.el.drawer);
    showToast('站点设置已保存并排队同步', 'success');
  } catch (err) { showToast(`保存站点设置失败：${err.message}`, 'error', 6000); }
}

async function runPrecheck() {
  if (!state.currentId) return;
  const title = state.draft.title || '';
  const body = state.draft.body || '';
  const excerpt = state.draft.excerpt || '';
  const issues = [];
  if (!title.trim()) issues.push({ field: 'title', message: '标题为空（本地检查）' });
  if (title.length > 140) issues.push({ field: 'title', message: `标题超过 140 字符（当前 ${title.length}）` });
  if (body.length > 200000) issues.push({ field: 'body', message: `正文超过 200000 字符（当前 ${body.length}）` });
  if (excerpt.length > 300) issues.push({ field: 'excerpt', message: `摘要超过 300 字符（当前 ${excerpt.length}）` });
  if (state.draft.status === 'scheduled' && !state.draft.publishAt) issues.push({ field: 'publishAt', message: '定时发布必须设置发布时间' });
  try {
    const res = await api('/online-action', {
      method: 'POST',
      body: {
        action: 'precheck',
        body, excerpt, slug: state.draft.slug || '', status: state.draft.status || 'draft',
        publish_at: state.draft.publishAt || null,
        post_id: state.current.remoteType === 'post' ? Number(state.current.remoteId || 0) : 0,
      },
    });
    const remoteIssues = (res.issues || []).map((i) => ({ field: i.field, message: i.message || String(i) }));
    state.precheckIssues = [...remoteIssues, ...issues.filter((li) => !remoteIssues.some((ri) => ri.message === li.message))];
    showToast(state.precheckIssues.length ? `预检发现 ${state.precheckIssues.length} 个提示，已在属性页列出` : '在线发布预检通过，未发现问题', state.precheckIssues.length ? 'info' : 'success');
  } catch (err) {
    state.precheckIssues = issues;
    showToast(issues.length ? `当前离线（已完成本地基础检查），发现 ${issues.length} 个提示` : `当前离线，已完成本地基础长度检查（未发现问题）；在线预检不可用：${err.message}`, issues.length ? 'info' : 'success');
  }
  state.infoOpen = true; state.infoTab = 'props';
  editor.applyLayout(state);
  renderDrawerPreservingScroll();
}

// ---- History ----
async function viewLocalHistory(id) {
  try {
    const res = await api(`/history/${encodeURIComponent(id)}`);
    state.viewingHistory = { title: `本地历史快照 · ${formatDate(res.createdAt)}`, diff: res.diff || lineDiff(res.body, state.draft.body), body: res.body, restoreId: res.id || id };
    state.infoOpen = true; state.infoTab = 'history';
    editor.applyLayout(state);
    renderDrawerPreservingScroll();
  } catch (err) { showToast(err.message, 'error'); }
}

async function restoreLocalHistory(id) {
  if (!confirm('恢复此历史版本会覆盖当前正文（恢复前会自动给当前状态再存一条快照）。确定恢复吗？')) return;
  try {
    const updated = await api(`/history/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} });
    applyExternalNoteUpdate(updated);
    await loadHistory();
    showToast('已恢复所选历史版本', 'success');
  } catch (err) { showToast(`恢复历史失败：${err.message}`, 'error'); }
}

function viewRemoteVersion(index) {
  const r = (state.historyData?.remote || [])[index];
  if (!r) return;
  const snap = r.snapshot || r.data?.snapshot || {};
  const body = snap.body ?? r.body ?? JSON.stringify(snap, null, 2);
  state.viewingHistory = {
    title: `博客版本快照（${formatDate(r.created || r.data?.created)}）与当前正文差异（红删绿增）`,
    diff: lineDiff(body, state.draft.body),
    body,
    remoteRecordId: r.id || r.remoteRecordId || '',
    remoteVersionId: r.remoteId || '',
  };
  state.infoOpen = true; state.infoTab = 'history';
  editor.applyLayout(state);
  renderDrawerPreservingScroll();
}

async function restoreRemoteVersion(recordId, remoteVersionId) {
  if (!state.currentId) return;
  if (!confirm('从博客历史版本快照恢复正文与标题（保留当前发布状态与发布时间）。确定恢复吗？')) return;
  try {
    const updated = await api(`/notes/${encodeURIComponent(state.currentId)}/remote-version/restore`, {
      method: 'POST', body: { recordId, remoteVersionId },
    });
    applyExternalNoteUpdate(updated);
    await loadHistory();
    showToast('已恢复所选博客历史版本', 'success');
  } catch (err) { showToast(`恢复博客版本失败：${err.message}`, 'error'); }
}

function applyExternalNoteUpdate(updated) {
  clearTimeout(saveTimer);
  dirtyLocal = false; state.dirtyLocal = false;
  state.current = { ...state.current, ...updated };
  populateDraftFromNote(state.current);
  renderEditor({ reloadNote: true, updatePreview: true });
  renderListPane();
}

// ---- Sticky, focus, theme, lock ----
function toggleFocusMode(force) {
  state.focusMode = force !== undefined ? Boolean(force) : !state.focusMode;
  applySettings();
  renderTopbar();
  if (state.current) renderHeaderAndLayoutSoft();
}

function cycleTheme(onlyToggle = false) {
  const cur = state.settings.theme || 'system';
  let next;
  if (onlyToggle) next = (cur === 'dark' || (cur === 'system' && document.documentElement.dataset.theme === 'dark')) ? 'light' : 'dark';
  else next = cur === 'light' ? 'dark' : cur === 'dark' ? 'system' : 'light';
  saveSettings({ theme: next });
}

async function saveSettings(patch) {
  Object.assign(state.settings, patch);
  if (patch.editorMode) state.editorMode = patch.editorMode;
  applySettings();
  renderTopbar();
  if (patch.editorMode) renderEditor({ updatePreview: true });
  try {
    const updated = await api('/settings', { method: 'PUT', body: patch });
    if (updated && typeof updated === 'object') state.settings = { ...state.settings, ...updated };
    state.settings.spellcheck = patch.spellcheck !== undefined ? patch.spellcheck : state.settings.spellcheck;
  } catch (err) { showToast(`保存设置失败：${err.message}`, 'error'); }
}

function openSticky() {
  openStickyWindow({
    getState: () => state,
    getCurrentEditorInfo: () => state.current && state.currentId && !state.noteLocked ? { id: state.currentId, title: state.draft.title, body: editor.el.textarea.value, localRev: state.current.localRev } : null,
    showToast,
    onSaved: async (note) => {
      await refreshMeta();
      if (state.activePanel === 'notes') await loadNotes({ silent: true });
      void note;
    },
  });
}

async function lockAppNow() {
  await flushSave();
  try {
    await api('/lock/lock', { method: 'POST', body: {} });
    showLockScreen();
  } catch (err) {
    showToast(`立即锁定失败（可能尚未设置密码）：${err.message}。请先前往密码锁设置。`, 'error', 6000);
    await openPanel('backup');
    setTimeout(() => document.querySelector('#password-lock-section')?.scrollIntoView({ behavior: 'smooth' }), 100);
  }
}

async function showLockScreen(message = '') {
  if (isDesktopPanel) return notifyLock();
  try { state.lockStatus = await api('/lock/status'); } catch (_) { /* still show */ }
  const ls = state.lockStatus || {};
  if (ls.hasPasscode === false) lockScreenMode = 'setup';
  const isSetup = lockScreenMode === 'setup';
  dom.lockScreen.hidden = false;
  dom.lockScreen.innerHTML = `<div class="lock-screen-card">
    <h2>UpNote 本地笔记本</h2>
    <p class="muted small">${isSetup ? '首次使用密码锁：请设置本机解锁密码（至少 4 位）。' : `本机会话已锁定，请输入密码解锁。${message ? escapeHtml(message) : ''}`}</p>
    ${isSetup ? `<form data-form="app-lock-setup">
        <input type="password" name="passcode" required minlength="4" placeholder="设置密码（≥4 位）" autocomplete="off">
        <input type="password" name="passcode2" required minlength="4" placeholder="确认密码" autocomplete="off">
        <button type="submit" class="btn btn-primary">设置并解锁</button>
      </form>` : `<form data-form="app-unlock">
        <input type="password" name="passcode" required placeholder="输入解锁密码" autocomplete="off">
        <button type="submit" class="btn btn-primary">解锁</button>
      </form>`}
    <div class="mt small"><button type="button" class="link-btn" data-action="toggle-lock-mode">${isSetup ? '已有密码？返回解锁' : '尚未设置密码？首次设置密码'}</button></div>
  </div>`;
  setTimeout(() => dom.lockScreen.querySelector('input')?.focus(), 30);
}

setAppLockHandler(() => { if (dom.lockScreen.hidden) showLockScreen(); });

// ---- SSE ----
function initEvents() {
  try {
    eventSource = new EventSource('/local-api/events');
  } catch (_) { return; }
  const debouncedLib = debounce(async () => {
    if (isDesktopPanel && pendingDraft(state)) return;
    await refreshMeta();
    if (isDesktopPanel && (pendingDraft(state) || !['notes','todos','conflicts','graph','syncSettings'].includes(state.activePanel))) return;
    await loadNotes({ silent: true });
    if (state.currentId && (!isDesktopPanel || ['preview','info','history'].includes(state.desktopPanel)) && !pendingDraft(state)) await reloadCurrentNoteSoft(true);
    if (state.activePanel === 'todos') loadTodos();
    if (state.activePanel === 'conflicts') loadConflicts();
    if (state.activePanel === 'libraryBrowse') loadLibraryBrowse({ silent: true });
    if (state.activePanel === 'seriesBrowse') loadSeriesBrowse({ silent: true });
    if (state.activePanel === 'graph') loadGraph({ silent: true });
    if (state.activePanel === 'syncSettings' && !pendingDraft(state)) {
      await refreshSyncStatus();
      if (!pendingDraft(state)) renderPanel({ preserve: true });
    }
  }, 500);

  eventSource.addEventListener('sync', (ev) => {
    try {
      const s = JSON.parse(ev.data || '{}');
      const prevState = state.sync.state;
      const prevErrCount = Number(state.sync.errorCount || 0);
      state.sync = { ...state.sync, ...s };
      renderTopbar();
      const msg = state.sync.message || '';
      if (state.sync.state === 'error') {
        const errCount = Number(state.sync.errorCount || 0);
        const looksUploadError = errCount > prevErrCount || msg.includes('上传失败') || msg.includes('不一致') || Number(state.sync.errorCount || 0) > 0;
        if (looksUploadError && (msg !== lastUploadErrToastMsg || Date.now() - lastUploadErrToastAt > 10000)) {
          lastUploadErrToastMsg = msg; lastUploadErrToastAt = Date.now();
          showToast(`上传未成功：${msg || '本地内容与博客不一致或未通过规则校验（本地修改已保留）'}`, 'error', 9000);
        }
      }
      if (!pendingDraft(state) && prevErrCount !== Number(state.sync.errorCount || 0) && state.activePanel === 'conflicts') {
        loadConflicts();
      }
      if (prevState === 'syncing' && s.state && s.state !== 'syncing') {
        refreshMeta();
        debouncedLib();
      }
    } catch (_) { /* ignore malformed */ }
  });
  eventSource.addEventListener('library', () => { debouncedLib(); });
}

// ---- Misc UI actions ----
function openNewNotebookModal(defaultParentId = '') {
  const parentOpts = [['', '（顶级笔记本）'], ...state.notebooks.filter((n) => n.source !== 'category').map((n) => [n.id, n.name])];
  const spaceOpts = [['', '默认空间'], ...state.spaces.map((s) => [s.id, s.name])];
  openFormModal({
    title: '新建本地笔记本',
    description: '本地笔记本用于本机整理（不上传博客）；勾选下方选项可同时创建为博客分类。',
    fields: [
      { name: 'name', label: '笔记本名称', type: 'text', required: true },
      { name: 'parentId', label: '父级笔记本', type: 'select', value: defaultParentId, options: parentOpts },
      { name: 'spaceId', label: '所属空间', type: 'select', value: state.spaceId || '', options: spaceOpts },
      { name: 'blogCategory', label: '同时作为博客分类同步（创建 category 记录并入同步队列）', type: 'checkbox', value: false },
      { name: 'color', label: '颜色标识', type: 'text', value: '#2f6fed', placeholder: '#2f6fed' },
    ],
    onSubmit: async (v) => {
      await api('/notebooks', {
        method: 'POST',
        body: { name: v.name, parentId: v.parentId || null, spaceId: v.spaceId || undefined, blogCategory: Boolean(v.blogCategory), color: v.color || undefined },
      });
      await refreshMeta();
      showToast(v.blogCategory ? '已创建笔记本并新建博客分类（排队同步）' : '已新建本地笔记本', 'success');
    },
  });
}

// ---- Context for panel-controller ----
const panelCtx = {
  state,
  api,
  showToast,
  renderPanel,
  renderModal: () => renderModalRoot(false),
  renderDrawer: renderDrawerPreservingScroll,
  openNote,
  loadTodos,
  loadConflicts,
  refreshMeta,
  loadNotes,
  loadTemplates,
  createFromTemplate,
  setView,
  setViewKeepNote,
  insertIntoEditor,
  loadAttachments,
  syncNow,
  refreshSyncStatus,
  bootstrap,
  showLockScreen,
  loadBackups,
  loadLockStatus,
  loadSharePreviews,
  showInfoModal,
  closeModal,
  loadLibraryBrowse,
  openBookShelf,
  loadSeriesBrowse,
  openRecordsType,
  openSeriesView,
  loadGraph,
  showUploadErrorModal,
  uploadNoteWithFeedback,
  openNoteForEdit,
};

// ---- Central click dispatch ----
document.addEventListener('click', trackAction(async (e) => {
  if (e.target.classList?.contains('modal-backdrop')) {
    if (!dom.modalRoot.querySelector('[data-panel-edited]') || protectDraft(state)) closeModal();
    return;
  }
  // 点击笔记卡片复选框时不打开卡片
  if (e.target.closest('.note-check')) return;

  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) {
    // 点击空白处关闭下拉菜单（输入框等保持原状）
    if (state.moreMenuOpen || state.newMenuOpen || state.sidebarMenu) {
      if (!e.target.closest('.dropdown-menu') && !e.target.closest('.inline-menu')) {
        state.moreMenuOpen = false; state.newMenuOpen = false; state.sidebarMenu = null;
        editor.renderHeader(state); renderListPane(); renderSidebarPane();
      }
    }
    return;
  }

  const action = actionEl.dataset.action;
  const id = actionEl.dataset.id;

  // Note card click: ensure not triggered by inner buttons (closest already finds inner button if it has data-action)
  try {
    switch (action) {
      // Topbar / navigation
      case 'go-home': await flushSave(); state.spaceId = null; setView('all', '', '全部笔记'); break;
      case 'retry-bootstrap': await bootstrap({ keepSelection: false }); break;
      case 'open-command': await openCommandPalette(); break;
      case 'open-folder':
        if (window.chrome?.webview) window.chrome.webview.postMessage('markdown');
        else showToast('笔记文件夹位于应用目录下的 data/Markdown');
        break;
      case 'task-tab': state.taskTab=actionEl.dataset.key;renderPanel();break;
      case 'task-filter': state.taskFilter=actionEl.dataset.key;renderPanel();break;
      case 'task-cloud': {
        if(!state.taskList.enabled && !state.sync.configured){await openPanel('syncSettings');break;}
        if(!state.taskList.enabled && !confirm('把本机独立待办与当前博客账号合并？任务、日期、优先级和完成状态会同步。笔记中的任务不会加入。')) break;
        await changeTask(state.taskList.enabled?'disable':'enable');
        break;
      }
      case 'task-sync': {
        actionEl.disabled=true;
        try {await api('/todos/sync',{method:'POST',body:{}});}
        finally {await loadTodos();actionEl.disabled=false;}
        break;
      }
      case 'task-remove':
        if(confirm('删除这项待办？开启同步后，此操作也会同步到博客。'))await changeTask('remove',id);
        break;
      case 'task-edit': {
        const t=state.taskList.items.find(x=>x.id===id);
        const rev=state.taskList.rev;
        if(t)openFormModal({title:'编辑待办',fields:[
          {name:'text',label:'任务',value:t.text,required:true,maxlength:200},
          {name:'due',label:'截止日期',type:'date',value:t.due},
          {name:'priority',label:'优先级',type:'select',value:t.priority,options:[['high','高'],['normal','普通'],['low','低']]}
        ],submitLabel:'保存',onSubmit:fields=>changeTask('edit',id,fields,rev)});
        break;
      }
      case 'command-run': runCommandItem(Number(actionEl.dataset.index)); break;
      case 'open-sync-settings': await openPanel('syncSettings'); break;
      case 'sync-recheck': await recheckBlog(); break;
      case 'open-upload-errors': state.conflictFocusId = null; await openPanel('conflicts'); break;
      case 'retry-unblocked-sync': await retryUnblockedSync(); break;
      case 'upload-error-view-diff': {
        const cid = actionEl.dataset.conflictId || '';
        const nid = actionEl.dataset.noteId || '';
        closeModal();
        state.conflictFocusId = cid || nid || null;
        lastScrolledFocusKey = '';
        if (state.conflictFocusId) {
          const found = (state.conflicts || []).find((c) => String(c.id) === String(state.conflictFocusId));
          if (!found && cid) state.conflictFocusId = cid;
        }
        await openPanel('conflicts');
        break;
      }
      case 'upload-error-open-note': {
        const nid = actionEl.dataset.id || actionEl.dataset.noteId;
        closeModal();
        await openNoteForEdit(nid);
        break;
      }
      case 'cycle-theme': cycleTheme(); break;
      case 'toggle-focus': toggleFocusMode(); break;
      case 'open-sticky': openSticky(); break;
      case 'lock-app-top': await lockAppNow(); break;
      case 'lock-app': await lockAppNow(); break;
      case 'lock-now': await lockAppNow(); break;
      case 'mobile-pane':
        if (state.activePanel !== 'notes' && actionEl.dataset.pane === 'list') await openPanel('notes');
        state.mobilePane = actionEl.dataset.pane || 'list';
        document.body.dataset.mobilePane = state.mobilePane;
        break;
      case 'close-modal':
        if (!dom.modalRoot.querySelector('[data-panel-edited]') || protectDraft(state)) closeModal();
        break;

      // Panel switching & generic
      case 'open-panel': await openPanel(actionEl.dataset.panel); break;
      case 'open-password-lock':
        await openPanel('backup');
        setTimeout(() => document.querySelector('#password-lock-section')?.scrollIntoView({ behavior: 'smooth' }), 80);
        break;
      case 'open-records': await openRecordsType(actionEl.dataset.type); break;
      case 'open-linked-note': await openNote(id); break;
      case 'graph-select-node': selectGraphNode(id); break;
      case 'graph-open-node': await openNote(id); break;
      case 'set-view':
        await flushSave();
        setView(actionEl.dataset.view || 'all', actionEl.dataset.value || '', actionEl.dataset.label || '');
        break;
      case 'set-archived':
        setView('archived', '', '归档笔记', { clientFilter: 'archived' });
        break;
      case 'clear-space':
        state.spaceId = null;
        setView('all', '', '全部笔记');
        break;
      case 'open-about': {
        try {
          const res = await api('/notes', { query: { view: 'kind', value: 'about', limit: 10 } });
          const note = (res.items || [])[0];
          if (note) {
            setView('kind', 'about', '关于我');
            await openNote(note.id);
          } else {
            setView('kind', 'about', '关于我', { listNotice: '尚未同步下来「关于我」笔记。请先点击顶部“立即同步”联网拉取博客站点信息。' });
            showToast('尚未同步到「关于我」，请先联网同步', 'info');
          }
        } catch (err) { showToast(err.message, 'error'); }
        break;
      }
      case 'open-conflict-copies':
      case 'open-sync-failed': {
        setView('syncPending', '', '上传未成功笔记', {
          uploadFailedView: true,
          listNotice: '这里列出尚未成功上传到博客的本地笔记（含待同步或有冲突标记的笔记）。本地修改均完整保留在本机，可打开后重试上传或前往“上传报错与冲突处理”查看原因。',
        });
        break;
      }
      case 'open-book-shelf': openBookShelf(actionEl.dataset.bookId, actionEl.dataset.bookTitle); break;
      case 'open-library-browse': await openPanel('libraryBrowse'); break;
      case 'open-series-column': openSeriesView(actionEl.dataset.slug, actionEl.dataset.name || actionEl.dataset.slug); break;
      case 'open-series-browse': await openPanel('seriesBrowse'); break;

      // New menus & note creation
      case 'new-note': state.newMenuOpen = false; await createVariant('local'); break;
      case 'new-blog-note': state.newMenuOpen = false; await createVariant('blog'); break;

      case 'new-page-note': state.newMenuOpen = false; await createVariant('page'); break;
      case 'new-from-template': {
        const t = state.templates.find((x) => x.id === id);
        state.newMenuOpen = false;
        if (t) await createFromTemplate(t);
        break;
      }
      case 'toggle-new-menu':
        state.newMenuOpen = !state.newMenuOpen;
        loadTemplates(false).then(() => renderListPane());
        renderListPane();
        break;
      case 'refresh-list': await loadNotes(); showToast('列表已刷新', 'success', 1500); break;
      case 'list-page': state.offset = Math.max(0, Number(actionEl.dataset.offset || 0)); await loadNotes(); break;
      case 'open-note': await openNote(id); break;

      // Batch & trash quick actions
      case 'toggle-batch-mode': state.batchMode = !state.batchMode; renderListPane(); break;
      case 'batch-select-all': {
        const allSel = state.notes.every((n) => state.selectedIds.has(n.id));
        for (const n of state.notes) { if (allSel) state.selectedIds.delete(n.id); else state.selectedIds.add(n.id); }
        renderListPane();
        break;
      }
      case 'batch-clear': state.selectedIds.clear(); renderListPane(); break;
      case 'batch-op': await handleBatchOp(actionEl.dataset.op); break;
      case 'card-restore': {
        await batchRequest([id], 'restore');
        showToast('已恢复为草稿 / 本地笔记', 'success');
        if (state.currentId === id) await openNote(id, { skipFlush: true, force: true });
        await refreshMeta();
        await loadNotes({ silent: true });
        break;
      }
      case 'card-delete-forever': {
        if (!confirm('警告：本地笔记彻底删除不可恢复；远端文章彻底删除会从博客永久移除。确定彻底删除这篇笔记吗？')) break;
        await batchRequest([id], 'deleteForever', undefined, true);
        if (state.currentId === id) { state.currentId = null; state.current = null; renderEditor(); }
        showToast('已提交彻底删除', 'success');
        await refreshMeta();
        await loadNotes({ silent: true });
        break;
      }

      // Sidebar trees, spaces
      case 'toggle-collapsible': {
        const key = actionEl.dataset.target;
        state.uiCollapsed[key] = !state.uiCollapsed[key];
        renderSidebarPane();
        break;
      }
      case 'notebook-menu': {
        state.sidebarMenu = state.sidebarMenu?.kind === 'notebook' && state.sidebarMenu.id === id ? null : { kind: 'notebook', id };
        renderSidebarPane();
        break;
      }
      case 'toggle-notebook': {
        const nb = state.notebooks.find((n) => n.id === id);
        if (nb) {
          nb.collapsed = !nb.collapsed;
          renderSidebarPane();
          await api(`/notebooks/${encodeURIComponent(nb.id)}`, { method: 'PUT', body: { collapsed: nb.collapsed } });
        }
        break;
      }
      case 'new-notebook': openNewNotebookModal(''); break;
      case 'nb-new-child': state.sidebarMenu = null; renderSidebarPane(); openNewNotebookModal(id); break;
      case 'nb-new-blog-cat-child': {
        state.sidebarMenu = null; renderSidebarPane();
        openPromptSingle('新建博客分类子项', 'name', '博客分类名称', '', async (name) => {
          await api('/notebooks', { method: 'POST', body: { name, parentId: id, blogCategory: true } });
          await refreshMeta();
          showToast('已创建博客分类并加入同步队列', 'success');
        });
        break;
      }
      case 'nb-rename': {
        const nb = state.notebooks.find((n) => n.id === id);
        state.sidebarMenu = null; renderSidebarPane();
        if (nb) openPromptSingle('重命名笔记本', 'name', '名称', nb.name, async (name) => {
          await api(`/notebooks/${encodeURIComponent(nb.id)}`, { method: 'PUT', body: { name } });
          await refreshMeta();
          showToast('已重命名笔记本', 'success');
        });
        break;
      }
      case 'nb-toggle-hidden': {
        const nb = state.notebooks.find((n) => n.id === id);
        state.sidebarMenu = null;
        if (nb) { await api(`/notebooks/${encodeURIComponent(nb.id)}`, { method: 'PUT', body: { hidden: !nb.hidden } }); await refreshMeta(); }
        break;
      }
      case 'nb-delete': {
        const nb = state.notebooks.find((n) => n.id === id);
        state.sidebarMenu = null;
        if (nb && confirm(`只删除本地笔记本「${nb.name}」及其本地归属，不会删除任何笔记（关联的博客分类也保留）。确定吗？`)) {
          await api(`/notebooks/${encodeURIComponent(nb.id)}`, { method: 'DELETE', body: { deleteBlogCategory: false } });
          await refreshMeta();
          showToast('已删除本地笔记本（笔记未删除）', 'success');
          if (state.view === 'notebook' && state.value === nb.id) setView('all', '', '全部笔记');
        } else renderSidebarPane();
        break;
      }
      case 'nb-delete-blog-cat': {
        const nb = state.notebooks.find((n) => n.id === id);
        state.sidebarMenu = null;
        if (nb && confirm(`将同时排队删除博客分类「${nb.name}」（博客端保留文章但清空该分类）。确定继续吗？`)) {
          await api(`/notebooks/${encodeURIComponent(nb.id)}`, { method: 'DELETE', body: { deleteBlogCategory: true } });
          await refreshMeta();
          showToast('已提交删除博客分类（文章保留）', 'success');
        } else renderSidebarPane();
        break;
      }
      case 'open-new-space': {
        openPromptSingle('新建空间 Space', 'name', '空间名称', '', async (name) => {
          const sp = await api('/spaces', { method: 'POST', body: { name } });
          await refreshMeta();
          showToast('已创建空间', 'success');
          if (sp && sp.id && state.activePanel !== 'organize') { state.spaceId = sp.id; setView('space', sp.id, `空间：${sp.name}`); }
        });
        break;
      }
      case 'open-space-manage':
        state.modal = { type: 'spaces' };
        renderModalRoot(true);
        break;
      case 'space-rename': {
        const input = dom.modalRoot.querySelector(`[data-space-name="${CSS.escape(id)}"]`);
        const name = input?.value.trim();
        if (!name) { showToast('空间名称不能为空', 'error'); break; }
        await api(`/spaces/${encodeURIComponent(id)}`, { method: 'PUT', body: { name } });
        await refreshMeta();
        renderModalRoot(false);
        showToast('空间已重命名', 'success');
        break;
      }
      case 'space-delete': {
        if (state.spaces.length <= 1) { showToast('至少保留一个空间，最后一个空间不可删除', 'error'); break; }
        if (!confirm('删除空间后，其中笔记与笔记本会移到默认空间（不会删除笔记）。确定删除吗？')) break;
        await api(`/spaces/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (state.spaceId === id) state.spaceId = null;
        await refreshMeta();
        renderModalRoot(false);
        showToast('空间已删除', 'success');
        break;
      }

      // Editor controls
      case 'set-editor-mode':
        state.editorMode = actionEl.dataset.mode || 'split';
        state.settings.editorMode = state.editorMode;
        applySettings();
        editor.render(state, { updatePreview: true });
        saveSettings({ editorMode: state.editorMode });
        break;
      case 'toggle-info':
        state.infoOpen = !state.infoOpen;
        editor.renderHeader(state);
        editor.applyLayout(state);
        editor.renderDrawer(state);
        break;
      case 'toggle-editor-more':
        state.moreMenuOpen = !state.moreMenuOpen;
        editor.renderHeader(state);
        break;
      case 'ed-format':
        editor.applyFormat(actionEl.dataset.fmt);
        break;
      case 'note-toggle': await toggleNoteField(actionEl.dataset.field); break;
      case 'note-lock-toggle': {
        if (!state.currentId) break;
        await flushSave();
        try {
          const next = !state.current.locked;
          const updated = await api(`/notes/${encodeURIComponent(state.currentId)}`, { method: 'PUT', body: { locked: next } });
          showToast(next ? '已给此笔记加锁（下次打开需输入密码解锁）' : '已取消此笔记的单篇锁', 'success');
          state.moreMenuOpen = false;
          await openNote(state.currentId, { skipFlush: true, force: true });
          void updated;
        } catch (err) { showToast(err.message, 'error'); }
        break;
      }
      case 'note-duplicate': {
        if (!state.currentId) break;
        await flushSave();
        try {
          const copy = await api(`/notes/${encodeURIComponent(state.currentId)}/duplicate`, { method: 'POST', body: {} });
          state.moreMenuOpen = false;
          showToast('已复制为纯本地新笔记', 'success');
          await openNote(copy.id, { skipFlush: true });
          await loadNotes({ silent: true });
        } catch (err) { showToast(err.message, 'error'); }
        break;
      }
      case 'note-archive': await toggleNoteField('archived'); state.moreMenuOpen = false; editor.renderHeader(state); break;
      case 'open-notebook-picker': {
        const curIds = new Set((state.draft.notebookIds || []).map(String));
        state.moreMenuOpen = false;
        openFormModal({
          title: '加入 / 移出本地笔记本',
          fields: state.notebooks.filter((nb) => nb.source !== 'category').map((nb) => ({ name: `nb_${nb.id}`, label: nb.name, type: 'checkbox', value: curIds.has(String(nb.id)) })),
          onSubmit: async (v) => {
            const ids2 = state.notebooks.filter((nb) => nb.source !== 'category' && v[`nb_${nb.id}`]).map((nb) => String(nb.id));
            await saveProps({ notebookIds: ids2 });
            showToast('本地笔记本归属已更新', 'success');
          },
        });
        break;
      }
      case 'note-sync': state.moreMenuOpen = false; await noteSyncToBlog(); break;
      case 'note-detach': state.moreMenuOpen = false; await detachCurrentNote(); break;
      case 'export-current-note': state.moreMenuOpen = false; exportCurrentModal(); break;
      case 'note-trash': {
        if (!state.currentId) break;
        state.moreMenuOpen = false;
        if (!confirm('将此笔记移入回收站？（博客文章会同步为 trash 状态，可在回收站恢复）')) break;
        await flushSave();
        await batchRequest([state.currentId], 'trash');
        showToast('已移入回收站', 'success');
        state.currentId = null; state.current = null;
        renderEditor(); renderListPane();
        await refreshMeta();
        await loadNotes({ silent: true });
        break;
      }
      case 'rev-reload': {
        if (!state.revConflict?.note?.id && !state.currentId) break;
        if (confirm('加载最新版本会丢弃当前尚未保存成功的本地输入，确定加载另一窗口的最新版本吗？')) {
          state.revConflict = null;
          await openNote(state.currentId, { skipFlush: true, force: true });
          showToast('已加载最新版本', 'success');
        }
        break;
      }
      case 'rev-overwrite': {
        const latestRev = state.revConflict?.note?.localRev;
        state.revConflict = null;
        dirtyLocal = true;
        await saveCurrent({ force: true, expectedRevOverride: latestRev });
        break;
      }
      case 'ed-reload-remote': state.remoteUpdateNotice = false; await reloadCurrentNoteSoft(true); break;
      case 'open-note-conflicts': {
        state.conflictFocusId = id;
        await openPanel('conflicts');
        break;
      }
      case 'set-info-tab': {
        if (!protectDraft(state)) break;
        state.infoTab = actionEl.dataset.tab || 'props';
        editor.renderDrawer(state);
        if (state.infoTab === 'history' && !state.historyData) loadHistory();
        break;
      }
      case 'scroll-heading': editor.scrollToHeading(Number(actionEl.dataset.index || 0)); break;
      case 'open-link-picker': await openLinkPickerModal(); break;
      case 'link-picker-choose': {
        const item = state.modal?.items?.[Number(actionEl.dataset.index)];
        if (item) await chooseLinkPickerItem(item);
        break;
      }
      case 'pick-link-suggest': {
        const item = state.linkSuggest.items[Number(actionEl.dataset.index)];
        if (item) insertSuggestedNote(item);
        break;
      }
      case 'column-step': {
        const cols = state.detail?.columns || state.current?.columns || [];
        const active = cols.find((c) => c.slug === state.activeColumnSlug) || cols[0];
        if (!active) break;
        const target = actionEl.dataset.direction === 'prev' ? active.previous : active.next;
        if (!target) { showToast('已经是专栏的第一篇或最后一篇', 'info'); break; }
        if (target.id) { await openNote(target.id); break; }
        if (target.remoteId) {
          const res = await api('/notes', { query: { view: 'all', limit: 1000 } });
          const found = (res.items || []).find((n) => String(n.remoteId) === String(target.remoteId));
          if (found) await openNote(found.id);
          else showToast('未在本地找到该章节镜像，请先同步', 'info');
        }
        break;
      }
      case 'precheck-note': state.moreMenuOpen = false; editor.renderHeader(state); await runPrecheck(); break;
      case 'save-site-fields': await saveSiteFields(); break;
      case 'history-tab': state.historyTab = actionEl.dataset.hist || 'local'; state.viewingHistory = null; renderDrawerPreservingScroll(); break;
      case 'view-history': await viewLocalHistory(id); break;
      case 'restore-history': await restoreLocalHistory(id); break;
      case 'view-remote-version': viewRemoteVersion(Number(actionEl.dataset.index || 0)); break;
      case 'restore-remote-version': await restoreRemoteVersion(actionEl.dataset.recordId, actionEl.dataset.remoteVersionId); break;
      case 'close-history-view': state.viewingHistory = null; renderDrawerPreservingScroll(); break;
      case 'share-preview-create': {
        if (!state.current?.remoteId) break;
        try {
          const res = await api('/online-action', { method: 'POST', body: { action: 'sharePreviewCreate', postId: Number(state.current.remoteId), duration: Number(state.previewDuration || 3600) } });
          if (!res.url) { showToast('预览接口未返回完整 url，请检查博客配置', 'error'); break; }
          state.modal = { type: 'share-preview', url: res.url, expiresAt: res.expiresAt, previews: state.sharePreviews || [] };
          renderModalRoot(true);
        } catch (err) { showToast(`生成限时预览失败（需联网且有权限）：${err.message}`, 'error', 6000); }
        break;
      }
      case 'share-preview-refresh-list':
        await loadSharePreviews();
        renderDrawerPreservingScroll();
        if (state.modal?.type === 'share-preview') { state.modal.previews = state.sharePreviews || []; renderModalRoot(false); }
        break;
      case 'open-comment-admin': await openRecordsType('comment'); break;
      case 'note-comment-reply': {
        const commentId = Number(actionEl.dataset.commentId || 0);
        openFormModal({
          title: `回复评论 #${commentId}`,
          fields: [{ name: 'body', label: '回复正文（1..1500 字）', type: 'textarea', rows: 4, required: true }],
          submitLabel: '提交回复',
          onSubmit: async (v) => {
            const body = String(v.body || '').trim();
            if (!body) throw new Error('请输入回复内容');
            const result = await api('/online-action', {
              method: 'POST', body: { action: 'commentReply', commentId, body, queueIfOffline: true },
            });
            showToast(result.queued ? '回复已排队，联网后提交' : '回复已发布', 'success');
          },
        });
        break;
      }
      case 'open-sync-settings-from-top': await openPanel('syncSettings'); break;
      case 'toggle-lock-mode': lockScreenMode = lockScreenMode === 'setup' ? 'unlock' : 'setup'; showLockScreen(); break;
      case 'export-note-modal': exportCurrentModal(); break;

      default: {
        const handled = await handlePanelAction(action, actionEl, panelCtx);
        if (!handled) console.warn('[upnote] 未处理的 action:', action);
      }
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || String(err), 'error', 6000);
  }
}));

// ---- Change / Input / Submit delegation ----
document.addEventListener('change', trackAction(async (e) => {
  const el = e.target;
  try {
    if (el.matches('input[data-select-note]')) {
      const id = el.dataset.selectNote;
      if (el.checked) state.selectedIds.add(id); else state.selectedIds.delete(id);
      state.batchMode = true;
      renderListPane();
      return;
    }
    if (el.dataset.change === 'notebook-color') {
      await api(`/notebooks/${encodeURIComponent(el.dataset.id)}`, { method: 'PUT', body: { color: el.value } });
      await refreshMeta();
      return;
    }
    if (el.dataset.change === 'notebook-space') {
      await api(`/notebooks/${encodeURIComponent(el.dataset.id)}`, { method: 'PUT', body: { spaceId: el.value || null } });
      await refreshMeta();
      showToast('笔记本所属空间已更新', 'success');
      return;
    }
    if (el.dataset.taskField) {
      const field=el.dataset.taskField;
      await changeTask('edit',el.closest('[data-item]').dataset.item,{[field]:field==='done'?el.checked:el.value});
      return;
    }
    if (el.dataset.todoCheck) {
      try {await toggleTodo(el.dataset.noteId, Number(el.dataset.line), el.checked, Number(el.dataset.rev));}
      catch(err){await loadTodos();throw err;}
      return;
    }
    if (el.dataset.prop) {
      const key = el.dataset.prop;
      let val = el.type === 'checkbox' ? el.checked : el.value;
      if (key === 'publishAt') val = fromLocalDatetimeInput(el.value);
      else if ((key === 'categoryId' || key === 'libraryBookId') && val === '') val = null;
      // 博客硬规则防呆：书目与 kind 联动
      if (key === 'libraryBookId') {
        if (val !== null && val !== undefined && val !== '') { await saveProps({ libraryBookId: String(val), kind: 'library' }); showToast('已自动将文章类型设为「馆藏 library」以关联书目', 'success'); }
        else await saveProps({ libraryBookId: null });
        return;
      }
      if (key === 'kind' && val !== 'library' && (state.draft.libraryBookId || el.dataset.wasLibrary === '1')) {
        await saveProps({ kind: val, libraryBookId: null });
        showToast('已自动清空所属书目（只有馆藏文章可关联书目）', 'info');
        return;
      }
      await saveProps({ [key]: val });
      return;
    }
    if (el.dataset.propArray) {
      const key = el.dataset.propArray;
      const vals = Array.from(editor.el.drawer.querySelectorAll(`input[data-prop-array="${key}"]:checked`)).map((x) => String(x.value));
      await saveProps({ [key]: vals });
      return;
    }
    if (el.dataset.readerSeries) {
      const rec = (state.rec.items || []).find((r) => r.id === el.dataset.readerSeries);
      if (rec) {
        await api(`/records/${encodeURIComponent(rec.id)}`, { method: 'PUT', body: { data: { ...(rec.data || {}), payload: el.checked, changed: Date.now() } } });
        showToast('专栏订阅状态已更新并排队同步', 'success');
      }
      return;
    }
    if (el.dataset.setting) {
      const key = el.dataset.setting;
      const val = el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' ? Number(el.value) : el.value;
      await saveSettings({ [key]: val });
      if (state.activePanel === 'settings') renderPanel({ preserve: true });
      return;
    }
    if (el.dataset.htPath) {
      const val = el.dataset.htType === 'bool' || el.type === 'checkbox' ? Boolean(el.checked) : el.value;
      if (state.rec.homeDraft) setPath(state.rec.homeDraft, el.dataset.htPath, val);
      return;
    }
    switch (el.dataset.role) {
      case 'list-sort': state.sort = el.value; state.settings.sort = el.value; state.offset = 0; loadNotes(); break;
      case 'batch-mode': state.batchMode = el.checked; if (!el.checked) state.selectedIds.clear(); renderListPane(); break;
      case 'space-select': {
        state.spaceId = el.value || null;
        if (state.activePanel === 'organize') { renderSidebarPane(); return; }
        if (state.spaceId) {
          const sp = state.spaces.find((s) => s.id === state.spaceId);
          setView('space', state.spaceId, `空间：${sp?.name || state.spaceId}`);
        } else setView('all', '', '全部笔记');
        break;
      }
      case 'preview-duration': state.previewDuration = Number(el.value || 3600); break;
      case 'column-select': state.activeColumnSlug = el.value; editor.renderColumnNav(state); break;
      case 'series-public-only': state.seriesPublicOnly = el.checked; state.offset = 0; loadNotes(); break;
      case 'todo-show-completed': state.todoShowCompleted = el.checked; renderPanel(); break;
      case 'records-status-filter': state.rec.statusFilter = el.value; renderPanel({ preserve: true }); break;
      case 'import-notebook': state.importNotebookId = el.value || ''; break;
      default: break;
    }
    if (await handleFileInputChange(el, panelCtx)) return;
  } catch (err) { showToast(err.message || String(err), 'error'); }
}));

document.addEventListener('input', (e) => {
  const el = e.target;
  if(el.form?.dataset.form==='personal-task')state.taskInput=Object.fromEntries(new FormData(el.form));
  if (el.dataset.role === 'note-search') {
    state.q = el.value;
    debounceSearch();
  } else if (el.dataset.role === 'records-filter') {
    state.rec.filterText = el.value;
    renderPanel({ preserve: true });
  } else if (el.dataset.role === 'graph-search') {
    if (e.isComposing) return;
    state.graph.term = el.value;
    renderPanel({ preserve: true });
  } else if (el.dataset.role === 'command-input' && state.modal?.type === 'command') {
    state.modal.query = el.value;
    state.modal.activeIndex = 0;
    debounceCommandSearch();
  } else if (el.dataset.role === 'link-picker-input' && state.modal?.type === 'link-picker') {
    state.modal.query = el.value;
    debounceLinkPicker(el.value);
  } else if (el.dataset.htPath) {
    const val = el.dataset.htType === 'bool' || el.type === 'checkbox' ? Boolean(el.checked) : el.value;
    if (state.rec.homeDraft) setPath(state.rec.homeDraft, el.dataset.htPath, val);
  } else if (el.dataset.setting === 'fontSize') {
    document.documentElement.style.setProperty('--editor-font-size', `${el.value}px`);
  }
});

document.addEventListener('submit', trackAction(async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const formName = form.dataset.form;
  try {
    if(formName==='personal-task'){
      if(!state.taskList) return;
      const fields=Object.fromEntries(new FormData(form));
      if(!fields.text.trim()){showToast('请填写任务内容','error');return;}
      await changeTask('add',null,fields);
      return;
    }
    if (formName === 'modal-generic') {
      if (modalSubmitting || !modalSubmitHandler) return;
      modalSubmitting = true;
      const fields = state.modal?.fields || [];
      const values = {};
      for (const f of fields) {
        const input = form.elements.namedItem(f.name);
        if (!input) continue;
        if (f.type === 'checkbox') values[f.name] = Boolean(input.checked);
        else if (f.type === 'number') values[f.name] = input.value === '' ? null : Number(input.value);
        else values[f.name] = input.value;
      }
      try {
        const res = await modalSubmitHandler(values);
        if (res !== false) closeModal();
      } finally { modalSubmitting = false; }
      return;
    }
    if (formName === 'unlock-note') {
      const passcode = form.elements.namedItem('passcode').value;
      await api('/lock/unlock', { method: 'POST', body: { passcode } });
      state.noteLocked = false;
      await openNote(state.currentId, { skipFlush: true, force: true });
      showToast('单篇笔记已解锁', 'success');
      return;
    }
    if (formName === 'app-unlock') {
      const passcode = form.elements.namedItem('passcode').value;
      await api('/lock/unlock', { method: 'POST', body: { passcode } });
      dom.lockScreen.hidden = true;
      lockScreenMode = 'unlock';
      await bootstrap({ keepSelection: false });
      showToast('解锁成功', 'success');
      return;
    }
    if (formName === 'app-lock-setup') {
      const p1 = form.elements.namedItem('passcode').value;
      const p2 = form.elements.namedItem('passcode2').value;
      if (p1.length < 4) { showToast('密码至少 4 位', 'error'); return; }
      if (p1 !== p2) { showToast('两次输入的密码不一致', 'error'); return; }
      await api('/lock/setup', { method: 'POST', body: { passcode: p1 } });
      await api('/lock/unlock', { method: 'POST', body: { passcode: p1 } });
      dom.lockScreen.hidden = true;
      lockScreenMode = 'unlock';
      await bootstrap({ keepSelection: false });
      showToast('密码设置成功并已解锁', 'success');
      return;
    }
    if (formName === 'space-create') {
      const name = form.elements.namedItem('name').value.trim();
      if (!name) return;
      await api('/spaces', { method: 'POST', body: { name } });
      await refreshMeta();
      renderModalRoot(false);
      showToast('空间已创建', 'success');
      return;
    }
    const submitted = await handlePanelSubmit(formName, form, e.submitter, panelCtx);
    if (submitted && formName === 'clip-save') markSaved(form);
  } catch (err) {
    showToast(err.message || String(err), 'error', 6000);
  }
}));

// Drag & drop import zone
document.addEventListener('dragover', (e) => {
  const zone = e.target.closest?.('[data-import-drop]');
  if (zone) { e.preventDefault(); zone.classList.add('is-dragover'); }
});
document.addEventListener('dragleave', (e) => {
  const zone = e.target.closest?.('[data-import-drop]');
  if (zone) zone.classList.remove('is-dragover');
});
document.addEventListener('drop', trackAction(async (e) => {
  const zone = e.target.closest?.('[data-import-drop]');
  if (zone) {
    e.preventDefault();
    zone.classList.remove('is-dragover');
    await importFiles(e.dataTransfer?.files || [], panelCtx).catch((err) => showToast(err.message, 'error'));
  }
}));

window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', () => {
  if (state.settings.theme === 'system') applySettings();
});

const desktopRoutes = new Set([
  'preview', 'info', 'history', 'graph', 'records', 'organize', 'templates',
  'importExport', 'attachments', 'syncSettings', 'conflicts', 'backup', 'todos', 'onlineTools', 'help',
]);

async function showDesktopTarget(data, shown) {
  if (!desktopRoutes.has(data.panel)) throw new Error('无法打开指定功能。');
  state.desktopPanel = data.panel;
  if (!await bootstrap({ keepSelection: false })) throw new Error('请在主窗口解锁后再试。');
  state.currentId = data.note || null;
  state.current = null;
  state.view = data.view || 'all';
  state.value = data.value || '';
  state.viewLabel = data.viewLabel || defaultLabelForView(state.view, state.value);
  state.q = data.q || '';
  state.selectedIds = new Set(data.selectedIds || []);
  state.exportCurrent = data.exportCurrent === true;
  state.blogOnly = Boolean(data.blogOnly);
  state.sort = data.sort || state.sort;
  state.infoTab = data.panel === 'history' ? 'history' : 'props';
  state.graph.selectedId = data.note || '';
  if (data.panel === 'records') state.recordType = data.recordType || 'category';

  if (['preview','info','history'].includes(data.panel)) {
    if (!state.currentId) throw new Error('请先在主窗口打开一篇笔记。');
    const detail = await api(`/notes/${encodeURIComponent(state.currentId)}`);
    if (detail.locked || detail.note?.body == null) {
      notifyLock();
      throw new Error('请先解锁当前笔记。');
    }
    state.current = detail.note;
    state.detail = detail;
    populateDraftFromNote(detail.note);
    state.activePanel = 'notes';
    state.infoOpen = data.panel !== 'preview';
    state.editorMode = 'preview';
    applyPanelChrome();
    if (state.infoOpen) {
      await ensureLibraryBooks();
      if (state.infoTab === 'history') await loadHistory();
    }
    renderEditor({ reloadNote: true });
  } else {
    await showPanel(data.panel);
  }
  shown();
}

window.addEventListener('beforeunload', e => {
  if (dirtyLocal || saving) { e.preventDefault(); e.returnValue = true; }
});

// Expose non-intrusive handle for QA / debugging in console
window.__upnote = {
  state, api, openNote, setView, openPanel, loadNotes, bootstrap, openRecordsType, openSeriesView, openBookShelf,
  uploadNoteWithFeedback, showUploadErrorModal,
};

if (isDesktopPanel) startDesktopPanel(state, showDesktopTarget, flushSave);
else bootstrap({ keepSelection: false });
