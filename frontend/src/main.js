/** 从当前地址恢复页面模型，挂载 Vue 和依赖真实 DOM 的交互。 */
import { createBlogApp } from './vue-model';
import { bindHeader } from './interactions/header';
import { bindStudioSidebar } from './interactions/studio-navigation';
import { bindListFilters } from './interactions/list-filters';
import { prepareProgress } from './progress';
import * as Vue from 'vue';
import native from './native.json';
import {bindListNavigation} from './router/index.js';
import {loadPage} from './api/pages.js';
import {loadScripts} from './assets.js';
import {styles} from '../server/document.js';

/** 直接从静态入口加载时，经同源 API 请求当前路径。 */
async function start() {
    // 从前端网关打开时，页面通常已带数据。看不到额外的 API 请求时，可在浏览器的元素面板搜索 view-data。
    const payload = document.getElementById('view-data');
    const model = payload ? JSON.parse(payload.textContent) : await loadPage(location.pathname + location.search);
    // 直接打开静态入口时没有网关生成的页面头，需在浏览器补上标题、正文样式类和本页 CSS。
    if (!payload) {
        document.title = model.metadata.title;
        document.body.className = (model.body_class || '') + (model.popup ? ' popup' : '');
        for (const name of styles(model)) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = '/static/' + name + '.css';
            document.head.append(link);
        }
    }
    // 成功跳转后再清理本机工作副本，校验失败或其他标签页继续编辑时保留原记录。
    if (model.saved_draft_key) {
        try {
            const submitted = JSON.parse(sessionStorage.getItem('alexb.submitted-draft') || 'null');
            const key = 'baiyu-draft:' + model.saved_draft_key;
            if (submitted?.key === key && localStorage.getItem(key) === submitted.value)
                localStorage.removeItem(key);
            sessionStorage.removeItem('alexb.submitted-draft');
        }
        catch { /* 禁用存储时不阻断页面挂载。 */ }
    }
    const root = document.querySelector('#vue-root');
    if (!root)
        return;
    // 先按当前登录身份合并阅读记录，再创建组件，避免首屏先出现其他身份的收藏或进度。
    prepareProgress(model);
    const {app, router} = createBlogApp(Vue, model);
    // 路由要先根据当前网址选好组件。等它就绪再挂载，首次渲染时外壳里的 router-view 才有对应页面。
    await router.isReady();
    // 这一步才把 Vue 页面放进 #vue-root。需要查找页面按钮、绑定事件的旧脚本应排在挂载之后。
    app.mount(root);
    document.dispatchEvent(new Event('blog-mounted'));
    // 动态 import 只在进入看剧页时加载视频模块，访问普通文章不必下载播放器代码。
    if (model.view === 'blog-kanju') await import('./watch-player.js');
    bindListNavigation(router, model);
    bindHeader();
    if (model.shell === 'admin-shell')
        bindStudioSidebar();
    if (model.view === 'admin-list')
        bindListFilters();
    // Vue 模板编译后再还原 HTML template，以维持浏览器原生的惰性模板行为。
    for (const marker of document.querySelectorAll('[data-native]')) {
        const holder = document.createElement('template');
        holder.innerHTML = native[marker.dataset.native ?? ''] || '';
        if (marker.dataset.native === 'editor') {
            const editor = holder.content.querySelector('template');
            if (!editor)
                continue;
            editor.dataset.draftKey = model.draft_key ?? '';
        }
        marker.replaceWith(holder.content);
    }
    loadScripts(model);
    // 浏览器在异步挂载之前可能已尝试定位文内锚点。
    if (location.hash) {
        try {
            document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
        } catch {
            // 外部提供的非标准锚点保留浏览器默认行为。
        }
    }
}

start().catch(error => {
    console.error(error);
    document.getElementById('vue-root').textContent = '页面暂时无法加载，请刷新重试。';
});
