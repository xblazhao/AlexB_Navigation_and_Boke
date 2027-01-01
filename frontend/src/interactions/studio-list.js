/** 所有管理列表共用选择逻辑。单行按钮有独立表单，勾选范围只用于批量操作。 */
export function studioList(Vue, model) {
    const {ref, shallowRef, computed, watch, onMounted} = Vue;
    const selected = shallowRef(new Set());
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
    watch(availableActions, options => {
        if (!options.some(([key]) => key === action.value)) action.value = '';
    });
    let submitting = false;
    function quickSubmit(event) {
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
            if (state?.url === model.list_return && Date.now() - state.time < 30000)
                requestAnimationFrame(() => window.scrollTo(0, state.y));
        } catch { /* 禁用本地存储时沿用浏览器默认位置。 */ }
    });
    return {selected, across, action, all, togglePage, toggleRow, availableActions, quickSubmit};
}
