/** 博客端本地笔记本同步按钮与配对管理页的交互状态。仅在浏览器生命周期内访问 window、EventSource 与剪贴板。 */

const ENDPOINTS = {
    status: '/notebook-sync/web/status',
    request: '/notebook-sync/web/request',
    tokens: '/notebook-sync/web/tokens',
    revoke: '/notebook-sync/web/tokens/revoke',
    events: '/notebook-sync/web/events'
};

/** 读取浏览器 Cookie 中的 csrftoken 作为后备值。 */
function cookieValue(name) {
    if (typeof document === 'undefined')
        return '';
    const match = document.cookie.split('; ').find(row => row.startsWith(name + '='));
    return match ? decodeURIComponent(match.slice(name.length + 1)) : '';
}

/** 发送同源 POST JSON 请求并附带 CSRF 令牌。 */
async function postJson(url, body, model) {
    const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'X-CSRFToken': model.csrf || cookieValue('csrftoken')
        },
        body: JSON.stringify(body || {})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok)
        throw new Error(data?.message || ('请求失败（HTTP ' + response.status + '）'));
    return data;
}

/** 拉取同步状态或令牌列表。 */
// 顶栏只关心设备与同步状态，管理页还要列出配对记录。用同一函数的参数控制需要哪种响应。
async function fetchStatus(includeTokens) {
    const response = await fetch(ENDPOINTS.status + (includeTokens ? '' : '?includeTokens=false'), {
        credentials: 'same-origin',
        headers: { 'Accept': 'application/json' }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok)
        throw new Error(data?.message || ('状态读取失败（HTTP ' + response.status + '）'));
    return data;
}

/** 将 ISO 时间格式化为本地可读时间，空值返回占位文案。 */
function formatDateTime(value) {
    if (!value)
        return '暂无';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()))
        return String(value);
    const pad = n => String(n).padStart(2, '0');
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
        + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

/** 组装令牌配对 JSON，兼容后端未返回 pairing 字段时的兜底。 */
function pairingOf(result, fallbackUrl) {
    if (!result)
        return null;
    return result.pairing || {
        serverUrl: fallbackUrl || '',
        token: result.token || '',
        deviceId: result.deviceId || '',
        name: result.name || ''
    };
}

/**
 * 顶部“同步笔记本”按钮的状态与动作。
 * 所有返回值在 view() 的 setup() 中同步合并，Vue 会自动解包返回对象里的 ref。
 */
export function notebookSync(Vue, model, options = {}) {
    const { ref, computed } = Vue;
    const pollMs = Number(options.pollInterval) > 0 ? Number(options.pollInterval) : 4000;
    const nbPanelId = 'nb-sync-panel-' + (Vue.useId ? Vue.useId() : Math.random().toString(36).slice(2, 10));
    const nbRoot = ref(null);
    const nbOpen = ref(false);
    const nbLoaded = ref(false);
    const nbOnlineCount = ref(0);
    const nbDevices = ref([]);
    const nbTokens = ref([]);
    const nbSignal = ref(null);
    const nbServerTime = ref('');
    const nbSseState = ref('idle');
    const nbSyncing = ref(false);
    const nbNotice = ref('');
    const nbNoticeKind = ref('');
    const nbError = ref('');
    const nbTargetDevice = ref('');

    let statusRequest = 0;
    let statusApplied = 0;
    let lastFetchAt = 0;
    let currentRequest = 0;
    let sseRefreshTimer = null;
    let confirmPoll = null;
    let confirmTimer = null;
    let pollTimer = null;
    let source = null;
    let disposed = false;

    const clearConfirmTimers = () => {
        if (confirmPoll) {
            clearInterval(confirmPoll);
            confirmPoll = null;
        }
        if (confirmTimer) {
            clearTimeout(confirmTimer);
            confirmTimer = null;
        }
    };

    const nbPendingCount = computed(() => nbDevices.value.reduce((count, device) =>
        count + (Number(device.pendingCount) || 0), 0));
    const nbConflictCount = computed(() => nbDevices.value.reduce((count, device) =>
        count + (Number(device.conflictCount) || 0), 0));
    const nbLastSyncAt = computed(() => {
        let best = null, bestTime = 0;
        for (const device of nbDevices.value) {
            const time = device.lastSyncAt ? Date.parse(device.lastSyncAt) : NaN;
            if (Number.isFinite(time) && time > bestTime) {
                bestTime = time;
                best = device.lastSyncAt;
            }
        }
        return best;
    });
    const nbLastMessage = computed(() => {
        const rows = [...nbDevices.value].sort((a, b) =>
            (Date.parse(b.lastSeenAt || 0) || 0) - (Date.parse(a.lastSeenAt || 0) || 0));
        return (rows.find(d => d.online && d.message) || rows.find(d => d.message))?.message || '';
    });
    const nbOnlineTitle = computed(() => nbOnlineCount.value > 0
        ? '本地笔记本在线（' + nbOnlineCount.value + ' 台）' : '本地笔记本未连接');
    const nbDotClass = computed(() => {
        if (nbSyncing.value || nbDevices.value.some(d => d.online && d.state === 'syncing'))
            return 'is-syncing';
        if (nbConflictCount.value > 0 || nbDevices.value.some(d => d.online && d.state === 'error'))
            return 'is-conflict';
        if (nbOnlineCount.value > 0)
            return 'is-online';
        return 'is-offline';
    });
    const nbConnectionLabel = computed(() => {
        if (nbSseState.value === 'reconnecting')
            return '网页状态推送重连中，仍会定时刷新';
        if (nbSseState.value === 'live')
            return '网页状态推送已连接';
        if (nbSseState.value === 'unsupported')
            return '定时刷新模式';
        return '正在连接实时推送…';
    });

    // 刷新状态只读取服务器已有的信息。要让设备真正开始同步，入口是下方的 requestSync。
    async function refreshStatus() {
        const current = ++statusRequest;
        try {
            const data = await fetchStatus(options.includeTokens === true);
            if (disposed || current < statusApplied)
                return;
            statusApplied = current;
            lastFetchAt = Date.now();
            nbDevices.value = Array.isArray(data.devices) ? data.devices : [];
            nbOnlineCount.value = Number(data.onlineCount)
                || nbDevices.value.filter(d => d.online).length;
            nbTokens.value = Array.isArray(data.tokens) ? data.tokens : [];
            nbSignal.value = data.signal || null;
            nbServerTime.value = data.serverTime || '';
            nbLoaded.value = true;
            nbError.value = '';
        } catch (error) {
            if (!disposed && current >= statusApplied)
                nbError.value = error?.message || '无法读取笔记本同步状态';
        }
    }

    /** SSE 信号密集到达时合并为 500ms 内的一次状态刷新。 */
    function scheduleRefresh() {
        if (sseRefreshTimer)
            return;
        sseRefreshTimer = setTimeout(() => {
            sseRefreshTimer = null;
            refreshStatus();
        }, 500);
    }

    async function requestSync(postId, targetDeviceId = '') {
        if (nbSyncing.value)
            return;
        clearConfirmTimers();
        nbSyncing.value = true;
        nbTargetDevice.value = targetDeviceId;
        nbNotice.value = '';
        nbNoticeKind.value = '';
        const postKey = String(postId ?? '');
        const body = /^[1-9][0-9]*$/.test(postKey) ? { postId: postKey } : {};
        if (targetDeviceId)
            body.targetDeviceId = targetDeviceId;
        const knownOnline = nbDevices.value.filter(device => device.online).map(device => device.deviceId);
        try {
            // 请求成功只代表服务器收到了指令，不代表电脑上已经出现文件。后续还要等目标设备回报处理结果。
            const result = await postJson(ENDPOINTS.request, body, model);
            if (disposed)
                return;
            const targetSeq = Number(result.signalSeq) || 0;
            if (!targetSeq)
                throw new Error('服务端没有返回同步请求序号');
            if (targetDeviceId && !Array.isArray(result.targetDeviceIds))
                throw new Error('当前博客版本尚未提供按设备同步');
            const targets = new Set(result.targetDeviceIds ?? knownOnline);
            if (!targets.size || result.onlineTargetCount === 0) {
                nbNoticeKind.value = 'warn';
                nbNotice.value = '同步请求已保存，等待笔记本上线。';
                nbSyncing.value = false;
                nbTargetDevice.value = '';
                await refreshStatus();
                return;
            }
            async function checkConfirmation(timedOut = false) {
                await refreshStatus();
                if (disposed || !nbSyncing.value || currentRequest !== targetSeq)
                    return;
                const confirmed = nbDevices.value.filter(device => targets.has(device.deviceId)
                    && Number(device.signalSeq) >= targetSeq);
                if (confirmed.length < targets.size && !timedOut)
                    return;
                clearConfirmTimers();
                nbSyncing.value = false;
                nbTargetDevice.value = '';
                if (confirmed.length < targets.size) {
                    nbNoticeKind.value = 'warn';
                    nbNotice.value = `已收到 ${confirmed.length}/${targets.size} 台设备的同步回执，其余设备仍待确认。`;
                    return;
                }
                const needsAttention = confirmed.some(device => Number(device.pendingCount) > 0
                    || Number(device.conflictCount) > 0 || ['error', 'conflict'].includes(device.state));
                nbNoticeKind.value = needsAttention ? 'warn' : 'ok';
                nbNotice.value = needsAttention
                    ? '已收到设备回执，部分修改仍待同步或处理冲突。'
                    : targets.size === 1 ? '本地笔记本已完成本次同步（已确认）。'
                        : `${targets.size} 台本地笔记本均已完成本次同步（已确认）。`;
            }
            currentRequest = targetSeq;
            confirmPoll = setInterval(checkConfirmation, 1500);
            // 到点后再核对一次状态。超时表示网页还没收到确认，不能据此断言设备已经执行完毕。
            confirmTimer = setTimeout(() => checkConfirmation(true), 20000);
            await checkConfirmation();
        } catch (error) {
            clearConfirmTimers();
            nbSyncing.value = false;
            nbTargetDevice.value = '';
            nbNoticeKind.value = 'error';
            nbNotice.value = '同步指令发送失败：' + (error?.message || '网络异常');
        }
    }

    function togglePopover() {
        nbOpen.value = !nbOpen.value;
        if (nbOpen.value)
            refreshStatus();
    }

    function onDocumentClick(event) {
        if (nbOpen.value && nbRoot.value && !nbRoot.value.contains(event.target))
            nbOpen.value = false;
    }
    function onDocumentKeydown(event) {
        if (event.key === 'Escape' && nbOpen.value)
            nbOpen.value = false;
    }

    Vue.onMounted(() => {
        refreshStatus();
        pollTimer = setInterval(() => {
            if (nbOpen.value || Date.now() - lastFetchAt >= 20000)
                refreshStatus();
        }, pollMs);
        if (typeof window !== 'undefined' && typeof window.EventSource === 'function') {
            try {
                // EventSource 允许服务器主动通知页面。这里收到事件后重新读取状态，事件本身不用携带整份设备列表。
                source = new window.EventSource(ENDPOINTS.events, { withCredentials: true });
                nbSseState.value = 'connecting';
                source.onopen = () => { nbSseState.value = 'live'; scheduleRefresh(); };
                source.addEventListener('hello', scheduleRefresh);
                source.addEventListener('change', scheduleRefresh);
                source.onmessage = scheduleRefresh;
                source.onerror = () => { nbSseState.value = 'reconnecting'; };
            } catch {
                nbSseState.value = 'unsupported';
            }
        } else {
            nbSseState.value = 'unsupported';
        }
        document.addEventListener('click', onDocumentClick);
        document.addEventListener('keydown', onDocumentKeydown);
    });

    // 组件离开页面后应停止监听并清理定时器，否则再次打开面板时可能有多个回调同时更新状态。
    Vue.onUnmounted(() => {
        disposed = true;
        clearConfirmTimers();
        if (sseRefreshTimer) {
            clearTimeout(sseRefreshTimer);
            sseRefreshTimer = null;
        }
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
        if (source) {
            source.close();
            source = null;
        }
        if (typeof document !== 'undefined') {
            document.removeEventListener('click', onDocumentClick);
            document.removeEventListener('keydown', onDocumentKeydown);
        }
    });

    return {
        nbPanelId, nbRoot, nbOpen, nbLoaded, nbOnlineCount, nbDevices, nbTokens, nbSignal, nbServerTime,
        nbSseState, nbSyncing, nbTargetDevice, nbNotice, nbNoticeKind, nbError,
        nbPendingCount, nbConflictCount, nbLastSyncAt, nbLastMessage, nbOnlineTitle,
        nbDotClass, nbConnectionLabel,
        refreshStatus, requestSync, togglePopover, formatDateTime
    };
}

/** 后台“本地笔记本同步”页面的设备状态、令牌签发与撤销交互。 */
// 管理页复用上方的同步功能，并在此基础上增加创建、展示和撤销配对凭据的操作。
export function notebookSyncAdmin(Vue, model) {
    const { ref, computed } = Vue;
    const shared = notebookSync(Vue, model, { pollInterval: 8000, includeTokens: true });
    const tokenName = ref('我的本地笔记本');
    const tokenDays = ref('');
    const tokenCreating = ref(false);
    const tokenError = ref('');
    const tokenResult = ref(null);
    const tokenCopied = ref(false);
    const copyHint = ref('');
    const tokenInput = ref(null);
    const revokingId = ref('');
    const adminNotice = ref('');
    const nbCurrentOrigin = ref(model.server_url || '');
    const nbRelease = typeof __ALEXNOTE_LATEST__ !== 'undefined' ? __ALEXNOTE_LATEST__ : null;

    let copyResetTimer = null;

    const pairingPayload = computed(() => pairingOf(tokenResult.value, nbCurrentOrigin.value || model.server_url));
    const nbServerUrlText = computed(() => pairingPayload.value?.serverUrl
        || nbCurrentOrigin.value || model.server_url || '当前站点地址');
    const nbInsecureHttp = computed(() => {
        const value = String(nbServerUrlText.value || '');
        if (!/^http:\/\//i.test(value))
            return false;
        try {
            const host = new URL(value).hostname;
            return host !== 'localhost' && host !== '127.0.0.1';
        } catch {
            return true;
        }
    });

    function tokenStatus(row) {
        if (row.revokedAt)
            return '已撤销';
        if (row.expiresAt && Date.parse(row.expiresAt) < Date.now())
            return '已过期';
        return '有效';
    }

    function deviceConnectionLabel(device) {
        if (device.credential === 'revoked')
            return '令牌已撤销';
        if (device.credential === 'expired')
            return '令牌已过期';
        return device.online ? '在线' : '离线';
    }

    function deviceStateLabel(device) {
        return ({
            idle: '空闲', syncing: '同步中', synced: '已同步', offline: '连接中断',
            conflict: '待处理冲突', error: '同步异常'
        })[device.state] || '待上报';
    }

    function deviceRequestLabel(device) {
        const request = Number(device.requestedSignalSeq);
        if (!request)
            return '暂无';
        return Number(device.signalSeq) >= request ? `已确认 #${request}` : `待确认 #${request}`;
    }

    async function createToken() {
        if (tokenCreating.value)
            return;
        tokenError.value = '';
        adminNotice.value = '';
        const name = String(tokenName.value || '').trim() || '本地笔记本';
        const daysText = String(tokenDays.value ?? '').trim();
        const body = { name: name.slice(0, 80) };
        if (daysText !== '') {
            const days = Number(daysText);
            if (!Number.isInteger(days) || days < 1 || days > 3650) {
                tokenError.value = '有效期天数需为 1 到 3650 之间的整数，或留空表示永不过期。';
                return;
            }
            body.expiresDays = days;
        }
        tokenCreating.value = true;
        try {
            const data = await postJson(ENDPOINTS.tokens, body, model);
            tokenResult.value = data;
            tokenCopied.value = false;
            copyHint.value = '';
            await shared.refreshStatus();
        } catch (error) {
            tokenError.value = '创建令牌失败：' + (error?.message || '网络异常');
        } finally {
            tokenCreating.value = false;
        }
    }

    function downloadPairing() {
        if (!pairingPayload.value)
            return;
        tokenError.value = '';
        try {
            const blob = new Blob([JSON.stringify(pairingPayload.value, null, 2)], {
                type: 'application/json'
            });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = 'upnote-pairing.json';
            document.body.appendChild(link);
            link.click();
            link.remove();
            // 下载链接用的是浏览器生成的临时地址。给下载留出启动时间后再释放，避免反复下载时占用内存。
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) {
            tokenError.value = '下载配对文件失败：' + (error?.message || '浏览器不支持自动下载');
        }
    }

    async function copyToken() {
        if (!tokenResult.value?.token)
            return;
        try {
            if (!navigator.clipboard?.writeText)
                throw new Error('clipboard unavailable');
            await navigator.clipboard.writeText(tokenResult.value.token);
            tokenCopied.value = true;
            copyHint.value = '已复制到剪贴板';
            if (copyResetTimer)
                clearTimeout(copyResetTimer);
            copyResetTimer = setTimeout(() => { tokenCopied.value = false; }, 2000);
        } catch {
            tokenInput.value?.focus?.();
            tokenInput.value?.select?.();
            copyHint.value = '无法自动复制，已选中文本，请按 Ctrl+C 手动复制';
        }
    }

    function clearTokenPlaintext() {
        tokenResult.value = null;
        tokenCopied.value = false;
        copyHint.value = '';
    }

    async function revokeToken(row) {
        if (!row?.id || revokingId.value)
            return;
        if (!window.confirm('确定撤销令牌「' + (row.name || '') + '」吗？使用该令牌的本地笔记本将停止同步。'))
            return;
        revokingId.value = row.id;
        tokenError.value = '';
        adminNotice.value = '';
        try {
            await postJson(ENDPOINTS.revoke, { id: row.id }, model);
            adminNotice.value = '已撤销令牌「' + (row.name || '') + '」。';
            await shared.refreshStatus();
        } catch (error) {
            tokenError.value = '撤销令牌失败：' + (error?.message || '网络异常');
        } finally {
            revokingId.value = '';
        }
    }

    Vue.onMounted(() => {
        if (!nbCurrentOrigin.value && typeof window !== 'undefined')
            nbCurrentOrigin.value = window.location.origin;
    });

    Vue.onUnmounted(() => {
        if (copyResetTimer)
            clearTimeout(copyResetTimer);
    });

    return {
        ...shared,
        tokenName, tokenDays, tokenCreating, tokenError, tokenResult, tokenCopied, copyHint,
        tokenInput, revokingId, adminNotice, nbCurrentOrigin, nbRelease,
        pairingPayload, nbServerUrlText, nbInsecureHttp,
        tokenStatus, deviceConnectionLabel, deviceStateLabel, deviceRequestLabel,
        createToken, downloadPairing, copyToken, clearTokenPlaintext, revokeToken
    };
}
