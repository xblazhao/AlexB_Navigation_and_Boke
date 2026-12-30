import { createRouter, createWebHistory } from 'vue-router';
import { loadPage } from '../api/pages.js';

/** 公开列表原地翻页，跨布局和原生表单提交保留浏览器的导航语义。 */
export function createBlogRouter(view, model, history = createWebHistory()) {
    const current = view(model.view);
    // 错误响应沿用原来的请求地址，优先呈现后端返回的错误页。
    const page = name => model.view === 'html-error' ? current : view(name);
    const router = createRouter({
        history,
        routes: [
            { name: 'home', path: '/', component: page('blog-home') },
            { name: 'search', path: '/search/', component: page('blog-list') },
            { name: 'articles', path: '/articles/', component: page('blog-list') },
            { name: 'notes', path: '/notes/', component: page('blog-list') },
            { name: 'knowledge', path: '/knowledge/', component: page('blog-knowledge') },
            { name: 'post', path: '/post/:slug/', component: current },
            { name: 'account', path: '/account/:path(.*)*', component: current },
            { name: 'admin', path: '/admin/:path(.*)*', component: current },
            { name: 'catalog', path: '/:path(.*)*', component: current }
        ]
    });
    let pending;
    router.beforeResolve(async (to, from) => {
        if (!from.matched.length || to.path !== from.path || !['blog-list', 'blog-knowledge'].includes(model.view)) return;
        if (to.fullPath.split('#')[0] === from.fullPath.split('#')[0]) return;
        pending?.abort();
        const controller = new AbortController();
        pending = controller;
        try {
            const next = await loadPage(to.fullPath, controller.signal);
            if (controller.signal.aborted) return false;
            if (next.view !== model.view || next.request.user.pk !== model.request.user.pk) {
                location.assign(to.fullPath);
                return false;
            }
            Object.assign(model, next);
            document.title = next.metadata.title;
            window.scrollTo(0, 0);
        } catch (error) {
            if (!controller.signal.aborted) location.assign(to.fullPath);
            return false;
        }
    });
    return router;
}

/** 只接管当前列表的 GET 条件和分页，保留在新窗口打开链接的行为。 */
export function bindListNavigation(router, model) {
    if (!['blog-list', 'blog-knowledge'].includes(model.view)) return;
    document.addEventListener('submit', event => {
        const form = event.target;
        if (!form.matches('.site-search, .reference-search') || event.defaultPrevented) return;
        event.preventDefault();
        router.push(location.pathname + '?' + new URLSearchParams(new FormData(form)));
    });
    document.addEventListener('click', event => {
        const link = event.target.closest('.pagination a, .search-topics a, .search-empty a, .reference .entry-link');
        if (!link || event.defaultPrevented || event.button || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey || link.target || link.origin !== location.origin ||
            link.pathname !== location.pathname) return;
        event.preventDefault();
        router.push(link.pathname + link.search);
    });
}
