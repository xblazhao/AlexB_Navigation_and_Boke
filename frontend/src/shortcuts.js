/** 合并公共导航和账号偏好，处理版本冲突及历史备份。 */
import { accountRequest, AccountError } from './account';
import { blankLink, download, move } from './home-model';
import { stored, persist } from './progress';
/** 空站首次提供可用入口，设置公共导航后自动改用站长配置。 */
const defaults = [
    ['百度', 'https://www.baidu.com/', 'PawPrint'], ['B站', 'https://www.bilibili.com/', 'TvMinimalPlay'],
    ['知乎', 'https://www.zhihu.com/', 'MessagesSquare'], ['淘宝', 'https://www.taobao.com/', 'ShoppingBag'],
    ['京东', 'https://www.jd.com/', 'ShoppingCart'], ['微博', 'https://weibo.com/', 'Radio'],
    ['网易云', 'https://music.163.com/', 'Headphones']
].map(([label, url, glyph]) => ({ ...blankLink(), label, url, glyph }));
/** 从用户手工输入或书签恢复完整 URL，拒绝可执行协议。 */
function address(value) {
    try {
        const url = new URL(value);
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 2048)
            return url.href;
    }
    catch { }
    return '';
}
const empty = () => ({ extra: [], hidden: [], order: [] });
/** 旧配置中的网址可能省略末尾斜线。统一地址写法后按原顺序去重。 */
function cleanPreferences(raw) {
    const extra = new Map();
    if (Array.isArray(raw.extra))
        for (const item of raw.extra) {
            if (!item || typeof item.label !== 'string' || !item.label.trim())
                continue;
            const url = address(item.url);
            if (url)
                extra.set(url, { ...blankLink(), url, label: item.label.trim().slice(0, 40),
                    group: String(item.group || '常用').trim().slice(0, 24) || '常用' });
        }
    const unique = (list) => [...new Set((Array.isArray(list) ? list : []).map(address).filter(Boolean))];
    return { extra: [...extra.values()], hidden: unique(raw.hidden), order: unique(raw.order) };
}
/** 本地导航与后台配置合并，同一地址优先采用最新个人条目。 */
export function shortcuts(Vue, model, key) {
    const { ref, computed, onMounted, onUnmounted } = Vue;
    const account = model.navigationAccount;
    const links = model.system_links.map(row => ({ ...row, url: address(row.url) })).filter(row => row.url);
    const base = links.length ? links : (model.links_configured ? [] : defaults);
    const prefs = ref(cleanPreferences(account?.preferences ?? empty()));
    const revision = ref(account?.revision ?? '0');
    const syncing = ref(false);
    const syncError = ref('');
    const conflict = ref(false);
    const hasGuestLinks = ref(false);
    let fetching = false;
    const group = ref('');
    const editing = ref(blankLink());
    const previous = ref('');
    const feedback = ref('');
    const recent = ref([]);
    const dragged = ref('');
    const status = ref({});
    const failed = ref({});
    const allLinks = computed(() => {
        const merged = new Map();
        const hidden = new Set(prefs.value.hidden);
        for (const row of [...base, ...prefs.value.extra]) {
            if (hidden.has(row.url))
                continue;
            const original = merged.get(row.url);
            // 只修改名称或分组时，继续使用同一站点的状态地址和内置图标。
            merged.set(row.url, original ? { ...original, label: row.label, group: row.group } : row);
        }
        const rank = new Map(prefs.value.order.map((url, i) => [url, i]));
        const sorted = [...merged.values()].sort((a, b) => (rank.get(a.url) ?? Infinity) - (rank.get(b.url) ?? Infinity));
        const grouped = new Map();
        for (const item of sorted) {
            if (!grouped.has(item.group))
                grouped.set(item.group, []);
            grouped.get(item.group).push(item);
        }
        return [...grouped.values()].flat();
    });
    const groups = computed(() => [...new Set(allLinks.value.map(item => item.group))]);
    const filtered = computed(() => allLinks.value.filter(item => item.group === (group.value || groups.value[0])));
    const recentLinks = computed(() => recent.value.map(url => allLinks.value.find(row => row.url === url)).filter(Boolean));
    function visit(link) {
        recent.value = [link.url, ...recent.value.filter(item => item !== link.url)].slice(0, 8);
        persist(key + 'recent', recent.value);
    }
    /** 从原站加载 favicon，失败时显示名称首字。 */
    function favicon(row) {
        try {
            return new URL('/favicon.ico', row.url).href;
        }
        catch {
            return '';
        }
    }
    /** 仅查询站长明确配置的业务状态接口，不携带访问者身份。跨域不可读时不误报离线。 */
    async function refreshHealth() {
        for (const link of links.filter(row => row.health)) {
            status.value[link.url] = '查询中';
            try {
                const res = await fetch(link.health, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.timeout(5000) });
                const data = await res.json().catch(() => ({}));
                status.value[link.url] = res.ok && !['DOWN', 'OFFLINE', 'OUT_OF_SERVICE'].includes(String(data?.status).toUpperCase()) ? '在线' : '异常';
            }
            catch {
                status.value[link.url] = '无法确认';
            }
        }
    }
    /** 导入和备份还原均只接受纯文本字段，忽略来自文件的状态地址。 */
    function normalize(row) {
        const url = address(row.url);
        if (!url || typeof row.label !== 'string' || !row.label.trim())
            throw Error('请填写名称和完整的 HTTP 或 HTTPS 地址。');
        return { ...blankLink(), url, label: row.label.trim().slice(0, 40), group: String(row.group || '常用').trim().slice(0, 24) || '常用' };
    }
    function edit(link) {
        const selected = link || { ...blankLink(), group: group.value || groups.value[0] || '常用' };
        editing.value = { ...selected };
        previous.value = selected.url;
        feedback.value = '';
    }
    /** 个性化只保存三项差异，公共链接和服务状态仍由站长管理。 */
    function copyPrefs(source) {
        return { extra: [...source.extra], hidden: [...source.hidden], order: [...source.order] };
    }
    function applyPrefs(next) {
        prefs.value = cleanPreferences(next);
        if (!groups.value.includes(group.value))
            group.value = '';
    }
    /** 写入成功后更新可见列表。网络中断、账号变更和并发修改都不会误报保存成功。 */
    async function commit(next, message = '') {
        if (syncing.value || conflict.value)
            return false;
        syncError.value = '';
        feedback.value = '';
        if (next.extra.length > 500) {
            syncError.value = '个人书签最多 500 个。';
            return false;
        }
        if (account) {
            syncing.value = true;
            try {
                const payload = { ...next, extra: next.extra.map(({ url, label, group }) => ({ url, label, group })) };
                const result = await accountRequest(model, 'navigation', new URLSearchParams({
                    owner: account.owner, revision: revision.value, preferences: JSON.stringify(payload)
                }));
                revision.value = result.revision;
                persist(key + 'updated', revision.value);
            }
            catch (error) {
                syncError.value = error instanceof AccountError ? error.message : '网络异常，未确认保存结果。请刷新后重试。';
                conflict.value = error instanceof AccountError && [401, 403, 409].includes(error.status);
                return false;
            }
            finally {
                syncing.value = false;
            }
        }
        else if (!persist(key + 'links', next)) {
            syncError.value = '浏览器存储不足，未能保存导航。';
            return false;
        }
        applyPrefs(next);
        feedback.value = message || (account ? '已同步到账号。' : '已保存到此浏览器。');
        return true;
    }
    /** 只在窗口重新可见时拉取快照。编辑过程中收到新版本，保留输入并提示用户选择。 */
    async function loadNavigation(force = false) {
        if (!account || syncing.value || fetching || document.hidden)
            return;
        fetching = true;
        const requested = revision.value;
        try {
            const result = await accountRequest(model, 'navigation');
            if (syncing.value || revision.value !== requested)
                return;
            if (result.owner !== account.owner) {
                location.reload();
                return;
            }
            if (result.revision === requested && !force)
                return;
            if (!force && (previous.value || editing.value.label || editing.value.url)) {
                conflict.value = true;
                syncError.value = '其他设备已更新导航，请先加载最新版本。';
                return;
            }
            const drafting = !!(previous.value || editing.value.label || editing.value.url);
            applyPrefs(result.preferences ?? empty());
            revision.value = result.revision;
            if (!drafting)
                edit();
            else if (!allLinks.value.some(row => row.url === previous.value))
                previous.value = '';
            syncError.value = '';
            conflict.value = false;
            if (force)
                feedback.value = drafting ? '已保留输入，请核对最新列表后重新保存。' : '已加载最新导航。';
        }
        catch (error) {
            if (error instanceof AccountError && error.status === 401) {
                location.reload();
            }
            else if (force)
                syncError.value = '暂时无法获取导航，请稍后重试。';
        }
        finally {
            fetching = false;
        }
    }
    function removeFrom(data, url) {
        data.extra = data.extra.filter(x => x.url !== url);
        data.order = data.order.filter(item => item !== url);
        if (base.some(x => x.url === url) && !data.hidden.includes(url))
            data.hidden.push(url);
    }
    async function hide(link) {
        if (!confirm('确定从常用网站移除「' + link.label + '」？'))
            return;
        const next = copyPrefs(prefs.value);
        removeFrom(next, link.url);
        if (await commit(next) && previous.value === link.url)
            edit();
    }
    async function saveLink() {
        try {
            const row = normalize(editing.value);
            const before = previous.value;
            const existing = allLinks.value.find(x => x.url === row.url);
            if (existing && existing.url !== before)
                throw Error('这个网址已在导航中，可直接编辑。');
            const next = copyPrefs(prefs.value);
            const order = allLinks.value.map(x => x.url);
            if (before && before !== row.url)
                removeFrom(next, before);
            next.hidden = next.hidden.filter(url => url !== row.url);
            next.extra = next.extra.filter(x => x.url !== row.url);
            next.extra.push(row);
            // 新增项放在当前分组首位，避免第八个站点添加成功却看不到。
            const oldIndex = order.indexOf(before);
            if (oldIndex !== -1 && allLinks.value[oldIndex].group === row.group)
                order[oldIndex] = row.url;
            else {
                if (oldIndex !== -1)
                    order.splice(oldIndex, 1);
                const first = allLinks.value.filter(x => x.url !== before).findIndex(x => x.group === row.group);
                order.splice(first < 0 ? order.length : first, 0, row.url);
            }
            next.order = order;
            if (await commit(next)) {
                group.value = row.group;
                const result = feedback.value;
                edit();
                feedback.value = result;
            }
        }
        catch (error) {
            feedback.value = error instanceof Error ? error.message : '请检查站点信息。';
        }
    }
    /** 鼠标拖放和窄屏上移下移共用完整顺序。 */
    async function reorder(from, to) {
        dragged.value = '';
        if (!to || !from || from === to)
            return;
        const order = allLinks.value.map(item => item.url);
        if (!order.includes(from) || !order.includes(to))
            return;
        if (allLinks.value[order.indexOf(from)].group !== allLinks.value[order.indexOf(to)].group) {
            feedback.value = '跨分组移动请编辑站点的分组。';
            return;
        }
        move(order, order.indexOf(from), order.indexOf(to));
        await commit({ ...prefs.value, order });
    }
    async function resetLinks() {
        if (!confirm(account ? '恢复默认导航？此账号在所有设备上添加的个人网站都会被移除。' : '恢复默认导航并移除本机添加的书签？'))
            return;
        if (await commit(empty())) {
            group.value = '';
            edit();
        }
    }
    /** 访客导航只在用户主动选择时导入，避免共用电脑将他人的网址自动上传。 */
    async function importGuestLinks() {
        if (!account || !confirm('将此浏览器的访客导航用作账号导航？这会替换该账号现有的导航。'))
            return;
        const local = cleanPreferences(stored('alexb.portal.guest.links', empty()));
        if (await commit(copyPrefs(local))) {
            group.value = '';
            edit();
        }
    }
    /** 浏览器书签导出使用 Netscape 格式，保留文件夹。 */
    function bookmarks() {
        const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
        const lines = ['<!DOCTYPE NETSCAPE-Bookmark-file-1>', '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', '<TITLE>AlexB导航</TITLE>', '<H1>书签</H1>', '<DL><p>'];
        for (const title of groups.value) {
            lines.push('<DT><H3>' + escape(title) + '</H3>', '<DL><p>');
            for (const row of allLinks.value.filter(x => x.group === title))
                lines.push('<DT><A HREF="' + escape(row.url) + '">' + escape(row.label) + '</A>');
            lines.push('</DL><p>');
        }
        download('AlexB-bookmarks.html', lines.join('\n') + '\n</DL><p>', 'text/html;charset=UTF-8');
    }
    /** 在惰性模板内读取 Chrome/Edge 书签，不执行文档内脚本。 */
    async function importBookmarks(event) {
        const input = event.target;
        const file = input.files?.[0];
        if (!file)
            return;
        try {
            if (file.size > 10 * 1024 * 1024)
                throw Error('请选择小于 10 MB 的书签文件。');
            const doc = document.createElement('template');
            doc.innerHTML = await file.text();
            const hidden = new Set(prefs.value.hidden);
            const existing = new Set([...base, ...prefs.value.extra].map(item => item.url));
            for (const url of hidden)
                existing.add(url);
            const restoreHidden = new Set();
            const rows = [];
            const targets = doc.content.querySelectorAll('a[href]');
            for (const a of targets) {
                const url = address(a.getAttribute('href') || '');
                if (!url)
                    continue;
                if (hidden.has(url)) {
                    restoreHidden.add(url);
                    continue;
                }
                if (existing.has(url) || prefs.value.extra.length + rows.length >= 500)
                    continue;
                const folder = a.closest('dl')?.previousElementSibling;
                rows.push(normalize({ ...blankLink(), url, label: a.textContent?.trim() || new URL(url).host,
                    group: folder?.tagName === 'H3' ? folder.textContent || '导入' : '导入' }));
                existing.add(url);
            }
            const next = copyPrefs(prefs.value);
            next.extra.push(...rows);
            next.hidden = next.hidden.filter(url => !restoreHidden.has(url));
            if ((rows.length || restoreHidden.size) && !await commit(next))
                return;
            if (rows.length)
                group.value = rows[0].group;
            const imported = rows.length + restoreHidden.size;
            feedback.value = '已导入或恢复 ' + imported + ' 个，跳过 ' + (targets.length - imported) + ' 个重复、无效或超出限额的书签。';
        }
        catch (e) {
            feedback.value = String(e);
        }
        finally {
            input.value = '';
        }
    }
    /** 创建可携带的导航、主题、背景与布局快照，不导出便签或阅读历史。 */
    const settings = ['baiyu-theme', 'alexb.nightStart', 'alexb.nightEnd', 'alexb-home-scene', key + 'layout', key + 'rotation', key + 'engine', 'alexb.reader', key + 'lunar'];
    function exportPrefs() {
        // 保持旧版 settings 的字段顺序和长度，旧文件没有单独的时钟偏好。
        download('AlexB-navigation.json', JSON.stringify({ version: 1, links: allLinks.value, clock: stored(key + 'clock', stored(key + 'lunar', false)),
            settings: settings.map(k => localStorage.getItem(k)) }, null, 2));
    }
    async function restorePrefs(event) {
        const input = event.target;
        const file = input.files?.[0];
        if (!file)
            return;
        try {
            const data = JSON.parse(await file.text());
            if (data.version !== 1 || !Array.isArray(data.links) || data.links.length > 530 || !Array.isArray(data.settings) ||
                data.settings.length !== settings.length || data.settings.some((v) => v !== null && (typeof v !== 'string' || v.length > 4096)))
                throw Error();
            const rows = cleanPreferences({ extra: data.links.map(normalize), hidden: [], order: [] }).extra;
            const order = rows.map(item => item.url);
            const extra = rows.filter(row => !base.some(item => item.url === row.url && item.label === row.label && item.group === row.group));
            if (data.settings[4] && !['A', 'B', 'C'].includes(data.settings[4]))
                throw Error();
            if (data.settings[5] && !['manual', 'visit', 'daily'].includes(data.settings[5]))
                throw Error();
            if (data.settings[7] && !JSON.parse(data.settings[7])?.font)
                throw Error();
            if (data.clock !== undefined && typeof data.clock !== 'boolean')
                throw Error();
            if (!confirm(account ? '将覆盖该账号的导航和本机外观设置，继续吗？' : '将覆盖本机导航与外观设置，继续吗？'))
                return;
            if (!await commit({ extra, order, hidden: base.filter(item => !order.includes(item.url)).map(item => item.url) }))
                return;
            settings.forEach((k, i) => data.settings[i] === null ? localStorage.removeItem(k) : localStorage.setItem(k, data.settings[i]));
            if (data.clock === undefined)
                localStorage.removeItem(key + 'clock');
            else
                persist(key + 'clock', data.clock);
            location.reload();
        }
        catch {
            feedback.value = '配置文件无效或浏览器存储不足。';
        }
        finally {
            input.value = '';
        }
    }
    const refresh = () => void loadNavigation();
    /** 其他标签页切换身份时重新获取首页，访客编辑与账号更新分别处理。 */
    function updateFromStorage(event) {
        if (event.key === 'alexb.account.changed')
            location.reload();
        if (event.key === 'alexb.portal.guest.links') {
            const next = cleanPreferences(stored(event.key, empty()));
            if (!account)
                applyPrefs(next);
            hasGuestLinks.value = !!(next.extra.length || next.hidden.length || next.order.length);
        }
        if (account && event.key === key + 'updated')
            refresh();
    }
    function resumePage(e) {
        if (e.persisted)
            location.reload();
    }
    onMounted(() => {
        // 首次升级继续显示旧版工作人员在本机保存过的条目，用户编辑后再上传。
        if (!account || account.revision === '0')
            applyPrefs(stored(key + 'links', empty()));
        if (account) {
            const guest = cleanPreferences(stored('alexb.portal.guest.links', empty()));
            hasGuestLinks.value = !!(guest.hidden.length || guest.extra.length || guest.order.length);
            window.addEventListener('focus', refresh);
            document.addEventListener('visibilitychange', refresh);
        }
        window.addEventListener('pageshow', resumePage);
        window.addEventListener('storage', updateFromStorage);
        recent.value = stored(key + 'recent', []);
        void refreshHealth();
    });
    onUnmounted(() => {
        window.removeEventListener('focus', refresh);
        document.removeEventListener('visibilitychange', refresh);
        window.removeEventListener('pageshow', resumePage);
        window.removeEventListener('storage', updateFromStorage);
    });
    return { allLinks, groups, group, filtered, recentLinks, dragged, status, failed, editing, previous, feedback,
        visit, favicon, refreshHealth, reorder, edit, hide, saveLink, bookmarks, importBookmarks, exportPrefs, restorePrefs,
        resetLinks, hasGuestLinks, importGuestLinks, syncing, syncError, conflict, loadNavigation,
        reloadPage: () => location.reload() };
}
