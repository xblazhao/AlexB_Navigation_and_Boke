/** 管理正文偏好和知识图谱的交互状态。 */
import { stored, persist } from './progress';
/** 字号、行距和栏宽按本机保存，预览和正文使用相同阅读排版。 */
export function readingMode(Vue) {
    const initial = { font: 18, line: 1.96, width: 660, background: '默认' };
    const style = Vue.ref({ ...initial });
    const readerOpen = Vue.ref(false);
    const colors = { '默认': '', '纸张': '#f8f1de', '护眼': '#e4f0e5', '夜读': '#15232b' };
    function apply() {
        const page = document.querySelector('.reading-grid');
        if (!page)
            return;
        const prefs = style.value;
        // setProperty 写入 CSS 自定义属性，样式表再用 var() 取值。字号要带 px，行高是相对字号的倍数。
        page.style.setProperty('--read-font', Math.min(30, Math.max(14, Number(prefs.font))) + 'px');
        page.style.setProperty('--read-line', String(Math.min(2.6, Math.max(1.4, Number(prefs.line)))));
        page.style.setProperty('--read-width', Math.min(1100, Math.max(480, Number(prefs.width))) + 'px');
        page.style.setProperty('--read-bg', colors[prefs.background] || 'transparent');
        page.style.setProperty('--read-color', prefs.background === '夜读' ? '#e3eef1' : colors[prefs.background] ? '#172b33' : 'var(--ink)');
        page.querySelector('.reading-body')?.toggleAttribute('data-paper', !!colors[prefs.background]);
    }
    Vue.onMounted(() => {
        style.value = stored('alexb.reader', initial);
        apply();
        Vue.watch(style, () => { persist('alexb.reader', style.value); apply(); }, { deep: true });
    });
    return { readerOpen, readingStyle: style, resetReader: () => { style.value = { ...initial }; } };
}
// 图谱与正文排版是两个独立功能。只有 blog-map 页面才会通过 vue-model.js 拿到这里返回的图谱数据。
export function graph(Vue, model) {
    const nodes = model.nodes;
    const edges = model.edges;
    const requested = Number(model.request.GET.id);
    const term = Vue.ref('');
    const center = Vue.ref(nodes.find(x => x.id === requested) || nodes.find(x => edges[x.id]?.length) || nodes[0]);
    const matches = Vue.computed(() => nodes.filter(x => x.title.toLowerCase().includes(term.value.trim().toLowerCase())));
    const adjacent = Vue.computed(() => {
        const point = center.value;
        if (!point)
            return [];
        return nodes.filter(x => x.id !== point.id).map(x => {
            const out = edges[point.id]?.includes(x.id);
            const incoming = edges[x.id]?.includes(point.id);
            const relation = out && incoming ? '互相引用' : out ? '引用文章' : incoming ? '引用本文' : x.category && x.category === point.category ? '同分类' : '';
            return { ...x, relation };
        }).filter(x => x.relation).sort((a, b) => Number(a.relation === '同分类') - Number(b.relation === '同分类'));
    });
    const spokes = Vue.computed(() => adjacent.value.slice(0, 8).map((x, i, rows) => {
        const angle = i * 2 * Math.PI / rows.length - Math.PI / 2;
        return { ...x, x: 400 + 280 * Math.cos(angle), y: 240 + 182 * Math.sin(angle) };
    }));
    return { term, center, matches, adjacent, spokes };
}
