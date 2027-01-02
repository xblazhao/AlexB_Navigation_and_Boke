/** 登录、退出和导航保存沿用站点的表单协议，错误消息放在当前对话框内。 */
export async function accountRequest(model, action, fields) {
    const response = await fetch('/account/' + action + '/', {
        method: fields ? 'POST' : 'GET',
        headers: fields ? { 'X-CSRFToken': String(model.csrf) } : {},
        body: fields,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
    });
    const data = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok || (response.status !== 204 && !data)) {
        const reason = response.status === 403 ? '页面已过期，请刷新后重试。' : '操作失败，请稍后重试。';
        throw new AccountError(data?.error || reason, response.status);
    }
    return data;
}
export class AccountError extends Error {
    status;
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}
/** 口令仅从当前表单读取，不写入页面模型、浏览器存储或地址栏。 */
export function accountForm(Vue, model) {
    const pending = Vue.ref(false);
    const authError = Vue.ref('');
    const username = Vue.ref('');
    const revealed = Vue.ref(false);
    function resetAccountForm() {
        authError.value = '';
        revealed.value = false;
    }
    async function submitAccount(action, event) {
        // 用户快速连点时，第一次提交还没结束就直接返回，避免同一份表单发出两次请求。
        if (pending.value)
            return;
        const fields = new URLSearchParams();
        if (event) {
            // currentTarget 是绑定提交事件的表单。FormData 以控件的 name 为键，下面只挑出当前接口需要的字段。
            const form = new FormData(event.currentTarget);
            for (const field of ['username', 'password', 'confirmation', 'invite', 'code']) {
                if (form.has(field))
                    fields.set(field, String(form.get(field)));
            }
            if (action === 'register' && fields.get('password') !== fields.get('confirmation')) {
                authError.value = '两次输入的密码不一致。';
                return;
            }
        }
        authError.value = '';
        pending.value = true;
        try {
            await accountRequest(model, action, fields);
            try {
                localStorage.setItem('alexb.account.changed', String(Date.now()));
            }
            catch { /* 本地存储关闭时仍可登录。 */ }
            // 重新请求首页，按登录后的身份计算可见网站和工具，避免继承上一位用户的状态。
            // replace 会替换当前历史记录，并让首页按新的登录身份重新获取数据。
            location.replace('/');
        }
        catch (error) {
            pending.value = false;
            authError.value = error instanceof AccountError ? error.message : '网络连接失败，请稍后再试。';
        }
    }
    return { authPending: pending, authError, username, revealed, submitAccount, resetAccountForm };
}
