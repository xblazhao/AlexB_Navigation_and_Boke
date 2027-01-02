/** 处理快速跳转、文章分享和评论回复，复用 Vue 生成的元素。
 * 评论回复和代码操作依赖 blog-post.vue 及正文渲染生成的标记，新增控件时核对普通正文和预览场景。
 */
(() => {
  // 小屏幕目录默认折叠，保留键盘展开能力。
  for (const details of document.querySelectorAll('.toc details')) {
    if (matchMedia(details.closest('.toc') ? '(max-width: 860px)' : '(max-width: 700px)').matches)
      details.open = false;
  }
  // 写入剪贴板并在按钮处反馈结果。
  const copyFeedback = new WeakMap();
  const copy = async (button, text) => {
    const label = button.querySelector('span') || button;
    const original = button.dataset.original || label.textContent;
    button.dataset.original = original;
    try {
      await navigator.clipboard.writeText(text);
      label.textContent = '已复制';
      if (button.classList.contains('code-copy')) button.classList.add('is-done');
      clearTimeout(copyFeedback.get(button));
      // 复制后的文字反馈只维持一小段时间。按按钮分别记录定时器，操作一个代码块不会重置另一处的按钮。
      copyFeedback.set(button, setTimeout(() => {
        label.textContent = original;
        button.classList.remove('is-done');
        copyFeedback.delete(button);
      }, 1300));
    } catch {
      window.prompt('按 Ctrl+C 或 ⌘C 复制', text);
    }
  };
  const link = document.querySelector('[data-copy-link]');
  // 从本地阅读文章时也复制对外发布的规范链接，不携带阅读位置或查询参数。
  const shareUrl = () => document.querySelector('link[rel="canonical"]')?.href
    || new URL(location.pathname, location.origin).href;
  link?.addEventListener('click', () => copy(link, shareUrl()));
  for (const button of document.querySelectorAll('[data-copy-text]')) {
    button.addEventListener('click', async () => {
      const text = button.dataset.copyText || '';
      try {
        await navigator.clipboard.writeText(text);
        const label = button.textContent;
        button.textContent = '已复制';
        setTimeout(() => { button.textContent = label; }, 1300);
      } catch {
        window.prompt('按 Ctrl+C 或 ⌘C 复制', text);
      }
    });
  }
  const share = document.querySelector('[data-share-article]');
  // 设备不支持原生分享时，沿用剪贴板写入和手动复制框。
  share?.addEventListener('click', async () => {
    const url = shareUrl();
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({title: share.dataset.shareTitle, url});
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
    await copy(share, url);
  });
  for (const code of document.querySelectorAll('.prose pre code')) {
    const pre = code.parentElement;
    const frame = document.createElement('div');
    const button = document.createElement('button');
    frame.className = 'code-frame';
    button.className = 'code-copy';
    button.type = 'button';
    button.textContent = '复制代码';
    button.addEventListener('click', () => copy(button, code.textContent));
    pre.before(frame);
    pre.tabIndex = 0;
    frame.append(pre, button);
  }
  const form = document.querySelector('#comment-form');
  if (form) {
    const banner = form.querySelector('.reply-target');
    const parent = form.elements.parent;
    // 将回复的评论编号填入表单，清除时恢复普通评论。
    const select = (id, name = '') => {
      parent.value = id;
      banner.hidden = !id;
      banner.querySelector('span').textContent = id ? `回复 ${name}` : '';
    };
    for (const reply of document.querySelectorAll('[data-reply]')) {
      // data-reply 保存目标评论编号，点击才调用 select。所有回复入口都可以复用同一张评论表单。
      reply.addEventListener('click', () => { select(reply.dataset.reply, reply.dataset.name); form.elements.body.focus(); });
      if (reply.dataset.reply === parent.value) select(parent.value, reply.dataset.name);
    }
    banner.querySelector('button').addEventListener('click', () => { select(''); form.elements.body.focus(); });
  }
})();

/** 使用同源公开搜索结果编排站内命令面板。 */
(() => {
  const panel = document.querySelector('[data-command-panel]');
  const opener = document.querySelector('[data-command-open]');
  if (!panel || typeof panel.showModal !== 'function' || !opener) return;
  const input = panel.querySelector('input');
  const list = panel.querySelector('[data-command-results]');
  const submit = panel.querySelector('[data-command-submit]');
  let start;
  let pending;
  let restoreFocus;
  const staticLinks = new Map();
  for (const link of document.querySelectorAll('#navigation a[href], .site-footer a[href]')) {
    if (link.origin === location.origin && link.textContent.trim()) {
      staticLinks.set(link.pathname, {title: link.textContent.replace('↗', '').trim(), url: link.pathname});
    }
  }
  /** 按键接管移动后仍保留本站的原生链接和焦点顺序。 */
  const render = (items) => {
    list.replaceChildren();
    for (const item of items) {
      if (typeof item.url !== 'string' || !/^\/(?!\/)[^\\]*$/.test(item.url)) continue;
      const link = document.createElement('a');
      link.href = item.url;
      link.textContent = item.title;
      const row = document.createElement('li');
      row.append(link);
      if (item.kind) {
        const kind = document.createElement('small');
        kind.textContent = item.kind;
        row.append(kind);
      }
      list.append(row);
    }
  };
  /** 输入变化时取消过期查询，保留已可跳转的功能项。 */
  // 快速跳转面板从输入框取词，请求返回后交给 render 画候选项。和跳到完整搜索结果页的表单提交分开看。
  const search = () => {
    const query = input.value.trim();
    const matches = [...staticLinks.values()].filter(item => (item.title + item.url).toLowerCase().includes(query.toLowerCase()));
    render(matches.slice(0, 10));
    submit.disabled = !query;
    clearTimeout(start);
    pending?.abort();
    if (!query) return;
    start = setTimeout(async () => {
      const controller = new AbortController();
      pending = controller;
      try {
        const response = await fetch('/search/?' + new URLSearchParams({q: query, format: 'quick'}), {signal: controller.signal});
        if (!response.ok) return;
        const entries = await response.json();
        if (input.value.trim() === query && panel.open && !controller.signal.aborted && Array.isArray(entries)) {
          render([...matches, ...entries].filter((entry, index, all) =>
            all.findIndex(item => item.url === entry.url) === index).slice(0, 10));
        }
      } catch { /* 搜索短暂不可用时仍显示本地入口。 */ }
    }, 250);
  };
  function open() {
    if (panel.open || document.querySelector('dialog[open]')) return;
    restoreFocus = document.activeElement;
    input.value = '';
    search();
    panel.showModal();
    input.focus();
  }
  opener.hidden = false;
  opener.addEventListener('click', open);
  panel.querySelector('[data-command-close]').addEventListener('click', () => panel.close());
  panel.addEventListener('close', () => {
    clearTimeout(start);
    pending?.abort();
    restoreFocus?.focus();
  });
  input.addEventListener('input', search);
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      open();
    }
  });
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const links = [...list.querySelectorAll('a[href]')];
    if (!links.length) return;
    event.preventDefault();
    const index = links.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? links.length - 1 : index - 1;
    (links[next] || input).focus();
  });
})();
