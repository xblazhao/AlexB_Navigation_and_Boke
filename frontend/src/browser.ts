/** 浏览器入口。读取服务端传入的数据，接管已生成的 HTML，并恢复原生模板。 */
import {createBlogApp, type PageModel} from './vue-model';
import {bindHeader} from './interactions/header';
import {bindListFilters} from './interactions/list-filters';
import {prepareProgress} from './progress';
import type * as VueRuntime from 'vue';

/** 浏览器使用站点内置的 Vue 完整运行版来编译 Java 提供的模板。 */
declare const Vue: typeof VueRuntime;

/** 读取 Java 写入的 JSON 数据岛，模型和模板与服务端水合一致。 */
function readIsland<T>(selector: string): T {
  return JSON.parse(document.querySelector(selector)?.textContent || '{}') as T;
}

/** 挂载 Vue 首屏，并恢复原生模板供阅读和编辑器的交互脚本使用。 */
(() => {
  const templates = readIsland<Record<string, string>>('#view-templates');
  const model = readIsland<PageModel>('#view-data');
  // 成功跳转后再清理本机工作副本，校验失败或其他标签页继续编辑时保留原记录。
  if (model.saved_draft_key) {
    try {
      const submitted = JSON.parse(sessionStorage.getItem('alexb.submitted-draft') || 'null');
      const key = 'baiyu-draft:' + model.saved_draft_key;
      if (submitted?.key === key && localStorage.getItem(key) === submitted.value) localStorage.removeItem(key);
      sessionStorage.removeItem('alexb.submitted-draft');
    } catch { /* 禁用存储时不阻断浏览器水合。 */ }
  }
  const native = readIsland<Record<string, string>>('#native-templates');

  const root = document.querySelector('#vue-root');
  if (!root) return;
  prepareProgress(model);
  createBlogApp(Vue, model, templates, root.hasChildNodes()).mount(root);
  bindHeader();
  if (model.view === 'admin-list') bindListFilters();
  // Vue 模板编译后再还原 HTML template，以维持浏览器原生的惰性模板行为。
  for (const marker of document.querySelectorAll<HTMLElement>('[data-native]')) {
    const holder = document.createElement('template');
    holder.innerHTML = native[marker.dataset.native ?? ''] || '';
    if (marker.dataset.native === 'editor') {
      const editor = holder.content.querySelector('template');
      if (!editor) continue;
      editor.dataset.draftKey = model.draft_key ?? '';
      if (!model.can_upload_image) {
        editor.content.querySelector('[data-editor-upload]')?.remove();
        editor.content.querySelector('input[type=file]')?.remove();
      }
    }
    marker.replaceWith(holder.content);
  }
})();
