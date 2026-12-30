/** 旧控件依赖全局变量，必须在 Vue 生成表单节点后按依赖顺序加载。 */
export function scripts(model) {
    const {view, preview, authoring} = model;
    if (model.shell !== 'admin-shell') {
        const files = ['blog/site', 'blog/motion'];
        if (!preview) files.push('blog/pwa/reader');
        if (view === 'blog-reading_list' || (view === 'blog-post' && !preview)) files.push('blog/reading-list');
        return files;
    }
    if (view === 'admin-list') return ['blog/admin-i18n','admin/js/actions'];
    if (view !== 'admin-form') return [];
    const files = ['blog/admin-i18n','admin/js/vendor/jquery/jquery.min','admin/js/jquery.init',
        'admin/js/core','admin/js/admin/RelatedObjectLookups'];
    if (authoring) files.push('admin/js/calendar','admin/js/admin/DateTimeShortcuts',
        'admin/js/SelectBox','admin/js/SelectFilter2','blog/editor','blog/editorial');
    return files;
}

/** async=false 让依赖脚本按插入顺序执行并在 load 之前完成。 */
export function loadScripts(model) {
    for (const file of scripts(model)) {
        const element = document.createElement('script');
        element.async = false;
        element.src = '/static/' + file + '.js';
        document.head.append(element);
    }
}
