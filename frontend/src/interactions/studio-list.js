/** 所有管理列表共用选择逻辑。单行按钮有独立表单，勾选范围只用于批量操作。 */
export function studioList(Vue, model) {
    const {ref, shallowRef, computed, watch, onMounted} = Vue;
    // selected 存放本页勾选的记录编号。shallowRef 只追踪整体替换，勾选时要生成一个新集合再赋值。
    const selected = shallowRef(new Set());
    // 勾选本页所有行和选中全部筛选结果范围不同。只有显式跨页选择才把 across 设为 true。
    const across = ref(false);
    const action = ref('');
    const all = computed(() => selected.value.size === model.rows.length);
    let last = -1;
    function togglePage(checked) {
        selected.value = new Set(checked ? model.rows.map(row => row.id) : []);
        across.value = false;
        last = -1;
    }
    function toggleRow(event, index) {
        const next = new Set(selected.value);
        // 普通点击只改当前行；按住 Shift 时从上次勾选位置开始，沿表格顺序选中或取消一整段。
        const start = event.shiftKey && last !== -1 ? last : index;
        for (let i = Math.min(index, start); i <= Math.max(index, start); i++) {
            const id = model.rows[i].id;
            if (event.target.checked) next.add(id);
            else next.delete(id);
        }
        selected.value = next;
        across.value = false;
        last = index;
    }
    // 只列出对选中内容有意义的批量动作。跨页时由服务端按实际状态逐项处理。
    const availableActions = computed(() => {
        if (across.value || !selected.value.size) return model.actions;
        const rows = model.rows.filter(row => selected.value.has(row.id));
        return model.actions.filter(([key]) => rows.some(row => {
            if (key === 'delete_selected' || key === 'export_selected') return true;
            if (model.model_key === 'post') {
                const state = row.quick.state?.action;
                if (['publish', 'withdraw', 'recover'].includes(key)) return key === state;
                if (['pin', 'unpin'].includes(key)) return key === row.quick.pinned?.action;
                return state !== 'recover';
            }
            if (key === 'make_public' || key === 'make_private') return key === row.quick.public?.action;
            if (key === 'return_to_queue') return key === row.quick.review_state?.action;
            return true;
        }));
    });
    // 改选记录后，之前选的动作可能已经不适用。例如只剩已发布文章时，应清空“发布所选草稿”。
    watch(availableActions, options => {
        if (!options.some(([key]) => key === action.value)) action.value = '';
    });
    let submitting = false;
    function quickSubmit(event) {
        // 首次点击让浏览器提交独立表单，第二次点击才拦截。真正判断旧状态能否修改的是 StudioLists.quickChange。
        if (submitting) return event.preventDefault();
        submitting = true;
        try {
            sessionStorage.setItem('alexb.quick-return', JSON.stringify({
                url: model.list_return, y: window.scrollY, time: Date.now()
            }));
        } catch { /* 存储不可用时仍正常提交。 */ }
    }
    onMounted(() => {
        window.addEventListener('pageshow', () => { submitting = false; });
        try {
            const key = 'alexb.quick-return';
            const state = JSON.parse(sessionStorage.getItem(key));
            sessionStorage.removeItem(key);
            // 仅在刚才的筛选页面恢复滚动位置。过期记录或另一张列表不能影响本次浏览。
            if (state?.url === model.list_return && Date.now() - state.time < 30000)
                requestAnimationFrame(() => window.scrollTo(0, state.y));
        } catch { /* 禁用本地存储时沿用浏览器默认位置。 */ }
    });
    return {selected, across, action, all, togglePage, toggleRow, availableActions, quickSubmit};
}
