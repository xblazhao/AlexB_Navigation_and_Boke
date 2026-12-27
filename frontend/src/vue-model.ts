/** 服务端和浏览器共用的组件注册、路径生成、日期格式和页面数据适配。 */
import type * as VueRuntime from 'vue';
import type {NavigationAccount} from './account';
import {moyu} from './moyu';
import {kanju} from './kanju';
import {portal} from './portal';
import {navigationIcon} from './icons';
import {adminTools} from './interactions/home-tools-admin';
import {readingMode,graph} from './reading';
import {driveShare} from './interactions/drive-share';
import {siteSettings} from './interactions/site-settings';
import {studioNavigation} from './interactions/studio-navigation';

/** Java 根据当前请求挑选外壳、页面和站点时区，其余键由各页面控制器提供。 */
export interface PageModel extends Record<string, unknown> {
  /** 共用布局模板的名称。 */
  shell: string;
  /** 只在首页展示个人导航时提供，访客没有账号快照。 */
  navigationAccount?: NavigationAccount | null;
  /** 本次请求的页面模板。 */
  view: string;
  /** 用于在首屏和浏览器显示同一天的站点时区。 */
  zone?: string;
  /** 编辑器在浏览器保存草稿时使用的键。 */
  draft_key?: string;
}

/** 以同一组模板和视图数据组装服务端与浏览器的 Vue 应用。 */
export function createBlogApp(Vue: typeof VueRuntime, model: PageModel, templates: Record<string, string>, serverRendered = false) {
  // 保持已有书签、后台表单和历史文章链接的路由格式。
  const routes: Record<string, string> = {
    'home': '/', 'archive': '/archive/', 'categories': '/categories/', 'tags': '/tags/',
    'category': '/categories/{0}/', 'tag': '/tags/{0}/', 'feed': '/feed.xml',
    'knowledge': '/knowledge/', 'library': '/library/',
    'notes': '/notes/', 'projects': '/projects/', 'reading_list': '/reading-list/',
    'links': '/links/', 'search': '/search/', 'month': '/archive/{0}/{1}/',
    'admin:index': '/admin/', 'admin:logout': '/admin/logout/', 'admin:password_change': '/admin/password_change/',
    'admin:editor_import': '/admin/editor/import/', 'admin:library_upload': '/admin/library/upload/',
    'admin:blog_post_add': '/admin/blog/post/add/', 'admin:blog_post_change': '/admin/blog/post/{0}/change/',
    'admin:blog_post_changelist': '/admin/blog/post/', 'admin:blog_comment_change': '/admin/blog/comment/{0}/change/',
    'admin:blog_comment_changelist': '/admin/blog/comment/', 'admin:blog_post_versions': '/admin/blog/post/{0}/versions/',
    'admin:blog_post_version_diff': '/admin/blog/post/{0}/versions/{1}/'
  };
  // 固定站点时区，避免客户端本地时区导致水合内容变化。
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: model.zone || 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  // 两端共用显示规则，模板只关心呈现。
  const helpers = {
    str: (value: unknown) => value == null ? '' : String(value),
    truncate: (value: string | null, length: number) => {
      // 按 Unicode 码点裁切，避免拆开表情等代理对。
      const chars = Array.from(value || '');
      return chars.length <= length ? chars.join('') : chars.slice(0, length - 1).join('') + '…';
    },
    truth: (value: unknown) => Array.isArray(value) ? value.length > 0 : Boolean(value),
    url: (name: string, ...args: (string | number)[]) => (routes[name] || '').replace(/\{(\d+)\}/g,
      (_, index: string) => encodeURIComponent(args[Number(index)] ?? '')),
    date(value: string | {year: number; month: number} | null, format: string) {
      if (!value) return '';
      if (format === 'Y 年 n 月' && typeof value === 'object') return value.year + ' 年 ' + value.month + ' 月';
      const text = String(value).replace(' ', 'T') + (String(value).length === 10 ? 'T00:00:00' : '');
      const date = new Date(text.endsWith('Z') || /[+-]\d\d:\d\d$/.test(text) ? text : text + 'Z');
      if (!Number.isFinite(date.getTime())) return '';
      const p = Object.fromEntries(formatter.formatToParts(date).map(({type, value}) => [type, value]));
      const local = p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second;
      const offset = Math.round((Date.parse(local + 'Z') - date.getTime()) / 60000);
      const timezone = (offset < 0 ? '-' : '+') + String(Math.floor(Math.abs(offset) / 60)).padStart(2,'0') + ':' + String(Math.abs(offset) % 60).padStart(2,'0');
      // 日期格式键沿用历史模板，保证列表与文章时间的原有展示。
      const options: Record<string, string> = {
        'c': local + timezone, 'Y.m.d': p.year + '.' + p.month + '.' + p.day,
        'm/d': p.month + '/' + p.day, 'm.d': p.month + '.' + p.day, 'Y.m.d H:i': p.year + '.' + p.month + '.' + p.day + ' ' + p.hour + ':' + p.minute,
        'Y-m-d H:i:s': local.replace('T', ' '), 'Y-m-d H:i': local.replace('T', ' ').slice(0, 16),
        'm-d H:i': local.slice(5, 16).replace('T', ' ')
      };
      return options[format] || local;
    }
  };
  // 页面数据只在导航时由 Java 重算，避免 Vue 深度代理大篇幅文章和知识库列表。
  const state = Vue.markRaw(Object.assign({
    title: '', description: '', previous: null, next: null, post: null, preview: false,
    intro: '', query: '', topic: '', book: null, groups: [], has_general: false,
    show_search: false, about: false, error: '', upload_form: null, comparison: null,
    has_permission: false, moderation: null, post_counts: null, app_list: [], popular: [],
    analytics_state: '', crumb_model: '', crumb_item: '', crumb_url: '', messages: [], parent_title: '', display_title: true
  }, model));
  // 卡片和摘要组件通过 props 接收循环中的当前项，其余字段沿用本页数据。
  const view = (name: string, props: string[] = []) => ({
    template: templates[name], props, setup: (parameters: Record<string, unknown>) => {
      const data: Record<string, unknown> = {...state, ...helpers};
      // 将交互状态限制在对应页面，服务端和浏览器使用完全相同的组件树。
      if(name==='blog-home')Object.assign(data,portal(Vue,model));
      if(name==='admin-header') data.sections = studioNavigation(model);
      if(name==='admin-home_tools')Object.assign(data,adminTools(Vue,model));
      if (name === 'admin-form' && model.form_id === 'site_form') Object.assign(data, siteSettings(Vue,model));
      if(name==='blog-post')Object.assign(data,readingMode(Vue));
      if(name==='blog-moyu')Object.assign(data,moyu(Vue,model));
      if(name==='blog-kanju')Object.assign(data,kanju(Vue,model));
      if(name==='blog-map')Object.assign(data,graph(Vue,model));
      if(name==='blog-base') {
        data.showTools=()=>window.dispatchEvent(new Event('portal-tools'));
        data.showAccount=()=>window.dispatchEvent(new Event('portal-account'));
        const sections: Record<string,string>={article:'/articles/',note:'/notes/',reference:'/knowledge/',library:'/library/'};
        data.postSection=sections[(model.post as {kind:string}|null)?.kind||''] || null;
      }
      for (const key of props) data[key] = parameters[key];
      return data;
    }
  });
  // SSR 与浏览器水合使用相同的组件注册，保留首屏 HTML。
  const app = (serverRendered ? Vue.createSSRApp : Vue.createApp)(view(model.shell));
  // SSR 与浏览器使用同一注释规则，避免模板注释占用水合节点。
  app.config.compilerOptions.comments = false;
  app.component('active-page', view(model.view));
  app.component('nav-icon', navigationIcon(Vue));
  app.component('site-wordmark', view('site-wordmark', ['studio']));
  if (model.shell === 'admin-shell') app.component('studio-header', view('admin-header'));
  if (model.view === 'blog-list') {
    app.component('blog-entry', view('blog-entry', ['post']));
    app.component('search-result', view('blog-search_result', ['result']));
    app.component('search-fragments', view('blog-search_fragments', ['parts']));
  }
  if (model.view === 'admin-list' || model.view === 'admin-form') app.component('drive-share', driveShare(Vue));
  return app;
}
