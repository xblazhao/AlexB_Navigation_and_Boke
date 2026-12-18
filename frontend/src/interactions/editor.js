/** 为 Markdown 写作提供本机和服务器草稿、实时预览及图片与文章链接插入。 */
import {bindArticleLinks} from './article-links';
(() => {
  const textarea = document.querySelector('#id_body');
  const template = document.querySelector('#markdown-tools');
  if (!textarea || !template) return;
  const form = textarea.form;
  const key = `baiyu-draft:${template.dataset.draftKey}`;
  const csrf = form.elements.csrfmiddlewaretoken.value;
  const fragment = template.content.cloneNode(true);
  const tools = fragment.querySelector('.editor-tools');
  const preview = fragment.querySelector('.editor-preview');
  const previewButton = tools.querySelector('[data-editor-preview]');
  const recovery = tools.querySelector('[data-editor-recover]');
  const status = tools.querySelector('.editor-status');
  const remoteRecovery = document.createElement('button');
  remoteRecovery.type = 'button';
  remoteRecovery.textContent = '恢复服务器草稿';
  remoteRecovery.hidden = true;
  recovery.after(remoteRecovery);
  const remoteStatus = document.createElement('span');
  remoteStatus.className = 'editor-status';
  remoteStatus.setAttribute('role', 'status');
  status.after(remoteStatus);
  const controls = ['title', 'slug', 'body', 'excerpt'].map(name => form.elements[name]);
  // 从当前输入提取可恢复的草稿字段。
  const draft = () => Object.fromEntries(controls.map(control => [control.name, control.value]));
  const initial = JSON.stringify(draft());
  let previous = null;
  let timer;
  let autosaveTimer;
  let request = 0;
  let submitting = false;
  const draftApi = '/admin/editor/draft/?post=' + encodeURIComponent(form.elements.draft_post.value);
  const baseUpdated = form.elements.base_updated.value;
  let revision = form.elements.draft_revision.value;
  let loaded = false;
  let blocking = false;
  let syncing = false;
  let available = null;
  let cached = initial;
  try { previous = JSON.parse(localStorage.getItem(key)); } catch {}
  recovery.hidden = !previous || initial === JSON.stringify(previous);

  const grid = document.createElement('div');
  grid.className = 'editor-grid';
  textarea.before(tools, grid);
  grid.append(textarea, preview);
  bindArticleLinks(textarea, previewButton);
  // 判断表单是否相对于打开页面时发生变化。
  const changed = () => initial !== JSON.stringify(draft());
  // 尝试保存未提交的本机草稿，浏览器拒绝存储时仍可继续写作。
  const store = () => {
    if (!changed()) return;
    try {
      localStorage.setItem(key, JSON.stringify(draft()));
      recovery.hidden = true;
      status.textContent = '本机草稿已自动保存';
    } catch { status.textContent = '本机草稿保存失败，请用下方按钮保存。'; }
  };
  // 保留服务器版本号，只有本窗口明确读取或保存的版本才可更新。
  const loadRemote = async () => {
    try {
      const response = await fetch(draftApi, {cache: 'no-store'});
      if (!response.ok || response.redirected) return;
      const remote = await response.json();
      if (!remote.fields) return;
      const same = controls.every(control => control.value === (remote.fields[control.name] || ''));
      if (same) {
        revision = remote.revision;
        form.elements.draft_revision.value = revision;
        available = null;
        remoteRecovery.hidden = true;
        return;
      }
      available = remote;
      const older = remote.baseUpdated !== baseUpdated;
      remoteRecovery.hidden = false;
      remoteStatus.textContent = older
        ? '服务器草稿基于较早的文章版本。恢复前可先核对当前内容。'
        : '服务器上有一份可恢复的草稿。';
    } catch {
      remoteStatus.textContent = '暂时无法读取服务器草稿。';
    } finally {
      loaded = true;
    }
  };
  const saveRemote = async () => {
    const fields = draft();
    const serialized = JSON.stringify(fields);
    if (submitting || blocking || syncing || !loaded || available || serialized === cached) return;
    syncing = true;
    try {
      const response = await fetch(draftApi, {method:'POST', headers:{'X-CSRFToken':csrf},
        body: new URLSearchParams({...fields, base_updated:baseUpdated, revision})});
      if (response.redirected) throw new Error('请重新登录后再同步草稿。');
      const recorded = await response.json();
      if (response.status === 409) {
        blocking = true;
        if (!recorded.stale) await loadRemote();
        remoteStatus.textContent = recorded.message;
        return;
      }
      if (!response.ok) throw new Error(recorded.message || '服务器草稿保存失败。');
      revision = recorded.revision;
      form.elements.draft_revision.value = revision;
      cached = serialized;
      remoteStatus.textContent = '服务器草稿已保存，可在其他设备恢复。';
      if (serialized !== JSON.stringify(draft())) {
        clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(saveRemote, 1000);
      }
    } catch (error) {
      remoteStatus.textContent = error instanceof SyntaxError ? '服务器草稿保存失败。' : error.message;
    } finally {
      syncing = false;
    }
  };
  remoteRecovery.addEventListener('click', () => {
    if (!available) return;
    if (changed() && !window.confirm('用服务器草稿替换当前输入？')) return;
    for (const control of controls) control.value = available.fields[control.name] || '';
    revision = available.revision;
    form.elements.draft_revision.value = revision;
    cached = JSON.stringify(draft());
    available = null;
    blocking = false;
    remoteRecovery.hidden = true;
    remoteStatus.textContent = '已恢复服务器草稿。';
    textarea.focus();
    store();
    previewMarkdown();
  });
  // 调用站内 Markdown 接口刷新预览，避免由浏览器自行渲染作者输入。
  const previewMarkdown = async () => {
    if (preview.hidden) return;
    const turn = ++request;
    try {
      const response = await fetch(template.dataset.preview, {method: 'POST', headers: {'X-CSRFToken': csrf},
        body: new URLSearchParams({body: textarea.value})});
      if (!response.ok || response.redirected) throw new Error();
      const {html} = await response.json();
      if (turn === request) { preview.innerHTML = html; if (!html) preview.textContent = '在左侧输入 Markdown 查看预览。'; }
    } catch { if (turn === request) preview.textContent = '预览暂不可用。继续编辑或点击预览按钮重试。'; }
  };
  // 合并短时间内的连续输入，延迟刷新预览。
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { store(); previewMarkdown(); }, 430);
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(saveRemote, 1300);
  };
  for (const control of controls) control.addEventListener('input', schedule);
  recovery.addEventListener('click', () => {
    for (const control of controls) control.value = previous[control.name] || '';
    textarea.focus();
    schedule();
  });
  previewButton.addEventListener('click', () => {
    preview.hidden = !preview.hidden;
    grid.classList.toggle('collapsed', preview.hidden);
    previewButton.setAttribute('aria-expanded', String(!preview.hidden));
    previewButton.textContent = preview.hidden ? '显示预览' : '收起预览';
    previewMarkdown();
  });
  const file = tools.querySelector('input[type=file]');
  const uploadButton = tools.querySelector('[data-editor-upload]');
  uploadButton?.addEventListener('click', () => file.click());
  file?.addEventListener('change', async () => {
    const image = file.files[0];
    if (!image) return;
    uploadButton.disabled = true;
    status.textContent = '正在上传图片…';
    const body = new FormData();
    body.set('image', image);
    try {
      const response = await fetch(template.dataset.upload, {method: 'POST', headers: {'X-CSRFToken': csrf}, body});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      textarea.setRangeText(`\n![${data.label.replaceAll(/[\[\]\\]/g, '')}](${data.url})\n`, textarea.selectionStart, textarea.selectionEnd, 'end');
      textarea.focus();
      schedule();
    } catch (error) { status.textContent = `上传失败。${error instanceof SyntaxError ? '请重新登录后再试。' : error.message}`; }
    finally { uploadButton.disabled = false; file.value = ''; }
  });
  let otherChanges = false;
  form.addEventListener('change', () => { otherChanges = true; });
  form.addEventListener('submit', () => {
    store();
    // 暂存本次提交的内容，仅在服务端确认成功且本地副本一致时移除。
    try { sessionStorage.setItem('alexb.submitted-draft', JSON.stringify({key, value: JSON.stringify(draft())})); }
    catch { /* 存储受限时保留原有草稿。 */ }
    clearTimeout(timer);
    clearTimeout(autosaveTimer);
    submitting = true;
  });
  window.addEventListener('pageshow', () => { submitting = false; });
  window.addEventListener('beforeunload', event => {
    store();
    if (!submitting && (changed() || otherChanges)) { event.preventDefault(); event.returnValue = ''; }
  });
  loadRemote().then(() => { if (changed()) saveRemote(); });
  previewMarkdown();
})();
