/** 只交换用户明确开启同步的待办。日期是本地日历日，不随时区转换。 */
export function normalizeTasks(rows) {
    if (!Array.isArray(rows) || rows.length > 2000) throw Error('每份清单最多可保存 2000 项任务。');
    const ids = new Set();
    return rows.map(item => {
        const {id, text, due, done, priority} = item || {};
        if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(id) || ids.has(id))
            throw Error('任务编号无效或重复，请刷新后再试。');
        if (typeof text !== 'string' || !text.trim() || text.length > 200)
            throw Error('请填写 1 到 200 字的任务。');
        if (typeof due !== 'string' || (due && (!/^\d{4}-\d\d-\d\d$/.test(due) ||
                due.startsWith('0000') || !Number.isFinite(Date.parse(due)) ||
                // 只检查年月日的外形还不够。有些无效日期会被自动顺延到下个月，所以转回字符串后还要和输入比较。
                new Date(due).toISOString().slice(0,10) !== due))) throw Error('请检查截止日期。');
        if (typeof done !== 'boolean' || !['high','normal','low'].includes(priority)) throw Error('请检查完成状态和优先级。');
        ids.add(id);
        return {id, text, due, done, priority};
    });
}

const fields = ['text','due','done','priority'];
function equal(a,b) {
    return (!a || !b) ? a === b : a.id === b.id && fields.every(k => a[k] === b[k]);
}
export function sameTasks(a,b) {
    return a.length === b.length && a.every((x,i) => equal(x,b[i]));
}

/** 按任务标识逐字段合并。删除与修改并发时保留修改，远端顺序之后追加本机新任务。 */
export function mergeTasks(base, local, remote) {
    const index = list => new Map(list.map(t => [t.id,t]));
    // was 是上次双方一致的内容，here 是当前设备，there 是服务器。用任务编号比较，拖动排序不会改变任务身份。
    const was = index(base), here = index(local), there = index(remote);
    const result = [];
    for (const id of new Set([...there.keys(), ...here.keys()])) {
        const old = was.get(id), left = here.get(id), right = there.get(id);
        // 如果这边没改，就照另一边的结果处理。另一边已删除时，不把旧任务重新加回列表。
        if (equal(old,left)) { if (right) result.push(right); continue; }
        if (equal(old,right)) { if (left) result.push(left); continue; }
        if (!left || !right) { result.push(left || right); continue; }
        // 例如电脑改了日期，手机勾了完成，两项都要留下。双方改了同一字段时，当前设备的值优先。
        const row = {id};
        for (const k of fields) row[k] = left[k] !== old?.[k] ? left[k] : right[k];
        result.push(row);
    }
    return normalizeTasks(result);
}

/** 更新时以账号修订号为准。传输期间的输入由调用方在最后一次应答后再合并。 */
export async function exchangeTasks(owner, base, local, request, writable = true) {
    for (let attempt=0;attempt<3;attempt++) {
        const snapshot = await request();
        if (String(snapshot.owner) !== String(owner) || !/^\d+$/.test(snapshot.revision))
            throw Error('待办账号已变更，请核对登录状态。');
        const remote = normalizeTasks(snapshot.items);
        const merged = mergeTasks(base,local,remote);
        // 合并结果和远端相同时无需再写。若只允许读取，则把合并结果和远端基准分别返回，不能把本机改动当成已上传。
        if (!writable || sameTasks(remote,merged)) return {items:merged,base:remote};
        try {
            const ack = await request({owner:String(owner),revision:snapshot.revision,items:merged});
            if (String(ack.owner)!==String(owner) || String(ack.revision)!==String(BigInt(snapshot.revision)+1n))
                throw Error('待办提交未确认，已保留本机数据。');
            return {items:merged,base:merged};
        } catch (error) {
            // 只有版本冲突才重新读取并合并，最多尝试三轮。断网、未登录等错误交给界面提示。
            if (error.status !== 409) throw error;
        }
    }
    throw Error('其他设备也在修改清单，请稍后重试。');
}
