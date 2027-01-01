/** 在临时数据库和独立客户端目录内联调博客与笔记本。默认在退出时停止测试服务。 */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {startIsolatedStack} from './e2e-isolated-stack.mjs';
import {E2EReport} from './e2e-clients.mjs';
import {seedBlogData} from './e2e-helpers.mjs';
import {runSyncScenarios} from './e2e-scenarios-sync.mjs';
import {runLocalScenarios} from './e2e-scenarios-local.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_DIR = path.join(ROOT, 'UpNote本地笔记本');
const keepStack = process.argv.includes('--keep-stack');
const onlyArg = process.argv.find(a => a.startsWith('--only='));
const only = onlyArg ? onlyArg.split('=')[1] : 'all';

const report = new E2EReport('UpNote 本地笔记本 ↔ AlexB 博客 隔离全栈端到端联调');
let stack = null;
const ctx = {
    rootDir: ROOT,
    APP_DIR,
    handoffScreenshots: path.join(ROOT, 'target', 'e2e-screenshots')
};

try {
    console.log('=== 启动隔离 PostgreSQL + Spring Boot + Vue 前端 ===');
    const jarCandidates = process.env.BLOG_JAR ? [process.env.BLOG_JAR] : [
        path.join(ROOT, 'target/alexb-blog.jar'),
        path.join(ROOT, 'target/alexb-blog-sync.jar'),
        path.join(ROOT, 'target/release-build/alexb-blog.jar'),
    ];
    const fatJar = jarCandidates.find(p => fs.existsSync(p) && fs.statSync(p).size > 10_000_000);
    if (!fatJar) throw new Error('未找到 Spring Boot fat jar（>10MB），请先打包 target/alexb-blog-sync.jar');
    console.log('使用 fat jar：' + fatJar);
    stack = await startIsolatedStack({jarPath: fatJar});
    ctx.stack = stack;
    ctx.workRoot = path.join(stack.workDir, 'clients');
    fs.mkdirSync(ctx.workRoot, {recursive: true});
    console.log('隔离博客公网入口：' + stack.origin);
    const {createNotebookServer} = await import(pathToFileURL(path.join(APP_DIR, 'src/server.js')).href);
    ctx.createNotebookServer = createNotebookServer;

    ctx.seed = await seedBlogData(stack);
    console.log('种子内容写入完成，post/category/tag/book/series/drive 已就绪。');

    if (only === 'all' || only === 'sync') {
        await runSyncScenarios(ctx, report);
    }
    if (only === 'all' || only === 'local') {
        if (!ctx.deviceA) {
            const dataDir = path.join(ctx.workRoot, 'deviceA');
            const app = await createNotebookServer({rootDir: APP_DIR, dataDir, dbPath: path.join(dataDir, 'notebook.sqlite'), port: 0, startSync: false});
            const {HttpClient} = await import('./e2e-clients.mjs');
            const client = new HttpClient(app.origin || `http://127.0.0.1:${app.port}`, {localMode: true});
            await client.ensureSession();
            ctx.deviceA = {app, client, dataDir};
            await client.post('/local-api/sync/pair', {serverUrl: stack.origin, username: stack.adminUser, password: stack.adminPassword});
        }
        await runLocalScenarios(ctx, report);
    }
} catch (fatal) {
    console.error('\n致命错误：', fatal?.stack || fatal);
    report.results.push({name: '顶层执行致命错误', status: 'failed', durationMs: 0, error: String(fatal?.stack || fatal)});
} finally {
    for (const key of ['deviceA', 'deviceB']) {
        if (ctx[key]?.app) {
            try { await ctx[key].app.close(); } catch (e) { console.error('关闭本地实例异常', e.message); }
        }
    }
    const failed = report.summary.failed > 0;
    if (stack) {
        if (failed) console.log('\n--- Java 服务日志尾部（供排错） ---\n' + stack.tailJavaLog(160));
        try { await stack.stopAll(keepStack || failed); } catch (e) { console.error('清理隔离栈异常：', e.message); }
    }
}

const reportPath = path.join(ROOT, 'target', 'e2e-isolated-report.json');
report.save(reportPath, {origin: stack?.origin, runId: stack?.runId});
process.exitCode = report.summary.failed > 0 ? 1 : 0;
