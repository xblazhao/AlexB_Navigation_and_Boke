/** 在同源请求体中提交预览凭证，浏览器不会把片段发给服务器。
 * 与 SharedPostPreview 的预览表单配套，提交成功后才进入受控的预览页面。
 */
(async () => {
  const form = document.getElementById('preview-unlock');
  const status = document.getElementById('preview-status');
  // hash 包含开头的井号。取出后先检查格式再提交，打开链接时浏览器不会自动把这段内容附在请求路径上。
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
    // 响应正文是下一步的站内路径，不是文章 HTML。先确认符合预览页的路径格式，再让浏览器跳转。
    const next = await response.text();
    if (!/^\/preview\/post\/view\/[a-f0-9-]{36}\/$/.test(next)) throw new Error();
    window.location.replace(next);
  } catch {
    status.textContent = '预览暂时无法打开，请重新打开分享链接。';
  }
})();
