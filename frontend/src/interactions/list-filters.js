/** 管理列表窄屏筛选条与分组折叠。只监听筛选区，避免账号菜单改变分组状态。
 * 筛选分组的关联标记来自 admin-list.vue，分页、筛选内容和实际过滤结果由服务端提供。
 */
export function bindListFilters() {
    const filters = document.querySelector('#changelist-filter');
    if (!filters)
        return;
    // 左侧导航展开时优先为表格保留空间，与 studio-list.css 的筛选断点保持一致。
    const narrow = matchMedia('(max-width: 1280px)');
    const arrange = () => { filters.open = !narrow.matches; };
    arrange();
    narrow.addEventListener('change', arrange);
    for (const group of filters.querySelectorAll('[data-filter-title]')) {
        const key = 'alexb.filters.' + group.dataset.filterTitle;
        try {
            group.open = sessionStorage.getItem(key) !== 'closed';
        }
        catch { }
        group.addEventListener('toggle', () => {
            try {
                sessionStorage.setItem(key, group.open ? 'open' : 'closed');
            }
            catch { }
        });
    }
}
