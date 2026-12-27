/** 管理离线书架和显式保存的公开访客文章，不存储普通页面的响应。 */
const ASSETS = 'alexb-offline-assets-v4';
const SAVED = 'alexb-offline-articles-v1';
const SHELF = '/offline/';
const STATIC = new Set([
  SHELF,
  '/static/blog/palette.css',
  '/static/blog/theme.js',
  '/static/blog/yunqi/lake-960.webp',
  '/static/blog/yunqi/favicon.png',
  '/static/blog/yunqi/cormorant.woff2',
  '/static/blog/yunqi/ma-shan.woff2',
  '/static/blog/pwa/reader.css',
  '/static/blog/pwa/reader.js',
  '/static/blog/pwa/app.webmanifest',
  '/static/blog/pwa/icon-192.png',
  '/static/blog/pwa/icon-512.png',
]);

const anonymous = path => new Request(new URL(path, self.location.origin), {
  credentials: 'omit', cache: 'reload', redirect: 'error',
});
const articleKey = slug => '/offline/entry/' + encodeURIComponent(slug) + '/?mode=guest';
const validSlug = slug => typeof slug === 'string' && /^[\p{L}\p{M}\p{N}\p{Pc}-]{1,100}$/u.test(slug);
const publicSnapshot = response => response?.ok && !response.redirected && response.type === 'basic'
  && response.headers.get('X-AlexB-Offline') === 'public-v1'
  && response.headers.get('Content-Type')?.startsWith('text/html');
const asset = path => caches.match(path, {cacheName: ASSETS}).catch(() => undefined);

// 仅刷新已列出的书架资源。新版本部署保留读者先前手动保存的文章。
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(ASSETS);
    await cache.addAll([...STATIC].map(anonymous));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('alexb-offline-assets-') && name !== ASSETS) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

function navigationSlug(pathname, prefix) {
  if (!pathname.startsWith(prefix)) return '';
  try {
    const part = pathname.slice(prefix.length);
    const slug = part.endsWith('/') ? decodeURIComponent(part.slice(0, -1)) : '';
    return validSlug(slug) ? slug : '';
  } catch {
    return '';
  }
}

async function openReading(request, slug, snapshot) {
  const key = articleKey(slug);
  let fresh;
  try {
    fresh = await fetch(snapshot ? anonymous(key) : request);
  } catch {
    const old = await caches.match(key, {cacheName: SAVED}).catch(() => undefined);
    if (publicSnapshot(old)) return old;
    return new Response('当前离线，且此文章尚未保存。', {
      status: 503, headers: {'Content-Type': 'text/plain;charset=UTF-8'},
    });
  }
  if (fresh.status >= 500) {
    const old = await caches.match(key, {cacheName: SAVED}).catch(() => undefined);
    if (publicSnapshot(old)) return old;
  }
  try {
    if (snapshot || [404, 410].includes(fresh.status)) {
      const saved = await caches.open(SAVED);
      if ([404, 410].includes(fresh.status)) await saved.delete(key);
      else if (publicSnapshot(fresh) && await saved.match(key)) await saved.put(key, fresh.clone());
    }
  } catch {
    // 浏览器禁用本地存储或配额不足时，仍返回本次成功的网络响应。
  }
  return fresh;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.search && STATIC.has(url.pathname)) {
    event.respondWith(asset(url.pathname).then(cached => cached || fetch(anonymous(url.pathname))));
    return;
  }
  if (request.mode !== 'navigate') return;
  if (!url.search && url.pathname === '/') {
    event.respondWith(fetch(request).catch(async () => (await asset(SHELF)) || Response.error()));
    return;
  }
  const article = !url.search || url.search === '?mode=guest' ? navigationSlug(url.pathname, '/post/') : '';
  const snapshot = url.search === '?mode=guest' ? navigationSlug(url.pathname, '/offline/entry/') : '';
  if (article || snapshot) event.respondWith(openReading(request, article || snapshot, Boolean(snapshot)));
});

async function savedArticles(cache) {
  const rows = [];
  for (const request of await cache.keys()) {
    const url = new URL(request.url);
    const slug = navigationSlug(url.pathname, '/offline/entry/');
    if (!slug || url.origin !== self.location.origin || url.search !== '?mode=guest') continue;
    const response = await cache.match(request);
    if (!publicSnapshot(response)) continue;
    let title = slug;
    try { title = decodeURIComponent(response.headers.get('X-AlexB-Offline-Title') || slug); }
    catch { /* 旧副本缺少可解码标题时使用文章路径。 */ }
    rows.push({slug, title, href: articleKey(slug)});
  }
  return rows.reverse();
}

self.addEventListener('message', event => {
  const reply = event.ports[0];
  const {action, slug} = event.data || {};
  if (!reply || !['list', 'save', 'remove'].includes(action)) return;
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(SAVED);
      if (action === 'list') {
        reply.postMessage({rows: await savedArticles(cache)});
        return;
      }
      if (!validSlug(slug)) throw new Error('无效文章路径。');
      const key = articleKey(slug);
      if (action === 'remove') {
        await cache.delete(key);
      } else {
        const response = await fetch(anonymous(key));
        if (!publicSnapshot(response)) {
          if ([404, 410].includes(response.status)) await cache.delete(key);
          reply.postMessage({error: '文章暂无可保存的公开副本。'});
          return;
        }
        await cache.put(key, response);
      }
      reply.postMessage({ok: true});
    } catch {
      reply.postMessage({error: '离线副本操作失败，请检查网络及浏览器存储。'});
    }
  })());
});
