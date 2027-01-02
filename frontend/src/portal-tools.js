/** 按本机存储键隔离便签、待办、计时和文本工具。 */
import { stored, persist } from './progress';
import { exchangeTasks, mergeTasks, normalizeTasks, sameTasks } from './task-list';
/** 预览常用 Markdown 标题、列表、引用、强调和行内代码。 */
function previewNote(source) {
    return source.split(/\r?\n/).map(line => {
        const marker = /^(#{1,6}|[-+*]|>)\s+/.exec(line);
        const prefix = marker?.[1];
        const kind = prefix?.startsWith('#') ? (prefix.length === 1 ? 'h3' : 'h4')
            : prefix === '>' ? 'quote' : prefix ? 'bullet' : 'p';
        const text = marker ? line.slice(marker[0].length) : line;
        const sourceParts = text.split(/(\x60[^\x60]+\x60|\*\*[^*]+\*\*|\*[^*]+\*)/);
        const spans = sourceParts.filter(Boolean).map((part) => {
            if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
                return { text: part.slice(2, -2), style: 'strong' };
            }
            if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
                return { text: part.slice(1, -1), style: 'em' };
            }
            if (part.startsWith('\x60') && part.endsWith('\x60') && part.length > 2) {
                return { text: part.slice(1, -1), style: 'code' };
            }
            return { text: part, style: 'text' };
        });
        return { kind, spans };
    });
}
/** 现代浏览器使用 UUID，本机旧入口可退回基于时间和随机数的标识。 */
function localId() {
    return globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}
/** 提供保存在浏览器中的工具状态与操作。 */
export function utilities(Vue, key, model = {}) {
    const { ref, computed, onMounted, onUnmounted, watch } = Vue;
    const storageWarning = ref('');
    const note = ref('');
    const notePreview = ref(false);
    // ref 在脚本里用 .value 读写。只有打开预览时，计算属性才会把便签拆成行和行内样式片段。
    const noteLines = computed(() => notePreview.value ? previewNote(note.value) : []);
    const tasks = ref([]);
    const taskCloud = ref(false);
    const taskMessage = ref('');
    const taskSyncing = ref(false);
    const owner = model.navigationAccount?.owner;
    let taskTimer, poll, stopped = false;
    let taskBase = [];
    function later() {
        // 这是防抖：每改一次任务就取消上次倒计时，停下来半秒后再同步，避免连续输入时频繁发请求。
        clearTimeout(taskTimer);
        if (taskCloud.value && !stopped) taskTimer = setTimeout(syncPersonalTasks, 500);
    }
    async function taskRequest(body) {
        if (!taskCloud.value || stopped) throw Error('待办同步已暂停。');
        // 同一个地址既能读也能写。不传 body 时用 GET 取清单，传入清单时用 POST 提交 JSON。
        const response = await fetch('/account/tasks/', {
            method:body ? 'POST' : 'GET', credentials:'same-origin', redirect:'error', cache:'no-store',
            headers:body ? {'Content-Type':'application/json','X-CSRFToken':String(model.csrf)} : {},
            body:body ? JSON.stringify(body) : undefined, signal:AbortSignal.timeout(12000)
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw Object.assign(new Error(result?.message || '请确认登录状态和博客版本。'), {status:response.status});
        return result;
    }
    async function syncPersonalTasks() {
        if (!owner || !taskCloud.value || stopped || taskSyncing.value) return;
        taskSyncing.value = true;
        try {
            // 保存发请求前的清单。等待服务器应答时用户仍能打勾或改日期，回来后还要把这段时间的改动合进去。
            const start = normalizeTasks(tasks.value);
            const remote = await exchangeTasks(owner, taskBase, start, taskRequest);
            if (!taskCloud.value || stopped) return;
            const merged = mergeTasks(start, tasks.value, remote.items);
            if (!sameTasks(merged,tasks.value)) {
                tasks.value = merged;
                // Never advance the merge base past the persisted task list.
                if (!persist(key+'tasks',merged)) throw Error('浏览器无法保存待办，请保留当前页面。');
            }
            // 下次比较以服务器确认的内容为准。merged 还可能包含刚才在浏览器里新增、尚未发出的待办。
            taskBase = remote.base;
            if (!persist(key+'taskBase',taskBase)) throw Error('浏览器无法记录待办同步进度。');
            taskMessage.value = sameTasks(merged,taskBase) ? '已同步到账号' : '有修改待同步';
            if (!sameTasks(merged,taskBase)) later();
        } catch (error) {
            if (taskCloud.value) taskMessage.value = error instanceof TypeError ? '连接失败，待办已留在本机。' : error.message;
        } finally { taskSyncing.value = false; }
    }
    function toggleTaskCloud() {
        if (!owner) return;
        if (!taskCloud.value && !confirm('将本浏览器中当前账号的待办与博客合并？开启后，任务内容、日期、优先级和完成状态会同步到同一账号。')) return;
        taskCloud.value = !taskCloud.value;
        persist(key+'taskCloud', taskCloud.value);
        taskMessage.value = '';
        if (taskCloud.value) void syncPersonalTasks();
    }
    function refreshTasks() {
        if (!document.hidden) void syncPersonalTasks();
    }
    const task = ref('');
    const due = ref('');
    const priority = ref('normal');
    const priorities = { high: '高', normal: '普通', low: '低' };
    const timer = ref({ end: 0, remaining: 1500, resting: false, work: 25, rest: 5, round: '', taskId: '' });
    const focusTask = ref('');
    const sound = ref(false);
    const desktop = ref(false);
    const reminders = ref('');
    const sessions = ref([]);
    const sessionPrefix = key + 'focus-session:';
    let audio;
    let interval;
    const notice = ref('');
    const now = ref(0);
    const source = ref('');
    const result = ref('');
    const color = ref('#addfda');
    const rgb = computed(() => [1, 3, 5].map(start => parseInt(color.value.slice(start, start + 2), 16)).join(', '));
    /** 以截止毫秒数换算，后台标签页暂停也不丢失计时。 */
    // 用结束时刻减去当前时间，而不是每次定时器响就减一秒。后台标签页即使少执行几次也能重新对准时间。
    const remaining = computed(() => timer.value.end ? Math.max(0, Math.ceil((timer.value.end - now.value) / 1000)) : timer.value.remaining);
    const clockText = computed(() => [Math.floor(remaining.value / 60), remaining.value % 60].map(x => String(x).padStart(2, '0')).join(':'));
    const today = computed(() => now.value ? new Date(now.value).toLocaleDateString('sv-SE') : '');
    const focusStats = computed(() => {
        const day = new Date(now.value);
        day.setHours(0, 0, 0, 0);
        const monday = new Date(day);
        monday.setDate(day.getDate() - (day.getDay() + 6) % 7);
        const summary = { todaySeconds: 0, todayCount: 0, weekSeconds: 0, weekCount: 0 };
        for (const session of sessions.value) {
            if (session.finished > now.value || session.finished < monday.getTime())
                continue;
            summary.weekSeconds += session.seconds;
            summary.weekCount += 1;
            if (session.finished >= day.getTime()) {
                summary.todaySeconds += session.seconds;
                summary.todayCount += 1;
            }
        }
        return summary;
    });
    const focusedTasks = computed(() => {
        const totals = {};
        for (const session of sessions.value) {
            if (session.taskId)
                totals[session.taskId] = (totals[session.taskId] || 0) + session.seconds;
        }
        return totals;
    });
    const currentTask = computed(() => tasks.value.find(item => item.id === timer.value.taskId)?.text || '');
    function addTask() {
        if (!task.value.trim())
            return;
        if (tasks.value.length >= 2000) { taskMessage.value = '清单最多保存 2000 项，请先清理已完成任务。'; return; }
        tasks.value.push({ id: localId(), text: task.value.trim(), due: due.value, done: false, priority: priority.value });
        task.value = '';
        due.value = '';
        priority.value = 'normal';
    }
    /** 导出当前便签原文，文件可被其他 Markdown 编辑器打开。 */
    function exportNote() {
        if (!note.value.trim())
            return;
        const url = URL.createObjectURL(new Blob([note.value], { type: 'text/markdown;charset=utf-8' }));
        const download = document.createElement('a');
        download.href = url;
        download.download = 'AlexB-便签.md';
        download.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    /** 手动重置或切换时从设定时长开始，未完成的轮次不计入专注统计。 */
    function resetTimer(resting = false) {
        const t = timer.value;
        const work = Math.max(1, Math.min(120, Math.round(t.work) || 25));
        const rest = Math.max(1, Math.min(60, Math.round(t.rest) || 5));
        timer.value = { work, rest, end: 0, resting, remaining: (resting ? rest : work) * 60, round: '', taskId: '' };
        notice.value = '';
    }
    /** 利用用户操作激活音频，每轮结束时播放短音。 */
    function enableSound() {
        if (!sound.value || !('AudioContext' in window))
            return;
        try {
            audio ??= new AudioContext();
            void audio.resume().catch(() => { });
        }
        catch { /* 仍可使用页面提醒。 */ }
    }
    /** 除去休息和暂停时间，只记录用户实际完成的专注时长。 */
    function toggleTimer() {
        const previous = timer.value;
        tick();
        if (previous !== timer.value)
            return;
        const t = timer.value;
        if (t.end) {
            timer.value = { ...t, end: 0, remaining: remaining.value };
            return;
        }
        enableSound();
        timer.value = { ...t, end: now.value + t.remaining * 1000,
            round: t.round || localId(), taskId: (t.round || t.resting) ? t.taskId : focusTask.value };
        notice.value = '';
    }
    /** 用单独的记录键合并各标签页的同一轮次，只保留最近五周。 */
    function loadSessions() {
        const cutoff = Date.now() - 35 * 24 * 60 * 60 * 1000;
        const items = [];
        try {
            for (const fullKey of Object.keys(localStorage)) {
                if (!fullKey.startsWith(sessionPrefix))
                    continue;
                const row = stored(fullKey, null);
                if (row && Number.isFinite(row.finished) && row.finished >= cutoff
                    && Number.isFinite(row.seconds) && row.seconds > 0 && row.seconds <= 120 * 60) {
                    items.push(row);
                }
                else {
                    localStorage.removeItem(fullKey);
                }
            }
            sessions.value = items;
        }
        catch { /* 当前标签页仍可统计尚未保存的轮次。 */ }
    }
    /** 发出已启用的提醒，离线、权限被取消时仍保留页面提示。 */
    async function notify() {
        if (sound.value && audio?.state === 'running') {
            const soundNode = audio.createOscillator();
            const volume = audio.createGain();
            soundNode.frequency.value = 660;
            volume.gain.value = 0.15;
            soundNode.connect(volume).connect(audio.destination);
            volume.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
            soundNode.start();
            soundNode.stop(audio.currentTime + 0.35);
        }
        if (desktop.value && 'Notification' in window && Notification.permission === 'granted') {
            const label = notice.value;
            try {
                const worker = await navigator.serviceWorker?.getRegistration();
                if (worker?.active) {
                    await worker.showNotification('AlexB 导航 · 番茄钟', { body: label, tag: 'alexb-pomodoro' });
                }
                else {
                    new Notification('AlexB 导航 · 番茄钟', { body: label, tag: 'alexb-pomodoro' });
                }
            }
            catch { /* 浏览器可能限制系统通知。 */ }
        }
    }
    /** 根据实际结束时刻推进状态，重新打开页面时不会补发过期的提醒。 */
    function tick() {
        now.value = Date.now();
        const ended = timer.value;
        if (!ended.end || remaining.value > 0)
            return;
        const age = now.value - ended.end;
        let announce = age < 4000;
        if (!ended.resting) {
            const id = sessionPrefix + ended.round;
            const row = { finished: ended.end, seconds: ended.work * 60, taskId: ended.taskId };
            if (stored(id, null))
                announce = false;
            if (persist(id, row))
                loadSessions();
            else {
                sessions.value.push(row);
                storageWarning.value = '浏览器无法保存更改，请在离开前复制重要内容。';
            }
        }
        const restEnd = ended.end + ended.rest * 60000;
        const resting = !ended.resting && restEnd > now.value;
        resetTimer(resting);
        if (resting)
            timer.value = { ...timer.value, end: restEnd, round: ended.round };
        notice.value = resting ? '专注结束，起来走走吧。' : '休息结束，可以开始下一轮了。';
        if (announce)
            void notify();
    }
    /** 点击时申请系统权限，拒绝时仍保留页面提示。 */
    async function remind() {
        if (desktop.value) {
            desktop.value = false;
            reminders.value = '已关闭桌面提醒。';
            return;
        }
        try {
            desktop.value = 'Notification' in window && await Notification.requestPermission() === 'granted';
        }
        catch {
            desktop.value = false;
        }
        reminders.value = desktop.value ? '已开启桌面提醒。' : '当前仅使用页面内提醒。';
    }
    /** 跟随同账号的其他首页标签页，忽略不同账号的存储变更。 */
    // storage 事件由其他同源页面的存储改动触发。当前标签页自己的输入则由下方 watch 负责写入。
    function syncStorage(event) {
        if (event.key === key+'taskCloud') taskCloud.value = Boolean(owner && stored(key+'taskCloud',false));
        if (event.key === key+'tasks' && event.newValue !== null) {
            const next = stored(event.key,[]);
            if (Array.isArray(next) && !sameTasks(tasks.value,next)) tasks.value = next;
        }
        if (event.key === key+'taskBase') taskBase = stored(event.key,[]);
        if (event.key?.startsWith(sessionPrefix))
            loadSessions();
        if (event.key === key + 'timer' && event.newValue) {
            const saved = stored(key + 'timer', timer.value);
            if (JSON.stringify(saved) !== JSON.stringify(timer.value))
                timer.value = saved;
        }
    }
    onMounted(() => {
        note.value = stored(key + 'note', '');
        const rawTasks = stored(key + 'tasks', null);
        const existing = Array.isArray(rawTasks) ? rawTasks : [];
        tasks.value = existing.filter(item => typeof item?.text === 'string').map(item => ({
            id: item.id || localId(),
            text: item.text,
            due: item.due || '',
            done: Boolean(item.done),
            priority: item.priority || 'normal',
        }));
        const saved = stored(key + 'timer', {});
        timer.value = { ...timer.value, ...saved, round: saved.round || (saved.end ? 'legacy-' + saved.end : '') };
        focusTask.value = stored(key + 'focusTask', '');
        sound.value = stored(key + 'timerSound', false);
        desktop.value = stored(key + 'timerDesktop', false);
        loadSessions();
        // 现有待办迁移稳定标识，再按同一存储键维护排序和优先级。
        function write(name, value) {
            if (!persist(key + name, value))
                storageWarning.value = '浏览器无法保存更改，请在离开前复制重要内容。';
        }
        if (existing.some(item => !item?.id || !item?.priority))
            write('tasks', tasks.value);
        // watch 适合保存数据这样的附带操作；只想根据输入显示预览时，用上方 noteLines 的 computed 即可。
        watch(note, value => write('note', value));
        taskCloud.value = Boolean(owner && stored(key+'taskCloud',false));
        taskBase = Array.isArray(rawTasks) ? stored(key+'taskBase',[]) : [];
        watch(tasks, value => {
            write('tasks', value);
            if (taskCloud.value && !sameTasks(value,taskBase)) {
                taskMessage.value = '有修改待同步';
                later();
            }
        }, { deep: true });
        if (owner) {
            refreshTasks();
            poll = window.setInterval(refreshTasks, 30000);
            window.addEventListener('focus',refreshTasks);
            document.addEventListener('visibilitychange',refreshTasks);
        }
        watch(timer, value => {
            if (JSON.stringify(stored(key + 'timer', null)) !== JSON.stringify(value))
                write('timer', value);
        }, { deep: true });
        watch(focusTask, value => write('focusTask', value));
        watch(sound, value => { write('timerSound', value); enableSound(); });
        watch(desktop, value => write('timerDesktop', value));
        tick();
        interval = window.setInterval(tick, 1000);
        window.addEventListener('storage', syncStorage);
        document.addEventListener('visibilitychange', tick);
    });
    onUnmounted(() => {
        stopped = true;
        clearTimeout(taskTimer);
        window.clearInterval(poll);
        window.removeEventListener('focus',refreshTasks);
        document.removeEventListener('visibilitychange',refreshTasks);
        window.clearInterval(interval);
        window.removeEventListener('storage', syncStorage);
        document.removeEventListener('visibilitychange', tick);
        if (audio)
            void audio.close().catch(() => { });
    });
    /** 转换十位秒、十三位毫秒、日期时间、URL、Base64 和 JSON。 */
    function convert(type) {
        const input = source.value;
        try {
            switch (type) {
                case 'JSON 格式化':
                    result.value = JSON.stringify(JSON.parse(input), null, 2);
                    break;
                case 'JSON 压缩':
                    result.value = JSON.stringify(JSON.parse(input));
                    break;
                case '时间戳转换': {
                    if (/^-?\d+$/.test(input.trim())) {
                        const stamp = Number(input);
                        result.value = new Date(Math.abs(stamp) < 1e11 ? stamp * 1000 : stamp).toISOString();
                    }
                    else {
                        const date = Date.parse(input);
                        if (!Number.isFinite(date))
                            throw Error();
                        result.value = Math.floor(date / 1000) + ' 秒 / ' + date + ' 毫秒';
                    }
                    break;
                }
                case 'URL 编码':
                    result.value = encodeURIComponent(input);
                    break;
                case 'URL 解码':
                    result.value = decodeURIComponent(input);
                    break;
                case 'Base64 编码':
                    result.value = btoa(Array.from(new TextEncoder().encode(input), b => String.fromCharCode(b)).join(''));
                    break;
                case 'Base64 解码':
                    result.value = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(input), v => v.charCodeAt(0)));
                    break;
            }
        }
        catch {
            result.value = '无法转换，请核对输入格式。';
        }
    }
    return {
        taskCloud, taskMessage, taskSyncing, toggleTaskCloud, syncPersonalTasks,
        storageWarning, note, notePreview, noteLines, exportNote, tasks, task, due, today, addTask, priority, priorities,
        timer, clockText, notice, resetTimer, toggleTimer, remind, sound, desktop, reminders,
        focusTask, currentTask, focusStats, focusedTasks, source, result, convert, color, rgb,
    };
}
