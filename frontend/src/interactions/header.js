/** 公共和后台导航共用键盘焦点、折叠菜单和点击外部关闭行为。
 * 与 blog-base.vue、admin-header.vue 中的菜单标记配套。调整触发器时要核对打开后焦点和关闭后返回位置。
 */
export function bindHeader() {
    const menus = Array.from(document.querySelectorAll('details[data-menu]'));
    const closeMenus = (except) => {
        for (const dropdown of menus)
            if (dropdown !== except)
                dropdown.open = false;
    };
    for (const dropdown of menus) {
        dropdown.addEventListener('toggle', () => { if (dropdown.open)
            closeMenus(dropdown); });
        dropdown.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !dropdown.open)
                return;
            dropdown.open = false;
            dropdown.querySelector('summary')?.focus();
            event.preventDefault();
        });
    }
    if (menus.length) {
        const dismiss = (event) => {
            for (const dropdown of menus) {
                if (event.target instanceof Node && !dropdown.contains(event.target))
                    dropdown.open = false;
            }
        };
        document.addEventListener('click', dismiss);
        // focusin 会冒泡到文档，因此用户用 Tab 键把焦点移出菜单时，即便没有鼠标点击也能收起菜单。
        document.addEventListener('focusin', dismiss);
    }
    const navigation = document.querySelector('#navigation');
    const menu = document.querySelector('.menu-toggle');
    if (navigation && menu) {
        const mobile = matchMedia('(max-width: 1020px)');
        const isOpen = () => navigation.classList.contains('open');
        // 在退场开始时移除链接的键盘焦点，桌面宽度则始终可以访问导航。
        const show = (open) => {
            // 第二个参数明确指定是否保留 open 类，和不带参数的反转操作不同。连续要求关闭两次也不会意外重新展开。
            navigation.classList.toggle('open', open);
            navigation.inert = mobile.matches && !open;
            menu.setAttribute('aria-expanded', String(open));
            menu.setAttribute('aria-label', open ? '关闭导航' : '打开导航');
        };
        const close = (restoreFocus = false) => {
            if (mobile.matches && (restoreFocus || navigation.contains(document.activeElement))) {
                menu.focus({ preventScroll: true });
            }
            show(false);
        };
        show(false);
        menu.addEventListener('click', () => {
            if (isOpen()) {
                close(true);
                return;
            }
            if (!mobile.matches)
                return;
            closeMenus();
            show(true);
            const links = [...navigation.querySelectorAll('a[href]')].filter(link => link.getClientRects().length);
            (links.find(link => link.getAttribute('aria-current') === 'page') || links[0])?.focus({ preventScroll: true });
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && isOpen()) {
                event.preventDefault();
                close(true);
            }
        });
        document.addEventListener('click', event => {
            if (event.target instanceof Node && isOpen() && !navigation.contains(event.target) && !menu.contains(event.target))
                close();
        });
        document.addEventListener('focusin', event => {
            if (isOpen() && event.target instanceof Node && !navigation.contains(event.target) && !menu.contains(event.target))
                show(false);
        });
        mobile.addEventListener('change', () => close());
        window.addEventListener('pageshow', event => { if (event.persisted)
            close(); });
    }
}
