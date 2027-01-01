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
            { name: 'post', path: '/post/:slug/', component: current },
            { name: 'account', path: '/account/:path(.*)*', component: current },
            { name: 'admin', path: '/admin/:path(.*)*', component: current },
            { name: 'catalog', path: '/:path(.*)*', component: current }
        ]
    });
    let pending;
    router.beforeResolve(async (to, from) => {
        if (!from.matched.length || to.path !== from.path || model.view !== 'blog-list') return;
        if (to.fullPath.split('#')[0] === from.fullPath.split('#')[0]) return;
        // 连续换页时，较早的请求可能更晚返回。取消旧请求，并在收到结果后再检查是否已取消。
        pending?.abort();
        const controller = new AbortController();
        pending = controller;
        try {
            const next = await loadPage(to.fullPath, controller.signal);
            if (controller.signal.aborted) return false;
            // 切换了页面类型或登录账号时，重新加载整个页面，让导航、权限和阅读记录使用同一份身份信息。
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
    if (model.view !== 'blog-list') return;
    document.addEventListener('submit', event => {
        const form = event.target;
        if (!form.matches('.site-search') || event.defaultPrevented) return;
        event.preventDefault();
        router.push(location.pathname + '?' + new URLSearchParams(new FormData(form)));
    });
    document.addEventListener('click', event => {
        const link = event.target.closest('.pagination a, .search-topics a, .search-empty a');
        if (!link || event.defaultPrevented || event.button || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey || link.target || link.origin !== location.origin ||
            link.pathname !== location.pathname) return;
        event.preventDefault();
        router.push(link.pathname + link.search);
    });
}
