/** 管理看剧周历、片源、历史记录与个人片单。 */
import { persist, stored } from './progress';
const kinds = { series: '电视剧', anime: '动漫', variety: '综艺', movie: '电影', short: '短剧' };
const views = ['发现', '短剧', '历史', '片单'];
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const pageSize = 12;
const maxStored = 100;
/** 旧片单也只允许打开受支持的作品页，链接不从文本拼成 HTML。 */
function validItem(item) {
    if (!item || typeof item.title !== 'string' || typeof item.url !== 'string' || !Object.hasOwn(kinds, item.kind))
        return false;
    try {
        const url = new URL(item.url);
        return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
            ((url.hostname === 'kanju1.com' && /^\/player\/av_[\w-]+$/.test(url.pathname)) ||
                (url.hostname === 'raw.githubusercontent.com' && url.pathname.startsWith('/andreasbotsikas/DemoVideos/')
                    && url.pathname.endsWith('.mp4') && item.playback === item.url));
    }
    catch {
        return false;
    }
}
function readList(key) {
    const items = stored(key, []);
    return Array.isArray(items) ? items.filter(validItem).slice(0, maxStored) : [];
}
async function request(path) {
    const response = await fetch('/kanju/' + path + '/', { signal: AbortSignal.timeout(22500), cache: 'no-store' });
    if (!response.ok)
        throw Error();
    const result = await response.json();
    if (!Array.isArray(result.items) || !result.items.length)
        throw Error();
    return result;
}
function monthDay(date) {
    const [, month, day] = date.split('-');
    return Number(month) + '月' + Number(day) + '日';
}
function timeText(value) {
    return new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function unique(items) {
    // 先按网址去重，多日出现的同一部剧保留最后更新的集数。
    return [...new Map(items.map(item => [item.url, item])).values()];
}
export function kanju(Vue, model) {
    const { computed, ref, watch, onMounted, onUnmounted } = Vue;
    const owner = model.request.user.pk || 'guest';
    const prefix = 'alexb.watch.' + owner + '.';
    const view = ref('发现');
    const query = ref('');
    const filter = ref('');
    const page = ref(1);
    const week = ref([]);
    const today = ref('');
    const dayIndex = ref(0);
    const day = computed(() => week.value[dayIndex.value]);
    const weekRange = computed(() => week.value.length ? monthDay(week.value[0].date) + ' — ' + monthDay(week.value.at(-1).date) : '');
    const calendarLoading = ref(true);
    const shortsLoading = ref(false);
    const calendarError = ref(false);
    const shortsError = ref(false);
    const calendarStale = ref(false);
    const expanded = ref('');
    const more = ref({});
    const fetching = ref({});
    const failed = ref({});
    const shortShows = ref([]);
    const watchlist = ref([]);
    const visits = ref([]);
    const player = ref();
    const videoNode = ref();
    const playing = ref();
    const playerError = ref(false);
    const photos = ref({});
    const notice = ref('');
    // 从搜索框的原始输入派生出搜索条件。computed 会跟踪读取到的响应式值，依赖变化后再计算结果。
    const term = computed(() => query.value.trim());
    const searching = computed(() => !!term.value);
    const activeKey = computed(() => day.value?.date + '/' + expanded.value);
    const activeGroup = computed(() => more.value[activeKey.value] || day.value?.groups.find(g => g.kind === expanded.value));
    /** 热播只选已经更新的作品，按日历给出的热度排序，避免将未来排期当作上线。 */
    const weekShows = computed(() => unique(week.value.flatMap(d => d.groups.flatMap(group => (more.value[d.date + '/' + group.kind] || group).shows.filter(s => s.status !== '预计更新'))))
        .sort((a, b) => b.heat - a.heat));
    const collection = computed(() => {
        if (view.value === '历史')
            return visits.value;
        if (view.value === '片单')
            return watchlist.value;
        if (view.value === '短剧' || calendarError.value)
            return shortShows.value;
        if (searching.value)
            return unique([...weekShows.value, ...shortShows.value]);
        return weekShows.value;
    });
    const filtered = computed(() => {
        const tokens = term.value.toLowerCase().split(/\s+/);
        return collection.value.filter(item => {
            if (filter.value && item.kind !== filter.value)
                return false;
            const text = [item.title, kinds[item.kind], item.year].join(' ').toLocaleLowerCase();
            return tokens.every(token => text.includes(token));
        });
    });
    // 先筛选再截取要展示的条目。要区分“没有匹配的影片”和“有匹配但本次只显示一部分”，可对比 filtered 与 items。
    const limit = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)));
    const items = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize));
    const loading = computed(() => view.value === '发现' ? (calendarLoading.value || (calendarError.value || searching.value) && shortsLoading.value) :
        view.value === '短剧' && shortsLoading.value);
    const sectionTitle = computed(() => {
        if (searching.value)
            return '搜索结果';
        if (view.value === '短剧' || (view.value === '发现' && calendarError.value))
            return 'GitHub 开放短片';
        return { 发现: '大家都在看', 历史: '观看历史', 片单: '我的片单' }[view.value];
    });
    const watchUrls = computed(() => new Set(watchlist.value.map(show => show.url)));
    let messageTimer;
    function notify(text) {
        notice.value = text;
        window.clearTimeout(messageTimer);
        messageTimer = window.setTimeout(() => { notice.value = ''; }, 2600);
    }
    function total(d) {
        return d.groups.reduce((n, group) => n + group.total, 0);
    }
    async function loadWeek() {
        calendarLoading.value = true;
        calendarError.value = false;
        try {
            const data = await request('calendar');
            week.value = data.items;
            today.value = data.today;
            dayIndex.value = Math.max(0, data.items.findIndex(item => item.date === data.today));
            calendarStale.value = data.stale;
            expanded.value = '';
            more.value = {};
        }
        catch {
            calendarError.value = true;
            void loadShorts();
        }
        finally {
            calendarLoading.value = false;
        }
    }
    async function loadShorts() {
        if (shortsLoading.value || shortShows.value.length)
            return;
        shortsLoading.value = true;
        shortsError.value = false;
        try {
            const data = await request('shorts');
            shortShows.value = data.items;
        }
        catch {
            shortsError.value = true;
        }
        finally {
            shortsLoading.value = false;
        }
    }
    function selectDay(index) {
        dayIndex.value = index;
        expanded.value = '';
    }
    async function selectGroup(group) {
        expanded.value = expanded.value === group.kind ? '' : group.kind;
        if (!expanded.value || group.total <= group.shows.length)
            return;
        const key = activeKey.value;
        if (more.value[key] || fetching.value[key] || !day.value)
            return;
        const { weekday, date } = day.value;
        fetching.value[key] = true;
        failed.value[key] = false;
        try {
            const data = await request('calendar/' + weekday + '/' + group.kind);
            const result = data.items.find(row => row.date === date)?.groups.find(g => g.kind === group.kind);
            if (!result?.shows.length)
                throw Error();
            more.value[key] = result;
        }
        catch {
            failed.value[key] = true;
        }
        finally {
            fetching.value[key] = false;
        }
    }
    function selectView(next) {
        view.value = next;
        query.value = '';
        filter.value = '';
        page.value = 1;
        expanded.value = '';
        if (next === '短剧')
            void loadShorts();
    }
    function search() {
        page.value = 1;
        if (view.value === '发现' && searching.value && !shortsError.value)
            void loadShorts();
    }
    function chooseKind(kind) {
        filter.value = kind;
        page.value = 1;
    }
    function openItem(item, event) {
        if (!validItem(item))
            return;
        visits.value = [{ ...item, opened: Date.now() }, ...visits.value.filter(row => row.url !== item.url)].slice(0, maxStored);
        if (!persist(prefix + 'history', visits.value))
            notify('此浏览器暂时无法保存观看记录。');
        // 普通点击且支持站内播放时才阻止链接跳转。按住 Ctrl 等组合键时，仍允许浏览器自己打开链接。
        if (item.playback === item.url && event && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            playerError.value = false;
            playing.value = item;
            if (player.value && !player.value.open)
                player.value.showModal();
        }
    }
    function clearPlayer() {
        playing.value = undefined;
        playerError.value = false;
    }
    // 这里监听的是实际的 video 节点。末尾的 flush: 'post' 表示等 Vue 更新完页面再绑定播放器。
    watch(videoNode, (element, _previous, onCleanup) => {
        const show = playing.value;
        if (!element || !show?.playback)
            return;
        const streamHosts = ['test-streams.mux.dev', 'demo.unified-streaming.com'];
        let manifest = '';
        try {
            const url = new URL(show.manifest || '');
            if (url.protocol === 'https:' && !url.port && !url.username && !url.password
                && streamHosts.includes(url.hostname) && url.pathname.endsWith('.m3u8'))
                manifest = url.href;
        }
        catch { /* 旧片单没有 HLS 地址时直接使用影片链接。 */ }
        if (manifest && window.playWatchStream) {
            // 播放函数返回清理函数，交给 onCleanup。换片或移除节点时，旧视频的监听器和下载任务也会一起释放。
            onCleanup(window.playWatchStream(element, manifest, show.playback, () => { playerError.value = true; }));
        }
        else {
            element.src = show.playback;
            element.onerror = () => { playerError.value = true; };
        }
    }, { flush: 'post' });
    function bookmark(item) {
        const saved = watchUrls.value.has(item.url);
        if (!saved && watchlist.value.length >= maxStored) {
            notify('片单最多可保存 100 部，请先移除部分作品。');
            return;
        }
        watchlist.value = saved ? watchlist.value.filter(row => row.url !== item.url) : [item, ...watchlist.value];
        page.value = Math.min(page.value, limit.value);
        if (persist(prefix + 'list', watchlist.value))
            notify(saved ? '已从片单移除' : '已加入片单');
        else
            notify('浏览器存储不可用，当前修改只保留到页面关闭。');
    }
    function clearHistory() {
        if (!confirm('清空本机的观看记录？片单会保留。'))
            return;
        visits.value = [];
        page.value = 1;
        if (!persist(prefix + 'history', []))
            notify('无法更新浏览器存储。');
    }
    function restore() {
        visits.value = readList(prefix + 'history');
        watchlist.value = readList(prefix + 'list');
        page.value = Math.min(page.value, limit.value);
    }
    function update(event) {
        if (event.key === prefix + 'list' || event.key === prefix + 'history')
            restore();
        if (event.key === 'alexb.account.changed')
            location.reload();
    }
    onMounted(() => {
        restore();
        void loadWeek();
        window.addEventListener('storage', update);
    });
    onUnmounted(() => {
        window.clearTimeout(messageTimer);
        window.removeEventListener('storage', update);
    });
    return { kinds, views, weekdays, view, query, filter, page, week, today, dayIndex, day, weekRange, calendarLoading, calendarError,
        calendarStale, shortsError, expanded, activeKey, activeGroup, fetching, failed, photos, notice, searching,
        filtered, items, limit, loading, sectionTitle, watchUrls, visits, monthDay, timeText, total, loadWeek, loadShorts,
        selectDay, selectGroup, selectView, search, chooseKind, openItem, bookmark, clearHistory, player, videoNode, playing, playerError, clearPlayer };
}
