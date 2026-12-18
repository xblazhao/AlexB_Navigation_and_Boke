/** 管理列表窄屏筛选条与分组折叠。只监听筛选区，避免账号菜单改变分组状态。 */
export function bindListFilters() {
  const filters = document.querySelector<HTMLDetailsElement>('#changelist-filter');
  if (!filters) return;
  const narrow = matchMedia('(max-width: 1020px)');
  const arrange = () => { filters.open = !narrow.matches; };
  arrange();
  narrow.addEventListener('change', arrange);
  for (const group of filters.querySelectorAll<HTMLDetailsElement>('[data-filter-title]')) {
    const key = 'alexb.filters.' + group.dataset.filterTitle;
    try { group.open = sessionStorage.getItem(key) !== 'closed'; } catch {}
    group.addEventListener('toggle', () => {
      try { sessionStorage.setItem(key, group.open ? 'open' : 'closed'); } catch {}
    });
  }
}
