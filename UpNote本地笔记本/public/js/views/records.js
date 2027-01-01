import { escapeHtml, formatDate, formatSize } from '../utils.js';
import { RECORD_LABELS } from '../state.js';

export const RECORD_SCHEMAS = {
  category: {
    description: '博客文章分类。新建/改名/删除会排队同步到博客；删除分类不会删除文章。',
    creatable: true,
    fields: [
      { name: 'name', label: '分类名称', type: 'text', required: true, maxLength: 50 },
      { name: 'slug', label: '分类 slug', type: 'text', maxLength: 70, placeholder: '可留空由服务端生成' },
    ],
    defaults: { name: '', slug: '' },
  },
  library_book: {
    description: '书名、作者、阅读状态和推荐语会同步。电子书文件由博客后台管理，书目详情可查看阅读入口。',
    creatable: true,
    fields: [
      { name: 'title', label: '书名', type: 'text', required: true, maxLength: 140 },
      { name: 'slug', label: 'slug', type: 'text', maxLength: 100 },
      { name: 'author', label: '作者', type: 'text', maxLength: 100 },
      { name: 'reading_status', label: '阅读状态', type: 'select', options: [['planned', '待读 planned'], ['reading', '在读 reading'], ['finished', '已读 finished']] },
      { name: 'recommendation', label: '推荐语', type: 'textarea', rows: 4, maxLength: 600 },
    ],
    defaults: { title: '', slug: '', author: '', reading_status: 'planned', recommendation: '' },
  },
  project: {
    description: '个人项目展示。GitHub 仓库与数据由服务端同步，客户端不可伪造星标等字段。',
    creatable: true,
    fields: [
      { name: 'name', label: '项目名称', type: 'text', required: true, maxLength: 90 },
      { name: 'description', label: '项目简介', type: 'textarea', rows: 3, maxLength: 300 },
      { name: 'repository', label: 'GitHub 仓库（owner/repo）', type: 'text', placeholder: '例如 alexb/demo' },
      { name: 'demo_url', label: '项目使用地址', type: 'text', maxLength: 200, placeholder: '网址或以 / 开头的站内路径' },
      { name: 'technology', label: '技术栈', type: 'text', maxLength: 120 },
      { name: 'order', label: '排序（数字越小越靠前）', type: 'number' },
      { name: 'public', label: '公开展示', type: 'checkbox' },
    ],
    defaults: { name: '', description: '', repository: '', demo_url: '', technology: '', order: 0, public: true },
  },
  link: {
    description: '友情链接（名称、网址、简介与排序）。',
    creatable: true,
    fields: [
      { name: 'name', label: '友链名称', type: 'text', required: true, maxLength: 70 },
      { name: 'url', label: '网址 URL', type: 'text', required: true, maxLength: 200, placeholder: 'https://…' },
      { name: 'description', label: '简介', type: 'text', maxLength: 180 },
      { name: 'order', label: '排序', type: 'number' },
    ],
    defaults: { name: '', url: '', description: '', order: 0 },
  },
  site_presentation: {
    description: '站点公告、标题模板与维护模式。仅博客超级管理员（superuser）可读取和修改。',
    creatable: false, readonlyWhenNotSuper: true,
    fields: [
      { name: 'title_template', label: '页面标题模板', type: 'text', maxLength: 100 },
      { name: 'description', label: 'SEO 默认描述', type: 'textarea', rows: 2, maxLength: 240 },
      { name: 'notice', label: '全站公告', type: 'textarea', rows: 3, maxLength: 280 },
      { name: 'maintenance', label: '开启维护模式 maintenance', type: 'checkbox' },
    ],
    defaults: { title_template: '', description: '', notice: '', maintenance: false },
  },
  redirect: {
    description: '旧 slug 到新地址的重定向表（分类、标签、书目、页面、专栏改名后保持旧链接可访问）。',
    creatable: true,
    fields: [
      { name: 'model', label: '对象类型 model', type: 'select', options: [['category', '分类 category'], ['tag', '标签 tag'], ['librarybook', '书目 librarybook'], ['page', '独立页面 page'], ['series', '专栏 series']] },
      { name: 'old_slug', label: '旧链接标识', type: 'text', required: true, maxLength: 100 },
      { name: 'target', label: '目标站内路径', type: 'text', required: true, maxLength: 200, placeholder: '/articles/' },
    ],
    defaults: { model: 'category', old_slug: '', target: '' },
  },
  comment: {
    description: '',
    creatable: true,
    fields: [],
    defaults: {},
  },
};

function fieldHtml(f, value) {
  const v = value === undefined || value === null ? '' : value;
  if (f.type === 'checkbox') {
    return `<label class="check-row field-checkbox"><input type="checkbox" name="${f.name}" ${v ? 'checked' : ''}> ${escapeHtml(f.label)}</label>`;
  }
  if (f.type === 'select') {
    return `<label class="field-label">${escapeHtml(f.label)}<select name="${f.name}">${(f.options || []).map(([ov, ol]) => `<option value="${escapeHtml(ov)}" ${String(v) === String(ov) ? 'selected' : ''}>${escapeHtml(ol)}</option>`).join('')}</select></label>`;
  }
  if (f.type === 'textarea') {
    return `<label class="field-label">${escapeHtml(f.label)}<textarea name="${f.name}" rows="${f.rows || 4}" ${f.maxLength ? `maxlength="${f.maxLength}"` : ''} ${f.required ? 'required' : ''} placeholder="${escapeHtml(f.placeholder || '')}">${escapeHtml(v)}</textarea></label>`;
  }
  return `<label class="field-label">${escapeHtml(f.label)}<input type="${f.type || 'text'}" name="${f.name}" value="${escapeHtml(v)}" ${f.required ? 'required' : ''} ${f.maxLength ? `maxlength="${f.maxLength}"` : ''} placeholder="${escapeHtml(f.placeholder || '')}"></label>`;
}

function renderRecordForm(state, recEditing) {
  const type = state.recordType;
  const rec = recEditing.record;
  const data = rec ? (rec.data || {}) : {};
  if (type === 'comment') {
    if (rec) return '<p class="muted small">已有评论请直接通过列表按钮审核、回复或撤回；修改正文请前往博客后台。</p>';
    const dl = (state.postOptions || []).map((p) => `<option value="${escapeHtml(p.remoteId)}">${escapeHtml(p.title)}</option>`).join('');
    return `<form data-form="record-save" class="record-edit-form" data-record-id="">
      <h3>新建评论（默认进入待审核 pending）</h3>
      <label class="field-label">目标文章 ID post_id（下拉建议或直接输入数字）
        <input type="number" name="post_id" list="comment-post-list" required placeholder="选择或输入博客文章数字 ID">
      </label>
      <datalist id="comment-post-list">${dl}</datalist>
      <label class="field-label">回复哪条顶级评论 parent_id（可选，0 为顶级评论）<input type="number" name="parent_id" value="0" min="0"></label>
      <label class="field-label">评论正文（1..1500 字）<textarea name="body" rows="4" required maxlength="1500"></textarea></label>
      <label class="field-label">昵称 name（留空默认当前账号名）<input type="text" name="name" maxlength="40"></label>
      <div class="inline-actions"><button type="submit" class="btn btn-primary">保存并排队同步</button><button type="button" class="btn" data-action="records-cancel-edit">取消</button></div>
    </form>`;
  }

  const schema = RECORD_SCHEMAS[type];
  if (schema) {
    const readonly = schema.readonlyWhenNotSuper && state.capabilities.superuser !== true;
    return `<form data-form="record-save" class="record-edit-form" data-record-id="${escapeHtml(recEditing.id || '')}">
      <h3>${rec ? `编辑：${escapeHtml(RECORD_LABELS[type] || type)}` : `新建：${escapeHtml(RECORD_LABELS[type] || type)}`}</h3>
      ${readonly ? '<p class="warn-text small">当前账号不是超级管理员（或权限信息尚未加载），此配置只读不可修改。</p>' : ''}
      <fieldset ${readonly ? 'disabled' : ''} class="plain-fieldset">
        ${schema.fields.map((f) => fieldHtml(f, data[f.name] !== undefined ? data[f.name] : (schema.defaults[f.name] ?? ''))).join('')}
      </fieldset>
      <div class="inline-actions">
        ${readonly ? '' : `<button type="submit" class="btn btn-primary">${rec ? '保存更改' : '新建并排队同步'}</button>`}
        <button type="button" class="btn" data-action="records-cancel-edit">取消</button>
      </div>
    </form>`;
  }

  // Fallback JSON editor for navigation and misc structured types (never version / editor_draft which are read-only here).
  const readonly = type === 'version' || type === 'editor_draft';
  const pretty = JSON.stringify(data, null, 2);
  return `<form data-form="record-save" class="record-edit-form" data-record-id="${escapeHtml(recEditing.id || '')}" data-json-mode="1">
    <h3>${readonly ? '查看' : rec ? '编辑' : '新建'}${escapeHtml(RECORD_LABELS[type] || type)}</h3>
    ${readonly ? '<p class="muted small">博客快照，仅供查阅。</p>' : ''}
    <label class="field-label">${readonly ? '完整记录' : '记录内容（JSON）'}<textarea name="__json" rows="14" class="mono-textarea" ${readonly ? 'readonly' : ''}>${escapeHtml(pretty)}</textarea></label>
    <div class="inline-actions">
      ${readonly ? '' : `<button type="submit" class="btn btn-primary">校验 JSON 并保存</button>`}
      <button type="button" class="btn" data-action="records-cancel-edit">关闭</button>
    </div>
  </form>`;
}

function postTitleFor(state, id) {
  const found = (state.postOptions || []).find((p) => String(p.remoteId) === String(id));
  return found ? found.title : null;
}

// Mirror BlogContent.projects() for the card only. The editor and queue
// keep the original data, including any user-authored values.
export function projectDisplay(data) {
  const normalize = text => String(text ?? '').replace(/\r\n?/g, '\n');
  let name=normalize(data.name), description=normalize(data.description), technology=normalize(data.technology);
  if (name==='AlexB 手记') {
    name='AlexB导航';
    if (description==='这个博客本身。包含公开的阅读空间、学习笔记和独立的中文写作后台。') {
      description='把常用站点、日常工具、技术笔记和阅读进度放在同一个起始页。';
    }
    if (technology==='Django / PostgreSQL / MongoDB') technology='Spring Boot / Vue 3';
  }
  return {name, description:description.trim()?description:normalize(data.github?.description),
    technology:technology.trim()?technology:normalize(data.github?.language)};
}

function cardSummary(state, rec, c) {
  const type = rec.type;
  if (type === 'category') return `<strong>${escapeHtml(c.name || '')}</strong><div class="muted small">slug: ${escapeHtml(c.slug || '—')}</div>`;
  if (type === 'library_book') return `<strong>${escapeHtml(c.title || '')}</strong><div class="muted small">作者：${escapeHtml(c.author || '—')} · 状态：${escapeHtml({ planned: '待读', reading: '在读', finished: '已读' }[c.reading_status] || c.reading_status || '')}</div>${c.recommendation ? `<p class="small">${escapeHtml(c.recommendation)}</p>` : ''}`;
  if (type === 'project') {
    const gh = c.github || {};
    const display=projectDisplay(c);
    return `<strong>${escapeHtml(display.name)}</strong> ${c.public === false ? '<span class="badge">私有</span>' : ''}
      <p class="small">${escapeHtml(display.description)}</p>
      <div class="muted small">仓库：${escapeHtml(c.repository || '—')} · 技术：${escapeHtml(display.technology || '—')} · 排序 ${escapeHtml(c.order ?? 0)}</div>
      ${c.demo_url ? `<div class="muted small">使用地址：${escapeHtml(c.demo_url)}</div>` : ''}
      <div class="muted small">GitHub：stars ${escapeHtml(gh.stars ?? gh.stargazers_count ?? '—')} · forks ${escapeHtml(gh.forks ?? gh.forks_count ?? '—')} · 语言 ${escapeHtml(gh.language || '—')} · 同步于 ${escapeHtml(formatDate(c.synced))}</div>`;
  }
  if (type === 'link') return `<strong><a href="${escapeHtml(c.url || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.name || '')}</a></strong><div class="muted small">${escapeHtml(c.url || '')} · 排序 ${escapeHtml(c.order ?? 0)}</div><p class="small">${escapeHtml(c.description || '')}</p>`;
  if (type === 'redirect') return `<strong>${escapeHtml(c.model)} · ${escapeHtml(c.old_slug)}</strong><p class="small">→ ${escapeHtml(c.target)}</p>`;
  if (type === 'site_presentation') return `<strong>${escapeHtml(c.title_template || '站点默认标题')}</strong><div class="muted small">${c.maintenance ? '维护中' : '正常开放'}</div><p class="small">${escapeHtml(c.notice || '暂无公告')}</p>`;
  return '';
}

export function renderRecordsPanel(state) {
  const type = state.recordType;
  const recState = state.rec;
  const label = RECORD_LABELS[type] || type;
  const schema = RECORD_SCHEMAS[type];

  if (type === 'home_tools') return renderHomeToolsPanel(state);
  if (type === 'comment') return renderCommentsPanel(state);
  if (type === 'drive_file') return renderDrivePanel(state);
  if (type === 'reader_progress') return renderReaderProgressPanel(state);

  const isJsonFallback = !schema;
  const readOnly = ['editor_draft','version'].includes(type);
  const canDelete = !readOnly && !['navigation','site_presentation'].includes(type);
  const origin = state.sync?.sourceUrl || state.sync?.serverUrl || '';
  const description = readOnly ? '查看博客中保存的完整内容。这里的记录只读。' :
    schema?.description || '个人导航偏好跟随当前账号同步。';
  const canNew = Boolean(schema?.creatable) && !(schema?.readonlyWhenNotSuper && state.capabilities.superuser !== true);
  const q = (recState.filterText || '').toLowerCase().trim();
  const items = (recState.items || []).filter((rec) => !q || JSON.stringify(rec.data || {}).toLowerCase().includes(q) ||
    (type==='project' && JSON.stringify(projectDisplay(rec.data || {})).toLowerCase().includes(q)));
  const statusOptions = `<select data-role="records-status-filter" data-preserve="records-status-filter"><option value="all" ${recState.statusFilter === 'all' ? 'selected' : ''}>全部状态</option><option value="dirty" ${recState.statusFilter === 'dirty' ? 'selected' : ''}>仅待同步</option><option value="remote" ${recState.statusFilter === 'remote' ? 'selected' : ''}>仅已有远端 ID</option></select>`;

  const filtered = items.filter((rec) => {
    if (recState.statusFilter === 'dirty') return Boolean(rec.dirty);
    if (recState.statusFilter === 'remote') return Boolean(rec.remoteId);
    return true;
  });

  return `
    <div class="panel-header">
      <div><h2>${escapeHtml(label)}</h2><p class="muted small">${escapeHtml(description)}</p></div>
      <div class="inline-actions">
        <button type="button" class="btn btn-sm" data-action="records-refresh">刷新</button>
        ${canNew ? `<button type="button" class="btn btn-sm btn-primary" data-action="records-new">+ 新建</button>` : ''}
      </div>
    </div>
    ${recState.error ? `<div class="conflict-banner">${escapeHtml(recState.error)}</div>` : ''}
    ${recState.editing ? renderRecordForm(state, recState.editing) : ''}
    <div class="records-toolbar">
      <input type="search" data-role="records-filter" data-preserve="records-filter" placeholder="筛选当前列表（名称或任意字段）…" value="${escapeHtml(recState.filterText || '')}">
      ${isJsonFallback ? '' : statusOptions}
      <span class="muted small">显示 ${filtered.length} / ${recState.items.length} 条</span>
    </div>
    ${recState.loading ? '<div class="loading-state">正在加载记录…</div>' : ''}
    <div class="records-list" id="records-items-region">
      ${!filtered.length && !recState.loading ? `<div class="empty-state"><p>暂无记录。</p><p class="muted small">如果刚配对尚未同步，请先点击“立即同步”从博客拉取数据。</p></div>` : ''}
      ${filtered.map((rec) => {
        const c = rec.data || {};
        return `<article class="record-card ${rec.dirty ? 'is-dirty' : ''}" data-record-card="${escapeHtml(rec.id)}">
          <div class="record-card-main">
            ${isJsonFallback ? `<strong>${escapeHtml(c.fields?.title || c.name || c.title || c.item || c.key || `记录 ${rec.id.slice(0, 8)}`)}</strong><pre class="json-snippet">${escapeHtml(JSON.stringify(c, null, 2).slice(0, 1200))}</pre>` : cardSummary(state, rec, c)}
            <div class="record-meta small muted">
              ${rec.remoteId ? `远端 ID: ${escapeHtml(rec.remoteId)}` : '尚未同步到远端（新记录）'}
              · 远端版本 ${escapeHtml(rec.remoteVersion ?? 0)} · 更新于 ${escapeHtml(formatDate(rec.updatedAt))}
              ${rec.dirty ? '<span class="badge badge-dirty">待同步</span>' : ''}
            </div>
          </div>
          <div class="record-card-actions">
            ${type === 'project' && c.repository && rec.remoteId && !rec.dirty ? `<button type="button" class="btn btn-xs" data-action="project-sync" data-remote-id="${escapeHtml(rec.remoteId)}">同步 GitHub</button>` : ''}
            ${type === 'library_book' && rec.remoteId && origin ? `<a class="btn btn-xs" href="${escapeHtml(origin)}/admin/blog/librarybook/${encodeURIComponent(rec.remoteId)}/change/" target="_blank" rel="noopener noreferrer">管理电子书 ↗</a>${c.slug && !rec.dirty ? `<a class="btn btn-xs" href="${escapeHtml(origin)}/library/${encodeURIComponent(c.slug)}/" target="_blank" rel="noopener noreferrer">书目详情 ↗</a>` : ''}` : ''}
            <button type="button" class="btn btn-xs" data-action="records-edit" data-id="${escapeHtml(rec.id)}">${readOnly ? '查看完整记录' : isJsonFallback ? '查看 / 编辑 JSON' : '编辑'}</button>
            ${canDelete ? `<button type="button" class="btn btn-xs btn-danger-outline" data-action="records-delete" data-id="${escapeHtml(rec.id)}">删除</button>` : ''}
          </div>
        </article>`;
      }).join('')}
    </div>`;
}

function renderHomeToolsPanel(state) {
  const recState = state.rec;
  const d = recState.homeDraft;
  if (!d) {
    return `<div class="panel-header"><div><h2>${escapeHtml(RECORD_LABELS.home_tools)}</h2><p class="muted small">专栏编排、首页快捷链接与搜索引擎设置。</p></div></div>
      ${recState.loading ? '<div class="loading-state">加载中…</div>' : `<div class="empty-state"><p>本地还没有首页工具配置镜像。</p><p class="muted small">联网同步后会自动出现；也可以立即初始化一份默认配置（联网后推送到博客）。</p><div class="inline-actions center"><button type="button" class="btn" data-action="records-refresh">重新拉取</button><button type="button" class="btn btn-primary" data-action="home-init">初始化默认配置</button></div></div>`}`;
  }
  const tab = recState.homeTab;
  const series = Array.isArray(d.series) ? d.series : [];
  const links = Array.isArray(d.links) ? d.links : [];
  const postOptions = (state.postOptions || []).map((p) => `<option value="${escapeHtml(p.remoteId)}">${escapeHtml(p.title)}（#${escapeHtml(p.remoteId)}）</option>`).join('');
  const existingRec = recState.items[0];

  let body = '';
  if (tab === 'series') {
    body = `<p class="muted small">公开页面只显示有公开文章的专栏，但草稿章节和空专栏也会保存在配置中并完整同步。slug 仅允许小写字母、数字与连字符。</p>
      <div class="series-list">
        ${series.map((s, si) => `<section class="series-card">
          <div class="series-grid">
            <label class="field-label">专栏名称 <input type="text" data-ht-path="series.${si}.name" value="${escapeHtml(s.name || '')}"></label>
            <label class="field-label">专栏 slug <input type="text" pattern="[a-z0-9-]+" data-ht-path="series.${si}.slug" value="${escapeHtml(s.slug || '')}" placeholder="例如 tech-notes"></label>
          </div>
          <label class="field-label">专栏简介 intro <input type="text" data-ht-path="series.${si}.intro" value="${escapeHtml(s.intro || '')}"></label>
          <div class="chapters-box">
            <div class="prop-block-title">章节顺序（共 ${(s.post_ids || []).length} 章）</div>
            <ol class="chapter-list">
              ${(s.post_ids || []).map((pid, ci) => {
                const title = postTitleFor(state, pid) || `文章 #${pid}`;
                return `<li class="chapter-row">
                  <span class="chapter-title">${escapeHtml(title)} <span class="muted small">(ID ${escapeHtml(pid)})</span></span>
                  <span class="inline-actions">
                    <button type="button" class="btn btn-xs" data-action="home-move-chapter" data-si="${si}" data-ci="${ci}" data-dir="-1" ${ci === 0 ? 'disabled' : ''} title="上移">↑</button>
                    <button type="button" class="btn btn-xs" data-action="home-move-chapter" data-si="${si}" data-ci="${ci}" data-dir="1" ${ci >= (s.post_ids || []).length - 1 ? 'disabled' : ''} title="下移">↓</button>
                    <button type="button" class="btn btn-xs btn-danger-outline" data-action="home-del-chapter" data-si="${si}" data-ci="${ci}">移除</button>
                  </span>
                </li>`;
              }).join('') || '<li class="muted small">此专栏暂无章节</li>'}
            </ol>
            <div class="chapter-add-row">
              <select data-chapter-select="${si}" aria-label="选择本地已同步文章"><option value="">从已同步文章选择…</option>${postOptions}</select>
              <input type="number" data-chapter-id="${si}" placeholder="或输入博客文章 ID" min="1">
              <button type="button" class="btn btn-sm" data-action="home-add-chapter" data-si="${si}">添加章节</button>
            </div>
          </div>
          <div class="inline-actions series-actions">
            <button type="button" class="btn btn-xs" data-action="home-move-series" data-index="${si}" data-dir="-1" ${si === 0 ? 'disabled' : ''}>专栏上移</button>
            <button type="button" class="btn btn-xs" data-action="home-move-series" data-index="${si}" data-dir="1" ${si >= series.length - 1 ? 'disabled' : ''}>专栏下移</button>
            <button type="button" class="btn btn-xs btn-danger-outline" data-action="home-del-series" data-index="${si}">删除专栏</button>
          </div>
        </section>`).join('') || '<p class="muted pad">还没有专栏。</p>'}
      </div>
      <div class="inline-actions bottom-actions">
        <button type="button" class="btn" data-action="home-add-series">+ 新增专栏</button>
        <button type="button" class="btn btn-primary" data-action="home-save">保存全部专栏更改</button>
      </div>`;
  } else if (tab === 'links') {
    body = `<p class="muted small">首页快捷链接（最多 30 项）。保留 group / health / members 字段并同步。</p>
      <div class="home-links-list">
        ${links.map((l, li) => `<div class="home-link-row">
          <input type="text" data-ht-path="links.${li}.label" value="${escapeHtml(l.label || '')}" placeholder="名称 label">
          <input type="text" data-ht-path="links.${li}.url" value="${escapeHtml(l.url || '')}" placeholder="https://…">
          <input type="text" data-ht-path="links.${li}.group" value="${escapeHtml(l.group || '')}" placeholder="分组 group">
          <input type="text" data-ht-path="links.${li}.health" value="${escapeHtml(l.health || '')}" placeholder="健康状态 health">
          <label class="check-row small"><input type="checkbox" data-ht-path="links.${li}.members" data-ht-type="bool" ${l.members ? 'checked' : ''}> 仅会员</label>
          <span class="inline-actions">
            <button type="button" class="btn btn-xs" data-action="home-move-link" data-index="${li}" data-dir="-1" ${li === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="btn btn-xs" data-action="home-move-link" data-index="${li}" data-dir="1" ${li >= links.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="btn btn-xs btn-danger-outline" data-action="home-del-link" data-index="${li}">删除</button>
          </span>
        </div>`).join('') || '<p class="muted">暂无快捷链接</p>'}
      </div>
      <div class="inline-actions bottom-actions">
        <button type="button" class="btn" data-action="home-add-link">+ 添加快捷链接</button>
        <button type="button" class="btn btn-primary" data-action="home-save">保存首页链接更改</button>
      </div>`;
  } else {
    body = `<div class="settings-form narrow-form">
      <label class="field-label">搜索模式 search_mode
        <select data-ht-path="search_mode">
          ${[['all', 'all - 全部搜索'], ['both', 'both - Google 和百度'], ['google', 'google - 仅 Google'], ['baidu', 'baidu - 仅百度'], ['off', 'off - 关闭搜索']].map(([v, l]) => `<option value="${v}" ${d.search_mode === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>
      <label class="field-label">默认搜索引擎 default_engine
        <select data-ht-path="default_engine">
          ${[['baidu', '百度 baidu'], ['google', 'Google'], ['bing', '必应 bing'], ['github', 'GitHub'], ['site', '站内搜索 site']].map(([v, l]) => `<option value="${v}" ${d.default_engine === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>
      <label class="field-label">首页布局 layout
        <select data-ht-path="layout">
          ${['A', 'B', 'C'].map((v) => `<option value="${v}" ${d.layout === v ? 'selected' : ''}>${v}</option>`).join('')}
        </select></label>
      <label class="field-label">模块轮换 rotation
        <select data-ht-path="rotation">
          ${[['manual', '手动 manual'], ['daily', '每日 daily'], ['visit', '每次访问 visit']].map(([v, l]) => `<option value="${v}" ${d.rotation === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>
      <p class="muted small">保存时会连同原 modules 数组（${escapeHtml(Array.isArray(d.modules) ? d.modules.length : 0)} 项）与其余字段一起完整提交。</p>
      <button type="button" class="btn btn-primary" data-action="home-save">保存搜索与布局设置</button>
    </div>`;
  }

  return `<div class="panel-header">
    <div><h2>${escapeHtml(RECORD_LABELS.home_tools)}</h2><p class="muted small">配置记录 ${existingRec ? `本地 ID ${escapeHtml(existingRec.id.slice(0, 8))} · 远端版本 ${escapeHtml(existingRec.remoteVersion)}` : '（尚未创建，保存时自动新建）'}</p></div>
    <div class="inline-actions"><button type="button" class="btn btn-sm" data-action="records-refresh">重新加载</button><button type="button" class="btn btn-sm btn-primary" data-action="home-save">保存全部更改</button></div>
  </div>
  ${recState.error ? `<div class="conflict-banner">${escapeHtml(recState.error)}</div>` : ''}
  <div class="tabs-bar">
    <button type="button" class="tab-btn ${tab === 'series' ? 'is-active' : ''}" data-action="home-tab" data-tab="series">专栏编排（${series.length}）</button>
    <button type="button" class="tab-btn ${tab === 'links' ? 'is-active' : ''}" data-action="home-tab" data-tab="links">首页快捷链接（${links.length}）</button>
    <button type="button" class="tab-btn ${tab === 'search' ? 'is-active' : ''}" data-action="home-tab" data-tab="search">搜索与布局</button>
  </div>
  ${body}`;
}

function renderCommentsPanel(state) {
  const recState = state.rec;
  const tab = recState.commentTab || 'all';
  const items = (recState.items || []).filter((rec) => {
    const st = rec.data?.status || 'pending';
    return tab === 'all' || st === tab;
  });
  return `
    <div class="panel-header">
      <div><h2>评论审核</h2><p class="muted small">审核修改先落本地队列并自动同步；回复与撤回通过博客在线动作执行（离线时可排队）。删除评论会连同其回复树删除。</p></div>
      <div class="inline-actions"><button type="button" class="btn btn-sm" data-action="records-refresh">刷新</button><button type="button" class="btn btn-sm btn-primary" data-action="records-new">+ 发表评论</button></div>
    </div>
    ${recState.editing && recState.editing.isCommentNew ? `<div class="card-box">${renderRecordForm(state, recState.editing)}</div>` : ''}
    ${recState.error ? `<div class="conflict-banner">${escapeHtml(recState.error)}</div>` : ''}
    <div class="tabs-bar">
      ${[['all', '全部'], ['pending', '待审核 pending'], ['approved', '已通过 approved'], ['rejected', '已拒绝 rejected']].map(([k, l]) => `<button type="button" class="tab-btn ${tab === k ? 'is-active' : ''}" data-action="comment-filter-tab" data-status="${k}">${l}</button>`).join('')}
      <span class="muted small" style="align-self:center;margin-left:auto">共 ${items.length} 条</span>
    </div>
    ${recState.loading ? '<div class="loading-state">正在加载评论…</div>' : ''}
    <div class="comment-admin-list">
      ${!items.length && !recState.loading ? '<div class="empty-state">当前状态下没有评论。</div>' : ''}
      ${items.map((rec) => {
        const c = rec.data || {};
        const remoteCommentId = Number(rec.remoteId || c.id || 0);
        const postTitle = postTitleFor(state, c.post_id) || `文章 #${c.post_id || '—'}`;
        return `<article class="comment-admin-card" data-comment-rec="${escapeHtml(rec.id)}">
          <div class="comment-admin-head">
            <div><strong>${escapeHtml(c.name || '匿名')}</strong>
              ${c.email ? `<span class="muted small"> &lt;${escapeHtml(c.email)}&gt;</span>` : ''}
              <span class="badge ${c.status === 'pending' ? 'badge-dirty' : c.status === 'approved' ? '' : 'badge-warn'}">${escapeHtml(c.status || 'pending')}</span>
              ${c.withdrawn ? '<span class="badge">已撤回 withdrawn</span>' : ''}
              ${rec.dirty ? '<span class="badge badge-dirty">待同步审核</span>' : ''}
            </div>
            <div class="muted small">${escapeHtml(formatDate(c.created))}</div>
          </div>
          <div class="muted small">所属文章：<button type="button" class="link-btn" data-action="open-post-by-remote" data-remote-id="${escapeHtml(c.post_id || '')}">${escapeHtml(postTitle)}</button>
            · 评论 ID ${escapeHtml(remoteCommentId || '未分配')}${c.parent_id ? ` · 回复顶级评论 #${escapeHtml(c.parent_id)}` : ' · 顶级评论'}</div>
          <p class="comment-body-text">${escapeHtml(c.body || '')}</p>
          <div class="comment-actions-row">
            <button type="button" class="btn btn-xs ${c.status === 'approved' ? 'is-active' : ''}" data-action="comment-set-status" data-id="${escapeHtml(rec.id)}" data-status="approved">通过</button>
            <button type="button" class="btn btn-xs ${c.status === 'rejected' ? 'is-active' : ''}" data-action="comment-set-status" data-id="${escapeHtml(rec.id)}" data-status="rejected">拒绝</button>
            <button type="button" class="btn btn-xs" data-action="comment-set-status" data-id="${escapeHtml(rec.id)}" data-status="pending">回待审</button>
            <button type="button" class="btn btn-xs" data-action="comment-withdraw" data-id="${escapeHtml(rec.id)}">撤回本人评论</button>
            <button type="button" class="btn btn-xs btn-danger-outline" data-action="records-delete" data-id="${escapeHtml(rec.id)}">永久删除</button>
          </div>
          <div class="comment-reply-row">
            <textarea rows="2" data-reply-input="${escapeHtml(rec.id)}" placeholder="输入回复正文（1..1500 字），回复将直接以已通过状态发布…"></textarea>
            <button type="button" class="btn btn-sm btn-primary" data-action="comment-reply" data-id="${escapeHtml(rec.id)}">回复</button>
          </div>
        </article>`;
      }).join('')}
    </div>`;
}

function renderReaderProgressPanel(state) {
  const recState = state.rec;
  const tab = recState.readerTab || 'star';
  const items = (recState.items || []).filter((rec) => {
    const itemKey = String(rec.data?.item || '');
    const prefix = itemKey.includes(':') ? itemKey.split(':')[0] : '';
    return prefix === tab;
  });
  const postDatalist = (state.postOptions || []).map((p) => `<option value="${escapeHtml(p.remoteId)}">${escapeHtml(p.title)}</option>`).join('');
  return `
    <div class="panel-header">
      <div><h2>读者状态与订阅</h2><p class="muted small">当前账号在博客上的收藏（star）、稍后读（later）、最近阅读位置（read）与专栏订阅（series:slug），按账号隔离同步。</p></div>
      <div class="inline-actions"><button type="button" class="btn btn-sm" data-action="records-refresh">刷新</button></div>
    </div>
    <div class="tabs-bar">
      ${[['star', '收藏 star'], ['later', '稍后读 later'], ['read', '最近阅读 read'], ['series', '专栏订阅 series']].map(([k, l]) => `<button type="button" class="tab-btn ${tab === k ? 'is-active' : ''}" data-action="reader-tab" data-tab="${k}">${l}</button>`).join('')}
    </div>
    <form data-form="reader-new" class="inline-create-bar">
      <input type="hidden" name="kind" value="${escapeHtml(tab)}">
      ${tab === 'series'
        ? '<input type="text" name="seriesSlug" required placeholder="输入专栏 slug（例如 tech-notes）">'
        : `<input type="number" name="postId" list="reader-post-list" required placeholder="文章 ID（可选择或输入）"><datalist id="reader-post-list">${postDatalist}</datalist>`}
      ${tab === 'read' ? '<input type="number" name="progress" placeholder="阅读进度（百分比或位置）" min="0" max="100" value="0">' : ''}
      ${tab === 'series' ? '<label class="check-row small"><input type="checkbox" name="payloadBool" checked> 订阅</label>' : ''}
      <button type="submit" class="btn btn-sm btn-primary">${tab === 'series' ? '设置订阅' : '添加 / 更新记录'}</button>
    </form>
    ${recState.loading ? '<div class="loading-state">加载中…</div>' : ''}
    <div class="records-list">
      ${!items.length && !recState.loading ? '<div class="empty-state"><p>该分类下暂无读者状态记录。</p></div>' : ''}
      ${items.map((rec) => {
        const c = rec.data || {};
        const itemKey = String(c.item || '');
        const target = itemKey.includes(':') ? itemKey.slice(itemKey.indexOf(':') + 1) : '';
        const label = tab === 'series' ? `专栏：${target}` : (postTitleFor(state, target) || `博客文章 #${target}`);
        let payloadText = '';
        try { payloadText = typeof c.payload === 'string' ? c.payload : JSON.stringify(c.payload); } catch (_) { payloadText = String(c.payload); }
        return `<article class="record-card">
          <div class="record-card-main">
            <strong>${escapeHtml(label)}</strong>
            <div class="muted small">键：${escapeHtml(itemKey)} · payload：${escapeHtml(payloadText)} · 变更时间：${escapeHtml(c.changed ? new Date(Number(c.changed)).toLocaleString('zh-CN') : formatDate(rec.updatedAt))}</div>
          </div>
          <div class="record-card-actions">
            ${tab === 'read' ? `<form data-form="reader-update-payload" data-record-id="${escapeHtml(rec.id)}" class="inline-form"><input type="number" name="progress" value="${escapeHtml(typeof c.payload === 'object' && c.payload !== null ? (c.payload.progress ?? c.payload.position ?? 0) : (c.payload || 0))}"><button type="submit" class="btn btn-xs">更新进度</button></form>` : ''}
            ${tab === 'series' ? `<label class="check-row small"><input type="checkbox" data-reader-series="${escapeHtml(rec.id)}" ${c.payload === true || c.payload === 1 ? 'checked' : ''}> 已订阅</label>` : ''}
            ${tab !== 'series' ? `<button type="button" class="btn btn-xs btn-danger-outline" data-action="reader-cancel" data-id="${escapeHtml(rec.id)}">取消</button>` : ''}
          </div>
        </article>`;
      }).join('')}
    </div>`;
}

function renderDrivePanel(state) {
  const recState = state.rec;
  const items = recState.items || [];
  return `
    <div class="panel-header">
      <div><h2>网盘文件</h2><p class="muted small">文件元数据来自博客同步；上传先存本地附件再传网盘（离线也不丢文件）。远端文件可缓存到本地附件库或生成 7 天限时分享链接。</p></div>
      <div class="inline-actions">
        <button type="button" class="btn btn-sm" data-action="records-refresh">刷新列表</button>
        <button type="button" class="btn btn-sm btn-primary" data-action="drive-pick-file">上传文件到博客网盘</button>
      </div>
    </div>
    <input type="file" id="drive-file-input" multiple hidden>
    <div id="drive-upload-status" class="muted small pad">${recState.driveUploadStatus ? escapeHtml(recState.driveUploadStatus) : ''}</div>
    ${recState.loading ? '<div class="loading-state">加载中…</div>' : ''}
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>文件名</th><th>大小</th><th>上传时间</th><th>分享状态 / 到期</th><th>操作</th></tr></thead>
        <tbody>
          ${items.map((rec) => {
            const c = rec.data || {};
            const rid = rec.remoteId || c.id;
            const until = c.share_until ? new Date(c.share_until).getTime() : 0;
            const activeShare = c.share_token && until > Date.now();
            return `<tr>
              <td><strong>${escapeHtml(c.name || '未命名')}</strong>${rec.dirty ? ' <span class="badge badge-dirty">待同步</span>' : ''}</td>
              <td>${escapeHtml(formatSize(c.size))}</td>
              <td>${escapeHtml(formatDate(c.created))}</td>
              <td>${c.share_token ? (activeShare ? `有效至 ${escapeHtml(formatDate(c.share_until))}` : '已过期') : '未分享'}</td>
              <td class="table-actions">
                ${rid ? `<button type="button" class="btn btn-xs" data-action="drive-cache" data-remote-id="${escapeHtml(rid)}">下载 / 缓存到本地</button>` : ''}
                ${rid ? `<button type="button" class="btn btn-xs" data-action="drive-share" data-id="${escapeHtml(rec.id)}" data-remote-id="${escapeHtml(rid)}" data-revoke="0">生成 7 天分享</button>` : ''}
                ${c.share_token && rid ? `<button type="button" class="btn btn-xs" data-action="drive-share" data-id="${escapeHtml(rec.id)}" data-remote-id="${escapeHtml(rid)}" data-revoke="1">撤销分享</button>` : ''}
                <button type="button" class="btn btn-xs btn-danger-outline" data-action="records-delete" data-id="${escapeHtml(rec.id)}" data-remote-only="${rid ? '1' : '0'}">永久删除</button>
              </td>
            </tr>
            ${recState.shareLinks[rec.id] ? `<tr><td colspan="5" class="share-url-row">分享链接：<input type="text" readonly value="${escapeHtml(recState.shareLinks[rec.id])}"> <button type="button" class="btn btn-xs" data-action="copy-text" data-text="${escapeHtml(recState.shareLinks[rec.id])}">复制</button></td></tr>` : ''}`;
          }).join('') || '<tr><td colspan="5" class="muted pad">暂无网盘文件（未同步时请先联网同步）。</td></tr>'}
        </tbody>
      </table>
    </div>`;
}
