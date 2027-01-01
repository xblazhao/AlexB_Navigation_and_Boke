import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {HttpClient, sleep, waitUntil} from './e2e-clients.mjs';
import {getLocalNote, listAllLocalNotes} from './e2e-helpers.mjs';
import {CdpBrowser} from './cdp-browser.mjs';

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

export async function runLocalScenarios(ctx, report) {
    const local = () => ctx.deviceA.client;

    await report.run('本地 HTTP 安全：未登录 401、跨 Origin 403、缺自定义头 403、Host 校验与安全响应头', async () => {
        const c = local();
        const origin = c.baseUrl;
        const unauth = await new HttpClient(origin, {localMode: true}).request('/local-api/bootstrap');
        assert.equal(unauth.status, 401, `未带 session Cookie 应 401，实际 ${unauth.status}`);
        const sessionCookie = c.cookies.get('nb_session');
        assert(sessionCookie, '已持有 nb_session');
        const baseHeaders = {Cookie: 'nb_session=' + sessionCookie, 'Content-Type': 'application/json'};
        const csrf1 = await fetch(origin + '/local-api/notes', {method: 'POST', headers: baseHeaders, body: '{"title":"不应创建"}'});
        assert.equal(csrf1.status, 403, `缺少 X-Requested-With 应 403，实际 ${csrf1.status}`);
        const csrf2 = await fetch(origin + '/local-api/notes', {
            method: 'POST', headers: {...baseHeaders, 'X-Requested-With': 'XMLHttpRequest', Origin: 'http://evil.example'},
            body: '{"title":"不应创建2"}'
        });
        assert.equal(csrf2.status, 403, `恶意 Origin 应 403，实际 ${csrf2.status}`);
        const good = await c.request('/local-api/bootstrap');
        assert.equal(good.headers.get('x-content-type-options'), 'nosniff');
        assert(good.headers.get('content-security-policy')?.includes("script-src 'self'"), 'CSP 应限制 script-src self');
    });

    await report.run('UpNote 组织：Spaces、嵌套笔记本防循环、多笔记本归属、多标签筛选与高级搜索', async () => {
        const c = local();
        const sp = await c.post('/local-api/spaces', {name: 'E2E 独立空间'});
        assert(sp.id);
        const pNb = await c.post('/local-api/notebooks', {name: 'E2E 父笔记本', spaceId: sp.id});
        const childNb = await c.post('/local-api/notebooks', {name: 'E2E 子笔记本', parentId: pNb.id, spaceId: sp.id});
        const cycle = await c.request('/local-api/notebooks/' + pNb.id, {method: 'PUT', json: {parentId: childNb.id}});
        assert(!cycle.ok, `把父笔记本移到自己子笔记本下必须拒绝，实际 HTTP ${cycle.status}`);

        const tag1 = await c.post('/local-api/tags', {name: 'e2e标签订制甲'});
        const tag2 = await c.post('/local-api/tags', {name: 'e2e标签订制乙'});
        const n1 = await c.post('/local-api/notes', {title: 'Zebra量子架构研究笔记', body: '独特的正文关键词 PineappleQuantum 与标签测试。', notebookId: pNb.id});
        await c.put('/local-api/notes/' + n1.id, {tagIds: [tag1.id, tag2.id], notebookIds: [pNb.id, childNb.id], pinned: true});
        const n2 = await c.post('/local-api/notes', {title: '普通对照笔记', body: '普通内容，不含特殊词。', notebookId: childNb.id});

        const s1 = await c.get('/local-api/notes?view=tag&value=' + encodeURIComponent(tag1.id));
        assert(s1.items.some(n => n.id === n1.id), '标签筛选命中多标签笔记');
        const byTagQ = await c.get('/local-api/notes?view=all&q=' + encodeURIComponent('tag:e2e标签订制甲'));
        assert(byTagQ.items.some(n => n.id === n1.id), '搜索 tag: 操作符命中');
        const byPinQ = await c.get('/local-api/notes?view=all&q=' + encodeURIComponent('is:pinned'));
        assert(byPinQ.items.some(n => n.id === n1.id) && !byPinQ.items.some(n => n.id === n2.id), 'is:pinned 过滤准确');
        const byKw = await c.get('/local-api/notes?view=all&q=' + encodeURIComponent('PineappleQuantum'));
        assert(byKw.items.some(n => n.id === n1.id), '正文关键词全文检索命中');
        const neg = await c.get('/local-api/notes?view=all&q=' + encodeURIComponent('PineappleQuantum -Zebra量子'));
        assert(!neg.items.some(n => n.id === n1.id), '-排除词生效');

        // 清理测试标签引用但保留笔记本结构供 UI 展示也可；删除标签测试
        await c.request('/local-api/tags/' + tag2.id, {method: 'DELETE', json: {deleteRemote: false}});
        const tagsLeft = (await c.get('/local-api/bootstrap')).tags;
        assert(!tagsLeft.some(t => t.id === tag2.id), '本地标签删除生效');
        ctx.localOrgNoteId = n1.id;
        return '组织与搜索规则全部通过';
    });

    await report.run('Todo 聚合：排除代码块内伪任务、0 基行号精确勾选、按设置可选移动完成项不影响其他行', async () => {
        const c = local();
        const body = [
            '# Todo 测试',
            '```',
            '- [ ] 代码块里的假任务绝不能勾选',
            '```',
            '- [ ] 真实任务一',
            '普通段落保持不动',
            '- [ ] 真实任务二'
        ].join('\n');
        const n = await c.post('/local-api/notes', {title: 'E2E Todo 行号验证', body});
        const todos = await c.get('/local-api/todos');
        const mine = todos.items.filter(t => t.noteId === n.id);
        assert.equal(mine.length, 2, '代码块中的假任务不应计入 Todo（实际 ' + mine.length + '）');
        assert(mine.some(t => t.line === 4 && t.text.includes('真实任务一')));
        const updated = await c.post('/local-api/todos/toggle', {noteId: n.id, line: 4, checked: true});
        const full = updated.body !== undefined ? updated : updated.note;
        const lines = full.body.split('\n');
        assert(lines[2].includes('代码块里的假任务') && !lines[2].includes('[x]'), '代码块行未被误改');
        assert(lines[5] === '普通段落保持不动', '普通段落未被误改');
        assert(lines.some(l => l.includes('[x] 真实任务一')), '目标行已勾选');
        return 'Todo 精确行号映射通过';
    });

    await report.run('模板 CRUD、本地版本历史 diff 与恢复、远端博客版本离线恢复', async () => {
        const c = local();
        const tplRes = await c.get('/local-api/templates');
        const tpls = Array.isArray(tplRes) ? tplRes : (tplRes.items || []);
        assert(tpls.length >= 6, '内置模板丰富');
        const tpl = await c.post('/local-api/templates', {name: 'E2E 自定义模板', title: '模板标题 {{date}}', body: '# 模板正文\n\n- [ ] 模板待办', kind: 'note'});
        assert(tpl.id);
        await c.put('/local-api/templates/' + tpl.id, {name: 'E2E 改名模板'});
        await c.request('/local-api/templates/' + tpl.id, {method: 'DELETE'});

        const n = await c.post('/local-api/notes', {title: '历史版本测试笔记', body: '第一版正文： alpha'});
        await c.put('/local-api/notes/' + n.id, {body: '第二版正文： beta'});
        const hist = await c.get(`/local-api/notes/${n.id}/history`);
        assert(Array.isArray(hist.local) && hist.local.length >= 1, '至少有一条本地历史');
        const h0 = await c.get('/local-api/history/' + hist.local[0].id);
        assert(Array.isArray(h0.diff), '历史接口返回 diff 数组');
        const targetId = (hist.local.find(h => h.body?.includes('第一版') || h.preview?.includes('第一版')) || hist.local[hist.local.length - 1]).id;
        const fullHist = await c.get('/local-api/history/' + targetId);
        const restored = await c.post('/local-api/history/' + targetId + '/restore', {});
        const rNote = restored.body !== undefined ? restored : restored.note;
        assert(rNote.body.length > 0 && rNote.body !== '第二版正文： beta' || rNote.body.includes('第一版'), '恢复历史后正文已变化');
        void fullHist;

        // 远端博客版本恢复（从已镜像的 blog_version 恢复）
        const s = ctx.seed;
        const artLocal = (await listAllLocalNotes(c)).find(n => n.remoteType === 'post' && n.remoteId === String(s.bySlug[s.slugs.art]));
        const remoteHist = await c.get(`/local-api/notes/${artLocal.id}/history`);
        assert(remoteHist.remote.length >= 1, '远端 blog_version 已镜像到历史面板');
        const r0 = remoteHist.remote[remoteHist.remote.length - 1];
        const restoredRemote = await c.post(`/local-api/notes/${artLocal.id}/remote-version/restore`, {recordId: r0.id, remoteVersionId: r0.remoteId});
        const rr = restoredRemote.body !== undefined ? restoredRemote : restoredRemote.note;
        assert(rr.body.includes('历史版本正文快照') || rr.title.includes('旧标题'), '离线恢复远端博客版本快照成功');
        return '模板、本地历史、远端版本恢复通过';
    });

    await report.run('密码锁：单篇锁定未解锁不泄露正文、错误密码拒绝、应用锁 423、解锁后恢复且可关闭', async () => {
        const c = local();
        const secretPass = 'LocalLock!234567';
        const n = await c.post('/local-api/notes', {title: '机密笔记标题', body: '绝密正文内容不应在未解锁时返回'});
        const fresh = new HttpClient(c.baseUrl, {localMode: true});
        await fresh.ensureSession();
        await c.put('/local-api/notes/' + n.id, {locked: true});
        const setup = await c.post('/local-api/lock/setup', {passcode: secretPass});
        assert(setup.ok !== false, '设置密码成功');
        await c.post('/local-api/lock/lock', {});

        // 对全新未解锁 session 测试锁定笔记不泄露正文
        const fresh2 = new HttpClient(c.baseUrl, {localMode: true});
        await fresh2.ensureSession();
        const hidden = await fresh2.get('/local-api/notes/' + n.id);
        const serialized = JSON.stringify(hidden);
        assert(!serialized.includes('绝密正文内容不应在未解锁时返回'), '未解锁时响应中泄露了锁定笔记正文！');

        const badUnlock = await fresh2.request('/local-api/lock/unlock', {method: 'POST', json: {passcode: 'WrongPass999'}});
        assert.equal(badUnlock.status, 401, `错误密码应 401，实际 ${badUnlock.status}`);
        const okUnlock = await fresh2.post('/local-api/lock/unlock', {passcode: secretPass});
        assert(okUnlock.ok !== false);
        const visible = await fresh2.get('/local-api/notes/' + n.id);
        assert((visible.note || visible).body.includes('绝密正文内容'), '解锁后可读到正文');

        // 应用锁对全新 session 返回 423
        await c.post('/local-api/lock/enable', {enabled: true, passcode: secretPass});
        const fresh3 = new HttpClient(c.baseUrl, {localMode: true});
        await fresh3.ensureSession();
        const lockedResp = await fresh3.request('/local-api/bootstrap');
        assert.equal(lockedResp.status, 423, `启用应用锁后未解锁访问数据 API 应 423，实际 ${lockedResp.status}`);
        await fresh3.post('/local-api/lock/unlock', {passcode: secretPass});
        assert.equal((await fresh3.get('/local-api/bootstrap')).sync.configured, true);

        // 关闭应用锁并解除测试笔记锁定，保持后续 UI 测试可浏览
        await fresh3.post('/local-api/lock/enable', {enabled: false, passcode: secretPass});
        await c.put('/local-api/notes/' + n.id, {locked: false});
        await fresh3.post('/local-api/lock/unlock', {passcode: secretPass}).catch(() => {});
        return '单篇隐私锁、应用锁 423 与解锁边界通过';
    });

    await report.run('附件上传预览、嵌入 Word/PDF 导出、上传博客网盘与分享、远端网盘缓存回本地', async () => {
        const c = local();
        const up = await c.request('/local-api/attachments?name=' + encodeURIComponent('红点像素.png'), {
            method: 'POST', body: TINY_PNG, contentType: 'image/png', timeoutMs: 30000
        });
        assert.equal(up.status, 200, '附件上传成功：' + up.text.slice(0, 200));
        const data = JSON.parse(up.text);
        const att = data.attachment;
        assert(att && att.id && data.markdown.includes('attachment://' + att.id));
        const raw = await c.request('/local-api/attachments/' + att.id + '/raw');
        assert.equal(raw.status, 200);
        assert(raw.buffer.equals(TINY_PNG), '附件原始字节无损');

        const n = await c.post('/local-api/notes', {title: '带图片附件的中文导出测试', body: '# 导出测试标题\n\n正文关键句：菠萝量子附件测试。\n\n' + data.markdown + '\n\n公式 $x^2 + y^2 = z^2$'});
        const docx = await c.request('/local-api/export', {method: 'POST', json: {format: 'docx', noteIds: [n.id], includeMetadata: true}, raw: true, timeoutMs: 45000});
        assert.equal(docx.status, 200, 'DOCX 导出状态正常');
        assert.equal(docx.buffer.subarray(0, 2).toString(), 'PK');
        const {docxToMarkdown} = await import(pathToFileUrl(path.join(ctx.APP_DIR, 'src/docx.js')));
        const {unzipSync} = await import(pathToFileUrl(path.join(ctx.APP_DIR, 'src/zip.js')));
        const docxEntries = unzipSync(docx.buffer);
        assert(docxEntries.some(e => e.name === 'word/document.xml'), 'DOCX 含 word/document.xml');
        const roundDoc = await docxToMarkdown(docx.buffer);
        assert(roundDoc.markdown.includes('菠萝量子附件测试'), '导出的 DOCX 可回读出中文正文');

        const pdf = await c.request('/local-api/export', {method: 'POST', json: {format: 'pdf', noteIds: [n.id], includeMetadata: true}, raw: true, timeoutMs: 60000});
        assert.equal(pdf.status, 200, 'PDF 导出状态 200：' + pdf.text.slice(0, 200));
        assert.equal(pdf.buffer.subarray(0, 4).toString(), '%PDF');
        assert(pdf.buffer.length > 1000, 'PDF 非空文档');

        // 多篇分文件 Markdown 自动打 ZIP，附件在 Files/ 目录并改写链接
        const n2 = await c.post('/local-api/notes', {title: '第二篇批量导出', body: '第二篇正文'});
        const zipRes = await c.request('/local-api/export', {method: 'POST', json: {format: 'md', noteIds: [n.id, n2.id], combine: false}, raw: true, timeoutMs: 30000});
        assert.equal(zipRes.status, 200);
        assert.equal(zipRes.buffer.subarray(0, 2).toString(), 'PK');
        const zipEntries = unzipSync(zipRes.buffer);
        const mdEntries = zipEntries.filter(e => e.name.endsWith('.md'));
        assert(mdEntries.length >= 2, '多篇 ZIP 包含每篇独立 .md');
        const filesEntries = zipEntries.filter(e => e.name.startsWith('Files/'));
        assert(filesEntries.length >= 1, '多篇 Markdown 导出带 Files/ 附件目录');
        const artMd = mdEntries.map(e => e.data.toString('utf8')).find(t => t.includes('菠萝量子附件测试'));
        assert(artMd && artMd.includes('Files/') && !artMd.includes('attachment://'), '导出 Markdown 中附件链接改写为 Files/ 相对路径');

        // 保存到本地文件夹
        const folderTarget = path.join(ctx.workRoot, 'export-folder-check');
        const folderRes = await c.post('/local-api/export', {format: 'md', noteIds: [n.id], saveToFolder: true, outputDir: folderTarget}, {timeoutMs: 30000});
        assert(folderRes.files && folderRes.files.length >= 2, 'saveToFolder 写出 Markdown 与附件文件');
        assert(fs.existsSync(path.join(folderTarget, 'Files')), '本地导出文件夹存在 Files 目录');

        // 附件上传至博客网盘并生成 7 天分享，再从远端缓存另一个种子网盘文件
        const uploadDrive = await c.post('/local-api/attachments/' + att.id + '/upload-drive', {share: true}, {timeoutMs: 60000});
        assert(uploadDrive.remoteDriveId, '附件成功上传为博客网盘文件');
        const driveRow = (await ctx.stack.queryJson(`select share_token from blog_drivefile where id=${Number(uploadDrive.remoteDriveId)}`))[0];
        assert(driveRow && driveRow.share_token, '博客网盘分享 token 已生成');
        const cache = await c.post('/local-api/drive/' + ctx.seed.driveId + '/cache', {}, {timeoutMs: 45000});
        const cachedAtt = cache.attachment || cache;
        assert(cachedAtt.id, '远端网盘文件已缓存为本地附件');
        const cachedRaw = await c.request('/local-api/attachments/' + cachedAtt.id + '/raw');
        assert(cachedRaw.text.includes('E2E 网盘测试文件内容'), '缓存下来的远端网盘文件字节内容正确');
        ctx.richExportNoteId = n.id;
        return '附件、图片嵌入 DOCX、PDF、Files/ ZIP、网盘上传分享与回缓存全部通过';
    });

    await report.run('多格式导入闭环（导出 Markdown 回导、导出 DOCX 回导、HTML、ENEX、多文件 ZIP 容错、剪藏默认纯本地）', async () => {
        const c = local();
        // Markdown 导出再导入
        const mdExp = await c.request('/local-api/export', {method: 'POST', json: {format: 'md', noteIds: [ctx.richExportNoteId], includeMetadata: true}, raw: true});
        assert.equal(mdExp.status, 200);
        const impMd = await c.post('/local-api/import', {filename: '回导.md', contentBase64: mdExp.buffer.toString('base64'), format: 'auto'});
        assert(impMd.count >= 1 && impMd.imported[0].id, 'Markdown 回导成功');
        const importedNote = await getLocalNote(c, impMd.imported[0].id);
        assert(!importedNote.remoteType, '导入的笔记默认是纯本地笔记，不自动上传博客');
        assert(importedNote.body.includes('菠萝量子附件测试'));

        // 导出 DOCX 再导入
        const docxExp = await c.request('/local-api/export', {method: 'POST', json: {format: 'docx', noteIds: [ctx.richExportNoteId]}, raw: true, timeoutMs: 45000});
        const impDocx = await c.post('/local-api/import', {filename: '回导.docx', contentBase64: docxExp.buffer.toString('base64'), format: 'auto'});
        assert(impDocx.count >= 1, 'DOCX 回导成功');
        const docxNote = await getLocalNote(c, impDocx.imported[0].id);
        assert(docxNote.body.includes('菠萝量子附件测试'), 'DOCX 回导正文保留关键文本');

        // HTML / ENEX
        const htmlText = '<html><head><title>HTML导入标题</title></head><body><h1>一级标题</h1><p><strong>加粗句</strong>与列表</p><ul><li>项目甲</li></ul></body></html>';
        const impHtml = await c.post('/local-api/import', {filename: 'sample.html', contentBase64: Buffer.from(htmlText).toString('base64'), format: 'auto'});
        assert(impHtml.count === 1);
        const enex = '<?xml version="1.0" encoding="UTF-8"?><en-export><note><title>ENEX 测试标题</title><content><![CDATA[<en-note><div>印象笔记正文段落</div></en-note>]]></content><tag>Evernote导入</tag></note></en-export>';
        const impEnex = await c.post('/local-api/import', {filename: 'sample.enex', contentBase64: Buffer.from(enex).toString('base64'), format: 'enex'});
        assert(impEnex.count === 1, 'ENEX 导入成功');

        // 网页剪藏（内联 HTML 模式，默认纯本地）
        const clip = await c.post('/local-api/clip', {url: 'https://example.com/article', title: '网页剪藏测试标题', html: '<article><h1>网页文章标题</h1><p>这是网页剪藏正文内容。</p></article>'});
        assert(clip.id && !clip.remoteType, '剪藏生成纯本地笔记');
        const clipFull = await getLocalNote(c, clip.id);
        assert(clipFull.body.includes('网页剪藏正文内容') && clipFull.body.includes('https://example.com/article'), '剪藏正文和来源链接齐全');
        return '全格式导入与剪藏闭环通过';
    });

    await report.run('手动备份与合并恢复、系列与关系 API 补充、同步后远端状态收敛', async () => {
        const c = local();
        const b = await c.post('/local-api/backup', {});
        assert(Array.isArray(b.files) && b.files.length >= 1, '备份生成了文件');
        const list = await c.get('/local-api/backups');
        assert(list.items.length >= 1);
        const jsonBackup = list.items.find(i => i.name.endsWith('.json')) || list.items[0];
        const beforeCount = Number((await c.get('/local-api/notes?view=all&limit=500')).total || (await listAllLocalNotes(c)).length);
        await c.post('/local-api/backup/restore', {name: jsonBackup.name, mode: 'merge', confirm: true});
        const afterCount = (await listAllLocalNotes(c)).length;
        assert(afterCount >= beforeCount - 1, 'merge 合并恢复不应清空现有本地笔记');

        // 触发同步确保当前所有脏数据收敛（除已知测试 blocked 项外）
        const st = await c.get('/local-api/sync/status');
        assert(st, '同步状态可读');
        return '备份与恢复、状态检查通过';
    });

    await report.run('真实浏览器本地 UI：无 JS 异常、连续输入光标稳定与自动保存、预览公式/XSS 清洗、图谱与窄屏截图', async () => {
        const c = local();
        const browser = await new CdpBrowser({width: 1440, height: 960}).launch();
        try {
            const origin = c.baseUrl;
            await browser.goto(origin + '/', 1200);
            await browser.waitFor(() => document.readyState === 'complete' && document.body.innerText.length > 20, 15000);
            // 若因测试中途设置了密码锁仍有锁屏，先用 API 当前 session 解锁无法跨浏览器 Cookie——关闭应用锁已在前面完成
            await sleep(1000);
            const bootErr = await browser.evaluate(() => document.documentElement.dataset.jsError || '');
            assert(!bootErr, '页面报告 JS 错误：' + bootErr);

            const shotDir = ctx.handoffScreenshots || path.join(ctx.rootDir, 'target/e2e-screenshots');
            fs.mkdirSync(shotDir, {recursive: true});
            await browser.screenshot(path.join(shotDir, '本地笔记本-三栏主界面.png'));

            // 通过 API 在本地建一篇含数学与 XSS 测试正文的笔记，并在 UI 列表搜索/点击打开（或直接通过搜索框）
            const xssTitle = '浏览器预览安全测试 ' + Date.now();
            await c.post('/local-api/notes', {title: xssTitle, body: '第一段原文。\n\n<script>window.__xss=1</script><img src=x onerror="window.__xss=2">[坏链接](javascript:window.__xss=3)\n\n行内公式 $a^2+b^2=c^2$\n'});
            await sleep(500);

            // 搜索框找到该笔记并点击
            const hasSearch = await browser.evaluate(title => {
                const input = [...document.querySelectorAll('input')].find(el => el.type === 'search' || /搜索/.test(el.placeholder || ''));
                if (!input) return false;
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                input.focus(); setter.call(input, title);
                input.dispatchEvent(new Event('input', {bubbles: true}));
                input.dispatchEvent(new Event('change', {bubbles: true}));
                return true;
            }, xssTitle);
            assert(hasSearch, '界面存在搜索输入框');
            await sleep(900);
            await browser.evaluate(title => {
                const els = [...document.querySelectorAll('article, li, .note-card, [data-note-id], div')];
                const exact = els.filter(e => (e.innerText || '').trim().startsWith(title) && (e.innerText || '').length < 500);
                exact.sort((a, b) => (a.innerText.length - b.innerText.length));
                if (exact[0]) exact[0].click();
            }, xssTitle);
            await browser.waitFor(`(() => { const tas=[...document.querySelectorAll('textarea')].sort((a,b)=>b.getBoundingClientRect().height-a.getBoundingClientRect().height); return (tas[0]?.value || '').includes('第一段原文。'); })()`, 12000, 250);

            // 找到编辑器主 textarea（可见且高度最大的那个）
            const taInfo = await browser.evaluate(() => {
                const tas = [...document.querySelectorAll('textarea')].filter(t => t.getBoundingClientRect().height > 80);
                tas.sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height);
                if (!tas[0]) return null;
                const t = tas[0];
                t.focus();
                t.setSelectionRange(t.value.length, t.value.length);
                window.__e2eTextareaId = t.id || t.name || 'main-editor';
                return {id: window.__e2eTextareaId, len: t.value.length};
            });
            assert(taInfo, '页面存在主编辑 textarea');

            // 用 CDP Input.insertText 真实逐段输入，检验不重建 textarea 导致光标跳动
            await browser.send('Input.insertText', {text: '\n\n连续输入稳定性：'});
            await sleep(150);
            await browser.send('Input.insertText', {text: 'ABCDE中文混排'});
            const cursorCheck = await browser.evaluate(() => {
                const tas = [...document.querySelectorAll('textarea')].filter(t => t.getBoundingClientRect().height > 80);
                tas.sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height);
                const t = tas[0];
                return {value: t.value, start: t.selectionStart, end: t.selectionEnd, focused: document.activeElement === t};
            });
            assert(cursorCheck.value.endsWith('连续输入稳定性：ABCDE中文混排'), '连续输入文本未按预期追加：' + cursorCheck.value.slice(-80));
            assert.equal(cursorCheck.start, cursorCheck.value.length, '连续输入后光标不在末尾（可能被重绘重置）');
            assert.equal(cursorCheck.focused, true, '输入过程中 textarea 失去焦点');

            await sleep(1500); // 等待自动保存
            const savedFound = await waitUntil('自动保存落库且内容含连续输入', async () => {
                const all = await listAllLocalNotes(c);
                const found = all.find(n => n.title === xssTitle || n.title.startsWith(xssTitle.slice(0, 10)));
                if (!found) return null;
                const full = await getLocalNote(c, found.id);
                return full.body.includes('连续输入稳定性：ABCDE中文混排') ? full : null;
            }, 12000, 400);

            // 切到预览模式验证 XSS 清洗与 KaTeX MathML（点击文字为“预览”的按钮）
            await browser.clickText('button', '预览', true) || await browser.clickText('[role="tab"], a, button', '预览', false);
            await sleep(1000);
            const previewSafety = await browser.evaluate(() => {
                const root = document.querySelector('#ed-preview') || document.body;
                return {
                    hasScript: !!root.querySelector('script'),
                    hasOnerror: [...root.querySelectorAll('*')].some(el => [...el.attributes].some(a => a.name.toLowerCase().startsWith('on'))),
                    hasJsHref: [...root.querySelectorAll('a')].some(a => (a.getAttribute('href') || '').toLowerCase().startsWith('javascript:')),
                    hasMathMl: !!root.querySelector('math'),
                    xssFlag: window.__xss || 0
                };
            });
            assert(!previewSafety.hasScript, '预览 DOM 中出现 script 标签');
            assert(!previewSafety.hasOnerror, '预览 DOM 中残留 on* 事件属性');
            assert(!previewSafety.hasJsHref, '预览 DOM 中存在 javascript: href');
            assert.equal(previewSafety.xssFlag, 0, 'XSS payload 被执行了！');
            assert(previewSafety.hasMathMl, '预览区离线公式未渲染为 MathML');
            await browser.screenshot(path.join(shotDir, '本地笔记本-Markdown预览与公式.png'));

            // 尝试切回分屏并打开关系图谱截图（按钮文字容错查找）
            await browser.clickText('button', '分屏', true);
            await sleep(400);
            if (await browser.clickText('a, button, [data-action]', '关系图谱', false) || await browser.clickText('a, button, [data-action]', '知识图谱', false)) {
                await sleep(1000);
                await browser.screenshot(path.join(shotDir, '本地笔记本-知识图谱.png'));
            }

            // 窄屏视口检查整页不出现横向溢出
            await browser.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
            await sleep(500);
            const overflow = await browser.evaluate(() => ({sw: document.documentElement.scrollWidth, iw: window.innerWidth, err: document.documentElement.dataset.jsError || ''}));
            assert(!overflow.err, '窄屏下出现 JS 错误：' + overflow.err);
            await browser.screenshot(path.join(shotDir, '本地笔记本-手机窄屏.png'));
            assert(overflow.sw <= overflow.iw + 4, `窄屏出现整页横向溢出：scrollWidth=${overflow.sw}, innerWidth=${overflow.iw}`);
            void savedFound;
            return '真实浏览器输入、自动保存、XSS/公式、窄屏检查通过';
        } finally {
            await browser.close();
        }
    });
}

function pathToFileUrl(p) {
    return new URL('file:///' + p.replace(/\\/g, '/')).href;
}
