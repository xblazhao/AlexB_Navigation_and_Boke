/** 账号隔离，访客仍沿用迁移前的浏览器记录。 */
export const readingKey = 'alexb:reading-list:v1';
/** localStorage 不可用时保证首页、访客阅读操作可继续。 */
export function stored(key, fallback) {
    try {
        // localStorage 只存字符串。先用 JSON.parse 还原对象，读不到值或旧数据无法解析时使用调用方提供的默认值。
        return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
    }
    catch {
        return fallback;
    }
}
/** 保存本机配置，调用方可对容量不足给出明确反馈。 */
export function persist(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
    }
    catch {
        return false;
    }
}
/** 合并当前账号的服务器快照和离线变更，访客记录保留在本机的独立分区。 */
export function prepareProgress(model) {
    // 按当前身份清理旧版已停用的进度键，其他账号在各自登录时处理。
    if (model.view === 'blog-home') {
        try {
            const owner = model.navigationAccount?.owner;
            const retired = 'alexb.learning.completed.v1';
            localStorage.removeItem(retired);
            if (owner)
                localStorage.removeItem(retired + ':user:' + owner);
        }
        catch { /* 离线或隐私模式下仍可阅读。 */ }
    }
    if (!Array.isArray(model.reader_state))
        return;
    const account = model.request.user.pk;
    const suffix = ':user:' + account;
    // 网络不通时，当前账号尚未发出的阅读记录放在这个键下。换账号后不能继续使用上一位读者的队列。
    const queueKey = 'alexb.pending' + suffix;
    // 以 row.item 为键建索引，后面可以直接查到某篇文章的某一种记录，无需每次遍历所有文章。
    const cloud = new Map(model.reader_state.map(row => [row.item, row]));
    const pending = () => stored(queueKey, {});
    /** 过期会话保留本地队列，下次打开页面继续同步。 */
    async function send(row) {
        try {
            const res = await fetch('/account/reader-progress/', { method: 'POST', redirect: 'error', keepalive: true,
                headers: { 'X-CSRFToken': String(model.csrf) }, body: new URLSearchParams({
                    item: row.item, changed: String(row.changed), payload: row.payload, owner: String(account)
                }) });
            if (res.status === 204 || res.status === 400) {
                const queue = pending();
                // 同一篇文章可能在请求期间又滚动了一屏。只清理本次请求对应的旧位置，留下较新的位置等待下次发送。
                if (queue[row.item]?.changed === row.changed) {
                    delete queue[row.item];
                    persist(queueKey, queue);
                }
            }
        }
        catch { /* 离线时保留待同步记录。 */ }
    }
    /** 同一毫秒的连续操作仍按点击顺序写入。 */
    function save(item, data) {
        const queue = pending();
        // 同一毫秒也可能连续操作。新记录的 changed 要比上一条大，才能判断哪次操作更新。
        const changed = Math.max(Date.now(), (queue[item]?.changed || cloud.get(item)?.changed || 0) + 1);
        const row = { item, changed, payload: JSON.stringify(data) };
        cloud.set(item, row);
        persist(queueKey, { ...queue, [item]: row });
        void send(row);
    }
    window.alexProgress = { suffix, save };
    const queue = pending();
    for (const [key, row] of Object.entries(queue)) {
        if (!/^(read|star|later):[0-9]{1,19}$/.test(key) || row?.item !== key) {
            delete queue[key];
            continue;
        }
        if ((cloud.get(row.item)?.changed || 0) >= row.changed)
            delete queue[row.item];
        else
            cloud.set(row.item, row);
    }
    persist(queueKey, queue);
    for (const row of Object.values(queue))
        void send(row);
    const records = new Map();
    for (const row of cloud.values()) {
        // 比如 star:42 表示编号 42 的收藏状态。阅读位置、收藏和稍后读分开保存，在这里按文章编号重新合并。
        const [type, id] = row.item.split(':');
        if (!['read', 'star', 'later'].includes(type))
            continue;
        let data;
        try {
            data = JSON.parse(row.payload);
        }
        catch {
            continue;
        }
        if (!data || typeof data.path !== 'string' || !/^\/post\/[^/?#\\]+\/$/.test(data.path))
            continue;
        const record = records.get(id) || { id, path: data.path, title: data.title };
        if (type === 'star')
            Object.assign(record, { savedAt: data.savedAt, group: data.group });
        else if (type === 'later')
            record.laterAt = data.laterAt;
        else
            Object.assign(record, { readAt: data.readAt, position: data.position, path: data.path, title: data.title });
        records.set(id, record);
    }
    const ordered = [...records.values()].sort((a, b) => (b.readAt || 0) - (a.readAt || 0));
    for (const record of ordered.slice(50))
        record.readAt = 0;
    persist(readingKey + suffix, ordered.filter(r => r.savedAt || r.readAt || r.laterAt));
}
