/** 为 Markdown 写作提供本机和服务器草稿、实时预览及文章链接插入。
 * 正式保存由所在表单提交，草稿及预览请求独立执行。工作副本键与 PostDrafts 和 main.js 配套。
 */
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
  // 自动保存只记录下面这些输入框。增加可恢复字段时要同时核对 PostDrafts 的字段限制和服务端恢复逻辑。
  const controls = ['title', 'slug', 'body', 'excerpt'].map(name => form.elements[name]);
  // 从当前输入提取可恢复的草稿字段。
  // 先把每个控件整理成字段名和值组成的一对数据，Object.fromEntries 再将这些数据合成一份草稿对象。
  const draft = () => Object.fromEntries(controls.map(control => [control.name, control.value]));
  const initial = JSON.stringify(draft());
  let previous = null;
  let timer;
  let autosaveTimer;
  let request = 0;
  let submitting = false;
  const draftApi = '/admin/editor/draft/?post=' + encodeURIComponent(form.elements.draft_post.value);
  // base_updated 是打开正式文章时的修改时间，draft_revision 是本次工作副本的版本。两者不能混用。
  const baseUpdated = form.elements.base_updated.value;
  let revision = form.elements.draft_revision.value;
  let loaded = false;
  let blocking = false;
  let syncing = false;
  let available = null;
  let cached = initial;
  let pendingSave = null;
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
  const saveRemote = () => {
    const fields = draft();
    const serialized = JSON.stringify(fields);
    if (submitting || blocking || syncing || !loaded || available || serialized === cached) return pendingSave;
    syncing = true;
    const task = (async () => {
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
        // 保存请求发出后作者仍能输入。如果当前文本已变化，刚才的确认只适用于旧文本，还要再保存一次。
        if (serialized !== JSON.stringify(draft())) {
          clearTimeout(autosaveTimer);
          autosaveTimer = setTimeout(saveRemote, 1000);
        }
      } catch (error) {
        remoteStatus.textContent = error instanceof SyntaxError ? '服务器草稿保存失败。' : error.message;
      }
    })();
    // finally 无论成功还是失败都会执行。这里只在对应的任务结束后清理等待状态，避免把新的保存任务一起清掉。
    const tracked = task.finally(() => {
      syncing = false;
      if (pendingSave === tracked) pendingSave = null;
    });
    pendingSave = tracked;
    return tracked;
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
    // 两个计时器把输入分成快慢两条路径：先更新本地副本和预览，再等用户停笔久一些才请求保存远端草稿。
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
  let otherChanges = false;
  form.addEventListener('change', () => { otherChanges = true; });
  form.addEventListener('submit', (event) => {
    clearTimeout(timer);
    clearTimeout(autosaveTimer);
    if (pendingSave) {
      event.preventDefault();
      const submitter = event.submitter;
      // 等草稿保存结束后再通过原按钮重新提交。requestSubmit 会保留浏览器的表单校验，也能区分用户点的是哪个按钮。
      pendingSave.finally(() => form.requestSubmit(submitter || undefined));
      return;
    }
    store();
    // 暂存本次提交的内容，仅在服务端确认成功且本地副本一致时移除。
    try { sessionStorage.setItem('alexb.submitted-draft', JSON.stringify({key, value: JSON.stringify(draft())})); }
    catch { /* 存储受限时保留原有草稿。 */ }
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
