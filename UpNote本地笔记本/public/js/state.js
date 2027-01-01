export const KIND_LABELS = {
  article: '文章', note: '笔记', library: '馆藏', page: '独立页面',
};

export const STATUS_LABELS = {
  draft: '草稿', published: '已发布', scheduled: '定时发布', trash: '回收站',
};

export const RECORD_TYPES = [
  { type: 'category', label: '分类管理' },
  { type: 'library_book', label: '书目 / 图书馆' },
  { type: 'home_tools', label: '专栏编排与首页工具' },
  { type: 'project', label: '项目' },
  { type: 'link', label: '友链' },
  { type: 'drive_file', label: '网盘文件' },
  { type: 'comment', label: '评论审核' },
  { type: 'reader_progress', label: '读者状态与订阅' },
  { type: 'editor_draft', label: '服务器工作副本' },
  { type: 'navigation', label: '个人首页导航' },
  { type: 'site_presentation', label: '站点公告与 SEO' },
  { type: 'redirect', label: '地址重定向' },
];

export const RECORD_LABELS = Object.fromEntries(RECORD_TYPES.map((x) => [x.type, x.label]));

export const state = {
  ready: false,
  boot: null,
  spaces: [],
  notebooks: [],
  tags: [],
  counts: {},
  settings: { theme: 'system', fontSize: 15, editorMode: 'edit', typewriter: false, historyLimit: 50, moveCompletedTodos: false, pageWidth: 'normal', sort: 'updated_desc', spellcheck: false },
  sync: { configured: false, online: false, state: 'offline', pendingCount: 0, conflictCount: 0, errorCount: 0, uploadErrors: [] },
  capabilities: {},
  appInfo: { name: 'UpNote 本地笔记本', port: 27345, defaultServerUrl: 'http://wv3m3q.ccwu.cc:23232' },
  blogMeta: {},
  seriesPublicOnly: false,
  activeColumnSlug: '',
  recentResolved: [],
  seriesBrowse: { loading: false, series: [], progressItems: [], homeRecord: null, error: '' },
  libraryBrowse: { loading: false, books: [], articles: [], error: '' },
  graph: { scope: 'public', loading: false, nodes: [], edges: [], raw: null, error: '' },
  conflictCopyView: false,
  uploadFailedView: false,

  spaceId: null,
  activePanel: 'notes',
  recordType: 'category',
  view: 'all',
  value: null,
  viewLabel: '全部笔记',
  clientFilter: null,
  listNotice: '',
  q: '',
  sort: 'updated_desc',
  offset: 0,
  limit: 100,
  notes: [],
  total: 0,
  notesLoading: false,
  selectedIds: new Set(),
  batchMode: false,
  newMenuOpen: false,

  currentId: null,
  current: null,
  detail: { backlinks: [], outgoing: [], comments: [] },
  noteLocked: false,
  draft: { title: '', body: '', tagIds: [], notebookIds: [] },
  editorMode: 'split',
  infoOpen: false,
  infoTab: 'props',
  historyTab: 'local',
  historyData: null,
  historyLoading: false,
  viewingHistory: null,
  remoteSnapshots: {},
  previewDuration: 3600,
  moreMenuOpen: false,
  libraryBooks: [],
  conflictFocusId: null,
  revConflict: null,
  remoteUpdateNotice: false,
  focusMode: false,
  syncScroll: false,
  typewriterEnabled: false,
  mobilePane: 'list',
  uiCollapsed: { blogMirror: true, blog: true, folders: false, tools: true, hiddenNotebooks: true },
  sidebarMenu: null, // {kind:'notebook', id}
  linkSuggest: { open: false, query: '', items: [], active: 0, start: 0 },

  todos: [],
  todosLoading: false,
  todoShowCompleted: false,

  conflicts: [],
  conflictsLoading: false,

  templates: [],
  templatesLoading: false,
  tplEditing: null,

  recordsCache: {},
  rec: {
    type: 'category', items: [], total: 0, loading: false, filterText: '', statusFilter: 'all',
    editing: null, error: '', homeTab: 'series', homeDraft: null, commentTab: 'all',
    readerTab: 'star', shareLinks: {}, openedType: null,
  },

  importNotebookId: '',
  importResult: null,
  importing: false,
  exportLoading: false,
  clipPrefill: { url: '', title: '', selection: '' },
  attachments: [],
  attachmentsLoading: false,
  backups: [],
  backupsLoading: false,
  backupResult: null,
  lockStatus: null,

  modal: null,
};

const FALLBACK_BLOG_KIND_LABELS = { article: '文章', note: '笔记', library: '馆藏文章' };

export function kindLabel(note, state) {
  if (!note) return '本地';
  if (note.remoteType === 'site' || note.noteType === 'about' || note.kind === 'about') return '关于我';
  if (note.remoteType === 'page' || note.noteType === 'page') return '独立页';
  if (!note.remoteType) return '本地';
  const remoteLabels = state?.blogMeta?.kindLabels || {};
  return remoteLabels[note.kind] || FALLBACK_BLOG_KIND_LABELS[note.kind] || KIND_LABELS[note.kind] || '博客文章';
}

export function blogKindLabel(kind, state) {
  return state?.blogMeta?.kindLabels?.[kind] || FALLBACK_BLOG_KIND_LABELS[kind] || KIND_LABELS[kind] || kind;
}

export function blogStatusLabel(status, state) {
  return state?.blogMeta?.statusLabels?.[status] || STATUS_LABELS[status] || status || '';
}

export function statusLabel(note) {
  if (!note) return '';
  if (note.trashed || note.status === 'trash') return '回收站';
  if (note.archived) return '已归档';
  if (note.remoteType === 'page' || note.noteType === 'page') return note.public === false ? '私有页面' : '公开页面';
  if (!note.remoteType) return note.dirty ? '本地未同步' : '纯本地';
  return STATUS_LABELS[note.status] || (note.status || '已同步');
}
