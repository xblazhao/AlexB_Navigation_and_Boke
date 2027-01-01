import { escapeHtml, formatDate, uploadErrorCodeMeta } from '../utils.js';

// 标题为纯文本，正文是调用方组装的 HTML，插入用户数据前需在各自模板中转义。
function modalShell(title, body, { wide = false, noClose = false } = {}) {
  return `<div class="modal-backdrop">
    <div class="modal-card ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}" data-modal-box="1">
      <div class="modal-header"><h3>${escapeHtml(title)}</h3>${noClose ? '' : '<button type="button" class="icon-btn" data-action="close-modal" aria-label="关闭">×</button>'}</div>
      <div class="modal-body">${body}</div>
    </div>
  </div>`;
}

export function renderModal(state) {
  const m = state.modal;
  if (!m) return '';
  if (m.type === 'form') {
    const fieldsHtml = (m.fields || []).map((f) => {
      const val = f.value !== undefined ? f.value : (f.type === 'checkbox' ? false : '');
      if (f.type === 'checkbox') {
        return `<label class="check-row field-checkbox"><input type="checkbox" name="${escapeHtml(f.name)}" ${val ? 'checked' : ''}> ${escapeHtml(f.label)}</label>`;
      }
      if (f.type === 'select') {
        return `<label class="field-label">${escapeHtml(f.label)}<select name="${escapeHtml(f.name)}">${(f.options || []).map(([ov, ol]) => `<option value="${escapeHtml(ov)}" ${String(val) === String(ov) ? 'selected' : ''}>${escapeHtml(ol)}</option>`).join('')}</select></label>`;
      }
      if (f.type === 'textarea') {
        return `<label class="field-label">${escapeHtml(f.label)}<textarea name="${escapeHtml(f.name)}" rows="${f.rows || 4}" ${f.required ? 'required' : ''} placeholder="${escapeHtml(f.placeholder || '')}">${escapeHtml(val)}</textarea></label>`;
      }
      return `<label class="field-label">${escapeHtml(f.label)}<input type="${f.type || 'text'}" name="${escapeHtml(f.name)}" value="${escapeHtml(val)}" ${f.required ? 'required' : ''} ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.minlength ? `minlength="${f.minlength}"` : ''} ${f.pattern ? `pattern="${escapeHtml(f.pattern)}"` : ''} ${f.maxlength ? `maxlength="${f.maxlength}"` : ''} autocomplete="off" placeholder="${escapeHtml(f.placeholder || '')}"></label>`;
    }).join('');
    return modalShell(m.title || '请输入', `
      ${m.description ? `<p class="muted small">${escapeHtml(m.description)}</p>` : ''}
      <form data-form="modal-generic" class="stack-form">${fieldsHtml}
        <div class="modal-actions"><button type="submit" class="btn btn-primary">${escapeHtml(m.submitLabel || '确定')}</button><button type="button" class="btn" data-action="close-modal">取消</button></div>
      </form>`);
  }

  if (m.type === 'command') {
    const items = m.items || [];
    return modalShell('快速跳转与命令（Ctrl/Cmd+K）', `
      <input type="search" class="command-input" data-role="command-input" data-preserve="command-input" value="${escapeHtml(m.query || '')}" placeholder="输入笔记标题或功能命令（新建/同步/导出/主题…）" autocomplete="off">
      <div class="command-results">
        ${items.length ? items.map((it, i) => `<button type="button" class="command-item ${i === m.activeIndex ? 'is-active' : ''}" data-action="command-run" data-index="${i}">
          <span class="command-item-title">${escapeHtml(it.title)}</span>
          <span class="command-item-sub muted small">${escapeHtml(it.subtitle || '')}</span>
          ${it.hint ? `<kbd>${escapeHtml(it.hint)}</kbd>` : ''}
        </button>`).join('') : '<div class="muted pad small">无匹配结果</div>'}
      </div>
      <div class="muted small command-footer">↑↓ 选择 · Enter 执行 · Esc 关闭</div>`, { wide: true, noClose: true });
  }

  if (m.type === 'link-picker') {
    const items = m.items || [];
    return modalShell('插入内部笔记链接', `
      <input type="search" class="command-input" data-role="link-picker-input" data-preserve="link-picker-input" value="${escapeHtml(m.query || '')}" placeholder="搜索笔记标题…" autocomplete="off">
      <div class="command-results compact">
        ${items.length ? items.map((it, i) => `<button type="button" class="command-item" data-action="link-picker-choose" data-index="${i}"><span class="command-item-title">${escapeHtml(it.title || '无标题')}</span><span class="command-item-sub muted small">${it.slug ? `/post/${escapeHtml(it.slug)}/` : '本地笔记'}</span></button>`).join('') : '<div class="muted pad small">未找到匹配笔记</div>'}
      </div>
      <p class="muted small">插入格式：<code>[标题](upnote://note/&lt;本地UUID&gt;)</code>，本地点击直接跳转；预览区也会同时识别博客路径链接。</p>`, { wide: true });
  }

  if (m.type === 'share-preview') {
    const list = m.previews || [];
    return modalShell('博客限时预览链接', `
      ${m.url ? `<p class="small">新预览链接已生成（原始令牌仅显示这一次，请立即复制保存）：</p>
      <div class="inline-form"><input type="text" readonly class="mono-input" value="${escapeHtml(m.url)}"><button type="button" class="btn btn-xs btn-primary" data-action="share-preview-copy" data-url="${escapeHtml(m.url)}">复制</button></div>
      ${m.expiresAt ? `<p class="muted small">过期时间：${escapeHtml(formatDate(m.expiresAt))}</p>` : ''}
      <div class="inline-actions"><button type="button" class="btn btn-sm" data-action="share-preview-insert" data-url="${escapeHtml(m.url)}">插入到正文末尾</button><a class="btn btn-sm" href="${escapeHtml(m.url)}" target="_blank" rel="noopener noreferrer">新标签页打开 ↗</a></div>` : '<p class="muted small">选择下方预览链接可查看，或回到信息抽屉生成新链接。</p>'}
      ${list.length ? `<h4 class="mt">已有有效预览（${list.length}）</h4><div class="preview-list-box">${list.map((p) => `<div class="preview-row"><span class="small">ID ${escapeHtml(p.id)} · 过期 ${escapeHtml(formatDate(p.expires || p.expiresAt))}</span><button type="button" class="btn btn-xs btn-danger-outline" data-action="share-preview-revoke" data-id="${escapeHtml(p.id)}">撤销</button></div>`).join('')}</div>` : ''}
      <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">关闭</button></div>`);
  }

  if (m.type === 'image') {
    return modalShell(m.title || '图片预览', `<div class="image-modal-wrap"><img src="${escapeHtml(m.src)}" alt="${escapeHtml(m.alt || '图片预览')}" class="image-modal-img"></div>`, { wide: true });
  }

  if (m.type === 'spaces') {
    return modalShell('空间 Spaces 管理', `
      <form data-form="space-create" class="inline-form mb"><input type="text" name="name" required placeholder="新空间名称"><button type="submit" class="btn btn-primary btn-sm">新建空间</button></form>
      <div class="space-manage-list">
        ${state.spaces.map((s) => `<div class="space-manage-row">
          <input type="text" data-space-name="${escapeHtml(s.id)}" value="${escapeHtml(s.name)}">
          <button type="button" class="btn btn-xs" data-action="space-rename" data-id="${escapeHtml(s.id)}">重命名</button>
          <button type="button" class="btn btn-xs btn-danger-outline" data-action="space-delete" data-id="${escapeHtml(s.id)}">删除空间</button>
        </div>`).join('')}
      </div>
      <p class="muted small">删除空间时，其中笔记和笔记本会移到默认空间；最后一个空间不可删除。</p>`);
  }

  if (m.type === 'uploadError') {
    const code = m.code || 'GENERIC';
    const meta = uploadErrorCodeMeta(m.code || '', { context: 'modal' });
    return modalShell('上传未成功（本地内容已完整保留）', `
      <div class="upload-error-modal" data-error-code="${escapeHtml(code)}">
        <div class="upload-error-badge-row"><span class="badge upload-error-badge ${escapeHtml(meta.cls)}">${escapeHtml(meta.label)}</span>${m.conflictId ? `<span class="muted small mono">记录 #${escapeHtml(m.conflictId)}</span>` : ''}</div>
        <div class="upload-error-message">${escapeHtml(m.message || '上传到博客时发生未知错误，请查看差异详情。')}</div>
        <p class="upload-error-fixed-note">这篇笔记的本地修改仍原样保存在本机，未被远端覆盖，也没有被自动上传到博客。</p>
        <div class="modal-actions wrap">
          <button type="button" class="btn btn-primary" data-action="upload-error-view-diff" data-conflict-id="${escapeHtml(m.conflictId || '')}" data-note-id="${escapeHtml(m.noteId || '')}">查看差异并处理</button>
          ${m.code === 'VALIDATION_ERROR' && m.noteId ? `<button type="button" class="btn" data-action="upload-error-open-note" data-id="${escapeHtml(m.noteId)}">打开笔记修改</button>` : ''}
          <button type="button" class="btn" data-action="close-modal">关闭</button>
        </div>
      </div>`);
  }

  if (m.type === 'info') {
    return modalShell(m.title || '提示', `${m.htmlBody || `<p>${escapeHtml(m.text || '')}</p>`}<div class="modal-actions"><button type="button" class="btn btn-primary" data-action="close-modal">知道了</button></div>`, { wide: Boolean(m.wide) });
  }

  return '';
}
