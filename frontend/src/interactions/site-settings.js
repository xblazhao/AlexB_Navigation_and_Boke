/** 管理站点导航、社交链接和简介预览。 */
import { move } from '../home-model';
/** 用同一份初始行生成服务器页面和可编辑的浏览器状态。 */
export function siteSettings(Vue, model) {
    const fields = model.fieldsets?.flatMap(section => section.fields) ?? [];
    const siteLinks = Vue.reactive(Object.fromEntries(fields
        .filter(field => field.type === 'link-rows')
        .map(field => [field.name, (field.links ?? []).map(row => ({
            label: typeof row.label === 'string' ? row.label : '',
            url: typeof row.url === 'string' ? row.url : ''
        }))])));
    const preview = Vue.reactive({ busy: false, html: '', status: '' });
    function addSiteLink(name) {
        if (siteLinks[name].length >= 15)
            return;
        const index = siteLinks[name].push({ label: '', url: '' }) - 1;
        void Vue.nextTick(() => document.getElementById('id_' + name + '_label_' + index)?.focus());
    }
    function removeSiteLink(name, index) {
        siteLinks[name].splice(index, 1);
        const target = Math.min(index, siteLinks[name].length - 1);
        void Vue.nextTick(() => document.getElementById(target < 0
            ? 'id_' + name + '_add'
            : 'id_' + name + '_label_' + target)?.focus());
    }
    // index 是当前行号，direction 决定向前还是向后移动。只调整指定分组的数据，Vue 会根据新顺序重排输入框。
    function moveSiteLink(name, index, direction) {
        move(siteLinks[name], index, index + direction);
        void Vue.nextTick(() => document.getElementById('id_' + name + '_label_' + (index + direction))?.focus());
    }
    // 预览只请求简介的展示效果。要把修改保存成站点资料，还需要提交外层的后台表单。
    async function previewIntroduction() {
        const input = document.getElementById('id_introduction');
        if (!input || preview.busy)
            return;
        preview.busy = true;
        preview.status = '正在生成预览…';
        try {
            const response = await fetch('/admin/blog/site/introduction-preview/', {
                method: 'POST',
                headers: { 'X-CSRFToken': String(model.csrf ?? '') },
                body: new URLSearchParams({ body: input.value })
            });
            const result = await response.json();
            if (!response.ok || typeof result.html !== 'string') {
                throw new Error(result.message ?? '预览不可用，请稍后重试。');
            }
            preview.html = result.html;
            preview.status = preview.html ? '预览已更新。' : '介绍内容为空。';
        }
        catch (error) {
            preview.html = '';
            preview.status = error instanceof Error && !(error instanceof SyntaxError)
                ? error.message : '预览不可用，请稍后重试。';
        }
        finally {
            preview.busy = false;
        }
    }
    return { siteLinks, addSiteLink, removeSiteLink, moveSiteLink, preview, previewIntroduction };
}
