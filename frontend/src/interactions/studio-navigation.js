/** 按服务器授权的菜单组织侧栏和移动抽屉。 */
const groups = [
    { title: '', icons: { '/admin/': 'PanelsTopLeft' } },
    { title: '内容管理', icons: {
            '/admin/blog/post/': 'NotebookPen',
            '/admin/blog/comment/': 'MessagesSquare',
            '/admin/blog/librarybook/': 'LibraryBig',
            '/admin/blog/category/': 'ListTree',
            '/admin/blog/tag/': 'Tags',
            '/admin/blog/page/': 'FileText'
        } },
    { title: '站点管理', icons: {
            '/admin/blog/project/': 'FolderOpen',
            '/admin/blog/drivefile/': 'Cloud',
            '/admin/blog/notebook-sync/': 'RefreshCw',
            '/admin/blog/link/': 'Link',
            '/admin/blog/site/': 'Settings2',
            '/admin/operations/presentation/': 'Megaphone'
        } },
    { title: '账号与运维', icons: {
            '/admin/auth/': 'ContactRound',
            '/admin/auth/user/': 'UsersRound',
            '/admin/auth/group/': 'ShieldCheck',
            '/admin/operations/audit/': 'ScrollText',
            '/admin/operations/backup/': 'DatabaseBackup'
        } }
];
/** 多个路径同时匹配时标记最具体的一项。新增模型在配置图标前也可访问。 */
export function studioNavigation(model) {
    const links = (model.studio_links || []);
    const active = links.filter(([, , current]) => current).sort((a, b) => b[1].length - a[1].length)[0];
    const remaining = new Map(links.map(([label, href]) => [href, { label, href, current: active?.[1] === href }]));
    const sections = groups.map(({ title, icons }) => ({
        title,
        items: Object.entries(icons).flatMap(([href, icon]) => {
            const link = remaining.get(href);
            remaining.delete(href);
            return link ? [{ ...link, icon }] : [];
        })
    }));
    if (remaining.size) {
        sections.push({ title: '其他', items: [...remaining.values()].map(link => ({ ...link, icon: 'LayoutGrid' })) });
    }
    return sections.filter(section => section.items.length);
}
/** 桌面记住本标签的侧栏宽度偏好。窄屏使用模态抽屉，关闭时归还键盘焦点。 */
export function bindStudioSidebar() {
    const sidebar = document.querySelector('#studio-sidebar');
    const toggle = document.querySelector('.sidebar-toggle');
    if (!sidebar || !toggle)
        return;
    const root = document.documentElement;
    const narrow = matchMedia('(max-width: 1020px)');
    const background = document.querySelectorAll('.studio-topbar, #content-start, .skip-to-content-link');
    const nav = sidebar.querySelector('#navigation');
    const current = nav.querySelector('[aria-current="page"]');
    const close = sidebar.querySelector('.sidebar-close');
    // 同一份菜单在宽屏是可折叠侧栏，窄屏是盖在正文上的抽屉。两种模式需要切换的根元素样式类不同。
    const update = (open) => {
        const modal = narrow.matches && open;
        root.classList.toggle('studio-drawer-open', modal);
        if (!narrow.matches)
            root.classList.toggle('studio-collapsed', !open);
        toggle.setAttribute('aria-expanded', String(open));
        toggle.title = open ? '收起侧栏' : '展开侧栏';
        toggle.setAttribute('aria-label', toggle.title);
        if (modal) {
            sidebar.setAttribute('role', 'dialog');
            sidebar.setAttribute('aria-modal', 'true');
        }
        else {
            sidebar.removeAttribute('role');
            sidebar.removeAttribute('aria-modal');
        }
        sidebar.inert = !open;
        background.forEach(element => { element.inert = modal; });
        if (open && current) {
            // 仅调整菜单内部的可视范围，避免页面跳到顶部。
            const link = current.getBoundingClientRect();
            const frame = nav.getBoundingClientRect();
            if (link.bottom > frame.bottom || link.top < frame.top) {
                nav.scrollTop += link.top - frame.top - frame.height / 2;
            }
        }
        if (modal)
            (current || close).focus({ preventScroll: true });
    };
    const dismiss = () => {
        update(false);
        toggle.focus({ preventScroll: true });
    };
    const reset = () => {
        const wasOpen = root.classList.contains('studio-drawer-open');
        const focusedInside = sidebar.contains(document.activeElement);
        const expanded = !narrow.matches && !root.classList.contains('studio-collapsed');
        update(expanded);
        if (wasOpen || (!expanded && focusedInside))
            toggle.focus({ preventScroll: true });
    };
    toggle.addEventListener('click', () => {
        const open = toggle.getAttribute('aria-expanded') !== 'true';
        update(open);
        if (!narrow.matches) {
            try {
                sessionStorage.setItem('alexb.studio.collapsed', String(!open));
            }
            catch { }
        }
    });
    close.addEventListener('click', dismiss);
    document.querySelector('.studio-scrim')?.addEventListener('click', dismiss);
    // 键盘在抽屉里移动到边界时，把焦点送到另一端，避免 Tab 跳到被遮罩挡住的正文控件。
    sidebar.addEventListener('keydown', event => {
        if (!narrow.matches)
            return;
        if (event.key === 'Escape') {
            event.preventDefault();
            dismiss();
        }
        if (event.key === 'Tab') {
            const entries = sidebar.querySelectorAll('a[href], button');
            const first = entries[0], last = entries[entries.length - 1];
            if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            }
        }
    });
    narrow.addEventListener('change', reset);
    window.addEventListener('pageshow', event => { if (event.persisted)
        reset(); });
    reset();
}
