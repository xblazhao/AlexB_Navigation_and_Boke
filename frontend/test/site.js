import {serve} from '../server/index.js';
import {snapshot} from '../../target/frontend-tests/component.mjs';

/** 测试进程组装组件快照，验证页面文案、旧地址、表单和权限。 */
const server = serve({
    host:'127.0.0.1', port:0, api:'http://127.0.0.1:' + process.argv[2],
    async inspect(html, model, url) {
        const content = await snapshot(model, url);
        return html.replace('<div id="vue-root" style="display:contents"></div>',
            () => '<div id="vue-root" style="display:contents">' + content + '</div>');
    }
});
process.stdin.resume();
process.stdin.on('end', () => server.close());
