// A single WebView represents one task. The WPF host owns all navigation
// between tasks, including the handoff to the actual Markdown editor.
export const isDesktopPanel = document.documentElement.hasAttribute('data-desktop-panel');
const host = isDesktopPanel ? window.chrome?.webview : null;
let target;
let theme;
let locked = false;
const pending = new Set();

export function setPanelTheme(dark) {
  theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  document.body.classList.toggle('theme-dark', dark);
}

export function panelTheme() { return theme; }

export function sendToDesktop(type, data = {}) {
  if (host) host.postMessage({ ...data, type, request: target?.request });
}

export function notifyLock() {
  if (locked) return;
  locked = true;
  sendToDesktop('lock');
}

// Wait for the entire user gesture, including long uploads, reading files,
// async form saves and follow-up writes. Waiting just for fetch is too early.
export function trackAction(handler) {
  if (!isDesktopPanel) return handler;
  return (...args) => {
    const job = handler(...args);
    if (!job || typeof job.then !== 'function') return job;
    pending.add(job);
    return job.finally(() => pending.delete(job));
  };
}

export function pendingDraft(state) {
  if (!isDesktopPanel) return false;
  if (state.activePanel==='todos' && state.taskInput?.text?.trim()) return true;
  if (document.querySelector('[data-panel-edited]')) return true;
  if (state.activePanel === 'records' && state.recordType === 'home_tools' && state.rec.homeDraft) {
    return JSON.stringify(state.rec.homeDraft) !== JSON.stringify(state.rec.items[0]?.data);
  }
  return false;
}

export function markSaved(root) {
  if (!isDesktopPanel || !root) return;
  root.querySelectorAll('[data-panel-edited]').forEach(el => delete el.dataset.panelEdited);
}

export function protectDraft(state) {
  if (!pendingDraft(state)) return true;
  if (!confirm('表单还有未保存的内容。放弃这些修改并离开吗？')) return false;
  markSaved(document);
  return true;
}

export function startDesktopPanel(state, showTarget, flush) {
  if (!host) {
    document.getElementById('app').textContent = '请从 AlexNote 主窗口打开此功能。';
    return;
  }
  document.addEventListener('input', ({target: field}) => {
    if (field.readOnly || field.type === 'file' || field.type === 'search') return;
    if (field.matches('[data-reply-input],[data-site-field],[data-merge-body],[data-space-name],[data-prop]') ||
        (field.form?.dataset.form && field.form.dataset.form !== 'export-run')) {
      field.dataset.panelEdited = 'true';
    }
  }, true);

  host.addEventListener('message', async ({data}) => {
    if (!data || typeof data !== 'object') return;
    if (data.command === 'theme') {
      setPanelTheme(data.dark);
      return;
    }
    if (data.command === 'leave') {
      let ok = false;
      try {
        // Inputs using the HTML change event commit on blur, including when
        // the toolbar's back button is clicked while the input is focused.
        document.activeElement?.blur();
        while (pending.size) await Promise.all([...pending]);
        await flush();
        ok = locked || protectDraft(state);
      } catch (error) {
        console.error('工具保存未完成', error);
      } finally {
        host.postMessage({type:'leave',request:data.request,ok});
      }
      return;
    }
    if (target || !data.panel) return;
    target = data;
    if (typeof data.dark === 'boolean') setPanelTheme(data.dark);
    try {
      const onReady = () => sendToDesktop('shown', {panel:data.panel,recordType:data.recordType || ''});
      await showTarget(data, onReady);
    } catch (error) {
      sendToDesktop('error', {message:error.message || String(error)});
    }
  });
  host.postMessage('ready');
}
