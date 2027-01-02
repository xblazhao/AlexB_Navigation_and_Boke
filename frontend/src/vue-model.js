/** 注册 Vue 页面与共享组件，向各个视图提供请求数据和显示工具。 */
import { moyu } from './moyu';
import { kanju } from './kanju';
import { portal } from './portal';
import { navigationIcon } from './icons';
import { adminTools } from './interactions/home-tools-admin';
import { readingMode, graph } from './reading';
import { driveShare } from './interactions/drive-share';
import { siteSettings } from './interactions/site-settings';
import { studioNavigation } from './interactions/studio-navigation';
import { studioList } from './interactions/studio-list';
import { bookUpload } from './interactions/book-upload';
import { libraryShelf } from './reader/shelf';
import { notebookSync, notebookSyncAdmin } from './interactions/notebook-sync';
import { createBlogRouter } from './router/index.js';

// Vite 在构建时编译本地组件，接口数据只能选择这里登记的文件。
// Vite 在构建时收集这两个目录的组件。Java 返回 blog-list 时，下方的 view 会按同名文件查找页面。
const components = import.meta.glob(['./views/*.vue', './components/*.vue'], { eager: true, import: 'default' });

/** 为每次页面访问建立独立的组件状态和路由。 */
export function createBlogApp(Vue, model, history) {
    // 保持已有书签、后台表单和历史文章链接的路由格式。
    const routes = {
        'home': '/', 'archive': '/archive/', 'categories': '/categories/', 'tags': '/tags/',
        'category': '/categories/{0}/', 'tag': '/tags/{0}/', 'feed': '/feed.xml',
        'library': '/library/',
        'notes': '/notes/', 'projects': '/projects/', 'reading_list': '/reading-list/',
        'links': '/links/', 'search': '/search/', 'month': '/archive/{0}/{1}/',
        'admin:index': '/admin/', 'admin:logout': '/admin/logout/', 'admin:password_change': '/admin/password_change/',
        'admin:editor_import': '/admin/editor/import/', 'admin:library_upload': '/admin/library/upload/',
        'admin:blog_post_add': '/admin/blog/post/add/', 'admin:blog_post_change': '/admin/blog/post/{0}/change/',
        'admin:blog_post_changelist': '/admin/blog/post/', 'admin:blog_comment_change': '/admin/blog/comment/{0}/change/',
        'admin:blog_comment_changelist': '/admin/blog/comment/', 'admin:blog_post_versions': '/admin/blog/post/{0}/versions/',
        'admin:blog_post_version_diff': '/admin/blog/post/{0}/versions/{1}/'
    };
    // 固定站点时区，使不同设备显示相同日期。
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: model.zone || 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    // 两端共用显示规则，模板只关心呈现。
    const helpers = {
        str: (value) => value == null ? '' : String(value),
        truncate: (value, length) => {
            // 按 Unicode 码点裁切，避免拆开表情等代理对。
            const chars = Array.from(value || '');
            return chars.length <= length ? chars.join('') : chars.slice(0, length - 1).join('') + '…';
        },
        truth: (value) => Array.isArray(value) ? value.length > 0 : Boolean(value),
        // 例如 url('tag', 'Vue 3') 会把第一个实参填到 {0}，空格编码后得到 /tags/Vue%203/。
        url: (name, ...args) => (routes[name] || '').replace(/\{(\d+)\}/g, (_, index) => encodeURIComponent(args[Number(index)] ?? '')),
        date(value, format) {
            if (!value)
                return '';
            if (format === 'Y 年 n 月' && typeof value === 'object')
                return value.year + ' 年 ' + value.month + ' 月';
            const text = String(value).replace(' ', 'T') + (String(value).length === 10 ? 'T00:00:00' : '');
            const date = new Date(text.endsWith('Z') || /[+-]\d\d:\d\d$/.test(text) ? text : text + 'Z');
            if (!Number.isFinite(date.getTime()))
                return '';
            const p = Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]));
            const local = p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second;
            const offset = Math.round((Date.parse(local + 'Z') - date.getTime()) / 60000);
            const timezone = (offset < 0 ? '-' : '+') + String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0') + ':' + String(Math.abs(offset) % 60).padStart(2, '0');
            // 日期格式键沿用历史模板，保证列表与文章时间的原有展示。
            const options = {
                'c': local + timezone, 'Y.m.d': p.year + '.' + p.month + '.' + p.day,
                'm/d': p.month + '/' + p.day, 'm.d': p.month + '.' + p.day, 'Y.m.d H:i': p.year + '.' + p.month + '.' + p.day + ' ' + p.hour + ':' + p.minute,
                'Y-m-d H:i:s': local.replace('T', ' '), 'Y-m-d H:i': local.replace('T', ' ').slice(0, 16),
                'm-d H:i': local.slice(5, 16).replace('T', ' ')
            };
            return options[format] || local;
        }
    };
    // 页面数据只在导航时由 Java 重算，避免 Vue 深度代理大篇幅文章与目录。
    // Object.assign 先放默认值，再用本次页面数据覆盖同名字段。markRaw 让这份快照不被 Vue 转成响应式代理。
    const state = Vue.markRaw(Object.assign({
        public_notice: '', exports: [], feed_query: '', operations: null, reply_disabled_reason: '', list_return: '',
        title: '', description: '', previous: null, next: null, post: null, preview: false,
        intro: '', query: '', book: null,
        show_search: false, about: false, error: '', upload_form: null, comparison: null,
        has_permission: false, moderation: null, post_counts: null, app_list: [], popular: [],
        analytics_state: '', crumb_model: '', crumb_item: '', crumb_url: '', messages: [], parent_title: '', display_title: true
    }, model));
    // 卡片和摘要组件通过 props 接收循环中的当前项，其余字段沿用本页数据。
    const view = (name, props = []) => ({
        ...(components['./views/' + name + '.vue'] || components['./components/' + name + '.vue']),
        props,
        setup: (parameters) => {
            // 模板中的 title、page 等来自页面数据，str、url 等来自 helpers。查找一个名字时可从这两处入手。
            const data = { ...state, ...helpers };
            // 将交互状态限制在对应页面，共享外壳只注册本次请求需要的交互。
            if (name === 'blog-home')
                Object.assign(data, portal(Vue, model));
            if (name === 'admin-header')
                data.sections = studioNavigation(model);
            if (name === 'admin-list')
                Object.assign(data, studioList(Vue, model));
            if (name === 'admin-home_tools')
                Object.assign(data, adminTools(Vue, model));
            if (name === 'notebook-sync-button')
                Object.assign(data, notebookSync(Vue, model));
            if (name === 'admin-notebook_sync')
                Object.assign(data, notebookSyncAdmin(Vue, model));
            if (name === 'admin-form' && model.form_id === 'site_form')
                Object.assign(data, siteSettings(Vue, model));
            if (name === 'admin-form' && model.form_id === 'librarybook_form')
                Object.assign(data, bookUpload(Vue, model));
            if (name === 'blog-post')
                Object.assign(data, readingMode(Vue));
            if (name === 'blog-library' || name === 'blog-reading_list')
                Object.assign(data, libraryShelf(Vue, model));
            if (name === 'blog-moyu')
                Object.assign(data, moyu(Vue, model));
            if (name === 'blog-kanju')
                Object.assign(data, kanju(Vue, model));
            if (name === 'blog-map')
                Object.assign(data, graph(Vue, model));
            if (name === 'blog-base') {
                data.showTools = () => window.dispatchEvent(new Event('portal-tools'));
                data.showAccount = () => window.dispatchEvent(new Event('portal-account'));
                const sections = { article: '/articles/', note: '/notes/', library: '/library/' };
                data.postSection = sections[model.post?.kind || ''] || null;
            }
            // 把父组件传来的值按名字交给模板。若与页面字段重名，循环中当前这一项的值优先。
            for (const key of props)
                data[key] = parameters[key];
            return data;
        }
    });
    // shell 决定共用的导航和页面框架，view 决定中间显示哪个页面。例如文章列表用 blog-base 包住 blog-list。
    const app = Vue.createApp(view(model.shell));
    const router = createBlogRouter(view, state, history);
    app.use(router);
    app.component('nav-icon', navigationIcon(Vue));
    app.component('site-wordmark', view('site-wordmark', ['studio']));
    app.component('notebook-sync-button', view('notebook-sync-button', ['postId', 'compact']));
    if (model.view === 'blog-ebook')
        app.component('ebook-reader', Vue.defineAsyncComponent(() => import('./reader/EbookReader.vue')));
    if (model.shell === 'admin-shell')
        app.component('studio-header', view('admin-header'));
    if (model.view === 'blog-list') {
        // blog-list 的循环每次取出一篇文章，通过 :post 传给 blog-entry。这里的参数名必须和模板一致。
        app.component('blog-entry', view('blog-entry', ['post']));
        app.component('search-result', view('blog-search_result', ['result']));
        app.component('search-fragments', view('blog-search_fragments', ['parts']));
    }
    if (model.view === 'admin-list' || model.view === 'admin-form')
        app.component('drive-share', driveShare(Vue));
    return {app, router};
}
