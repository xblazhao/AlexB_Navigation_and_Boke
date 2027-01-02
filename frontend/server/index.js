import {BlockList} from 'node:net';
import {createServer} from 'node:http';
import {readFileSync, realpathSync, existsSync} from 'node:fs';
import {checkRelease} from './check-alexnote.js';
import {fileURLToPath} from 'node:url';
import sirv from 'sirv';
import {gateway} from './gateway.js';

/** 生产入口只提供 Vite 构建目录，同源转发原有表单、下载和 JSON 接口。 */
export function serve({host, port, api, inspect, prefix}) {
    const root = fileURLToPath(new URL('../dist/', import.meta.url));
    // sirv 负责从构建目录读取文件。浏览器能否复用上次下载的内容，取决于下面按路径设置的缓存响应头。
    const files = sirv(root, {etag:true, setHeaders(res, file) {
        if (file.startsWith('/static/alexnote/')) {
            res.setHeader('Cache-Control', file.endsWith('.zip') ? 'public,max-age=31536000,immutable' : 'no-store');
            res.setHeader('X-Content-Type-Options','nosniff');
            if(file.endsWith('.zip'))res.setHeader('Content-Disposition','attachment');
            return;
        }
        res.setHeader('Cache-Control', file.startsWith('assets/') ? 'public,max-age=31536000,immutable' : 'no-cache');
    }});
    // 生产服务启动时读取入口文件。仅修改 src 下的源码不会更新这里，需要先构建 dist，再重启前端服务。
    const index = readFileSync(root + 'index.html', 'utf8');
    const channel=root+'static/alexnote/windows-x64';
    const release=existsSync(channel) ? checkRelease(channel) : null;
    const proxy = gateway(() => index, api, inspect, release?.version);
    const allowed = new BlockList();
    if (prefix) allowed.addSubnet(host, prefix);
    const server = createServer((req,res) => {
        if (prefix && !allowed.check(req.socket.remoteAddress)) {
            res.writeHead(403).end();
            return;
        }
        // 请求先经过网关。静态资源分支调用 next 时，才执行这里传入的回调去找文件。
        proxy(req,res,() => files(req,res));
    });
    server.listen(port, host, () => console.log('Blog frontend http://' + host + ':' + server.address().port));
    return server;
}

let invokedDirectly = false;
try {
    // systemd / 桌面启动器可能经 current 符号链接启动，统一解析真实路径再比较。
    invokedDirectly = Boolean(process.argv[1])
        && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
} catch { invokedDirectly = false; }
if (invokedDirectly) {
    serve({host:process.env.BLOG_HOST || '127.0.0.1', port:Number(process.env.BLOG_PORT || 8198)});
}
