/** 在同源请求体中提交预览凭证，浏览器不会把片段发给服务器。
 * 与 SharedPostPreview 的预览表单配套，提交成功后才进入受控的预览页面。
 */
(async () => {
  const form = document.getElementById('preview-unlock');
  const status = document.getElementById('preview-status');
  const token = window.location.hash.slice(1);
  window.history.replaceState(null, '', window.location.pathname);
  if (!form || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    if (status) status.textContent = '预览链接无效，请向作者获取新的分享地址。';
    return;
  }
  try {
    const body = new URLSearchParams({token, csrfmiddlewaretoken:form.elements.csrfmiddlewaretoken.value});
    const response = await fetch(form.action, {method:'POST', body, referrerPolicy:'same-origin'});
    if (!response.ok || response.redirected) {
      status.textContent = '预览链接已失效，请向作者获取新的分享地址。';
      return;
    }
    const next = await response.text();
    if (!/^\/preview\/post\/view\/[a-f0-9-]{36}\/$/.test(next)) throw new Error();
    window.location.replace(next);
  } catch {
    status.textContent = '预览暂时无法打开，请重新打开分享链接。';
  }
})();
