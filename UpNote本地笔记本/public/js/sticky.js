import { api } from './api.js';
import { formatTime } from './utils.js';

let stickyWin = null;

export function isStickyOpen() {
  try { return Boolean(stickyWin && !stickyWin.closed); } catch (_) { return false; }
}

export function openStickyWindow({ getState, getCurrentEditorInfo, showToast, onSaved }) {
  if (isStickyOpen()) {
    try { stickyWin.focus(); } catch (_) { /* ignore */ }
    return Promise.resolve(stickyWin);
  }

  const setupWindow = (win) => {
    stickyWin = win;
    const doc = win.document;
    doc.title = 'UpNote 悬浮速记';
    doc.head.replaceChildren();
    doc.body.replaceChildren();
    document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
      const clone = doc.createElement('link');
      clone.rel = 'stylesheet';
      clone.href = link.href;
      doc.head.appendChild(clone);
    });
    const style = doc.createElement('style');
    style.textContent = `
      body { margin: 0; padding: 12px; font-size: 13px; display: flex; flex-direction: column; height: calc(100vh - 24px); gap: 8px; }
      .sticky-bar { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .sticky-textarea { flex: 1; width: 100%; resize: none; font-size: 14px; line-height: 1.6; padding: 10px; }
      .sticky-status { min-height: 20px; font-size: 12px; color: var(--text-muted, #667); margin: 0; }
      select { font-size: 12px; }
    `;
    doc.head.appendChild(style);

    const bar = doc.createElement('div');
    bar.className = 'sticky-bar';
    const h = doc.createElement('strong');
    h.textContent = 'UpNote 悬浮速记';
    bar.appendChild(h);

    const select = doc.createElement('select');
    const optNew = doc.createElement('option');
    optNew.value = 'new'; optNew.textContent = '保存为新本地笔记';
    const info = getCurrentEditorInfo();
    const optAppend = doc.createElement('option');
    optAppend.value = 'append';
    optAppend.textContent = info ? `追加到「${info.title || '当前笔记'}」` : '追加到当前笔记（无）';
    if (!info) optAppend.disabled = true;
    select.append(optNew, optAppend);
    bar.appendChild(select);
    doc.body.appendChild(bar);

    const titleInput = doc.createElement('input');
    titleInput.type = 'text';
    titleInput.placeholder = '标题（可选，默认“速记 + 时间”）';
    doc.body.appendChild(titleInput);

    const ta = doc.createElement('textarea');
    ta.className = 'sticky-textarea';
    ta.placeholder = '在这里快速记录想法… 保存为纯本地笔记，不会自动上传到博客。';
    doc.body.appendChild(ta);

    const saveBtn = doc.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn btn-primary';
    saveBtn.textContent = '保存速记';
    doc.body.appendChild(saveBtn);

    const status = doc.createElement('p');
    status.className = 'sticky-status';
    status.textContent = '就绪（悬浮窗置顶显示，可一边浏览网页一边记录）';
    doc.body.appendChild(status);

    const doSave = async () => {
      const text = ta.value.trim();
      if (!text) { status.textContent = '请先输入要记录的内容。'; return; }
      saveBtn.disabled = true;
      status.textContent = '保存中…';
      try {
        if (select.value === 'append') {
          const cur = getCurrentEditorInfo();
          if (!cur || !cur.id) throw new Error('主窗口当前没有打开的笔记');
          const nextBody = `${cur.body || ''}${cur.body ? '\n\n' : ''}${text}`;
          const saved = await api(`/notes/${encodeURIComponent(cur.id)}`, {
            method: 'PUT',
            body: { body: nextBody, expectedLocalRev: cur.localRev },
          });
          status.textContent = `已追加到当前笔记 · ${formatTime(new Date())}`;
          onSaved(saved, 'append');
        } else {
          const d = new Date();
          const title = titleInput.value.trim() || `速记 ${formatTime(d, true)}`;
          const saved = await api('/notes', { method: 'POST', body: { title, body: text } });
          titleInput.value = '';
          ta.value = '';
          status.textContent = `已保存到本地笔记本（${saved.title || title}） · ${formatTime(new Date())}`;
          onSaved(saved, 'new');
        }
      } catch (err) {
        status.textContent = `保存失败：${err.message || err}`;
        showToast(`速记保存失败：${err.message || err}`, 'error');
      } finally {
        saveBtn.disabled = false;
      }
    };
    saveBtn.addEventListener('click', doSave);
    ta.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); doSave(); }
    });

    const cleanup = () => { if (stickyWin === win) stickyWin = null; };
    win.addEventListener('pagehide', cleanup);
    win.addEventListener('unload', cleanup);
    ta.focus();
    return win;
  };

  // 优先使用可置顶的文档画中画，浏览器不支持或拒绝时尝试普通弹窗。
  if (window.documentPictureInPicture && typeof window.documentPictureInPicture.requestWindow === 'function') {
    return window.documentPictureInPicture.requestWindow({ width: 480, height: 640 })
      .then(setupWindow)
      .catch((err) => {
        const fallback = window.open('', 'upnote-sticky', 'width=480,height=640,popup=yes');
        if (!fallback) { showToast(`无法打开速记小窗：${err.message || err}`, 'error'); return null; }
        return setupWindow(fallback);
      });
  }
  const popup = window.open('', 'upnote-sticky', 'width=480,height=640,alwaysOnTop=yes,popup=yes');
  if (!popup) {
    showToast('浏览器拦截了弹出窗口，请允许本页弹出窗口后重试。', 'error');
    return Promise.resolve(null);
  }
  return Promise.resolve(setupWindow(popup));
}
