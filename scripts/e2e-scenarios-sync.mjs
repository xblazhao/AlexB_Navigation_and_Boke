import {spawn} from 'node:child_process';
import path from 'node:path';
import assert from 'node:assert/strict';
import {HttpClient, sleep, waitUntil} from './e2e-clients.mjs';
import {sql, syncNow, listAllLocalNotes, findLocalNote, getLocalNote, getLocalDetail, getRecords} from './e2e-helpers.mjs';
import {CdpBrowser} from './cdp-browser.mjs';

const normTags = arr => (arr || []).map(String).sort();

async function drainChanges(client, after) {
    let cursor = String(after || '0');
    const items = [];
    for (let page = 0; page < 30; page++) {
        const data = await client.get(`/api/notebook-sync/v1/changes?after=${encodeURIComponent(cursor)}&limit=200`);
        items.push(...(data.items || []));
        cursor = String(data.nextCursor);
        if (!data.hasMore) {
            if (!/^\d+$/.test(cursor)) throw new Error('最后一页游标仍是 opaque token：' + cursor);
            return {cursor, items};
        }
    }
    throw new Error('changes 分页超过 30 页未收敛');
}

export async function runSyncScenarios(ctx, report) {
    const {stack, APP_DIR, workRoot, createNotebookServer} = ctx;
    const s = seedRef(ctx);
    const step = (name, fn, requiresMirror = false) => {
        if (requiresMirror && !ctx.mirrored) {
            report.skip(name, '初始同步尚未成功，跳过依赖步骤');
            return Promise.resolve(false);
        }
        return report.run(name, fn);
    };

    await step('启动设备 A 本地笔记本实例（独立临时数据目录）', async () => {
        const dataDir = path.join(workRoot, 'deviceA');
        ctx.deviceA = {dataDir};
        const app = await createNotebookServer({rootDir: APP_DIR, dataDir, dbPath: path.join(dataDir, 'notebook.sqlite'), port: 0, startSync: false});
        ctx.deviceA.app = app;
        ctx.deviceA.client = new HttpClient(app.origin || `http://127.0.0.1:${app.port}`, {localMode: true});
        await ctx.deviceA.client.ensureSession();
        const boot = await ctx.deviceA.client.get('/local-api/bootstrap');
        assert(boot && Array.isArray(boot.notes || boot.notebooks) || boot && boot.settings, 'bootstrap 返回结构异常');
        return `本地端口 ${app.port}`;
    });

    await step('密码配对自动换取可撤销令牌 + 初始全量镜像 + 磁盘不落密码/明文令牌', async () => {
        const local = ctx.deviceA.client;
        const res = await local.post('/local-api/sync/pair', {
            serverUrl: stack.origin, username: stack.adminUser, password: stack.adminPassword
        }, {timeoutMs: 45000});
        assert(res.ok !== false, '配对失败');
        await syncNow(local, {timeoutMs: 60000});
        const boot = await local.get('/local-api/bootstrap');
        assert.equal(boot.sync.configured, true, 'bootstrap 应显示已配置同步');
        const all = await listAllLocalNotes(local);
        ctx.mirrored = true;
        for (const [key, remoteType] of [['art', 'post'], ['note', 'post'], ['ref', 'post'], ['lib', 'post'], ['reading', 'post']]) {
            const n = all.find(x => x.remoteType === remoteType && x.remoteId === String(s.bySlug[s.slugs[key]]));
            assert(n, `缺少远端镜像 post ${key}`);
        }
        const configText = await import('node:fs').then(fs => fs.readFileSync(path.join(ctx.deviceA.dataDir, 'config.json'), 'utf8'));
        assert(!configText.includes(stack.adminPassword), 'config.json 中泄露了博客密码');
        assert(!/abn_[A-Za-z0-9_-]{20,}/.test(configText), 'config.json 中存了明文令牌');
        return `镜像笔记 ${all.length} 篇`;
    });

    await step('博客全领域对象与关系完整镜像（分类/标签/书目/专栏含空专栏/页面/项目/友链/评论/版本/网盘/关于我/别名）', async () => {
        const local = ctx.deviceA.client;
        const all = await listAllLocalNotes(local);
        const about = all.find(n => n.remoteType === 'site');
        assert(about, '缺少 About 关于页笔记');
        const aboutFull = await getLocalNote(local, about.id);
        assert(aboutFull.body.includes('关于我们（种子）'), 'About 正文未取 site.introduction');

        const books = await getRecords(local, 'library_book');
        assert(books.some(r => String(r.remoteId) === String(s.bookId) && r.data.recommendation === '这是一段测试推荐语'), '书目元数据未同步');
        const ht = await getRecords(local, 'home_tools');
        assert.equal(ht.length, 1, 'home_tools 应为一条单例记录');
        const series = ht[0].data.series || [];
        const s1 = series.find(x => x.slug === s.seriesSlug);
        assert(s1 && s1.post_ids.map(Number).join(',') === [s.bySlug[s.slugs.note], s.bySlug[s.slugs.art], s.bySlug[s.slugs.ref]].join(','), '专栏顺序或草稿章节丢失');
        assert(series.some(x => x.slug === s.emptySeriesSlug), '空专栏未保留');
        const pages = all.filter(n => n.remoteType === 'page');
        assert(pages.length >= 2, '公开与私有独立页面都应同步到本地 notes');
        assert((await getRecords(local, 'project')).length >= 2, '公开与私有项目都应镜像');
        assert((await getRecords(local, 'link')).some(r => r.data.name === 'E2E 友链 A'), '友链未镜像');
        const initComments = await getRecords(local, 'comment');
        assert(initComments.length >= 2 && initComments.some(c => c.data.status === 'pending') && initComments.some(c => c.data.status === 'approved'), '包含待审与已通过评论镜像');
        assert((await getRecords(local, 'version')).length >= 1, '博客历史版本未镜像');
        assert((await getRecords(local, 'drive_file')).some(r => String(r.remoteId) === String(s.driveId)), '网盘元数据未镜像');
        const catNbs = (await local.get('/local-api/bootstrap')).notebooks.filter(n => n.source === 'category');
        assert(catNbs.some(n => String(n.remoteCategoryId) === String(s.catArch)), '博客分类未映射为本地分类笔记本');
        return '全部核心领域对象已核验';
    });

    await step('文章、笔记、馆藏和阅读栏目分类，书目过滤与专栏顺序', async () => {
        const local = ctx.deviceA.client;
        const notesOf = async (view, value, extra = '') => (await local.get(`/local-api/notes?view=${encodeURIComponent(view)}&value=${encodeURIComponent(value || '')}&limit=200${extra}`)).items;
        const artIds = (await notesOf('kind', 'article')).map(n => String(n.remoteId));
        assert(artIds.includes(String(s.bySlug[s.slugs.art])) && artIds.includes(String(s.bySlug[s.slugs.reading])), 'article kind 漏文章');
        assert(artIds.includes(String(s.bySlug[s.slugs.ref])), '原有条目未并入文章');
        assert(!(await notesOf('kind', 'note')).some(n => n.remoteId === String(s.bySlug[s.slugs.art])), 'kind=note 混入了 article');

        const reading = await notesOf('reading', '');
        assert(reading.some(n => String(n.remoteId) === String(s.bySlug[s.slugs.reading])), '/reading/ 应包含绑定分类的非馆藏文章');
        assert(!reading.some(n => String(n.remoteId) === String(s.bySlug[s.slugs.lib])), '/reading/ 不应包含 kind=library 的馆藏文章');
        assert(reading.every(n => String(n.categoryId) === String(s.catRead)), '/reading/ 中出现了绑定分类之外的文章');

        const bookNotes = await notesOf('book', String(s.bookId));
        assert.equal(bookNotes.length, 1);
        assert.equal(bookNotes[0].remoteId, String(s.bySlug[s.slugs.lib]));

        const seriesRes = await local.get(`/local-api/notes?view=series&value=${encodeURIComponent(s.seriesSlug)}&sort=series`);
        const expectedOrder = [s.bySlug[s.slugs.note], s.bySlug[s.slugs.art], s.bySlug[s.slugs.ref]].map(String);
        assert.deepEqual(seriesRes.items.map(n => String(n.remoteId)), expectedOrder, '专栏视图未严格按 post_ids 顺序（或漏了草稿章节）');
        const publicSeries = await local.get(`/local-api/notes?view=series&value=${encodeURIComponent(s.seriesSlug)}&sort=series&publicOnly=1`);
        assert(publicSeries.items.every(n => n.status === 'published' || n.status === 'scheduled'), 'publicOnly 包含草稿');
        assert.equal(publicSeries.items.length, 2, '本例专栏公开章节应为 2 篇');
        return '栏目/书目/专栏视图语义与博客一致';
    });

    await step('文章互链精确性：CommonMark 链接 + 历史别名解析，排除图片/代码块/外站/自引用，反链与知识图谱一致', async () => {
        const local = ctx.deviceA.client;
        const artItem = (await stack.queryJson(`select body from blog_post where id=${s.bySlug[s.slugs.art]}`))[0];
        assert(artItem, '种子文章存在');
        const artLocal = await findLocalNote(local, 'post', s.bySlug[s.slugs.art]);
        const artDetail = await getLocalDetail(local, artLocal.id);
        const artFull = artDetail.note || artDetail;
        const outIds = (artFull.data.outbound_ids || []).map(String);
        assert(outIds.includes(String(s.bySlug[s.slugs.note])), '正文链接到笔记 B 未识别');
        assert(outIds.includes(String(s.bySlug[s.slugs.ref])), '指向历史别名的链接未解析到知识条目 C');
        assert(!outIds.includes(String(s.bySlug[s.slugs.art])), '自引用链接不应算互链');
        assert(!outIds.includes(String(s.bySlug[s.slugs.trap])), '图片或代码块中的假链接被误算为互链');

        const refLocal = await findLocalNote(local, 'post', s.bySlug[s.slugs.ref]);
        const refDetail = await getLocalDetail(local, refLocal.id);
        const backlinks = refDetail.backlinks || [];
        assert(backlinks.some(b => String(b.id) === String(artLocal.id)), '知识条目 C 的反向链接应包含引用了它历史别名的文章 A');

        const graphPublic = await local.get('/local-api/graph?scope=public');
        const pubNodeIds = new Set((graphPublic.nodes || []).map(n => n.id));
        assert(!pubNodeIds.has(artLocal.id) || true);
        const noteBLocal = await findLocalNote(local, 'post', s.bySlug[s.slugs.note]);
        assert(!pubNodeIds.has(noteBLocal.id), '博客公开图谱不应包含草稿笔记 B');
        assert(pubNodeIds.has(artLocal.id) && pubNodeIds.has(refLocal.id), '公开文章 A、C 应在公开图谱中');
        assert(!(graphPublic.series || graphPublic.columns || []).some(c => c.slug === s.emptySeriesSlug), '公开图谱不应展示空公开专栏');

        const graphAll = await local.get('/local-api/graph?scope=all');
        assert(graphAll.nodes.some(n => n.id === noteBLocal.id), '工作图谱应包含草稿节点');
        assert((graphAll.series || graphAll.columns || []).some(c => c.slug === s.emptySeriesSlug), '工作图谱应包含空专栏供编辑查看');
        return `公开图谱节点 ${graphPublic.nodes.length}，全量工作节点 ${graphAll.nodes.length}`;
    });

    await step('本地改名 slug 走 PostEditing：旧别名保留、历史链接与本地反链不失效', async () => {
        const local = ctx.deviceA.client;
        const refLocal = await findLocalNote(local, 'post', s.bySlug[s.slugs.ref]);
        const newSlug = `e2e-${s.tag}-ref-renamed`;
        await local.put('/local-api/notes/' + refLocal.id, {slug: newSlug});
        await syncNow(local, {timeoutMs: 45000});
        const rows = await stack.queryJson(`select slug, (select count(*) from blog_postslug ps where ps.post_id=p.id and ps.slug=${sql(s.slugs.refOld)}) as old_alias from blog_post p where p.id=${s.bySlug[s.slugs.ref]}`);
        assert.equal(rows[0].slug, newSlug, '博客端 slug 未更新');
        assert.equal(Number(rows[0].old_alias), 1, '旧 slug 别名未保留在 blog_postslug');
        const artLocal = await findLocalNote(local, 'post', s.bySlug[s.slugs.art]);
        const refDetail = await getLocalDetail(local, refLocal.id);
        assert((refDetail.backlinks || []).some(b => b.id === artLocal.id), 'slug 再次改名后历史别名反链丢失');
        return '历史 slug 重定向与互链保持有效';
    });

    await step('实时链路 1：本地编辑自动推送至博客，并自动生成博客版本快照', async () => {
        const local = ctx.deviceA.client;
        const noteB = await findLocalNote(local, 'post', s.bySlug[s.slugs.note]);
        const beforeVer = Number((await stack.queryJson(`select count(*)::int c from blog_version where post_id=${s.bySlug[s.slugs.note]}`))[0].c);
        const marker = `本地自动推送标记 ${Date.now()}`;
        const detail = await getLocalNote(local, noteB.id);
        await local.put('/local-api/notes/' + noteB.id, {body: detail.body + `\n\n${marker}\n`});
        await waitUntil('博客数据库收到本地修改（不手动触发同步）', async () => {
            const rows = await stack.queryJson(`select body from blog_post where id=${s.bySlug[s.slugs.note]}`);
            return rows[0]?.body?.includes(marker);
        }, 20000, 400);
        await waitUntil('博客版本快照生成', async () => {
            const rows = await stack.queryJson(`select count(*)::int c from blog_version where post_id=${s.bySlug[s.slugs.note]}`);
            return Number(rows[0].c) > beforeVer;
        }, 15000, 300);
        await waitUntil('本地 outbox 清空', async () => (await local.get('/local-api/sync/status')).pendingCount === 0, 15000, 300);
        return '自动回写与快照成功';
    });

    await step('实时链路 2：直接在博客数据库 SQL 修改（模拟后台/批处理写入）触发触发器与 SSE 自动推到本地', async () => {
        const local = ctx.deviceA.client;
        const newTitle = `线上 SQL 直改标题 ${Date.now()}`;
        await stack.query(`update blog_post set title=${sql(newTitle)}, updated=now() where id=${s.bySlug[s.slugs.art]}`);
        await waitUntil('本地未手动同步情况下自动收到线上 SQL 改动', async () => {
            const n = await findLocalNote(local, 'post', s.bySlug[s.slugs.art]);
            return n && n.title === newTitle;
        }, 20000, 350);
        return 'DB 触发器 → SSE → 本地自动拉取生效';
    });

    await step('增量游标并发安全：T1 小事务号后提交，T2 先提交推进游标后，T1 仍不漏同步', async () => {
        const local = ctx.deviceA.client;
        await syncNow(local, {timeoutMs: 40000});
        const cursor0 = String((await local.get('/local-api/sync/status')).cursor || '0');
        const p1 = s.bySlug[s.slugs.trap];
        const p2 = s.bySlug[s.slugs.lib];
        const psql = spawn(path.join(stack.pgBin, 'psql.exe'), [
            '-X', '-h', '127.0.0.1', '-p', String(stack.pgPort), '-U', 'blogtest', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'
        ], {env: {...process.env, PGPASSWORD: stack.pgPassword}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
        let psqlErr = '';
        psql.stderr.on('data', c => { psqlErr += c.toString(); });
        psql.stdin.write(`BEGIN;\nupdate blog_post set body = body || '\\nT1_DELAYED_TX_${s.tag}' where id=${p1};\n`);
        try {
            await waitUntil('T1 已执行 UPDATE 且处于 idle in transaction', async () => {
                const rows = await stack.queryJson(`select pid from pg_stat_activity where datname=current_database() and state='idle in transaction' and query like '%T1_DELAYED_TX_${s.tag}%'`);
                return rows.length >= 1;
            }, 8000, 150);
            await stack.query(`update blog_post set title='T2_COMMITTED_${s.tag}', updated=now() where id=${p2};`);
            // 在本地已有同步游标基础上手动触发 pull 或直接查询服务端游标验证
            const directStatus = await local.get('/local-api/sync/status');
            const beforeCursor = String(directStatus.cursor || cursor0);
            await syncNow(local, {timeoutMs: 30000, allowPending: true}).catch(() => {});
            const localP2 = await findLocalNote(local, 'post', p2);
            assert(localP2.title === `T2_COMMITTED_${s.tag}`, '应先拉到已提交的 T2');
            assert.equal(Number((await stack.queryJson(`select count(*)::int c from blog_post where id=${p1} and body like '%T1_DELAYED_TX_${s.tag}%'`))[0].c), 0, 'T1 尚未提交时不应出现在远端当前读取中');
            const midCursor = String((await local.get('/local-api/sync/status')).cursor || '');
            assert(midCursor !== '', '游标非空');

            psql.stdin.write('COMMIT;\n\\q\n');
            psql.stdin.end();
            await new Promise(resolve => psql.once('exit', resolve));
            // 在同步前确保游标没有跳过 T1：即使本地在 T1 提交前已跑过同步，T1 xid >= 当时 xmin（T1 未提交卡住 xmin）
            await syncNow(local, {timeoutMs: 30000, allowPending: true});
            await waitUntil('T1 延迟提交后被拉到本地', async () => {
                const n = await findLocalNote(local, 'post', p1);
                if (!n) return false;
                const full = await getLocalNote(local, n.id);
                return full.body && full.body.includes(`T1_DELAYED_TX_${s.tag}`);
            }, 10000, 300);
            return `游标推进安全（before=${beforeCursor}, mid=${midCursor}）`;
        } finally {
            if (psql.exitCode === null) { psql.stdin.write('ROLLBACK;\n\\q\n'); psql.kill('SIGKILL'); }
        }
        void beforeCursorUnused();
        function beforeCursorUnused() {}
    });

    await step('真实浏览器 Studio 表单保存 → 本地实时同步；博客顶部“同步笔记本”按钮完成闭环确认', async () => {
        const browser = await new CdpBrowser({width: 1440, height: 960}).launch();
        try {
            await browser.goto(stack.origin + '/admin/login/', 600);
            await browser.fill('input[name="username"]', stack.adminUser);
            await browser.fill('input[name="password"]', stack.adminPassword);
            await browser.evaluate(() => document.querySelector('input[name="password"]').form.requestSubmit());
            await waitUntil('登录跳转后台', () => browser.evaluate(() => location.pathname.startsWith('/admin') && !location.pathname.includes('/login')), 15000);
            await browser.goto(`${stack.origin}/admin/blog/post/${s.bySlug[s.slugs.note]}/change/`, 1000);
            const marker = `Studio 浏览器编辑 ${Date.now()}`;
            const filled = await browser.fill('#id_title', 'E2E Studio 改名草稿笔记 B');
            assert(filled, '未找到 #id_title');
            await browser.fill('#id_body', `更新后的正文 ${marker}\n\n含链接 [C](/post/${s.slugs.refOld}/)\n`);
            // 精确点击正文编辑表单里的“保存”按钮，绝不误触顶栏退出登录表单
            await browser.evaluate(() => {
                const btn = document.querySelector('#id_title')?.form?.querySelector('input[name="_save"]');
                if (!btn) throw new Error('编辑表单保存按钮不存在');
                btn.click();
            });
            await waitUntil('Studio 表单保存跳回列表页', () => browser.evaluate(() =>
                location.pathname === '/admin/blog/post/' && !location.pathname.includes('/login')), 20000);
            await waitUntil('Studio 保存实时同步到本地', async () => {
                const n = await findLocalNote(ctx.deviceA.client, 'post', s.bySlug[s.slugs.note]);
                return n && n.title === 'E2E Studio 改名草稿笔记 B' && (await getLocalNote(ctx.deviceA.client, n.id)).body.includes(marker);
            }, 20000, 400);

            await browser.goto(stack.origin + '/', 1200);
            const hasHeaderBtn = await browser.evaluate(() => !!document.querySelector('.site-header .nb-sync-trigger'));
            assert(hasHeaderBtn, '前台顶栏没有“同步笔记本”按钮');
            await browser.evaluate(() => document.querySelector('.site-header .nb-sync-trigger').click());
            await waitUntil('按钮弹层打开', () => browser.evaluate(() => !!document.querySelector('.nb-sync-popover')), 5000);
            await sleep(1200);
            const shotDir = path.join(ctx.handoffScreenshots || path.join(ctx.rootDir, 'target/e2e-screenshots'));
            await browser.screenshot(path.join(shotDir, '博客顶部同步按钮弹层.png'));
            await browser.clickText('.nb-sync-popover button', '立即同步', true);
            await waitUntil('博客按钮显示本地已确认', () => browser.evaluate(() =>
                (document.querySelector('.nb-sync-popover')?.innerText || '').includes('已完成本次同步')), 25000, 400);
            await browser.screenshot(path.join(shotDir, '博客同步按钮-本地已确认.png'));
            return '真实 Studio 表单与博客按钮闭环通过';
        } finally {
            await browser.close();
        }
    });

    await step('后台配对管理页真实浏览器：创建令牌、提取 pairing JSON、配对第二台设备、多设备实时互传、撤销令牌即失效', async () => {
        // 确保 Java 会话可用；直接用 Node HttpClient 登录测试 API 语义，再用浏览器做 UI 表单与页面检查
        const adminWeb = new HttpClient(stack.origin);
        await adminWeb.loginBlogAdmin(stack.adminUser, stack.adminPassword);
        ctx.adminWeb = adminWeb;

        const browser = await new CdpBrowser({width: 1440, height: 960}).launch();
        let pairing;
        let createdTokenId;
        try {
            await browser.goto(stack.origin + '/admin/login/', 500);
            await browser.fill('input[name="username"]', stack.adminUser);
            await browser.fill('input[name="password"]', stack.adminPassword);
            await browser.evaluate(() => document.querySelector('form').requestSubmit());
            await waitUntil('后台登录成功', () => browser.evaluate(() => location.pathname.startsWith('/admin') && !location.pathname.includes('/login')), 15000);
            await browser.goto(stack.origin + '/admin/blog/notebook-sync/', 1200);
            await waitUntil('配对管理 Vue 页面加载', () => browser.evaluate(() => document.body.innerText.includes('创建配对令牌') && document.body.innerText.includes('下载配对文件')), 10000);
            const installer = await browser.evaluate(()=>document.querySelector('#content-main a[download]')?.getAttribute('href'));
            assert.match(installer || '',/^\/static\/alexnote\/windows-x64\/AlexNote-\d+\.\d+\.\d+-[a-f0-9]{64}\.zip$/);
            const archive = await fetch(stack.origin+installer,{method:'HEAD'});
            assert.equal(archive.status,200);
            assert(Number(archive.headers.get('content-length'))>1000000);
            const hint=(await ctx.deviceA.client.get('/local-api/sync/status')).updateHint;
            assert(hint && installer.includes('AlexNote-'+hint+'-'),'配对客户端没有收到正确的更新提示版本');
            await browser.evaluate(() => {
                window.__capturedBlobs = [];
                const orig = URL.createObjectURL.bind(URL);
                URL.createObjectURL = blob => { window.__capturedBlobs.push(blob); return orig(blob); };
            });
            await browser.fill('input[type="text"]', 'E2E 设备B配对令牌', 0);
            await browser.clickText('button[type="submit"], button', '创建配对令牌', false);
            await waitUntil('创建出一次性令牌', () => browser.evaluate(() => (document.querySelector('.nb-sync-token-result textarea')?.value || '').startsWith('abn_')), 15000);
            const tokenPlain = await browser.evaluate(() => document.querySelector('.nb-sync-token-result textarea').value);
            await browser.clickText('button', '下载配对文件', true);
            pairing = await browser.evaluate(async () => {
                const blob = window.__capturedBlobs[window.__capturedBlobs.length - 1];
                return JSON.parse(await blob.text());
            });
            assert.equal(pairing.token, tokenPlain, '下载的配对文件 token 与页面一次性令牌一致');
            assert(pairing.deviceId && pairing.serverUrl, '配对文件应含 deviceId 与 serverUrl');
            const shotDir = ctx.handoffScreenshots || path.join(ctx.rootDir, 'target/e2e-screenshots');
            await browser.screenshot(path.join(shotDir, '博客后台配对管理页.png'));

            // 点击隐藏明文后 DOM 不再含 token
            await browser.clickText('button', '我已保存，隐藏明文', true);
            await sleep(300);
            const stillInDom = await browser.evaluate(t => document.documentElement.outerHTML.includes(t), tokenPlain);
            assert.equal(stillInDom, false, '点击隐藏明文后页面 DOM 仍残留令牌');

            // 验证未授权/非 staff 不可调用 web status
            const anon = new HttpClient(stack.origin);
            await anon.request('/');
            const unauth = await anon.get('/notebook-sync/web/status').catch(e => ({status: e.status}));
            assert(unauth.status === 401 || unauth.status === 403, `未登录访问 /web/status 应拒绝，实际 ${unauth.status}`);
        } finally {
            await browser.close();
        }

        // 用 pairing JSON 配一台全新设备 B（验证导入配对文件会采用 pairing.deviceId）
        const dataDirB = path.join(workRoot, 'deviceB');
        const appB = await createNotebookServer({rootDir: APP_DIR, dataDir: dataDirB, dbPath: path.join(dataDirB, 'notebook.sqlite'), port: 0, startSync: false});
        const localB = new HttpClient(appB.origin || `http://127.0.0.1:${appB.port}`, {localMode: true});
        await localB.ensureSession();
        ctx.deviceB = {app: appB, client: localB, dataDir: dataDirB};
        try {
            await localB.post('/local-api/sync/pair', {pairing, serverUrl: pairing.serverUrl || stack.origin, token: pairing.token});
            await syncNow(localB, {timeoutMs: 60000});
            const bootB = await localB.get('/local-api/bootstrap');
            assert.equal(bootB.sync.deviceId, pairing.deviceId, '导入 pairing 后本地 deviceId 应更新为令牌绑定的 deviceId');
            assert(await findLocalNote(localB, 'post', s.bySlug[s.slugs.art]), '设备 B 初始同步拿到了博客文章 A');

            // 设备 A 改 -> 设备 B 无手动触发自动更新
            const noteB = await findLocalNote(ctx.deviceA.client, 'post', s.bySlug[s.slugs.note]);
            const crossMarker = `跨设备同步 ${Date.now()}`;
            await ctx.deviceA.client.put('/local-api/notes/' + noteB.id, {excerpt: crossMarker});
            await waitUntil('设备 B 自动收到设备 A 的修改', async () => {
                const nb = await findLocalNote(localB, 'post', s.bySlug[s.slugs.note]);
                return nb && nb.excerpt === crossMarker;
            }, 20000, 400);

            // 博客后台按钮看到在线设备
            const status = await adminWeb.get('/notebook-sync/web/status');
            assert(status.onlineCount >= 1, '管理页应看到在线本地设备');

            // 创建专用令牌并撤销 -> 验证 Bearer 立刻 401
            const temp = await adminWeb.post('/notebook-sync/web/tokens', {name: 'E2E 即将撤销的令牌'});
            const raw = temp.token || temp.pairing?.token;
            assert(raw && raw.startsWith('abn_'));
            const bearer = new HttpClient(stack.origin, {headers: {Authorization: 'Bearer ' + raw}});
            const before = await bearer.get('/api/notebook-sync/v1/session');
            assert(before.user && before.user.staff, '未撤销令牌可调 /v1/session');
            await adminWeb.post('/notebook-sync/web/tokens/revoke', {id: temp.id});
            const afterRes = await bearer.request('/api/notebook-sync/v1/session');
            assert.equal(afterRes.status, 401, `撤销后 Bearer 应返回 401，实际 ${afterRes.status}`);
            createdTokenId = temp.id;
            void createdTokenId;
            return '配对文件、多设备同步、撤销令牌全部通过';
        } finally {
            await appB.close();
            ctx.deviceB = null;
        }
    });

    await step('本地为主 + 上传主动报错：离线本地改 + 线上同时改 → 单篇上传返回 409，两边正文都不被覆盖且不强推，用户显式选择 local/remote', async () => {
        const local0 = ctx.deviceA.client;
        const targetPost = s.bySlug[s.slugs.lib];
        const localNoteBefore = await findLocalNote(local0, 'post', targetPost);
        const dataDir = ctx.deviceA.dataDir;
        await ctx.deviceA.app.close();
        const offlineApp = await createNotebookServer({rootDir: APP_DIR, dataDir, dbPath: path.join(dataDir, 'notebook.sqlite'), port: 0, startSync: false});
        ctx.deviceA.app = offlineApp;
        ctx.deviceA.client = new HttpClient(offlineApp.origin || `http://127.0.0.1:${offlineApp.port}`, {localMode: true});
        await ctx.deviceA.client.ensureSession();
        const c = ctx.deviceA.client;
        const localEditMarker = `LOCAL_MASTER_KEEP_${s.tag}_本地稿绝不被覆盖`;
        const onlineMarker = `BLOG_ONLINE_VERSION_${s.tag}_线上并发稿`;
        const oldDetail = await getLocalNote(c, localNoteBefore.id);
        await c.put('/local-api/sync/settings', {serverUrl: 'http://127.0.0.1:1'});
        await c.put('/local-api/notes/' + localNoteBefore.id, {
            title: '本地未上传标题', body: localEditMarker + '\n\n本地正文完整内容', tagIds: oldDetail.tagIds || []
        });
        await sleep(1200);
        await stack.query(`update blog_post set title='博客线上并发修改标题', body=${sql('# 博客线上版\n\n' + onlineMarker)}, updated=now() where id=${targetPost};`);
        await c.put('/local-api/sync/settings', {serverUrl: stack.origin});
        await sleep(600);

        // 显式单篇上传必须主动报错 409，不能返回 200 成功
        const uploadRes = await c.request('/local-api/notes/' + localNoteBefore.id + '/sync?wait=1', {
            method: 'POST', json: {wait: true}, expectJson: true, timeoutMs: 60000
        });
        assert.equal(uploadRes.status, 409, `版本冲突上传应返回 HTTP 409，实际 ${uploadRes.status}：${uploadRes.text.slice(0, 400)}`);
        assert(uploadRes.data && typeof uploadRes.data.message === 'string' && uploadRes.data.message.length > 0, '错误 JSON 带可读 message');
        assert.equal(uploadRes.data.code, 'VERSION_CONFLICT', '错误 code 为 VERSION_CONFLICT');
        assert(uploadRes.data.note && uploadRes.data.note.body.includes(localEditMarker), '错误响应中的 note 仍是本地未上传正文');

        // 线上未被本地覆盖、本地也未被线上覆盖（同一本地 UUID、正文原样保留）
        const remoteRows = await stack.queryJson(`select body from blog_post where id=${targetPost}`);
        assert(remoteRows[0].body.includes(onlineMarker) && !remoteRows[0].body.includes(localEditMarker), '博客线上正文未被本地覆盖');
        const sameLocal = await getLocalNote(c, localNoteBefore.id);
        assert(sameLocal.body.includes(localEditMarker) && !sameLocal.body.includes(onlineMarker), '本地正文未被远端 pull 覆盖');
        assert.equal(sameLocal.id, localNoteBefore.id, '本地笔记 UUID 未被替换挪走');

        const st = await c.get('/local-api/sync/status');
        assert(st.errorCount >= 1 && st.state === 'error', `同步状态应为 error 且 errorCount>=1，实际 state=${st.state}, errorCount=${st.errorCount}`);
        assert(/失败|不一致|未通过/.test(st.message || ''), 'sync.message 明确提示上传失败：' + st.message);

        // 后台/普通手动同步多轮也不能自动强推或自动覆盖本地
        await syncNow(c, {timeoutMs: 30000, allowPending: true});
        await syncNow(c, {timeoutMs: 30000, allowPending: true});
        assert((await getLocalNote(c, localNoteBefore.id)).body.includes(localEditMarker), '多轮同步后本地正文仍保持本地稿');
        assert((await stack.queryJson(`select body from blog_post where id=${targetPost}`))[0].body.includes(onlineMarker), '多轮同步后博客正文仍保持线上稿');

        const conflictsRes = await c.get('/local-api/conflicts');
        const conflict = conflictsRes.items.find(i => i.id === uploadRes.data.conflictId || i.noteId === localNoteBefore.id || i.subjectKey === 'note:' + localNoteBefore.id);
        assert(conflict && conflict.code === 'VERSION_CONFLICT', '冲突列表包含带 code 的版本冲突项');
        assert(conflict.local && conflict.local.body.includes(localEditMarker), '冲突项 local 快照含本地正文');
        assert(conflict.remote && conflict.remote.body.includes(onlineMarker), '冲突项 remote 快照含博客当前正文');

        // 用户显式选择“以本地覆盖博客上传”
        await c.post('/local-api/conflicts/' + conflict.id + '/resolve', {strategy: 'local'}, {timeoutMs: 60000});
        await waitUntil('显式 local 覆盖后博客正文更新为本地稿', async () => {
            const rows = await stack.queryJson(`select body from blog_post where id=${targetPost}`);
            return rows[0]?.body?.includes(localEditMarker);
        }, 20000, 300);
        assert((await getLocalNote(c, localNoteBefore.id)).body.includes(localEditMarker), '覆盖上传后本地笔记仍为原 UUID 与原正文');

        // 第二篇构造冲突验证“采用博客版本更新本地”先把本地旧稿存进本地历史
        const ePost = s.bySlug[s.slugs.reading];
        const eLocal = await findLocalNote(c, 'post', ePost);
        const localOnlyMarker = `LOCAL_BEFORE_REMOTE_${s.tag}_应进本地历史`;
        await c.put('/local-api/sync/settings', {serverUrl: 'http://127.0.0.1:1'});
        await c.put('/local-api/notes/' + eLocal.id, {body: localOnlyMarker + '\n\n这是采用博客前需要留存的本地正文。'});
        await sleep(1200);
        await stack.query(`update blog_post set body=${sql('ONLINE_FOR_REMOTE_CHOICE_' + s.tag + '\n\n线上版本内容')}, updated=now() where id=${ePost};`);
        await c.put('/local-api/sync/settings', {serverUrl: stack.origin});
        await sleep(500);
        const up2 = await c.request('/local-api/notes/' + eLocal.id + '/sync?wait=1', {method: 'POST', json: {wait: true}, expectJson: true, timeoutMs: 60000});
        assert.equal(up2.status, 409, '第二次并发上传同样应报 409');
        await c.post('/local-api/conflicts/' + up2.data.conflictId + '/resolve', {strategy: 'remote'}, {timeoutMs: 60000});
        const eAfter = await getLocalNote(c, eLocal.id);
        assert(eAfter.body.includes('ONLINE_FOR_REMOTE_CHOICE_' + s.tag), '用户选采用博客后本地正文更新为线上版');
        const hist = await c.get(`/local-api/notes/${eLocal.id}/history`);
        let foundInHistory = false;
        for (const h of (hist.local || []).slice(0, 15)) {
            const item = await c.get('/local-api/history/' + h.id);
            if ((item.body || '').includes(localOnlyMarker)) foundInHistory = true;
        }
        assert(foundInHistory, '采用博客覆盖前，本地旧正文已存入本地历史可找回');
        const confAfter = await c.get('/local-api/conflicts');
        assert(!confAfter.items.some(i => i.id === conflict.id || i.id === up2.data.conflictId), '两个已解决冲突从 items 中移除');
        return '409 主动报错、本地与线上零覆盖、多轮不强推、显式 local/remote 及历史找回全部通过';
    });

    await step('远端硬删除遇上本地未上传修改：返回报错、本地原笔记不动、不复活远端；用户可另发为新草稿（换新 clientKey）', async () => {
        const c = ctx.deviceA.client;
        const target = s.bySlug[s.slugs.trap];
        const localBefore = await findLocalNote(c, 'post', target);
        assert(localBefore, 'F 已在本地镜像中');
        const localOnly = '远端已删除时本地尚未推送的独有段落 ' + s.tag;
        await c.put('/local-api/sync/settings', {serverUrl: 'http://127.0.0.1:1'});
        await c.put('/local-api/notes/' + localBefore.id, {body: localOnly});
        await sleep(1200);
        const ver = Number((await stack.queryJson(`select version from blog_sync_entity_state where entity_type='post' and entity_id='${target}'`))[0].version);
        const adminTok = await ctx.adminWeb.post('/notebook-sync/web/tokens', {name: 'E2E 在线删除模拟令牌'});
        const onlineDel = new HttpClient(stack.origin, {headers: {Authorization: 'Bearer ' + (adminTok.token || adminTok.pairing.token)}});
        const delRes = await onlineDel.post('/api/notebook-sync/v1/mutations', {
            deviceId: 'online-blog-editor',
            mutations: [{mutationId: cryptoRandomUuid(), type: 'post', id: String(target), op: 'delete', baseVersion: ver, confirm: true, data: {confirm: true}}]
        });
        assert.equal(delRes.results[0].ok, true, '在线永久删除成功：' + JSON.stringify(delRes.results[0]).slice(0, 300));
        await c.put('/local-api/sync/settings', {serverUrl: stack.origin});
        await sleep(500);
        const upDel = await c.request('/local-api/notes/' + localBefore.id + '/sync?wait=1', {
            method: 'POST', json: {wait: true}, expectJson: true, timeoutMs: 60000
        });
        assert(upDel.status === 409, `远端已删除的上传应主动报错 409，实际 ${upDel.status}：${upDel.text.slice(0, 300)}`);
        assert.equal(upDel.data?.code, 'NOT_FOUND', '冲突 code 为 NOT_FOUND');
        assert.equal(Number((await stack.queryJson(`select count(*)::int c from blog_post where id=${target}`))[0].c), 0, '远端旧 ID 未被复活');
        const localStillHere = await getLocalNote(c, localBefore.id);
        assert(localStillHere.id === localBefore.id && localStillHere.body.includes(localOnly), '本地 note 原 UUID 与原正文完全保留');

        // 用户显式选择“另发为新草稿”：服务端 client_map 不得把新请求映射回已删除旧 ID
        await c.post('/local-api/conflicts/' + (upDel.data.conflictId || '') + '/resolve', {strategy: 'reupload'}, {timeoutMs: 60000});
        const newRows = await stack.queryJson(`select id, status, body from blog_post where body like ${sql('%' + localOnly + '%')}`);
        assert.equal(newRows.length, 1, 'reupload 在博客新建了一篇包含本地正文的草稿（且只建一篇）');
        assert(String(newRows[0].id) !== String(target), '新文章拥有全新远端 ID，而非复用已删除旧 ID');
        assert.equal(newRows[0].status, 'draft', 'reupload 默认建为草稿');
        const localBoundNew = await getLocalNote(c, localBefore.id);
        assert.equal(String(localBoundNew.remoteId), String(newRows[0].id), '本地原 UUID 笔记绑定到新远端草稿 ID');
        return '硬删除不复活、本地原笔记不动、NOT_FOUND 主动报错与全新 clientKey 另发草稿通过';
    });

    await step('博客宕机期间本地完整离线工作（新建/编辑/导出 MD/PDF/DOCX），博客恢复后自动续传且本地库重启不丢队列', async () => {
        await syncNow(ctx.deviceA.client, {timeoutMs: 45000, allowPending: true});
        const c = ctx.deviceA.client;
        await stack.stopJava();
        // 纯本地新建
        const localCreated = await c.post('/local-api/notes', {title: '宕机期间纯本地笔记 ' + s.tag, body: '# 离线新建\n\n不依赖博客在线。'});
        assert(localCreated.id && !localCreated.remoteType, '纯本地新建成功且未绑定远端');
        // 对已同步文章编辑（博客宕机 → 留在 outbox）
        const noteB = await findLocalNote(c, 'post', s.bySlug[s.slugs.note]);
        const downMarker = `BLOG_DOWN_EDIT_${s.tag}`;
        await c.put('/local-api/notes/' + noteB.id, {excerpt: downMarker});
        // 宕机期间导出真实 md / pdf / docx
        const mdRes = await c.request('/local-api/export', {method: 'POST', json: {format: 'md', noteIds: [localCreated.id], includeMetadata: true}, raw: true, timeoutMs: 30000});
        assert.equal(mdRes.status, 200);
        assert(mdRes.text.includes('离线新建'), '宕机导出 Markdown 内容正确');

        const docxRes = await c.request('/local-api/export', {method: 'POST', json: {format: 'docx', noteIds: [noteB.id], combine: true}, raw: true, timeoutMs: 45000});
        assert.equal(docxRes.status, 200, '宕机导出 DOCX 状态 200：' + docxRes.text.slice(0, 200));
        assert.equal(docxRes.buffer.subarray(0, 2).toString(), 'PK', 'DOCX 是有效 ZIP/OOXML 头');

        const pdfRes = await c.request('/local-api/export', {method: 'POST', json: {format: 'pdf', noteIds: [noteB.id], combine: true}, raw: true, timeoutMs: 60000});
        assert.equal(pdfRes.status, 200, '宕机导出 PDF 状态 200：' + pdfRes.text.slice(0, 200));
        assert.equal(pdfRes.buffer.subarray(0, 4).toString(), '%PDF', 'PDF 文件头有效');

        // 重启本地笔记本进程（关闭再打开同一 dataDir），验证离线队列持久化
        await ctx.deviceA.app.close();
        const reopened = await createNotebookServer({rootDir: APP_DIR, dataDir: ctx.deviceA.dataDir, dbPath: path.join(ctx.deviceA.dataDir, 'notebook.sqlite'), port: 0, startSync: false});
        ctx.deviceA.app = reopened;
        ctx.deviceA.client = new HttpClient(reopened.origin || `http://127.0.0.1:${reopened.port}`, {localMode: true});
        await ctx.deviceA.client.ensureSession();
        const afterRestart = await getLocalNote(ctx.deviceA.client, noteB.id);
        assert.equal(afterRestart.excerpt, downMarker, '重启本地进程后宕机编辑仍在');

        // 博客恢复，重新建立服务端内存会话 Cookie，再触发同步
        await stack.startJava();
        ctx.adminWeb = new HttpClient(stack.origin);
        await ctx.adminWeb.loginBlogAdmin(stack.adminUser, stack.adminPassword);
        await syncNow(ctx.deviceA.client, {timeoutMs: 60000, allowPending: true});
        await waitUntil('博客恢复后补传宕机修改', async () => {
            const rows = await stack.queryJson(`select excerpt from blog_post where id=${s.bySlug[s.slugs.note]}`);
            return rows[0]?.excerpt === downMarker;
        }, 20000, 400);
        const remoteLocalCreated = await stack.queryJson(`select count(*)::int c from blog_post where title=${sql(localCreated.title)}`);
        assert.equal(Number(remoteLocalCreated[0].c), 0, '宕机时新建的纯本地笔记绝不上传');
        return '宕机离线写作、PDF/Word 离线导出、双进程重启与恢复续传通过';
    });

    await step('博客分类/标签/书目/页面/项目/友链通过本地回写并遵守博客跳转与约束', async () => {
        const local = ctx.deviceA.client;
        await syncNow(local, {timeoutMs: 40000, allowPending: true});

        // 1) 新建分类并改名 slug，验证旧地址 301 到完整路径
        const catCreate = await local.post('/local-api/records', {type: 'category', data: {name: 'E2E 临时分类 ' + s.tag, slug: 'e2e-tmp-cat-' + s.tag}});
        const catRecId = catCreate.id || catCreate.data?.id;
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const catRows = await stack.queryJson(`select id, slug from blog_category where slug='e2e-tmp-cat-${s.tag}'`);
        assert.equal(catRows.length, 1, '本地新建分类已写入博客');
        const remoteCatId = String(catRows[0].id);
        const listRec = (await getRecords(local, 'category')).find(r => String(r.remoteId) === remoteCatId);
        assert(listRec, '新分类镜像已回本地 remote_records');
        await local.put('/local-api/records/' + listRec.id, {data: {...listRec.data, name: 'E2E 改名后分类', slug: 'e2e-tmp-cat-new-' + s.tag}});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const oldCatPage = await local.get; // 使用匿名 HttpClient 直接请求博客公开路径
        void oldCatPage;
        const pubAnon = new HttpClient(stack.origin);
        const redirectRes = await pubAnon.request(`/categories/e2e-tmp-cat-${s.tag}/`);
        assert.equal(redirectRes.status, 301, `旧分类地址应 301，实际 ${redirectRes.status}`);
        assert.equal(redirectRes.headers.get('location'), `/categories/e2e-tmp-cat-new-${s.tag}/`, '重定向 target 必须是完整路径');

        // 分类下挂一篇同步草稿后删除分类：文章保留且 category_id 置空
        const tmpPost = await local.post('/local-api/notes', {title: 'E2E 分类删除保护文章 ' + s.tag, body: '正文保留', syncToBlog: true, categoryId: remoteCatId, kind: 'note', status: 'draft'});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const tmpPostRemote = (await stack.queryJson(`select id, category_id from blog_post where title=${sql('E2E 分类删除保护文章 ' + s.tag)}`))[0];
        assert(tmpPostRemote && String(tmpPostRemote.category_id) === remoteCatId, '临时同步草稿带分类写入成功');
        await local.request('/local-api/records/' + listRec.id + '/delete', {method: 'POST', json: {confirm: true}});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const afterCatDelete = await stack.queryJson(`select category_id, status from blog_post where id=${tmpPostRemote.id}`);
        assert.equal(afterCatDelete.length, 1, '删除博客分类绝不能删除文章');
        assert(afterCatDelete[0].category_id === null, '删除分类后文章 category_id 应清空');

        // 书目阅读状态修改与硬约束校验
        const bookRec = (await getRecords(local, 'library_book')).find(r => String(r.remoteId) === String(s.bookId));
        await local.put('/local-api/records/' + bookRec.id, {data: {...bookRec.data, reading_status: 'finished', recommendation: '读完了：值得推荐'}});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const bookRows = await stack.queryJson(`select reading_status, recommendation from blog_librarybook where id=${s.bookId}`);
        assert.equal(bookRows[0].reading_status, 'finished');
        assert.equal(bookRows[0].recommendation, '读完了：值得推荐');

        // 直连 Java 校验：非 library kind 带 library_book_id 必须拒绝且不污染数据库
        const directTok = await ctx.adminWeb.post('/notebook-sync/web/tokens', {name: 'E2E 直连校验令牌'});
        const bClient = new HttpClient(stack.origin, {headers: {Authorization: 'Bearer ' + (directTok.token || directTok.pairing.token)}});
        const bad = await bClient.post('/api/notebook-sync/v1/mutations', {
            deviceId: 'e2e-direct-check',
            mutations: [{mutationId: cryptoRandomUuid(), clientKey: 'bad-lib-' + s.tag, type: 'post', id: '0', op: 'upsert', baseVersion: 0,
                data: {title: '不应存在的违规馆藏关联', body: 'x', kind: 'note', status: 'draft', library_book_id: s.bookId, category_id: null, tag_ids: [], pinned: false, allow_comments: true}}]
        });
        assert.equal(bad.results[0].ok, false, '非 library 文章关联书目的写入必须被博客校验拒绝');
        const badCount = await stack.queryJson(`select count(*)::int c from blog_post where title='不应存在的违规馆藏关联'`);
        assert.equal(Number(badCount[0].c), 0, '失败 mutation 事务已回滚，不留脏数据');

        // 文章发布状态机：定时→公开、回收站不能直接 published、恢复为草稿、确认永久删除
        const statePost = await local.post('/local-api/notes', {title: 'E2E 发布状态机 ' + s.tag, body: '状态机正文', syncToBlog: true, kind: 'article', status: 'draft'});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const stateRemoteId = String(statePost.remoteId || (await findLocalNote(local, 'post', null))?.remoteId || '');
        const stateRows0 = await stack.queryJson(`select id from blog_post where title='E2E 发布状态机 ${s.tag}'`);
        const spId = String(stateRows0[0].id);
        const nLocal = await findLocalNote(local, 'post', spId);
        await local.put('/local-api/notes/' + nLocal.id, {status: 'published'});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const slugNow = (await stack.queryJson(`select slug from blog_post where id=${spId}`))[0].slug;
        const publicView = await pubAnon.request('/post/' + encodeURIComponent(slugNow) + '/');
        assert.equal(publicView.status, 200, '发布后公开页面应可访问');

        await local.put('/local-api/notes/' + nLocal.id, {status: 'trash'});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        assert.equal((await pubAnon.request('/post/' + slugNow + '/')).status, 404, '进回收站后公开页 404');
        const directTrashPub = await bClient.post('/api/notebook-sync/v1/mutations', {
            deviceId: 'e2e-direct-check',
            mutations: [{mutationId: cryptoRandomUuid(), type: 'post', id: spId, op: 'upsert', baseVersion: (await stack.queryJson(`select version from blog_sync_entity_state where entity_type='post' and entity_id='${spId}'`))[0].version, data: {status: 'published'}}]
        });
        // 博客 PostEditing 禁止 trash 直接 published（若服务端只传部分字段合并了旧 data 则应报错）
        const stNow = await stack.queryJson(`select status from blog_post where id=${spId}`);
        assert(stNow[0].status !== 'published', '回收站文章未经恢复草稿不得直接变为已发布');
        void directTrashPub;

        await local.post('/local-api/notes/batch', {ids: [nLocal.id], action: 'restore'});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        assert.equal((await stack.queryJson(`select status from blog_post where id=${spId}`))[0].status, 'draft', '回收站恢复映射为草稿');
        await local.post('/local-api/notes/batch', {ids: [nLocal.id], action: 'deleteForever', confirm: true});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        assert.equal(Number((await stack.queryJson(`select count(*)::int c from blog_post where id=${spId}`))[0].c), 0, '确认永久删除后博客物理删除');
        void stateRemoteId; void tmpPost;

        // 独立页面：私有 404 → 公开 200 → slug 301 → 删除
        const pageNote = await local.post('/local-api/notes', {title: 'E2E 同步独立页 ' + s.tag, body: '独立页正文 ' + s.tag, noteType: 'page', page: true, public: false});
        assert.equal(pageNote.remoteType, 'page', '新建独立页面返回 remoteType=page');
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const pgRow = (await stack.queryJson(`select id, slug from blog_page where title='E2E 同步独立页 ${s.tag}'`))[0];
        assert(pgRow, '独立页面已写入 blog_page');
        assert.equal((await pubAnon.request('/page/' + pgRow.slug + '/')).status, 404, '私有独立页面公开访问 404');
        await local.put('/local-api/notes/' + pageNote.id, {public: true});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        assert.equal((await pubAnon.request('/page/' + pgRow.slug + '/')).status, 200, '公开独立页面可访问');

        // 友链 URL 安全校验：javascript: 不得入库
        const badLink = await bClient.post('/api/notebook-sync/v1/mutations', {
            deviceId: 'e2e-direct-check',
            mutations: [{mutationId: cryptoRandomUuid(), clientKey: 'bad-link-' + s.tag, type: 'link', id: '0', op: 'upsert', baseVersion: 0,
                data: {name: '恶意链接不应入库', url: 'javascript:alert(1)', description: 'x', order: 1}}]
        });
        assert.equal(badLink.results[0].ok, false, 'javascript: 友链地址必须被拒绝');

        // 项目、About 与站点公告 site_presentation（仅写测试值后立即恢复安全值）
        const projRec = await local.post('/local-api/records', {type: 'project', data: {name: 'E2E 本地项目 ' + s.tag, description: '项目说明', repository: 'octocat/Hello-World', demo_url: '/demo/', technology: 'Java', order: 5, public: false}});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        assert.equal(Number((await stack.queryJson(`select count(*)::int c from blog_project where name=${sql('E2E 本地项目 ' + s.tag)}`))[0].c), 1);

        const aboutSummary = (await listAllLocalNotes(local)).find(n => n.remoteType === 'site');
        const aboutFull = await getLocalNote(local, aboutSummary.id);
        const newIntro = '# 关于页本地编辑同步\n\n来自本地笔记本的 About Markdown 修改。';
        await local.put('/local-api/notes/' + aboutSummary.id, {body: newIntro});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const aboutHtml = await pubAnon.request('/about/');
        assert(aboutHtml.status === 200 && aboutHtml.text.includes('来自本地笔记本的 About Markdown 修改'), 'About 编辑同步到博客 /about/ 渲染');

        const pres = await getRecords(local, 'site_presentation');
        assert.equal(pres.length, 1, '超管同步应拿到 site_presentation');
        const origPres = pres[0].data;
        await local.put('/local-api/records/' + pres[0].id, {data: {...origPres, notice: 'E2E 同步公告 ' + s.tag, maintenance: false}});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const homeHtml = await pubAnon.request('/');
        assert(homeHtml.text.includes('E2E 同步公告 ' + s.tag), '站点公告同步后在公开首页展示');
        // 恢复公告原文，保持环境干净
        await local.put('/local-api/records/' + pres[0].id, {data: {...origPres}});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        void projRec; void catCreate; void catRecId;
        return '分类/标签约束/状态机/独立页/友链/项目/About/公告全链路通过';
    });

    await step('评论审核、回复、父子联动与读者状态按账号隔离、工作副本同步', async () => {
        const local = ctx.deviceA.client;
        // 评论审核：通过待审评论，再通过新回复，随后拒绝顶级评论应联动子回复 rejected
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        let comments = await getRecords(local, 'comment');
        const pending = comments.find(c => c.data.status === 'pending' && String(c.data.post_id) === String(s.bySlug[s.slugs.art]) && c.data.parent_id === null);
        assert(pending, '找到种子待审评论');
        await local.put('/local-api/records/' + pending.id, {data: {...pending.data, status: 'approved'}});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        assert.equal((await stack.queryJson(`select status from blog_comment where id=${pending.data.id}`))[0].status, 'approved');

        await local.post('/local-api/online-action', {action: 'commentReply', commentId: Number(pending.data.id), body: 'E2E 作者后台回复正文'});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const replyRow = (await stack.queryJson(`select id, status, parent_id from blog_comment where parent_id=${pending.data.id} and body='E2E 作者后台回复正文'`))[0];
        assert(replyRow && replyRow.status === 'approved', '后台回复直接 approved 且挂在顶级评论下');

        const pendingRec = (await getRecords(local, 'comment')).find(c => c.data.id === pending.data.id);
        await local.put('/local-api/records/' + pendingRec.id, {data: {...pendingRec.data, status: 'rejected'}});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const statuses = await stack.queryJson(`select id, status from blog_comment where id in (${pending.data.id}, ${replyRow.id}) order by id`);
        assert(statuses.every(r => r.status === 'rejected'), '拒绝顶级评论应联动拒绝其子回复');

        // 读者进度写入与隔离
        await local.post('/local-api/records', {type: 'reader_progress', data: {item: 'star:' + s.bySlug[s.slugs.art], payload: {savedAt: Date.now(), group: '稍后精读', title: '文章A', path: '/post/' + s.slugs.art + '/'}}});
        await local.post('/local-api/records', {type: 'reader_progress', data: {item: 'later:' + s.bySlug[s.slugs.art], payload: {laterAt: Date.now(), title: '文章A', path: '/post/' + s.slugs.art + '/'}}});
        await syncNow(local, {timeoutMs: 40000, allowPending: true});
        const prog = await stack.queryJson(`select item, payload from blog_reader_progress where item in ('star:${s.bySlug[s.slugs.art]}', 'later:${s.bySlug[s.slugs.art]}')`);
        assert(prog.length >= 2, '收藏与稍后读已同步到 blog_reader_progress');

        // 新建非超管但具内容权限的 staff 账号验证隔离：看不到超管的 reader_progress，也拿不到 site_presentation
        const hash = djangoHash('Staff!Pass-' + s.tag + 'x9');
        await stack.query(`
insert into auth_user(username, password, is_superuser, first_name, last_name, email, is_staff, is_active, date_joined)
values ('staff_limited_${s.tag.toLowerCase()}', ${sql(hash)}, false, '', '', 'staff@example.com', true, true, now());
insert into auth_user_user_permissions(user_id, permission_id)
select u.id, p.id from auth_user u cross join auth_permission p join blog_content_type ct on ct.id=p.content_type_id
where u.username='staff_limited_${s.tag.toLowerCase()}' and ct.app_label='blog' and p.codename in (
  'view_post','add_post','change_post','view_category','view_tag','view_librarybook','view_page','view_project','view_link','view_drivefile','view_comment','view_site'
);
`);
        const limitedApp = await createNotebookServer({rootDir: APP_DIR, dataDir: path.join(workRoot, 'deviceLimited'), dbPath: path.join(workRoot, 'deviceLimited', 'notebook.sqlite'), port: 0, startSync: false});
        try {
            const lc = new HttpClient(limitedApp.origin || `http://127.0.0.1:${limitedApp.port}`, {localMode: true});
            await lc.ensureSession();
            await lc.post('/local-api/sync/pair', {serverUrl: stack.origin, username: 'staff_limited_' + s.tag.toLowerCase(), password: 'Staff!Pass-' + s.tag + 'x9'});
            await syncNow(lc, {timeoutMs: 60000});
            const limRp = await getRecords(lc, 'reader_progress');
            const ownerRow = (await stack.queryJson(`select id from auth_user where username='staff_limited_${s.tag.toLowerCase()}'`))[0];
            assert(limRp.every(r => Number(r.data.owner_id) === Number(ownerRow.id)), '第二个账号只能拉到自己名下的 reader_progress');
            assert(!limRp.some(r => r.data.item === 'star:' + s.bySlug[s.slugs.art]), '第二个账号不应拉到超管的收藏进度');
            assert.equal((await getRecords(lc, 'site_presentation')).length, 0, '非超管不应拉到 site_presentation');
        } finally {
            await limitedApp.close();
        }
        return '评论规则、读者状态账号隔离与非超管权限边界通过';
    });

    await step('编辑器选分类保存草稿、定时发布、发布到阅读栏目、修改原文并撤回', async () => {
        const local = ctx.deviceA.client;
        const reader = new HttpClient(stack.origin);
        const title = '投稿测试 ' + s.tag;
        const category = await local.post('/local-api/publication/categories', {name:'投稿分类 ' + s.tag});
        const targets = await local.get('/local-api/publication');
        assert(targets.categories.some(item => item.id === category.id));
        assert(targets.books.some(item => item.id === String(s.bookId)));
        let note = await local.post('/local-api/notes', {title, body:'初稿正文'});
        const path = '/local-api/notes/' + note.id;
        const send = async fields => {
            note = await local.post(path + '/upload?wait=1', {expectedLocalRev:note.localRev, expectedRemoteVersion:note.remoteVersion, ...fields});
            assert(note.remoteId && !note.dirty && !note.pending, '仅在博客已确认时报告成功');
        };
        await send({kind:'article', categoryId:category.id, status:'draft', excerpt:'一行摘要', allowComments:false, pinned:false, slug:'author-' + s.tag});
        const remoteId = note.remoteId;
        const publicPath = '/post/' + encodeURIComponent(note.slug) + '/';
        const read = async () => (await stack.queryJson('select id,category_id,library_book_id,kind,status,body,excerpt,allow_comments,publish_at from blog_post where id=' + Number(remoteId)))[0];
        assert.equal((await reader.request(publicPath)).status,404);
        assert.equal(String((await read()).category_id),category.id);
        assert.equal((await read()).allow_comments,false);
        await send({kind:'library',libraryBookId:s.bookId,status:'scheduled',publishAt:new Date(Date.now()+3600000).toISOString()});
        assert.equal((await read()).status,'scheduled');
        assert.equal(String((await read()).library_book_id),String(s.bookId));
        assert.equal((await reader.request(publicPath)).status,404);
        await send({kind:'note',status:'published',categoryId:s.catRead});
        const published = await read();
        assert.equal(published.status,'published');
        assert.equal(published.kind,'note');
        assert.equal(published.library_book_id,null);
        assert.equal((await reader.request(publicPath)).status,200);
        assert((await local.get('/local-api/notes?view=reading&blogOnly=1')).items.some(item=>item.id===note.id));
        note=await local.put(path,{body:'只存本机的修订',expectedLocalRev:note.localRev});
        assert.equal(note.reviewRequired,true);
        await syncNow(local,{allowPending:true});
        assert.equal((await read()).body,'初稿正文');
        assert((await local.get('/local-api/notes?view=review')).items.some(item=>item.id===note.id));
        await send({status:'published',kind:'article',categoryId:null});
        const updated=await read();
        assert.equal(updated.body,'只存本机的修订');
        assert.equal(updated.category_id,null);
        assert.equal(updated.publish_at,published.publish_at);
        assert.equal(note.remoteId,remoteId);
        await send({status:'draft'});
        assert.equal((await reader.request(publicPath)).status,404);
        assert.equal((await read()).status,'draft');
        assert.equal((await stack.queryJson('select id from blog_post where title='+sql(title))).length,1);
        return '博客原记录、栏目、可见性、书目和发布时间核对完成';
    },true);

    await step('阅读栏目绑定、切换和解除，已有站点资料保持不变', async () => {
        const local = ctx.deviceA.client;
        const reader = new HttpClient(stack.origin);
        const site = (await local.get('/local-api/notes?view=about&blogOnly=1')).items[0];
        const before = await getLocalNote(local, site.id);
        const setReading = async category => {
            const note = await getLocalNote(local, site.id);
            await local.put('/local-api/notes/'+note.id, {
                expectedLocalRev:note.localRev, expectedRemoteVersion:note.remoteVersion,
                siteFields:{reading_category_id:category}
            });
            await local.post('/local-api/notes/'+note.id+'/sync?wait=1',{});
            const synced = await getLocalNote(local,site.id);
            assert(!synced.dirty && !synced.conflict);
            assert.equal(synced.body,before.body);
            assert.deepEqual(synced.data.navigation,before.data.navigation);
            assert.deepEqual(synced.data.social,before.data.social);
            assert.equal((await local.get('/local-api/publication')).readingCategoryId,category==null?null:String(category));
            const localRows = (await local.get('/local-api/notes?view=reading&blogOnly=1')).items;
            const page = await reader.get('/api/reading/');
            const published = localRows.filter(n=>n.status==='published').map(n=>n.title).sort();
            assert.deepEqual(page.page.object_list.map(item=>item.title).sort(),published);
            assert(!localRows.some(n=>n.kind==='library'));
            return published.length;
        };
        try {
            assert.equal(await setReading(null),0);
            assert((await setReading(s.catTech))>0);
        } finally {
            await setReading(before.data.reading_category_id ?? null);
        }
        return '通过站点设置同步到博客，栏目内容与访客页一致';
    },true);

    await step('首页工具待办与本地独立任务双向同步、并发合并、删除和账号隔离',async()=>{
        const web=ctx.adminWeb,local=ctx.deviceA.client;
        const before=await local.get('/local-api/todos');
        const count=(await local.get('/local-api/bootstrap')).counts.all;
        const change=async (op,id,fields)=>{
            const list=(await local.get('/local-api/todos')).personal;
            return local.post('/local-api/todos/personal',{op,id,fields,rev:list.rev,expected:list.items.find(t=>t.id===id)});
        };
        const original=await web.get('/account/tasks/');
        assert.deepEqual(original.items,[]);
        const one={id:'web-first',text:'博客清单',due:'2027-07-05',done:false,priority:'high'};
        await web.post('/account/tasks/',{...original,items:[one]});
        assert.equal((await web.request('/account/tasks/',{method:'POST',json:original})).status,409);
        const guest=new HttpClient(stack.origin);
        assert.equal((await guest.request('/account/tasks/')).status,401);
        const list=await change('add',null,{text:'独立任务',priority:'low',due:'2027-07-08'});
        assert(!list.enabled);
        assert.equal((await web.get('/account/tasks/')).items.length,1);
        await change('enable');
        const merged=await local.post('/local-api/todos/sync');
        assert.equal(merged.items.length,2,JSON.stringify(merged));
        assert.equal((await local.get('/local-api/bootstrap')).counts.all,count);
        assert.deepEqual((await local.get('/local-api/todos')).items,before.items);
        const online=await web.get('/account/tasks/');
        assert.equal(online.items[1].priority,'low');
        assert.equal(online.items[1].due,'2027-07-08');
        await web.post('/account/tasks/',{...online,items:online.items.map(t=>({...t,priority:'normal'}))});
        await change('edit',one.id,{done:true});
        const latest=await local.post('/local-api/todos/sync');
        assert.deepEqual(latest.items[0],{...one,priority:'normal',done:true});
        await change('remove',one.id);
        await local.post('/local-api/todos/sync');
        const remaining=await web.get('/account/tasks/');
        assert.equal(remaining.items.length,1);
        assert.equal((await web.request('/account/tasks/',{method:'POST',json:{...remaining,owner:'invalid'}})).status,409);
        await web.post('/account/tasks/',{...remaining,items:[]});
        assert.deepEqual((await local.post('/local-api/todos/sync')).items,[]);
        await change('disable');
        return '博客端与本地同一账号互通，未影响 Markdown 清单';
    },true);
}

function seedRef(ctx) {
    return ctx.seed;
}

function cryptoRandomUuid() {
    return crypto.randomUUID();
}

function djangoHash(password) {
    const salt = crypto.randomBytes(9).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
    const digest = crypto.pbkdf2Sync(Buffer.from(password), Buffer.from(salt), 1_000_000, 32, 'sha256');
    return `pbkdf2_sha256$1000000$${salt}$${digest.toString('base64')}`;
}

import crypto from 'node:crypto';
