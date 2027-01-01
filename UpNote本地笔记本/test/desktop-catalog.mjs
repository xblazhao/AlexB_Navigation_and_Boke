/** 从桌面端打开博客目录，验证分类和书目导航。 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMockBlogServer } from './mock-blog.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cache = path.join(root, 'desktop', 'cache');
const exe = path.join(root, 'AlexNote.Test.exe');
const resultFile = path.join(cache, `catalog-${process.pid}.txt`);
const mock = await createMockBlogServer();
const mediaPath = '/media/7b75bd06-6021-4a0d-9a88-58dabb91b121/';
let imageRequests = 0;
let imageAuthorization;

try {
  const [handleRequest] = mock.server.listeners('request');
  mock.server.removeListener('request', handleRequest);
  mock.server.on('request', (req, res) => {
    if (req.url !== mediaPath) return handleRequest(req, res);
    imageRequests++;
    imageAuthorization = req.headers.authorization;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
    res.end(png);
  });
  mock.seed('category', 11, { name: '同步测试分类', slug: 'catalog-check' });
  mock.seed('library_book', 12, { title: '同步测试书目', author: '测试作者', slug: 'shelf-check', reading_status: 'reading' });
  mock.seed('library_book', 13, { title: '只有书目', author: '演示', slug: 'empty-book', reading_status: 'planned' });
  const published = { status: 'published', publish_at: '2025-04-01T12:00:00.000Z' };
  mock.seed('post', 21, { ...published, kind: 'library', slug: 'library-check', title: '同步测试馆藏',
    category_id: 11, library_book_id: 12, body: '同步测试馆藏正文' });
  mock.seed('post', 22, { ...published, kind: 'reference', slug: 'knowledge-check', title: '归档阅读指南',
    category_id: 11, body: `归档阅读指南正文\n\n![示意图](${mediaPath})` });
  mock.seed('post', 23, { ...published, kind: 'note', slug: 'note-check', title: '同步测试笔记', body: '同步测试笔记正文' });
  mock.seed('post', 24, { ...published, kind: 'article', slug: 'article-check', title: '同步测试文章',
    body: '链接 [阅读指南](/post/knowledge-check/)' });
  mock.seed('page', 25, { slug: 'page-check', title: '同步测试页面', body: '同步测试页面正文', public: false });
  mock.seed('site', 1, { name: '测试博客', introduction: '同步测试简介', reading_category_id: 11 });
  mock.seed('home_tools', 1, { series: [{ slug: 'series-check', name: '同步测试专栏', post_ids: [21, 22] }] });

  const child = spawn(exe, [], {
    cwd: root,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      ALEXNOTE_TEST_BLOG_URL: mock.url,
      ALEXNOTE_TEST_BLOG_TOKEN: mock.token,
      ALEXNOTE_TEST_BLOG_RESULT: resultFile,
    },
  });
  const timeout = setTimeout(() => child.kill(), 45000);
  try {
    const exit = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    assert.equal(exit, 0);
    const result = await fs.readFile(resultFile, 'utf8');
    assert.equal(result, 'catalog-ok');
    assert.equal(mock.state.mutationRequestCount, 4, '浏览目录、编辑或保存产生了额外的上传请求');
    assert.equal([...mock.entities.values()].filter(item=>item.type==='category' && item.data.name==='读书方法').length,1);
    const authored = [...mock.entities.values()].filter(item=>item.type==='post' && item.data.title==='如何写好一篇读书笔记');
    assert.equal(authored.length, 1);
    assert.equal(authored[0].data.category_id, 11);
    assert.equal(authored[0].data.kind, 'note');
    assert.equal(authored[0].data.library_book_id, null);
    assert.equal(authored[0].data.status, 'published');
    assert.match(authored[0].data.body,/稍后补充参考资料。/);
    assert.ok(imageRequests > 0);
    assert.equal(imageAuthorization, undefined);
    console.log('通过单窗口导航、同步与配对、图书馆、专栏、知识图谱、预览、模板、导出、附件、冲突保护、分类投稿、草稿转公开和原文更新测试');
  } finally {
    clearTimeout(timeout);
    await fs.rm(resultFile, { force: true });
  }
} finally {
  await mock.close();
}
