import {existsSync} from 'node:fs';
import {spawn, spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {serve} from './index.js';

/** 本机迁移目录由首次迁移建立。显式指定外部数据库或配置文件时按部署参数启动。 */
function startDatabase() {
    const local = '.alexb-runtime/postgresql';
    if (process.env.BLOG_CONFIG || process.env.POSTGRES_HOST || !existsSync(local + '/cluster/PG_VERSION')) return;
    const bin = process.env.PG_BIN || 'C:/Program Files/PostgreSQL/18/bin';
    const control = existsSync(join(bin,'pg_ctl.exe')) ? join(bin,'pg_ctl.exe') : 'pg_ctl';
    const args = ['-D',local + '/cluster'];
    const result = spawnSync(control,[...args,'status'],{windowsHide:true});
    if (result.status === 0) return;
    const started = spawnSync(control,[...args,'-l',local + '/postgresql.log','-w','start'],
        {windowsHide:true,stdio:'inherit'});
    if (started.status !== 0) throw new Error('无法启动本机 PostgreSQL，请核对 PG_BIN 和数据库日志');
}

startDatabase();
const args = process.argv.slice(2);
const check = args.includes('--check');
const multiple = !args.includes('--local');
const options = args.filter(arg => !['--local','--check'].includes(arg));
if (check) options.push('--blog.command=check');
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java.exe') : 'java.exe';
// 桌面模式只有本机的前端代理可以连接 API。
process.env.BLOG_TRUSTED_PROXIES ??= '127.0.0.1';
// spawn 启动独立的 Java 进程。这里的 Node 程序负责启动和转发，页面数据仍由 Java 提供。
const backend = spawn(java, ['--enable-native-access=ALL-UNNAMED', '-jar', 'target/alexb-blog.jar',
    '--blog.multiple-listeners=' + multiple, '--server.port=8199', '--server.address=127.0.0.1', ...options],
    {stdio:['inherit','pipe','inherit'], windowsHide:true});
const servers = [];
const api = 'http://127.0.0.1:8199';

// 在 Spring 完成数据库检查后开放前端端口，保留原有 FRP 转发入口。
const log = createInterface({input:backend.stdout});
log.on('line', line => {
    console.log(line);
    if (check) return;
    // 等后端报告启动完成再监听前端端口，否则用户刚打开页面就可能遇到网关错误。
    if (line.includes('Started BlogApplication in ') && !servers.length) {
        servers.push(serve({host:'127.0.0.1',port:8198,api}));
        if (multiple) servers.push(serve({host:'127.0.0.1',port:8197,api:'http://127.0.0.1:8196'}));
    }
    const lan = /^BLOG_LAN=([\d.]+)\/(\d+)$/.exec(line);
    if (multiple && lan) servers.push(serve({host:lan[1],prefix:Number(lan[2]),port:8198,api}));
});

function stop() {
    for (const server of servers) server.close();
    if (backend.exitCode === null) backend.kill();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('exit', stop);
backend.on('exit', code => {
    for (const server of servers) server.close();
    process.exitCode = code ?? 1;
});
