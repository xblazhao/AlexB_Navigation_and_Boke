/** 按平台请求热榜，分别处理筛选、重试和缓存提示。 */
import { persist, stored } from './progress';
const marks = {
    weibo: '微', baidu: '百', zhihu: '知', bilibili: 'B', douyin: '抖', toutiao: '头', thepaper: '澎',
    douban: '豆', hupu: '虎', ithome: 'IT', csdn: 'C', juejin: '掘', ifanr: '范', smzdm: '值', huxiu: '嗅', zol: '中'
};
const preferenceKey = 'alexb.moyu.pins.v1';
const titles = {
    weibo: '微博热搜', baidu: '百度热搜', zhihu: '知乎热榜', bilibili: 'B站热搜', douyin: '抖音热榜',
    douban: '豆瓣热话', hupu: '虎扑步行街', ithome: 'IT之家日榜', zol: '中关村在线', csdn: 'CSDN 热榜', juejin: '掘金热榜'
};
const interval = 5 * 60 * 1000;
const initialRows = 10;
/** 服务器和浏览器先渲染相同的空榜，挂载后才读取本机置顶列表和发起请求。 */
export function moyu(Vue, model) {
    const { ref, computed, onMounted, onUnmounted } = Vue;
    const boards = ref(model.platforms.map(platform => ({
        ...platform, items: [], updatedAt: 0, retryAt: 0, stale: false, error: false, loading: true
    })));
    const categories = ['全部', ...new Set(boards.value.map(p => p.category))];
    const category = ref('全部');
    const keywords = ref('');
    const pinned = ref([]);
    const expanded = ref([]);
    const now = ref(0);
    const hint = ref('');
    const busy = computed(() => boards.value.some(b => b.loading));
    // 展示顺序从原始榜单和个人选择算出。改排序时看这个计算属性，排查榜单内容则看 fetchBoard 的返回值。
    const visibleBoards = computed(() => {
        const needle = keywords.value.trim().toLocaleLowerCase();
        return boards.value.filter(b => category.value === '全部' || b.category === category.value)
            .map(b => {
            const title = titles[b.id] || b.name;
            const platformMatch = title.toLowerCase().includes(needle) || b.name.toLowerCase().includes(needle);
            const matched = platformMatch
                ? b.items : b.items.filter(item => item.title.toLocaleLowerCase().includes(needle));
            const showAll = expanded.value.includes(b.id) || !!needle;
            return { ...b, title, platformMatch, topics: showAll ? matched : matched.slice(0, initialRows), showAll,
                canExpand: !needle && matched.length > initialRows, isPinned: pinned.value.includes(b.id) };
        })
            // 命中平台名称时保留加载与重试入口，避免上游暂时不可用时误报没有匹配项。
            .filter(b => b.platformMatch || b.topics.length)
            .sort((a, b) => Number(b.isPinned) - Number(a.isPinned));
    });
    function updatedLabel(value) {
        if (!value)
            return '尚未获取';
        const minutes = Math.max(0, Math.floor((now.value - value) / 60000));
        if (minutes < 1)
            return '刚刚更新';
        if (minutes < 60)
            return minutes + ' 分钟前';
        return Math.floor(minutes / 60) + ' 小时前';
    }
    function heatLabel(text) {
        if (!/^\d+$/.test(text) || Number(text) < 10000)
            return text;
        const count = Number(text);
        const unit = count >= 1e8 ? 1e8 : 1e4;
        return Number((count / unit).toFixed(1)) + (unit === 1e8 ? ' 亿' : ' 万');
    }
    function toggle(list, id) {
        const index = list.indexOf(id);
        if (index < 0)
            list.push(id);
        else
            list.splice(index, 1);
    }
    function pinBoard(id) {
        toggle(pinned.value, id);
        hint.value = persist(preferenceKey, pinned.value) ? '' : '当前浏览器无法记住置顶设置。';
    }
    async function fetchBoard(board) {
        board.loading = true;
        try {
            // await 只暂停当前异步函数；等待某一个榜单时，浏览器仍可以响应其他按钮的点击。
            const response = await fetch('/moyu/boards/' + encodeURIComponent(board.id) + '/', {
                cache: 'no-store', signal: AbortSignal.timeout(18000)
            });
            if (!response.ok) {
                const seconds = Number(response.headers.get('Retry-After'));
                if (seconds > 0)
                    board.retryAt = Date.now() + seconds * 1000;
                throw Error();
            }
            const data = await response.json();
            if (!Array.isArray(data.items) || !data.items.length)
                throw Error();
            board.items = data.items.map((item, index) => ({ ...item, rank: index + 1 }));
            board.updatedAt = Number(data.updatedAt);
            board.retryAt = 0;
            board.stale = !!data.stale;
            board.error = false;
            now.value = Date.now();
        }
        catch {
            // 刷新失败保留已读到的内容，并用缓存标记区别于新数据。
            if (Date.now() - board.updatedAt > 86400000)
                board.items = [];
            board.stale = board.items.length > 0;
            board.error = true;
            now.value = Date.now();
        }
        finally {
            board.loading = false;
        }
    }
    let timer;
    let lastAttempt = 0;
    async function refreshBoards(manual = false) {
        lastAttempt = Date.now();
        hint.value = '';
        const queue = [...boards.value].sort((a, b) => Number(pinned.value.includes(b.id)) - Number(pinned.value.includes(a.id)));
        for (const board of queue)
            board.loading = true;
        // 每批并行请求五个平台，先更新已置顶的榜单。
        // 这里的 worker 是普通异步函数，不是独立线程。多次调用它可以让几项网络请求同时等待响应。
        async function worker() {
            while (queue.length) {
                const item = queue.shift();
                if (item)
                    await fetchBoard(item);
            }
        }
        await Promise.all(Array.from({ length: 5 }, () => worker()));
        if (manual) {
            const count = boards.value.filter(b => !b.error && !b.stale).length;
            hint.value = '已获取 ' + count + ' 个平台的榜单' + (count < boards.value.length ? '，部分来源延迟或暂不可用。' : '。');
        }
    }
    function tick() {
        now.value = Date.now();
        if (!document.hidden && !busy.value && now.value - lastAttempt >= interval)
            void refreshBoards();
    }
    onMounted(() => {
        const keys = stored(preferenceKey, []);
        if (Array.isArray(keys))
            pinned.value = keys.filter(id => boards.value.some(p => p.id === id));
        void refreshBoards();
        timer = window.setInterval(tick, 5000);
        document.addEventListener('visibilitychange', tick);
    });
    onUnmounted(() => {
        clearInterval(timer);
        document.removeEventListener('visibilitychange', tick);
    });
    return { marks, category, categories, keywords, busy, hint, visibleBoards, updatedLabel, heatLabel, pinBoard, refreshBoards,
        retryDelay: (time) => Math.max(0, Math.ceil((time - now.value) / 1000)),
        retryBoard: (id) => {
            const board = boards.value.find(b => b.id === id);
            if (board && !board.loading)
                void fetchBoard(board);
        },
        expandBoard: (id) => toggle(expanded.value, id) };
}
