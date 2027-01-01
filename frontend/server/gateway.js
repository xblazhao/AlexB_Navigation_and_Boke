import {request} from 'node:http';
import {documentFor} from './document.js';

/** 前端与 API 保持同源。二进制和重定向直接转发，只对页面模型补入文档头。 */
export function gateway(index, backend = process.env.BLOG_API || 'http://127.0.0.1:8199', inspect, desktopVersion) {
    const upstream = new URL(backend);
    if (upstream.protocol !== 'http:') throw new Error('BLOG_API 需要指向内部 HTTP 地址');
    return (req, res, next) => {
        const path = req.url.split('?')[0];
        // 以文章列表为例，/articles/ 用来打开页面，/api/articles/ 用来读取同一页的数据。转发给 Java 时只保留 /articles/。
        const api = path.startsWith('/api/');
        if (!api && /^\/(?:static\/|assets\/|src\/|@|node_modules\/|server\/document\.js|index\.html)/.test(path)) {
            return next();
        }
        const headers = {...req.headers, 'accept-encoding':'identity'};
        // 仅使用实际连接地址。外层反向代理需单独登记可信来源。
        headers['x-forwarded-for'] = req.socket.remoteAddress;
        delete headers['x-real-ip'];
        delete headers.connection;
        delete headers['transfer-encoding'];
        const fail = () => {
            if (res.headersSent) return res.destroy();
            res.writeHead(502, {'content-type':'text/plain;charset=utf-8'});
            res.end('暂时无法连接博客服务。');
        };
        const proxy = request({
            hostname: upstream.hostname, port: upstream.port || 80,
            path: api ? req.url.slice(4) : req.url, method:req.method, headers
        }, async reply => {
            const response = {...reply.headers};
            // This hint only wakes the signed-manifest check. It grants no install permission.
            if (desktopVersion && reply.statusCode === 200 && path === '/api/notebook-sync/v1/session') {
                response['x-alexnote-version'] = desktopVersion;
            }
            delete response.connection;
            delete response['transfer-encoding'];
            reply.on('error', fail);
            // 只有普通页面请求才会走下面的 HTML 组装流程。下载、跳转和 JSON 必须保留各自的响应格式。
            if (api || !response['x-blog-view'] || req.method === 'HEAD') {
                res.writeHead(reply.statusCode, response);
                reply.pipe(res);
                return;
            }
            try {
                reply.setEncoding('utf8');
                let data = '';
                for await (const part of reply) data += part;
                const model = JSON.parse(data);
                // 把首次显示所需的数据放进 HTML 的 view-data。浏览器端在 src/main.js 读取，省去第二次请求。
                let html = documentFor(await index(req.url), model);
                if (inspect) html = await inspect(html, model, req.url);
                delete response['content-length'];
                response['content-type'] = 'text/html;charset=UTF-8';
                res.writeHead(reply.statusCode, response);
                res.end(html);
            } catch (error) {
                console.error('页面模型处理失败', error.message);
                fail();
            }
        });
        proxy.on('error', fail);
        res.on('close', () => {
            if (!res.writableEnded) proxy.destroy();
        });
        req.pipe(proxy);
    };
}
