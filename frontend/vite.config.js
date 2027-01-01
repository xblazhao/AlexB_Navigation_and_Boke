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
