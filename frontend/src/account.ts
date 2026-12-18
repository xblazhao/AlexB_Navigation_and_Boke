/** 处理首页注册、登录和退出表单，以及个人导航偏好的同步请求。 */
import type * as Runtime from 'vue';
import type {PageModel} from './vue-model';
import type {Shortcut} from './home-model';

export interface Preferences {
  extra: Shortcut[];
  hidden: string[];
  order: string[];
}

export interface NavigationAccount {
  owner: string;
  name: string;
  revision: string;
  preferences: Preferences | null;
}

/** 登录、退出和导航保存沿用站点的表单协议，错误消息放在当前对话框内。 */
export async function accountRequest(model: PageModel, action: string, fields?: URLSearchParams) {
  const response = await fetch('/account/' + action + '/', {
    method: fields ? 'POST' : 'GET',
    headers: fields ? {'X-CSRFToken': String(model.csrf)} : {},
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
  constructor(message: string, readonly status: number) { super(message); }
}

/** 口令仅从当前表单读取，不写入页面模型、浏览器存储或地址栏。 */
export function accountForm(Vue: typeof Runtime, model: PageModel) {
  const pending = Vue.ref(false);
  const authError = Vue.ref('');
  const username = Vue.ref('');
  const revealed = Vue.ref(false);
  function resetAccountForm() {
    authError.value = '';
    revealed.value = false;
  }
  async function submitAccount(action: 'login' | 'register' | 'logout', event?: SubmitEvent) {
    if (pending.value) return;
    const fields = new URLSearchParams();
    if (event) {
      const form = new FormData(event.currentTarget as HTMLFormElement);
      for (const field of ['username', 'password', 'confirmation', 'invite', 'code']) {
        if (form.has(field)) fields.set(field, String(form.get(field)));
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
      try { localStorage.setItem('alexb.account.changed',String(Date.now())); } catch { /* 本地存储关闭时仍可登录。 */ }
      // 重新请求首页，按登录后的身份计算可见网站和工具，避免继承上一位用户的状态。
      location.replace('/');
    } catch (error) {
      pending.value = false;
      authError.value = error instanceof AccountError ? error.message : '网络连接失败，请稍后再试。';
    }
  }
  return {authPending: pending, authError, username, revealed, submitAccount, resetAccountForm};
}
