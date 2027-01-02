/** 按视图复用现有层叠顺序，浅色、深色和后台专用样式互不覆盖。 */
export function styles(model) {
    const {view, authoring, show_search: search} = model;
    if (model.shell === 'admin-shell') {
        const files = ['blog/palette', 'blog/studio'];
        if (view === 'admin-form') files.unshift('admin/css/widgets');
        if (view === 'admin-list') files.push('blog/studio-list');
        if (authoring || ['admin-version_diff','admin-shared_preview'].includes(view)) files.push('blog/editorial');
        if (authoring) files.push('blog/authoring');
        if (view === 'admin-home_tools') files.push('blog/portal-admin');
        files.push('blog/notebook-sync');
        return files;
    }
    // 样式名不含扩展名。例如 blog/site 最终会变成 /static/blog/site.css，对应 frontend/public 下的文件。
    const files = ['blog/palette','blog/site','blog/hero-background','blog/motion'];
    if (model.has_permission) files.push('blog/notebook-sync');
    if (['blog-home','blog-post','blog-map'].includes(view)) files.push('blog/portal');
    if (view === 'blog-library' || view === 'blog-ebook') files.push('blog/library');
    if (view === 'blog-reading_list') files.push('blog/reading-list');
    if (view === 'blog-list' && search) files.push('blog/search');
    // 这些主题规则排在基础样式之后。选择器优先级相同时，后加载的声明可以盖过前面的同名属性。
    files.push('blog/yunqi');
    if (view.startsWith('blog-account-')) files.push('blog/account-center');
    const custom = {'blog-moyu':'moyu','blog-kanju':'kanju','blog-home':'yunqi-home','blog-post':'yunqi-reader'};
    if (custom[view]) files.push('blog/' + custom[view]);
    return files;
}

/** 标签属性、标题和数据脚本分别按其输出上下文转义。 */
function escapeText(value) {
    return String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;')
        .replaceAll('>','&gt;').replaceAll('"','&quot;');
}

function json(value) {
    // 页面数据会嵌入 script 标签。把小于号写成 JSON 转义，避免正文里的结束标签提前截断整段数据。
    return JSON.stringify(value).replaceAll('<','\\u003c');
}

/** 保留分享爬虫所需的头部信息，页面组件由浏览器挂载。 */
export function pageHead(model) {
    const meta = model.metadata;
    const head = ['<title>' + escapeText(meta.title) + '</title>'];
    const admin = model.shell === 'admin-shell';
    if (admin) {
        head.push('<meta name="robots" content="NONE,NOARCHIVE">');
    } else {
        head.push('<meta name="color-scheme" content="light dark">',
            '<meta name="description" content="' + escapeText(meta.description) + '">',
            '<link rel="alternate" href="/feed.xml" type="application/rss+xml" title="' + escapeText(model.site.name) + '">',
            '<script src="/static/blog/hero-background.js"></script>');
        head.push(model.noindex ? '<meta name="robots" content="noindex,nofollow">' :
            '<link rel="canonical" href="' + escapeText(meta.url) + '">');
        if (!model.preview) {
            head.push('<link rel="manifest" href="/static/blog/pwa/app.webmanifest">',
                '<meta name="theme-color" content="#274b45">',
                '<meta name="twitter:card" content="summary_large_image">');
            for (const key of ['type','title','description','url','image']) {
                head.push('<meta property="og:' + key + '" content="' +
                    escapeText(key === 'title' ? meta.socialTitle : meta[key]) + '">');
            }
        }
        if (model.article_schema) head.push('<script type="application/ld+json">' + json(model.article_schema) + '</script>');
    }
    for (const name of styles(model)) head.push('<link rel="stylesheet" href="/static/' + name + '.css">');
    return head.join('\n');
}

/** 原生表单校验失败时携带同一次 POST 返回的模型，保留错误和用户输入。 */
export function documentFor(index, model) {
    const classes = (model.body_class || '') + (model.popup ? ' popup' : '');
    // 用函数返回替换内容，避免把文章中的美元符号组合当成 replace 的特殊占位符。
    return index.replace('<body>', () => '<body class="' + escapeText(classes) + '">')
        .replace('<!--page-head-->', () => pageHead(model))
        .replace('<!--page-model-->', () => '<script id="view-data" type="application/json">' + json(model) + '</script>');
}
