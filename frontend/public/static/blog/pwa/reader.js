/** 注册离线阅读、响应用户的保存及删除操作，并提供浏览器安装入口。
 * 页面通过固定消息格式通知 pwa/worker.js，更新消息字段时兼顾已安装的 Service Worker。
 */
(() => {
  const list = document.querySelector('[data-offline-list]');
  const status = document.querySelector('[data-offline-status]');
  const install = document.querySelector('[data-install]');
  if (!window.isSecureContext || !navigator.serviceWorker) {
    if (status) status.textContent = '通过 HTTPS 或本机地址访问，可启用离线阅读。';
    return;
  }

  const worker = navigator.serviceWorker.register('/offline-worker.js', {updateViaCache: 'none'})
    .then(() => navigator.serviceWorker.ready);
  // 先处理注册失败，避免普通页面加载时出现未处理的 Promise 拒绝。
  const registration = worker.catch(() => null);
  async function command(action, slug) {
    const active = (await registration)?.active;
    if (!active) throw new Error('离线阅读暂无法启用。');
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const deadline = setTimeout(() => {
        channel.port1.close();
        reject(new Error('离线操作超时，请重试。'));
      }, 15000);
      channel.port1.onmessage = ({data}) => {
        clearTimeout(deadline);
        channel.port1.close();
        if (data.error) reject(new Error(data.error));
        else resolve(data);
      };
      active.postMessage({action, slug}, [channel.port2]);
    });
  }

  const save = document.querySelector('[data-save-offline]');
  const feedback = document.querySelector('[data-save-offline-status]');
  if (save && feedback) {
    registration.then(active => { if (active) save.hidden = false; });
    save.addEventListener('click', async () => {
      save.disabled = true;
      feedback.textContent = '正在保存离线副本…';
      try {
        await command('save', save.dataset.saveOffline);
        feedback.textContent = '已保存。可在离线书架查看。';
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    });
  }

  async function showShelf() {
    if (!list || !status) return;
    try {
      const {rows} = await command('list');
      list.replaceChildren();
      status.textContent = rows.length ? '已保存 ' + rows.length + ' 篇文章。' : '尚未保存文章。';
      for (const row of rows) {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = row.href;
        link.textContent = row.title;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '移除';
        remove.setAttribute('aria-label', '移除离线副本 ' + row.title);
        remove.addEventListener('click', async () => {
          remove.disabled = true;
          try {
            await command('remove', row.slug);
            await showShelf();
          } catch (error) {
            status.textContent = error.message;
            remove.disabled = false;
          }
        });
        item.append(link, remove);
        list.append(item);
      }
    } catch (error) {
      status.textContent = error.message;
    }
  }
  void showShelf();

  if (!install) return;
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) {
    install.closest('[data-install-help]').hidden = true;
    return;
  }
  let pendingInstall;
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    pendingInstall = event;
    install.hidden = false;
  });
  install.addEventListener('click', async () => {
    if (!pendingInstall) return;
    await pendingInstall.prompt();
    pendingInstall = null;
    install.hidden = true;
  });
  window.addEventListener('appinstalled', () => { install.closest('[data-install-help]').hidden = true; });
})();
