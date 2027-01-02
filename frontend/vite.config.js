import {defineConfig} from 'vite';
import vue from '@vitejs/plugin-vue';
import sirv from 'sirv';
import {cpSync, existsSync, readFileSync} from 'node:fs';
import {checkRelease} from './server/check-alexnote.js';
import {gateway} from './server/gateway.js';

/** 页面入口由 Vite 编译，离线阅读和后台旧控件依赖的脚本沿用固定地址。 */
export default defineConfig(({mode}) => {
    const testing = mode === 'component-test';
    const channel='public/static/alexnote/windows-x64';
    const release=existsSync(channel) ? checkRelease(channel) : null;
    // 这些脚本由 HTML 或 src/assets.js 单独加载，所以除了 index.html，还要给它们各留一个打包入口。
    const scripts = ['theme','hero-background','motion','site','reading-list','editor','editorial'];
    const entries = Object.fromEntries(scripts.map(name => [name, 'src/interactions/' + name + '.js']));
    return {
        define:{ __ALEXNOTE_LATEST__:JSON.stringify(release) },
        plugins: [vue({template:{transformAssetUrls:false}}), {
            name: 'blog-api',
            writeBundle() {
                if (testing) return;
                // PDF.js 通过相对目录请求中文字符映射、标准字体和解码器，保持完全同源。
                for (const name of ['cmaps', 'standard_fonts', 'wasm', 'iccs', 'LICENSE']) {
                    cpSync('node_modules/pdfjs-dist/' + name, 'dist/assets/pdfjs/' + name, {recursive: true});
                }
            },
            configureServer(server) {
                // 开发时 Vue 页面由 Vite 即时编译，固定地址的脚本却读自 dist。这就是 dev 命令先执行一次 build 的原因。
                const legacy = sirv('dist', {dev: true});
                server.middlewares.use((req, res, next) => {
                    if (req.url.startsWith('/assets/pdfjs/') ||
                        req.url.startsWith('/static/blog/') && req.url.split('?')[0].endsWith('.js')) {
                        return legacy(req, res, next);
                    }
                    next();
                });
                server.middlewares.use(gateway(async url =>
                    server.transformIndexHtml(url, readFileSync('index.html', 'utf8'))));
            },
            configurePreviewServer(server) {
                const html = readFileSync('dist/index.html', 'utf8');
                server.middlewares.use(gateway(() => html));
            }
        }],
        // 组件测试只需要能在 Node 中渲染的模块。普通构建则从 HTML 入口出发，生成浏览器要下载的文件。
        build: testing ? {
            outDir: '../target/frontend-tests', emptyOutDir: true, copyPublicDir: false,
            lib: {entry:'test/component.js', formats:['es'], fileName: () => 'component.mjs'},
            minify: false
        } : {
            target: 'es2022',
            rollupOptions: {
                input: {index: 'index.html', ...entries},
                output: {entryFileNames: chunk => chunk.name === 'index'
                    ? 'assets/[name]-[hash].js' : 'static/blog/[name].js'}
            }
        }
    };
});
