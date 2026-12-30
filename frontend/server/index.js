import {BlockList} from 'node:net';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import sirv from 'sirv';
import {gateway} from './gateway.js';

/** 生产入口只提供 Vite 构建目录，同源转发原有表单、下载和 JSON 接口。 */
export function serve({host, port, api, inspect, prefix}) {
    const root = fileURLToPath(new URL('../dist/', import.meta.url));
    const files = sirv(root, {etag:true, setHeaders(res, file) {
        res.setHeader('Cache-Control', file.startsWith('assets/') ? 'public,max-age=31536000,immutable' : 'no-cache');
    }});
    const index = readFileSync(root + 'index.html', 'utf8');
    const proxy = gateway(() => index, api, inspect);
    const allowed = new BlockList();
    if (prefix) allowed.addSubnet(host, prefix);
    const server = createServer((req,res) => {
        if (prefix && !allowed.check(req.socket.remoteAddress)) {
            res.writeHead(403).end();
            return;
        }
        proxy(req,res,() => files(req,res));
    });
    server.listen(port, host, () => console.log('Blog frontend http://' + host + ':' + server.address().port));
    return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    serve({host:process.env.BLOG_HOST || '127.0.0.1', port:Number(process.env.BLOG_PORT || 8198)});
}
