/** 在样式加载前应用主题，保留读者的原有主题和动效偏好。
 * 在公共页和后台样式之前运行。存储键、根节点属性和调色板选择器应成套调整。
 */
(() => {
    // 色板由文档根节点决定，系统外观与减弱动效单独读取。
    const root = document.documentElement;
    // 在首屏绘制前恢复桌面侧栏，页面跳转时正文宽度保持稳定。
    if (location.pathname.startsWith('/admin/')) {
        try {
            root.classList.toggle('studio-collapsed', sessionStorage.getItem('alexb.studio.collapsed') === 'true');
        }
        catch { }
    }
    const system = matchMedia('(prefers-color-scheme: dark)');
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    const options = ['system', 'light', 'dark', 'timed'];
    let mode = 'system';
    let activeTransition;
    let pendingMode;
    try {
        const saved = localStorage.getItem('baiyu-theme');
        if (saved === 'system' || saved === 'light' || saved === 'dark' || saved === 'timed')
            mode = saved;
    }
    catch { }
    const labels = { system: '跟随系统', light: '浅色', dark: '深色', timed: '定时深色' };
    /** 一并刷新色板、可见按钮符号和读屏提示。 */
    const render = () => {
        const hour = new Date().getHours();
        let from = 19, to = 7;
        try {
            from = Number(localStorage.getItem('alexb.nightStart') ?? 19);
            to = Number(localStorage.getItem('alexb.nightEnd') ?? 7);
        }
        catch { }
        const night = from > to ? hour >= from || hour < to : hour >= from && hour < to;
        const dark = mode === 'timed' ? night : mode === 'system' ? system.matches : mode === 'dark';
        // theme 是实际显示的亮色或暗色，mode 是选择方式。选择跟随系统时，系统配色变化也会改变实际主题。
        root.dataset.theme = dark ? 'dark' : 'light';
        root.dataset.mode = mode;
        try {
            root.dataset.preference = localStorage.getItem('baiyu-theme') || 'default';
        }
        catch {
            root.dataset.preference = 'default';
        }
        const button = document.querySelector('[data-theme-button]');
        if (button) {
            if (!button.querySelector('svg'))
                button.textContent = { system: '◐', light: '☼', dark: '☾', timed: '◷' }[mode];
            button.title = button.classList.contains('theme-tool')
                ? `当前主题：${labels[mode]}。切换到${dark ? '浅色' : '深色'}。`
                : `当前主题：${labels[mode]}。点击切换。`;
            button.setAttribute('aria-label', button.title);
        }
    };
    const apply = (next) => {
        mode = next;
        try {
            localStorage.setItem('baiyu-theme', mode);
        }
        catch { }
        render();
    };
    const cancelTransition = () => {
        const previous = activeTransition;
        activeTransition = undefined;
        pendingMode = undefined;
        root.classList.remove('theme-wipe');
        previous?.skipTransition();
    };
    render();
    // 媒体查询的 change 在系统偏好变化时触发，页面不必刷新就能重新计算主题和动效。
    system.addEventListener('change', render);
    calm.addEventListener('change', () => {
        if (calm.matches && activeTransition) {
            const next = pendingMode;
            cancelTransition();
            if (next)
                apply(next);
        }
    });
    // 按本机时区跨午夜判断夜间模式，每分钟刷新一次。
    setInterval(() => { if (mode === 'timed')
        render(); }, 60_000);
    window.addEventListener('alex-theme', () => {
        cancelTransition();
        try {
            const next = localStorage.getItem('baiyu-theme');
            if (options.includes(next))
                mode = next;
        }
        catch { }
        render();
    });
    const bindTheme = () => {
        render();
        const button = document.querySelector('[data-theme-button]');
        button?.addEventListener('click', () => {
            const dark = pendingMode ? pendingMode === 'dark' : root.dataset.theme === 'dark';
            const next = button.classList.contains('theme-tool')
                ? (dark ? 'light' : 'dark')
                : options[(options.indexOf(pendingMode ?? mode) + 1) % options.length];
            // 连续点击时立即应用最新选择，先前的回调不再写入主题或清理新动效。
            if (activeTransition || calm.matches || !document.startViewTransition) {
                cancelTransition();
                apply(next);
                return;
            }
            root.classList.add('theme-wipe');
            try {
                const transition = document.startViewTransition(() => {
                    if (activeTransition === transition)
                        apply(next);
                });
                activeTransition = transition;
                pendingMode = next;
                // 快速切换或导航时，浏览器可以跳过快照。
                void transition.ready.catch(() => { });
                const finish = () => {
                    if (activeTransition !== transition)
                        return;
                    activeTransition = undefined;
                    pendingMode = undefined;
                    root.classList.remove('theme-wipe');
                };
                void transition.finished.then(finish, () => {
                    if (activeTransition !== transition)
                        return;
                    finish();
                    apply(next);
                });
            }
            catch {
                cancelTransition();
                apply(next);
            }
        });
    };
    // 配色要在首屏绘制前确定，但按钮此时还不存在。等 main.js 发出挂载事件再找按钮，once 表示只处理一次。
    document.addEventListener('blog-mounted', bindTheme, {once: true});
    document.addEventListener('DOMContentLoaded', () => {
        if (!document.getElementById('vue-root')) bindTheme();
    }, {once: true});
})();
