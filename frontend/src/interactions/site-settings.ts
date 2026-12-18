/** 管理站点链接行与介绍预览，沿用后台表单的保存入口。 */
import type * as Runtime from 'vue';
import type {PageModel} from '../vue-model';
import {move} from '../home-model';

interface LinkRow {
  label: string;
  url: string;
}

interface FieldSection {
  fields: {name: string; type: string; links?: LinkRow[]}[];
}

/** 用同一份初始行生成服务器页面和可编辑的浏览器状态。 */
export function siteSettings(Vue: typeof Runtime, model: PageModel) {
  const fields = (model.fieldsets as FieldSection[] | undefined)?.flatMap(section => section.fields) ?? [];
  const siteLinks = Vue.reactive<Record<string, LinkRow[]>>(Object.fromEntries(fields
    .filter(field => field.type === 'link-rows')
    .map(field => [field.name, (field.links ?? []).map(row => ({
      label: typeof row.label === 'string' ? row.label : '',
      url: typeof row.url === 'string' ? row.url : ''
    }))])));
  const preview = Vue.reactive({busy: false, html: '', status: ''});

  function addSiteLink(name: string) {
    if (siteLinks[name].length >= 15) return;
    const index = siteLinks[name].push({label: '', url: ''}) - 1;
    void Vue.nextTick(() => document.getElementById('id_' + name + '_label_' + index)?.focus());
  }

  function removeSiteLink(name: string, index: number) {
    siteLinks[name].splice(index, 1);
    const target = Math.min(index, siteLinks[name].length - 1);
    void Vue.nextTick(() => document.getElementById(target < 0
      ? 'id_' + name + '_add'
      : 'id_' + name + '_label_' + target)?.focus());
  }

  function moveSiteLink(name: string, index: number, direction: number) {
    move(siteLinks[name], index, index + direction);
    void Vue.nextTick(() => document.getElementById('id_' + name + '_label_' + (index + direction))?.focus());
  }

  async function previewIntroduction() {
    const input = document.getElementById('id_introduction') as HTMLTextAreaElement | null;
    if (!input || preview.busy) return;
    preview.busy = true;
    preview.status = '正在生成预览…';
    try {
      const response = await fetch('/admin/blog/site/introduction-preview/', {
        method: 'POST',
        headers: {'X-CSRFToken': String(model.csrf ?? '')},
        body: new URLSearchParams({body: input.value})
      });
      const result = await response.json() as {html?: string; message?: string};
      if (!response.ok || typeof result.html !== 'string') {
        throw new Error(result.message ?? '预览不可用，请稍后重试。');
      }
      preview.html = result.html;
      preview.status = preview.html ? '预览已更新。' : '介绍内容为空。';
    } catch (error) {
      preview.html = '';
      preview.status = error instanceof Error && !(error instanceof SyntaxError)
        ? error.message : '预览不可用，请稍后重试。';
    } finally {
      preview.busy = false;
    }
  }

  return {siteLinks, addSiteLink, removeSiteLink, moveSiteLink, preview, previewIntroduction};
}
