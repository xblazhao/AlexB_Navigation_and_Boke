import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {sql} from './sql.mjs';
import {sleep, waitUntil} from './e2e-clients.mjs';

export {sql, sleep, waitUntil};

export async function syncNow(local, options = {}) {
    const timeoutMs = options.timeoutMs || 45000;
    const res = await local.request('/local-api/sync/now?wait=1', {method: 'POST', json: {}, timeoutMs: timeoutMs + 5000});
    if (!res.ok) throw new Error(`本地立即同步请求失败 HTTP ${res.status}: ${res.text.slice(0, 300)}`);
    await waitUntil('本地同步周期完成', async () => {
        const s = await local.get('/local-api/sync/status');
        if (s.state === 'syncing') return false;
        if (s.state === 'error' || Number(s.errorCount || 0) > 0) return s;
        if (!options.allowPending && Number(s.pendingCount || 0) > 0) {
            // blocked 项不需要无限等待
            if (s.lastError) return s;
            return false;
        }
        return s;
    }, timeoutMs, 250);
    return local.get('/local-api/sync/status');
}

export async function listAllLocalNotes(local) {
    const map = new Map();
    for (const view of ['all', 'trash']) {
        const data = await local.get(`/local-api/notes?view=${view}&limit=500&offset=0`);
        for (const item of (data.items || data || [])) map.set(item.id, item);
    }
    return [...map.values()];
}

export async function findLocalNote(local, remoteType, remoteId) {
    const all = await listAllLocalNotes(local);
    return all.find(n => String(n.remoteType || '') === String(remoteType) && String(n.remoteId) === String(remoteId)) || null;
}

export async function getLocalNote(local, id) {
    const res = await local.get('/local-api/notes/' + encodeURIComponent(id));
    return res.note || res;
}

export async function getLocalDetail(local, id) {
    return local.get('/local-api/notes/' + encodeURIComponent(id));
}

export async function getRecords(local, type) {
    const res = await local.get(`/local-api/records?type=${encodeURIComponent(type)}&limit=500&offset=0`);
    return res.items || [];
}

/** 在隔离博客库中写入跨类型、跨关联的种子数据（在 Web 启动后、首次配对前执行）。 */
export async function seedBlogData(stack) {
    const tag = stack.runId;
    const slugs = {
        art: `e2e-${tag}-article`,
        note: `e2e-${tag}-note`,
        ref: `e2e-${tag}-ref-new`,
        refOld: `e2e-${tag}-ref-old`,
        lib: `e2e-${tag}-lib`,
        reading: `e2e-${tag}-reading`,
        trap: `e2e-${tag}-trap`
    };
    const q = sql;
    await stack.query(`
insert into blog_category(name, slug) values
  (${q('E2E架构分类')}, ${q('e2e-arch-' + tag)}),
  (${q('E2E阅读分类')}, ${q('e2e-read-' + tag)}),
  (${q('E2E知识分类')}, ${q('e2e-tech-' + tag)})
on conflict(slug) do nothing;
insert into blog_tag(name, slug) values
  (${q('E2E标签甲')}, ${q('e2e-tag-a-' + tag)}),
  (${q('E2E标签乙')}, ${q('e2e-tag-b-' + tag)})
on conflict(slug) do nothing;
insert into blog_librarybook(title, slug, author, reading_status, recommendation)
  values (${q('E2E 测试书目')}, ${q('e2e-book-' + tag)}, '测试作者', 'reading', '这是一段测试推荐语')
on conflict(slug) do nothing;
`);
    const cats = await stack.queryJson(`select id, slug from blog_category where slug in (${q('e2e-arch-' + tag)}, ${q('e2e-read-' + tag)}, ${q('e2e-tech-' + tag)})`);
    const tags = await stack.queryJson(`select id, slug from blog_tag where slug in (${q('e2e-tag-a-' + tag)}, ${q('e2e-tag-b-' + tag)})`);
    const book = (await stack.queryJson(`select id from blog_librarybook where slug=${q('e2e-book-' + tag)}`))[0];
    const catArch = cats.find(c => c.slug === 'e2e-arch-' + tag).id;
    const catRead = cats.find(c => c.slug === 'e2e-read-' + tag).id;
    const catTech = cats.find(c => c.slug === 'e2e-tech-' + tag).id;
    const tagA = tags.find(t => t.slug === 'e2e-tag-a-' + tag).id;
    const tagB = tags.find(t => t.slug === 'e2e-tag-b-' + tag).id;
    await stack.query(`insert into blog_site_category_binding(binding, category_id) values ('reading', ${catRead}) on conflict(binding) do update set category_id=excluded.category_id`);

    const linkToNote = `/post/${slugs.note}/`;
    const linkToOldRef = `/post/${slugs.refOld}/`;
    const artBody = [
        '# 文章 A 正文',
        '',
        `参考学习笔记：[笔记 B](${linkToNote})，以及参考旧别名：[知识条目 C](${linkToOldRef})。`,
        `绝对本站链接也有效：[自己不应自引用](/post/${slugs.art}/)。`,
        '',
        `![图片不是互链节点](/post/${slugs.trap}/)`,
        '```md',
        `[代码块里的链接不算](/post/${slugs.trap}/)`,
        '```',
        `外站同路径不算：[evil外站](https://evil.example.com/post/${slugs.trap}/)。`
    ].join('\n');

    await stack.query(`
insert into blog_post(title, slug, excerpt, body, kind, status, pinned, pinned_at, allow_comments, publish_at, updated, category_id, library_book_id) values
  (${q('E2E 公开文章 A')}, ${q(slugs.art)}, '文章 A 摘要', ${q(artBody)}, 'article', 'published', true, now(), true, now(), now(), ${catArch}, null),
  (${q('E2E 草稿笔记 B')}, ${q(slugs.note)}, '笔记 B 摘要', '# 学习笔记 B\n\n- [ ] 未完成的同步验收任务\n- [x] 已完成的任务\n', 'note', 'draft', false, null, true, now(), now(), ${catArch}, null),
  (${q('E2E 文章 C')}, ${q(slugs.ref)}, '知识条目摘要', ${q(`# 知识条目 C\n\n反向链接回 [文章 A](/post/${slugs.art}/)。\n`)}, 'article', 'published', false, null, true, now(), now(), ${catTech}, null),
  (${q('E2E 馆藏文章 D')}, ${q(slugs.lib)}, '馆藏摘要', '# 馆藏正文 D\n\n书目阅读笔记。', 'library', 'published', false, null, true, now(), now(), ${catRead}, ${book.id}),
  (${q('E2E 阅读栏目普通文章 E')}, ${q(slugs.reading)}, '阅读栏目摘要', '# 阅读栏目文章 E\n\n绑定分类下的非馆藏文章。', 'article', 'published', false, null, true, now(), now(), ${catRead}, null),
  (${q('E2E 防误判目标 F')}, ${q(slugs.trap)}, 'trap', '仅用于测试图片/代码链接不应算互链。', 'note', 'published', false, null, true, now(), now(), null, null);
insert into blog_postslug(slug, post_id)
  select slug, id from blog_post where slug like ${q('e2e-' + tag + '-%')}
on conflict(slug) do nothing;
insert into blog_postslug(slug, post_id) values (${q(slugs.refOld)}, (select id from blog_post where slug=${q(slugs.ref)})) on conflict(slug) do nothing;
`);
    const posts = await stack.queryJson(`select id, slug, kind, status from blog_post where slug like ${q('e2e-' + tag + '-%')}`);
    const bySlug = Object.fromEntries(posts.map(p => [p.slug, p.id]));
    await stack.query(`
insert into blog_post_tags(post_id, tag_id) values
  (${bySlug[slugs.art]}, ${tagA}), (${bySlug[slugs.art]}, ${tagB}), (${bySlug[slugs.note]}, ${tagB})
on conflict do nothing;
insert into blog_version(post_id, snapshot, created) values (
  ${bySlug[slugs.art]}, ${q(JSON.stringify({title: 'E2E 公开文章 A 旧标题', slug: slugs.art, excerpt: '旧摘要', body: '历史版本正文快照内容。', kind: 'article', category_id: catArch, library_book_id: null, pinned: false, allow_comments: true, tags: [tagA]}))}, now()
);
insert into blog_comment(name, email, body, status, created, post_id, parent_id) values
  ('待审读者', 'pending@example.com', 'E2E 待审核评论正文', 'pending', now(), ${bySlug[slugs.art]}, null),
  ('已通过读者', 'ok@example.com', 'E2E 已通过评论正文', 'approved', now(), ${bySlug[slugs.art]}, null);
`);
    await stack.query(`update blog_site set introduction=${q('# 关于我们（种子）\n\n这是隔离测试环境的关于正文。\n')}, name='E2E 测试博客' where id=1`);
    await stack.query(`update blog_link set name='E2E 种子友链' where id in (select id from blog_link where 1=0)`);
    await stack.query(`
insert into blog_page(title, slug, description, body, public, updated) values
  (${q('E2E 公开独立页')}, ${q('e2e-page-' + tag)}, '公开页面摘要', '# 公开独立页面正文\n', true, now()),
  (${q('E2E 私有独立页')}, ${q('e2e-private-page-' + tag)}, '私有页面摘要', '# 私有独立页面正文\n', false, now());
insert into blog_project(name, description, repository, demo_url, technology, "order", public, github) values
  (${q('E2E 公开项目')}, '公开项目描述', 'octocat/Hello-World', 'https://example.com/', 'Java, Vue', 1, true, '{}'::jsonb),
  (${q('E2E 私有项目')}, '私有项目描述', '', '', 'Node', 2, false, '{}'::jsonb);
insert into blog_link(name, url, description, "order") values (${q('E2E 友链 A')}, 'https://example.org/', '测试友链描述', 88);
`);

    const seriesSlug = 'e2e-series-' + tag.toLowerCase().replace(/[^a-z0-9-]/g, '');
    const emptySeriesSlug = 'e2e-empty-' + tag.toLowerCase().replace(/[^a-z0-9-]/g, '');
    const profile = {
        layout: 'B', modules: ['recent', 'explore'], rotation: 'manual',
        series: [
            {name: 'E2E 章节顺序专栏', slug: seriesSlug, intro: '测试草稿与公开章节按配置顺序排列', posts: [bySlug[slugs.note], bySlug[slugs.art], bySlug[slugs.ref]]},
            {name: 'E2E 空专栏', slug: emptySeriesSlug, intro: '空专栏也必须完整同步保留', posts: []}
        ]
    };
    const links = [{label: '示例开发站', url: 'https://developer.mozilla.org/', group: '开发', members: false, health: ''}];
    await stack.query(`
insert into blog_home_tools(id, links, search_mode, default_engine) values (1, ${q(JSON.stringify(links))}, 'both', 'baidu')
on conflict(id) do update set links=excluded.links, search_mode=excluded.search_mode, default_engine=excluded.default_engine;
insert into blog_home_profile(id, profile, mode_key, engine_key) values (1, ${q(JSON.stringify(profile))}, 'all', 'baidu')
on conflict(id) do update set profile=excluded.profile, mode_key=excluded.mode_key, engine_key=excluded.engine_key;
`);

    const blob = crypto.randomBytes(16).toString('hex');
    const driveDir = path.join(stack.blogDataDir, 'drive');
    fs.mkdirSync(driveDir, {recursive: true});
    const fileBytes = Buffer.from('E2E 网盘测试文件内容：本地笔记本与博客附件同步验证。\n', 'utf8');
    fs.writeFileSync(path.join(driveDir, blob), fileBytes);
    await stack.query(`insert into blog_drivefile(name, blob, size, created, share_token, share_until) values ('E2E 网盘种子.txt', '${blob}', ${fileBytes.length}, now(), null, null)`);

    const pages = await stack.queryJson(`select id, slug, public from blog_page where slug like ${q('e2e-%-' + tag)}`);
    const drive = (await stack.queryJson(`select id from blog_drivefile where blob='${blob}'`))[0];
    return {
        tag, slugs, catArch, catRead, catTech, tagA, tagB, bookId: book.id, seriesSlug, emptySeriesSlug,
        driveId: drive.id, pages, bySlug
    };
}
